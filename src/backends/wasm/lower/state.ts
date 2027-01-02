import { loopSource } from '@/src/backend/lowering-frame.ts';
import type {
    ConcreteBlock,
    ConcreteInstruction,
    ConcreteLayout,
} from '@/src/concrete-ir/concrete-ir.ts';
import { positions, type Cleanup, type SlotRef, type UnwindStep } from '@/src/typed-ir/typed-ir.ts';
import { loadField, projectionContext, unionStepContext, storeField } from '../layout.ts';
import { drop, load, store } from '../runtime.ts';
import {
    call,
    func,
    get,
    i32,
    set,
    type Instruction as I,
    type ValueType,
    type WasmFunction,
} from '../syntax.ts';
import type { ArenaRegionPlan } from './arena.ts';
import { Builder } from './builder.ts';
import type { DirectAccess } from './direct-place.ts';
import { planRecordLayout, type StoragePlan } from './storage.ts';
import {
    children,
    layout,
    scalarKind,
    physicalField,
    physicalFields,
    physicalLayout,
    sameLayout,
    scalarRead,
    scalarType,
    tableIndex,
    tag,
    unit,
    unsupported,
    type WasmLowering,
} from './module.ts';
import { disposer } from './values.ts';

/**
 * How a lowered value is represented in a function being lowered.
 *
 * Only a `boxed` or `lens` value carries an arena pointer. A `scalar` carries a raw Wasm scalar:
 * an i32 for Bool/U8/U32/Char, an i64 for Int/U64, or an f64 for Float, together with the
 * concrete layout that gives its typed load/store and disposer. Its tag is deliberately
 * different from a pointer tag even when the Wasm value type is i32. Unit keeps reserved
 * address 8.
 */
export type BoxedValue = { readonly kind: 'boxed'; readonly layout: string; readonly pointer: I };
export type LensValue = {
    readonly kind: 'lens';
    readonly pointer: I;
    readonly noFinish?: boolean;
    /** A composite tuple/constructor lens whose get is a fresh parts value, not one location. */
    readonly composite?: boolean;
    /** A lens parameter or capture that may be composite at runtime. */
    readonly maybeComposite?: boolean;
    /**
     * The descriptor is a plain storage place (an owned cell), not a projection or a scattered
     * lens whose read returns a fresh copy. Only these bases can be written through a raw field
     * path without a projection lens.
     */
    readonly storage?: boolean;
};
export type ScalarValue = {
    readonly kind: 'scalar';
    readonly layout: string;
    readonly type: ValueType;
    readonly value: I;
    /**
     * An existing immutable scalar box that already holds this value. A value copied from a word
     * slot can reuse that box when a boxed consumer needs a reference, instead of allocating a
     * duplicate box or mutating the shared box in place.
     */
    readonly box?: I;
};
export type UnitValue = { readonly kind: 'unit'; readonly pointer: I };
/**
 * An aggregate whose fields are plain scalar locals, before it is stored in inline vector
 * storage or destructured. It never owns handles; materializing it builds the standard boxed
 * record and scalar boxes at a consuming edge.
 */
export type InlineValue = {
    readonly kind: 'inline';
    readonly layout: string;
    readonly plan: StoragePlan;
    readonly fields: readonly ScalarValue[];
};
export type LoweredValue = BoxedValue | LensValue | ScalarValue | InlineValue | UnitValue;

export const boxedValue = (layout: string, pointer: I): BoxedValue => ({
    kind: 'boxed',
    layout,
    pointer,
});
export const lensValue = (
    pointer: I,
    noFinish = false,
    storage = false,
    composite = false,
    maybeComposite = false,
): LensValue => ({
    kind: 'lens',
    pointer,
    ...(noFinish ? { noFinish: true } : {}),
    ...(storage ? { storage: true } : {}),
    ...(composite ? { composite: true } : {}),
    ...(maybeComposite ? { maybeComposite: true } : {}),
});
export const scalarValue = (layout: string, type: ValueType, value: I, box?: I): ScalarValue => ({
    kind: 'scalar',
    layout,
    type,
    value,
    ...(box !== undefined ? { box } : {}),
});
export const inlineValue = (
    layout: string,
    plan: StoragePlan,
    fields: readonly ScalarValue[],
): InlineValue => ({ kind: 'inline', layout, plan, fields });
export const unitValue = (pointer: I = unit): UnitValue => ({ kind: 'unit', pointer });

