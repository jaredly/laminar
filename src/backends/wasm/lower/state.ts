import type { ConcreteBlock } from '@/src/concrete-ir/concrete-ir.ts';
import { positions, type Cleanup, type SlotRef, type UnwindStep } from '@/src/typed-ir/typed-ir.ts';
import { drop, load } from '../runtime.ts';
import { call, func, get, i32, type Instruction as I, type WasmFunction } from '../syntax.ts';
import { Builder } from './builder.ts';
import { children, table, unit, unsupported, type WasmLowering } from './module.ts';
import { disposer } from './values.ts';

/** The loop that a self tail call jumps back to. */
export type TailLoop = {
    /** The loop's branch label. */
    readonly label: string;
    /** The parameter locals (`p1`..) in call order. */
    readonly parameters: readonly string[];
    /**
     * The output id of the self call that becomes the jump, so only that call is rewritten and a
     * self call elsewhere stays a call.
     */
    readonly call: string;
};

/** Lowers a block and returns its result. Instructions that hold blocks are given this. */
export type LowerBlock = (f: FunctionState, block: ConcreteBlock) => I;

/** What is known at one point of the function being lowered, by the ids of the concrete IR. */
export class FunctionState {
    readonly b: Builder;
    readonly values = new Map<string, I>();
    /** The lens on each place. */
    places = new Map<string, I>();
    loans = new Map<string, I>();
    /** The layout of each value, and of what each place holds now. */
    readonly types: Map<string, string>;
    placeTypes: Map<string, string>;
    /** The values that are lenses. */
    readonly lensValues: Set<string>;
    /** The label that a checked error branches to: the nearest `try`, or the end of the function. */
    handler = 'exit';
    /** Absent for a function that makes no loopable self call. */
    tail?: TailLoop;

    /** `outer` is the function that a `callback` belongs to, whose types it starts from. */
    constructor(
        readonly low: WasmLowering,
        fn: WasmFunction,
        outer?: FunctionState,
    ) {
        this.b = new Builder(fn);
        this.types = new Map(outer?.types);
        this.placeTypes = new Map(outer?.placeTypes);
        this.lensValues = new Set(outer?.lensValues);
    }

    /**
     * Lowers what `run` does with checked errors branching to `label`, then puts the old handler
     * back.
     *
     * Only `handler` is restored. What `run` does to `places`, `loans` and `placeTypes` stays, and
     * so does every value it defines, so the code that handles the error starts from the state at
     * the end of the attempt.
     */
    withHandler(label: string, run: () => void): void {
        const outer = this.handler;
        this.handler = label;
        run();
        this.handler = outer;
    }

    /**
     * Lowers alternatives, of which one will run. Each starts from the `places`, `loans` and
     * `placeTypes` known here, whatever the arms before it did, and all three are put back at the
     * end.
     *
     * `values`, `types` and `lensValues` are not restored: what an arm defines stays known in the
     * later arms and after the match. Nothing there names it, but `callback` packs every entry of
     * `values`, so forgetting those would change its environments.
     */
    withArms<Arm>(arms: readonly Arm[], run: (arm: Arm) => void): void {
        const { places, loans, placeTypes } = this;
        for (const arm of arms) {
            this.places = new Map(places);
            this.loans = new Map(loans);
            this.placeTypes = new Map(placeTypes);
            run(arm);
        }
        this.places = places;
        this.loans = loans;
        this.placeTypes = placeTypes;
    }
}

/**
 * A function to run later, whose code `emit` lowers. Its environment holds every value, place and
 * loan known here, and it starts with no handler and no tail loop of its own.
 */
function callback(
    f: FunctionState,
    emit: (inner: FunctionState) => void,
): { index: number; env: I } {
    const { low } = f,
        fn = func(`restore${low.restores++}`, 1),
        inner = new FunctionState(low, fn, f);
    low.module.functions.push(fn);
    let n = 0;
    const packed: I[] = [];
    for (const key of ['values', 'places', 'loans'] as const)
        for (const [id, value] of f[key]) {
            packed.push(value);
            inner[key].set(id, load(get('p0'), n++ * 4));
        }
    const env = f.b.words(packed);
    emit(inner);
    inner.b.emit(i32(0));
    return { index: table(low, fn.name), env };
}

/** A lens on what `lens` is of, which also runs what `emit` lowers when it is finished. */
export function defer(f: FunctionState, lens: I, emit: (inner: FunctionState) => void): I {
    const { index, env } = callback(f, emit);
    return f.b.lens(4, lens, 0, index, env);
}

export function value(f: FunctionState, id: string): I {
    return f.values.get(id) ?? unsupported(`Missing value ${id}`);
}

export function ref(f: FunctionState, slot: SlotRef): I {
    let lens = f.places.get(slot.place) ?? unsupported(`Missing place ${slot.place}`);
    // Paths are logical projections: a one-case union splits into its payload,
    // while a product splits into its fields. Read the current representation,
    // since a previous swap or call may have changed this slot's type.
    for (const n of positions(slot.path)) lens = f.b.lens(6, lens, n);
    return lens;
}

function refType(f: FunctionState, slot: SlotRef): string | undefined {
    let id = f.placeTypes.get(slot.place);
    for (const n of positions(slot.path)) {
        if (!id) return;
        id = children(f.low, id)[n];
    }
    return id;
}

export function clean(f: FunctionState, cleanup: readonly (Cleanup | UnwindStep)[]): void {
    const { low, b } = f;
    for (const c of cleanup) {
        if (c.kind === 'release') {
            const lens = f.loans.get(c.loan);
            if (lens) b.finish(lens);
        } else if (c.kind === 'end') {
            const lens = f.places.get(c.slot.place);
            if (lens) b.finish(lens);
        } else if (c.kind === 'drop-place') {
            const lens = ref(f, c.slot),
                type = refType(f, c.slot);
            b.emit(
                drop(
                    call(
                        'drop_value',
                        call('lens_get', lens),
                        i32(type ? table(low, disposer(low, type)) : 0),
                    ),
                ),
            );
            b.emit(drop(call('lens_set', lens, unit)));
        } else if (c.kind === 'discard') {
            if (f.lensValues.has(c.value)) b.finish(value(f, c.value));
            else if (f.types.has(c.value))
                b.emit(drop(call(disposer(low, f.types.get(c.value)!), value(f, c.value))));
        }
    }
}