const unexpectedValue = (value: never, operation: string): never =>
    unsupported(`${operation}: unexpected ${JSON.stringify(value)}`);

/** Wraps a pointer-returning instruction result in the representation its concrete output describes. */
export function valueFromPointer(
    low: WasmLowering,
    out: { readonly layout: string; readonly type: { readonly tag: string } },
    pointer: I,
): LoweredValue {
    if (out.type.tag === 'flow') return lensValue(pointer);
    return layout(low, out.layout).kind === 'unit'
        ? unitValue(pointer)
        : boxedValue(out.layout, pointer);
}

/**
 * Materializes a scalar in a fresh eight-byte box, including its logical disposer header.
 * Every call allocates: a boxed pointer is never cached across uses that could be on different
 * branches or share ownership.
 */
export function materialize(f: FunctionState, value: LoweredValue): BoxedValue {
    switch (value.kind) {
        case 'boxed':
            return value;
        case 'scalar': {
            if (value.box !== undefined) return boxedValue(value.layout, value.box);
            const pointer = f.b.materializeScalar(
                value.value,
                value.type,
                tableIndex(f.low, disposer(f.low, value.layout)),
            );
            return boxedValue(value.layout, pointer);
        }
        case 'inline': {
            const plan = value.plan;
            const bodyLayout = planRecordLayout(plan);
            const physical = physicalLayout(f.low, bodyLayout);
            const pointer = f.b.alloc(physical.size);
            value.fields.forEach((field, n) => {
                const dest = physical.fields[n];
                if (!dest || dest.access !== 'inline')
                    unsupported('Inline value field is not inline storage');
                f.b.emit(storeField(dest, pointer, field.value));
            });
            f.b.disposerHeader(pointer, tableIndex(f.low, disposer(f.low, bodyLayout)));
            if (plan.body === undefined || !sameLayout(f.low, value.layout, plan.layout))
                return boxedValue(value.layout, pointer);
            const name = layout(f.low, plan.layout).fields[0]?.name;
            if (name === undefined) return unsupported('Nominal record storage has no body case');
            const boxed = f.b.save(call('make_union', i32(tag(f.low, name)), pointer));
            f.b.disposerHeader(boxed, tableIndex(f.low, disposer(f.low, plan.layout)));
            return boxedValue(value.layout, boxed);
        }
        case 'lens':
            return unsupported('A lens reference is not materialized as a scalar box');
        case 'unit':
            return unsupported('Unit keeps its reserved address');
        default:
            return unexpectedValue(value, 'materialize');
    }
}

/**
 * A pointer word for storage or an ABI slot. A scalar is boxed at the consuming edge before it
 * crosses as a word; unit keeps address 8 and a lens keeps its descriptor pointer.
 */
export function pointerWord(f: FunctionState, value: LoweredValue, operation: string): I {
    switch (value.kind) {
        case 'boxed':
        case 'lens':
        case 'unit':
            return value.pointer;
        case 'scalar':
        case 'inline':
            return materialize(f, value).pointer;
        default:
            return unexpectedValue(value, operation);
    }
}

/**
 * A pointer for a disposer or `drop_value`: a box, a lens (whose disposer finishes it), or the
 * unit address. A scalar is materialized into a fresh box first.
 */
export function dropPointer(f: FunctionState, value: LoweredValue, operation: string): I {
    switch (value.kind) {
        case 'boxed':
        case 'lens':
        case 'unit':
            return value.pointer;
        case 'scalar':
        case 'inline':
            return materialize(f, value).pointer;
        default:
            return unexpectedValue(value, operation);
    }
}

/** A genuine boxed reference. Scalars must be materialized explicitly instead. */
export function boxedOf(value: LoweredValue, operation: string): BoxedValue {
    switch (value.kind) {
        case 'boxed':
            return value;
        case 'scalar':
        case 'inline':
        case 'lens':
        case 'unit':
            return unsupported(`${operation} requires a boxed value, not ${value.kind}`);
        default:
            return unexpectedValue(value, operation);
    }
}

export const boxedPointer = (value: LoweredValue, operation: string): I =>
    boxedOf(value, operation).pointer;

/** A lens descriptor reference; other representations are refused. */
export function lensOf(value: LoweredValue, operation: string): LensValue {
    switch (value.kind) {
        case 'lens':
            return value;
        case 'boxed':
        case 'scalar':
        case 'inline':
        case 'unit':
            return unsupported(`${operation} requires a lens, not ${value.kind}`);
        default:
            return unexpectedValue(value, operation);
    }
}

export const lensPointer = (value: LoweredValue, operation: string): I =>
    lensOf(value, operation).pointer;

/** The raw scalar in a value: a scalar local needs no load; a box uses the existing typed load. */
export function readScalar(f: FunctionState, value: LoweredValue, operation: string): I {
    switch (value.kind) {
        case 'scalar':
            return value.value;
        case 'boxed':
            return scalarRead(f.low, value.layout, value.pointer);
        case 'inline':
        case 'lens':
        case 'unit':
            return unsupported(`${operation} requires a scalar value, not ${value.kind}`);
        default:
            return unexpectedValue(value, operation);
    }
}

/** Saves a lowered value in a local of the representation's Wasm type. */
export function saveValue(f: FunctionState, value: LoweredValue): LoweredValue {
    switch (value.kind) {
        case 'boxed':
            return boxedValue(value.layout, f.b.save(value.pointer));
        case 'lens':
            return lensValue(
                f.b.save(value.pointer),
                value.noFinish,
                value.storage,
                value.composite,
                value.maybeComposite,
            );
        case 'unit':
            return unitValue(f.b.save(value.pointer));
        case 'scalar': {
            const savedValue = f.b.save(value.value, value.type);
            const savedBox = value.box !== undefined ? f.b.save(value.box) : undefined;
            return scalarValue(value.layout, value.type, savedValue, savedBox);
        }
        case 'inline':
            return value;
        default:
            return unexpectedValue(value, 'save');
    }
}

/** One self-tail-loop parameter: its typed loop local, or the boxed `pN` local. */
export type TailParameter =
    | { readonly kind: 'boxed'; readonly local: string }
    | {
          readonly kind: 'scalar';
          readonly local: string;
          readonly layout: string;
          readonly type: ValueType;
      };

/** Direct-variant tail loop metadata: the direct plan and its physical parameter locals. */
export type DirectTail = {
    readonly plan: import('./direct-abi.ts').DirectCodePlan;
    readonly locals: readonly { readonly name: string; readonly type: ValueType }[];
};

/** A stable direct cell allocated once per invocation for an addressed local place. */
export type StableCell = {
    readonly layout: string;
    readonly kind: 'scalar' | 'aggregate';
    /** The Wasm local holding the cell address (typed scalar storage or word slot). */
    readonly address: string;
    readonly place: DirectAccess;
};

/** The loop that a self tail call jumps back to. */
export type TailLoop = {
    /** The loop's branch label. */
    readonly label: string;
    /** The parameter locals in call order. */
    readonly parameters: readonly TailParameter[];
    /** The output ids of the self calls that become jumps. Any other self call stays a call. */
    readonly calls: ReadonlySet<string>;
    /** Present in the direct variant: arguments update the physical parameter locals directly. */
    readonly direct?: DirectTail;
};

export type { DirectAccess };

/** A checked index producer that is lowered to a direct slot address instead of a lens. */
export type DirectIndexPlan = {
    readonly index: string;
    readonly parent: string;
    readonly adapters: readonly string[];
    readonly elementLayout: string;
    readonly vectorLayout: string;
};

/** A bound place kept in a typed Wasm local instead of a place cell and lens. */
export type ScalarPlace = {
    readonly layout: string;
    readonly type: ValueType;
    readonly local: string;
    /** Optional local holding the immutable box the value came from, when one is tracked. */
    readonly box?: string;
};

/** Lowers a block and returns its result. Instructions that hold blocks are given this. */
export type LowerBlock = (f: FunctionState, block: ConcreteBlock) => LoweredValue;

/** What is known at one point of the function being lowered, by the ids of the concrete IR. */
export class FunctionState {
    readonly b: Builder;
    readonly values = new Map<string, LoweredValue>();
    /** The lens on each place. */
    places = new Map<string, LensValue>();
    loans = new Map<string, LensValue>();
    /** The source place slot of each acquired lens value, for post-write type tracking. */
    lensSlots = new Map<string, SlotRef>();
    /** The lens values of each `lens-tuple`, for post-call layout tracking. */
    lensTuples = new Map<string, readonly string[]>();
    /** Bound places that are eligible to live in typed locals, and their fixed scalar layout. */
    scalarCandidates: ReadonlyMap<string, string> = new Map();
    /** Eligible scalar places of the whole code, for skipping scalar cleanup in callbacks. */
    scalarPlaceLayouts: ReadonlyMap<string, string> = new Map();
    /** Places currently lowered as typed locals in this function. */
    scalarPlaces = new Map<string, ScalarPlace>();
    /** Scalar places that are written or moved in the whole code, so they never track a box. */
    scalarWrittenPlaces: ReadonlySet<string> = new Set();
    /** Acquires that lower to nothing, since the swap they are for sets the local of the place. */
    scalarAcquires: ReadonlyMap<string, string> = new Map();
    /** Root acquires of typed scalar locals passed read-only as a direct scalar argument. */
    scalarValueAcquires: ReadonlyMap<string, string> = new Map();
    /** Local places that have a stable direct cell for this function invocation. */
    readonly stableCells = new Map<string, StableCell>();
    /** Direct invoke sites chosen for this code variant. */
    directCalls: ReadonlySet<string> = new Set();
    /** Scalar loop parameters that the self-tail jump updates directly. */
    readonly loopScalarPlaces = new Set<string>();
    /** Definitions omitted because they only feed a rewritten self tail call or direct call. */
    skipInstructions: ReadonlySet<string> = new Set();
    /** Checked accesses proven to lower directly without element or projection descriptors. */
    directIndex: ReadonlyMap<string, DirectIndexPlan> = new Map();
    /** Acquires of a place path whose uses are all direct place operations. */
    directAcquires: ReadonlySet<string> = new Set();
    elidedAcquires: ReadonlySet<string> = new Set();
    unstablePlaces: ReadonlySet<string> = new Set();
    /** False inside a deferred restoration callback, which keeps the generic path. */
    allowDirect = true;
    directValues = new Map<string, DirectAccess>();
    directPlaces = new Map<string, DirectAccess>();
    directLoans = new Map<string, DirectAccess>();
    /** Aggregate values kept as scalar field locals until an inline consumer or materialization. */
    inlineValues: ReadonlySet<string> = new Set();
    /** Direct swaps whose old value is provably discarded. */
    deadSwaps: ReadonlySet<string> = new Set();
    /** Values that a place still holds, given by a `borrow-read`. */
    readonly borrowed = new Set<string>();
    /** The layout of each value, and of what each place holds now. */
    readonly types: Map<string, string>;
    placeTypes: Map<string, string>;
    /** The values that are lenses. */
    readonly lensValues: Set<string>;
    /** The label that a checked error branches to: the nearest `try`, or the end of the function. */
    handler = 'exit';
    /** One scratch local per function for saving a pending error across cleanup code. */
    private errorTemp?: string;
    /** One scratch local per function for saving an arena checkpoint. */
    private arenaMark?: string;
    /** Proven discard regions, keyed by block and instruction index; empty in callbacks. */
    regions: ArenaRegionPlan = { starts: new Map(), ends: new Map() };
    /** Absent for a function that makes no loopable self call. */
    tail?: TailLoop;

    /** The scratch local that saves the pending error while cleanup runs. */
    pendingErrorLocal(): string {
        return (this.errorTemp ??= this.b.local());
    }

    /** The scratch local that saves an arena checkpoint across a reclaimable region. */
    arenaMarkLocal(): string {
        return (this.arenaMark ??= this.b.local());
    }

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
        if (outer) {
            this.scalarCandidates = outer.scalarCandidates;
            this.scalarPlaceLayouts = outer.scalarPlaceLayouts;
            this.allowDirect = false;
        }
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
        const { places, loans, placeTypes, scalarPlaces, directPlaces, directLoans } = this;
        for (const arm of arms) {
            this.places = new Map(places);
            this.loans = new Map(loans);
            this.placeTypes = new Map(placeTypes);
            this.scalarPlaces = new Map(scalarPlaces);
            this.directPlaces = new Map(directPlaces);
            this.directLoans = new Map(directLoans);
            run(arm);
        }
        this.places = places;
        this.loans = loans;
        this.placeTypes = placeTypes;
        this.scalarPlaces = scalarPlaces;
        this.directPlaces = directPlaces;
        this.directLoans = directLoans;
    }
}

/**
 * A function to run later, whose code `emit` lowers. Its environment holds every value, place and
 * loan known here, and it starts with no handler and no tail loop of its own.
 *
 * An environment word is four bytes wide, so a raw scalar snapshot is materialized into a box
 * first: an i64 or f64 must never be truncated into a word. Values, places and loans keep their
 * reference kind (boxed, lens or the unit address) when restored.
 */
function callback(
    f: FunctionState,
    emit: (inner: FunctionState) => void,
    needed?: ReadonlySet<string>,
): { index: I; env: I } {
    const { low } = f,
        fn = func(`restore${low.restores++}`, 1),
        inner = new FunctionState(low, fn, f);
    low.module.functions.push(fn);
    let n = 0;
    const packed: I[] = [];
    const slot = (word: I): I => {
        packed.push(word);
        return load(get('p0'), n++ * 4);
    };
    for (const [id, value] of f.values) {
        switch (value.kind) {
            case 'boxed':
                inner.values.set(id, boxedValue(value.layout, slot(value.pointer)));
                break;
            case 'scalar': {
                if (needed && !needed.has(id)) break;
                const boxed = materialize(f, value);
                inner.values.set(id, boxedValue(boxed.layout, slot(boxed.pointer)));
                break;
            }
            case 'inline': {
                if (needed && !needed.has(id)) break;
                const boxed = materialize(f, value);
                inner.values.set(id, boxedValue(boxed.layout, slot(boxed.pointer)));
                break;
            }
            case 'lens':
                inner.values.set(id, lensValue(slot(value.pointer), false, value.storage));
                break;
            case 'unit':
                inner.values.set(id, unitValue(slot(value.pointer)));
                break;
            default:
                unexpectedValue(value, 'restoration environment value');
        }
    }
    for (const [id, value] of f.places)
        inner.places.set(id, lensValue(slot(value.pointer), false, value.storage));
    for (const [id, value] of f.loans) inner.loans.set(id, lensValue(slot(value.pointer)));
    // Direct tokens have no lens descriptor to finish; keep their ids so cleanup callbacks skip
    // them just as the parent does.
    for (const [id, token] of f.directValues) inner.directValues.set(id, token);
    for (const [id, token] of f.directLoans) inner.directLoans.set(id, token);
    const env = f.b.words(packed);
    emit(inner);
    inner.b.emit(i32(0));
    return { index: tableIndex(low, fn.name), env };
}

/** A lens on what `lens` is of, which also runs what `emit` lowers when it is finished. */
export function defer(
    f: FunctionState,
    lens: LensValue,
    emit: (inner: FunctionState) => void,
    needed?: ReadonlySet<string>,
): LensValue {
    const { index, env } = callback(f, emit, needed);
    return lensValue(f.b.lens(4, lens.pointer, 0, index, env));
}

/**
 * The value ids a concrete block can read from an outer scope. A deferred callback only needs a
 * boxed snapshot for a raw scalar that its emitted code actually names; unreferenced scalar
 * temporaries stay out of the environment.
 */
export function blockValueUses(block: ConcreteBlock, out = new Set<string>()): Set<string> {
    const cleanup = (steps: readonly unknown[]): void => {
        for (const step of steps as readonly { kind: string; value?: string }[])
            if (step.kind === 'discard' && step.value !== undefined) out.add(step.value);
    };
    const visit = (i: ConcreteInstruction): void => {
        if (i.op === 'bind') {
            out.add(i.value);
            return;
        }
        if (i.op === 'borrow' || i.op === 'trap') return;
        if (i.op === 'scope' || i.op === 'loop') {
            if (i.op === 'loop' && i.each) out.add(loopSource(i.each));
            blockValueUses(i.body, out);
            return;
        }
        if (i.op === 'aslens') {
            out.add(i.initial);
            blockValueUses(i.cleanup, out);
            return;
        }
        if (i.op === 'try') {
            blockValueUses(i.body, out);
            blockValueUses(i.handler, out);
            return;
        }
        if (i.op === 'case' || i.op === 'case-focus') {
            out.add(i.value);
            for (const arm of i.cases) {
                cleanup(arm.setup ?? []);
                blockValueUses(arm.body, out);
                cleanup(arm.restored ?? []);
            }
            return;
        }
        const value = i as unknown as {
            args?: string[];
            callee?: string;
            value?: string;
            lens?: string;
            items?: string[];
            parts?: { value: string }[];
            captures?: { value: string }[];
            unwind?: unknown[];
        };
        if (typeof value.callee === 'string') out.add(value.callee);
        if (typeof value.value === 'string') out.add(value.value);
        if (typeof value.lens === 'string') out.add(value.lens);
        for (const arg of value.args ?? []) out.add(arg);
        for (const item of value.items ?? []) out.add(item);
        for (const part of value.parts ?? []) out.add(part.value);
        for (const capture of value.captures ?? []) out.add(capture.value);
        if (value.unwind) cleanup(value.unwind);
    };
    for (const i of block.instructions) visit(i);
    cleanup(block.cleanup);
    return out;
}

/** The value ids named by cleanup steps (currently only `discard`). */
export function cleanupValueUses(steps: readonly unknown[]): Set<string> {
    const out = new Set<string>();
    for (const step of steps as readonly { kind: string; value?: string }[])
        if (step.kind === 'discard' && step.value !== undefined) out.add(step.value);
    return out;
}

export function value(f: FunctionState, id: string): LoweredValue {
    return f.values.get(id) ?? unsupported(`Missing value ${id}`);
}

/**
 * Records the raw scalar for a bound place in its typed local. A prebound loop parameter keeps its
 * loop local, which the self-tail jump updates; every other binding writes the local here. The
 * first binding creates the local in the function that lowers it.
 */
export function saveScalarPlace(
    f: FunctionState,
    place: string,
    layout: string,
    raw: I,
    box?: I,
): void {
    const existing = f.scalarPlaces.get(place);
    const trackBox =
        box !== undefined && !f.scalarWrittenPlaces.has(place) && !f.loopScalarPlaces.has(place);
    if (existing) {
        if (!f.loopScalarPlaces.has(place)) f.b.emit(set(existing.local, raw));
        if (trackBox && box !== undefined) {
            if (existing.box) f.b.emit(set(existing.box, box));
            else {
                const boxLocal = f.b.local('i32');
                f.b.emit(set(boxLocal, box));
                f.scalarPlaces.set(place, { ...existing, box: boxLocal });
            }
        }
        f.placeTypes.set(place, layout);
        return;
    }
    const type = scalarType(f.low, layout),
        local = f.b.local(type);
    f.b.emit(set(local, raw));
    let info: ScalarPlace = { layout, type, local };
    if (trackBox && box !== undefined) {
        const boxLocal = f.b.local('i32');
        f.b.emit(set(boxLocal, box));
        info = { ...info, box: boxLocal };
    }
    f.scalarPlaces.set(place, info);
    f.placeTypes.set(place, layout);
}

/** The current logical layout of a slot path, if all its steps are known. */
export function layoutAtSlot(f: FunctionState, slot: SlotRef): string | undefined {
    let current = f.placeTypes.get(slot.place);
    for (const n of positions(slot.path)) {
        if (!current) return undefined;
        const id = current;
        const l = layout(f.low, id);
        if (l.kind === 'record') {
            current = children(f.low, id)[n];
        } else if (l.kind === 'union') {
            const variant = l.fields[n];
            current = variant && 'layout' in variant && variant.layout ? variant.layout : undefined;
        } else return undefined;
    }
    return current;
}

/** The layout a lens's write side produces, falling back to its read side. */
export function lensWriteLayout(low: WasmLowering, lensLayout: string): string | undefined {
    const l = layout(low, lensLayout);
    const replacement = l.fields.find((field) => field.name === 'replacement');
    if (replacement && 'layout' in replacement && replacement.layout) return replacement.layout;
    const read = l.fields.find((field) => field.name === 'read');
    if (read && 'layout' in read && read.layout) return read.layout;
    const tagged = l.fields.find((field) => field.kind === 'tag');
    return tagged && tagged.kind === 'tag' ? tagged.layout : undefined;
}

/** A record layout with one field's logical layout replaced, preserving field names. */
function replaceRecordFieldLayout(
    f: FunctionState,
    baseId: string,
    index: number,
    childLayout: string,
): string {
    const { low } = f;
    const base = layout(low, baseId);
    if (base.kind !== 'record') unsupported(`Cannot replace a field of ${baseId}`);
    const id = `wasm:record:${baseId}:${index}:${childLayout}`;
    if (low.layouts.has(id)) return id;
    const fields = base.fields.map((field, n) =>
        n === index ? ({ ...field, kind: 'value', layout: childLayout } as typeof field) : field,
    );
    const items = fields.map((field) => ('layout' in field && field.layout ? field.layout : ''));
    const derived: ConcreteLayout = {
        id,
        key: `wasm-record:${base.key}:${index}:${childLayout}`,
        origin: { kind: 'aggregate', items },
        kind: 'record',
        fields,
    };
    low.layouts.set(id, derived);
    // A changed copy of a word record is read by the same code.
    if (low.wordRecords.has(baseId)) low.wordRecords.add(id);
    return id;
}

type RebuiltRecord = { readonly layout: string; readonly pointer: I };

/** Allocates a replacement record chain carrying `replacement` at `path`. */
function rebuildRecordWithValue(
    f: FunctionState,
    oldPointer: I,
    oldLayoutId: string,
    path: readonly number[],
    replacement: LoweredValue,
    replacementLayout: string,
): RebuiltRecord {
    const { low, b } = f;
    const oldLayout = layout(low, oldLayoutId);
    if (oldLayout.kind !== 'record')
        unsupported(`Cannot rebuild a changed field through ${oldLayout.kind}`);
    const [index, ...rest] = path;
    if (index === undefined) unsupported('Missing changed field index');
    const oldFields = physicalFields(low, oldLayoutId);
    const updatedChild = rest.length
        ? rebuildRecordWithValue(
              f,
              b.save(loadField(oldFields[index]!, oldPointer)),
              children(low, oldLayoutId)[index]!,
              rest,
              replacement,
              replacementLayout,
          )
        : undefined;
    const newLayoutId = replaceRecordFieldLayout(
        f,
        oldLayoutId,
        index,
        updatedChild ? updatedChild.layout : replacementLayout,
    );
    const newPhysical = physicalLayout(low, newLayoutId);
    const newPointer = b.alloc(newPhysical.size);
    newPhysical.fields.forEach((newField, n) => {
        if (n === index) {
            if (updatedChild) {
                b.emit(storeField(newField, newPointer, updatedChild.pointer));
            } else if (newField.access === 'inline') {
                b.emit(
                    storeField(
                        newField,
                        newPointer,
                        readScalar(f, replacement, 'changed record field'),
                    ),
                );
            } else {
                b.emit(
                    storeField(
                        newField,
                        newPointer,
                        pointerWord(f, replacement, 'changed record field'),
                    ),
                );
            }
            return;
        }
        b.emit(storeField(newField, newPointer, loadField(oldFields[n]!, oldPointer)));
    });
    return { layout: newLayoutId, pointer: newPointer };
}

/** Rebuilds a record chain after a type-changing field write and records its new layout. */
export function rebuildPlacePath(
    f: FunctionState,
    slot: SlotRef,
    replacement: LoweredValue,
    replacementLayout: string,
): string | undefined {
    const { b, low } = f;
    if (!slot.path.length) {
        const old = f.placeTypes.get(slot.place);
        if (old && sameLayout(low, old, replacementLayout)) return old;
        f.placeTypes.set(slot.place, replacementLayout);
        return replacementLayout;
    }
    const rootLayout = f.placeTypes.get(slot.place);
    if (!rootLayout || layout(low, rootLayout).kind !== 'record') return undefined;
    const path = positions(slot.path);
    let cursor = rootLayout;
    for (const index of path.slice(0, -1)) {
        const child = children(low, cursor)[index];
        if (!child || layout(low, child).kind !== 'record') return undefined;
        cursor = child;
    }
    const target = layoutAtSlot(f, slot);
    if (target && sameLayout(low, target, replacementLayout)) return rootLayout;
    const rootLens = f.places.get(slot.place);
    if (!rootLens) return undefined;
    const oldPointer = b.save(call('lens_get', rootLens.pointer));
    const rebuilt = rebuildRecordWithValue(
        f,
        oldPointer,
        rootLayout,
        path,
        replacement,
        replacementLayout,
    );
    b.emit(drop(call('lens_set', rootLens.pointer, rebuilt.pointer)));
    f.placeTypes.set(slot.place, rebuilt.layout);
    return rebuilt.layout;
}

export function ref(f: FunctionState, slot: SlotRef): LensValue {
    let lens = f.places.get(slot.place) ?? unsupported(`Missing place ${slot.place}`);
    let current = f.placeTypes.get(slot.place);
    // Paths are logical projections: a one-case union splits into its payload,
    // while a product splits into its fields. Read the current representation,
    // since a previous swap or call may have changed this slot's type.
    for (const n of positions(slot.path)) {
        const id = current ?? unsupported(`Missing place layout for ${slot.place}`);
        const l = layout(f.low, id);
        if (l.kind === 'record') {
            const field = physicalField(f.low, id, n);
            const next = children(f.low, id)[n];
            if (!next) unsupported(`Record field ${n} is missing`);
            lens = lensValue(f.b.lens(6, lens.pointer, n, 0, projectionContext(field)));
            current = next;
        } else if (l.kind === 'union') {
            // A one-case union splits into its payload, so a step past its only case names
            // an item of a constructor that has several.
            const only = l.fields.length === 1 ? l.fields[0] : undefined;
            const payload = only && 'layout' in only ? only.layout : undefined;
            const variant = l.fields[n];
            const next = variant
                ? 'layout' in variant && variant.layout
                    ? variant.layout
                    : undefined
                : payload && layout(f.low, payload).kind === 'record'
                  ? children(f.low, payload)[n]
                  : undefined;
            if (!next) unsupported(`Union case ${n} has no payload layout`);
            lens = lensValue(f.b.lens(6, lens.pointer, n, 0, unionStepContext));
            current = next;
        } else
            unsupported(
                `Lens path through ${l.kind} (${id}) at step ${n} of ${slot.place} path [${positions(slot.path).join(',')}]`,
            );
    }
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

/** Drops and clears a direct place whose storage is known without a lens descriptor. */
function cleanDirectPlace(f: FunctionState, place: string, hasPath: boolean): boolean {
    if (hasPath) return false;
    const { low, b } = f;
    const token = f.directPlaces.get(place);
    if (!token || token.path.length) return false;
    if (scalarKind(low, token.layout) !== undefined) return true;
    if (layout(low, token.layout).kind === 'unit') return true;
    const dispose = tableIndex(low, disposer(low, token.layout));
    const base = token.base;
    if (base.kind === 'word-slot') {
        const pointer = b.save(load(base.address));
        b.emit(drop(call('drop_value', pointer, dispose)));
        b.emit(store(base.address, unit));
        return true;
    }
    if (base.kind === 'boxed') {
        const pointer = b.save(base.pointer);
        b.emit(drop(call('drop_value', pointer, dispose)));
        if (base.ownedLocal) b.emit(set(base.ownedLocal, unit));
        return true;
    }
    return false;
}

export function clean(f: FunctionState, cleanup: readonly (Cleanup | UnwindStep)[]): void {
    const { low, b } = f;
    for (const c of cleanup) {
        if (c.kind === 'release') {
            if (f.directLoans.has(c.loan)) continue;
            const lens = f.loans.get(c.loan);
            if (lens && !lens.noFinish) b.finish(lens.pointer);
        } else if (c.kind === 'end') {
            const lens = f.places.get(c.slot.place);
            if (lens && !lens.noFinish) b.finish(lens.pointer);
        } else if (c.kind === 'drop-place') {
            if (c.slot.path.length === 0 && f.scalarPlaceLayouts.has(c.slot.place)) continue;
            if (cleanDirectPlace(f, c.slot.place, c.slot.path.length > 0)) continue;
            const lens = ref(f, c.slot),
                type = refType(f, c.slot);
            b.emit(
                drop(
                    call(
                        'drop_value',
                        call('lens_get', lens.pointer),
                        type ? tableIndex(low, disposer(low, type)) : i32(0),
                    ),
                ),
            );
            b.emit(drop(call('lens_set', lens.pointer, unit)));
        } else if (c.kind === 'discard') {
            if (
                f.directValues.has(c.value) ||
                f.scalarAcquires.has(c.value) ||
                f.scalarValueAcquires.has(c.value) ||
                f.stableCells.has(c.value)
            )
                continue;
            if (f.lensValues.has(c.value)) {
                const lens = lensPointer(value(f, c.value), 'discard lens');
                const held = value(f, c.value);
                if (held.kind !== 'lens' || !held.noFinish) b.finish(lens);
            } else if (f.types.has(c.value)) {
                const held = value(f, c.value);
                // A scalar, unit or plain inline value's logical disposer is a no-op.
                if (held.kind === 'scalar' || held.kind === 'inline' || held.kind === 'unit')
                    continue;
                const dispose = disposer(low, f.types.get(c.value)!);
                const pointer = dropPointer(f, held, 'discard value');
                b.emit(drop(call(dispose, pointer)));
            }
        }
    }
}
