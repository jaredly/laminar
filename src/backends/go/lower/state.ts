import { writtenBack, type WrittenParameters } from '@/src/backend/lens-forward.ts';
import { same, type Expr } from '@/src/backend/imperative/code.ts';
import type { Completion, Lens as SharedLens } from '@/src/backend/lens-forward.ts';
import { lensMapPair } from '@/src/backend/lens-joins.ts';
import type { localNames } from '@/src/backend/local-names.ts';
import { indexOutputs, markReturned, readingOf } from '@/src/backend/lowering-frame.ts';
import type {
    ConcreteABI,
    ConcreteBlock,
    ConcreteCode,
    ConcreteInstruction,
} from '@/src/concrete-ir/concrete-ir.ts';
import type { SemanticFlow } from '@/src/frontend/elaborated.ts';
import type { ErrorRoute } from '@/src/optimized-ir/errors.ts';
import type { ReadOnlyLenses } from '@/src/typed-ir/read-only.ts';
import { positions, type IRFunction, type IRUnit, type SlotRef } from '@/src/typed-ir/typed-ir.ts';
import { GoLocals } from '../locals.ts';
import type { Cell, Data, Expression, Leaf, Storage, View } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import type { PendingJoin, WriteDestination, Writeback } from '../writeback.ts';
import { goText } from './code.ts';
import { unsupported } from './layouts.ts';
import type { GoLowering } from './module.ts';
import { flush, newStorage } from './storage.ts';

export type Lens = SharedLens<Leaf>;
/** Where an error goes: the nearest `try` being lowered, or out of the function. */
export type Handler = {
    label: string;
    error: string;
    failed: string;
    layout: string;
    forwarding: readonly ErrorRoute[];
    /** Each way into the handler, with the storage it arrives with. */
    edges: {
        nested: Statement[];
        state: Map<Cell, Data>;
        lenses: Map<string, Lens>[];
    }[];
};
/** The value an instruction defined, and how it is held until something reads it. */
export type Lowered = {
    expr: Expression;
    /** The constructor payload it was built from. */
    constructed?: { name: string; payload: Data };
    /** It only reads or aggregates, so an unused result is dropped. */
    removable?: boolean;
    /** Every use spells it again, so it has no local. */
    unnamed?: boolean;
};

/** The instruction with a given `op`. */
export type Of<Op extends ConcreteInstruction['op']> = Extract<ConcreteInstruction, { op: Op }>;
export type CallInstruction = Of<'native' | 'invoke'>;

/** Lowers a block and returns its result. Instructions that hold blocks are given this. */
export type LowerBlock = (f: FunctionState, block: ConcreteBlock, body: Statement[]) => Expression;

/** An incoming lens, what it points at, and whether it is only read. */
type Parameter = {
    expression: Expr;
    layout: string;
    view: View;
    readOnly: boolean;
    /** The returned lens does not keep it borrowed: see `writtenBack`. */
    released: boolean;
};

/** What is known at one point of the function being lowered, by the ids of the concrete IR. */
export class FunctionState {
    readonly locals: GoLocals;
    readonly storage: Storage;
    readonly abi: ConcreteABI;
    readonly unit: IRUnit;
    /** The function in the typed IR. Absent for the entry of a unit. */
    readonly source: IRFunction | undefined;
    /** The names that the source gives to parameters and locals. */
    readonly sourceNames: ReturnType<typeof localNames>;
    /** The places and lenses that are only read, which nothing is written back through. */
    readonly reading: ReadOnlyLenses;
    readonly outputLayouts = new Map<string, string>();
    readonly outputTypes = new Map<string, SemanticFlow>();
    /** Lens-valued instructions whose result is the function's returned lens. */
    readonly returned = new Set<string>();

    /** A value nothing reads is never spelled, so it mentions no types and declares no local. */
    readonly values = new Map<string, Expression>();
    /**
     * Known tuple components remain logical data until a consumer needs their representation. A
     * projection need not build discarded siblings.
     */
    readonly dataValues = new Map<string, Data>();
    /** Spellings of literal constants. */
    readonly constants = new Set<string>();
    readonly lenses = new Map<string, Lens>();
    /** The place that each acquired lens borrows. */
    readonly lensSlots = new Map<string, SlotRef>();
    readonly places = new Map<string, View>();
    readonly loans = new Map<string, Lens>();
    /** Owned lenses this function was handed, by place, until it ends or moves them. */
    readonly held = new Map<string, Lens>();
    /** `loans` and `held`, which the paths of a branch copy, restore and forget together. */
    readonly lensMaps = lensMapPair(this.loans, this.held);
    /** The incoming lenses that are written back when the function ends. */
    readonly parameters: Parameter[] = [];
    /** Incoming lenses as passed, so a call that needs the same lens can forward one. */
    readonly physicalLenses: { expression: Expr; layout: string; data: Data }[] = [];
    /** Storage cells that are a focus view over its owner's own storage. */
    readonly inPlaceCells = new Set<Cell>();
    /** The live leaf an in-place field had before a move emptied it, by cell and path. */
    readonly homes = new Map<Cell, Map<string, Data>>();

    /** The `try` instructions being lowered, innermost last. */
    readonly handlers: Handler[] = [];
    /** Cleanup of the blocks being lowered whose result is the function's returned lens. */
    readonly enclosingFinishes: Completion[] = [];
    /** Enclosing cleanup a forwarding join already ran inside each arm's restoration. */
    readonly consumed = new Set<Completion>();

    /** Joins of a value that `lowerWritebacks` may still do in the place it is written to. */
    readonly pendingJoins = new WeakMap<object, PendingJoin>();
    /** Each place where the incoming lenses are written back. */
    readonly writebacks: Writeback[] = [];
    /** The result local of each call that may throw, which is bound only if something reads it. */
    readonly checkedResults: { name: string; bind: (needed: boolean) => void }[] = [];
    /** Whether what is being lowered is a cleanup that may wait, which is not cancelled itself. */
    masked = false;
    /** How many locals `fresh` has named. */
    temporaries = 0;

    constructor(
        readonly low: GoLowering,
        /** The function being lowered. */
        readonly code: ConcreteCode,
    ) {
        const { layouts, names, registry } = low;
        this.locals = new GoLocals(registry.pkg);
        this.storage = newStorage(low);
        this.abi = layouts.abi(code.abi);
        this.unit = layouts.program.semantic.program.units.find((u) => u.id === code.unit)!;
        this.source = this.unit.functions.find((fn) => fn.id === code.function);
        this.sourceNames = names.bodies.get(code.id)!;
        this.reading = readingOf(this.unit, this.source);
        this.sourceNames.parameterNames.forEach((name) => this.locals.reference(name));
        indexOutputs(code.body, this.outputLayouts, this.outputTypes);
        markReturned(this.returned, code.body, code.body.result);
    }
}

/** The task that what is being lowered runs on, for a call that may be cancelled. */
export const currentTask = ({ abi, low, masked }: FunctionState): Expr =>
    masked || !low.layouts.takesTask(abi) ? low.names.noTask() : 'task';

/** The name of a new local. */
export const fresh = (f: FunctionState): string => f.locals.reference(`v${f.temporaries++}`);

/** Declares a local that holds `expression`, of layout `id`, and returns its name. */
export function declare(
    f: FunctionState,
    id: string,
    expression: Expr,
    body: Statement[],
    name = fresh(f),
): string {
    body.push(
        f.locals.declaration(name, f.low.names.type(id), expression, {
            zeroInitial: same(expression, f.low.code.zero(id)),
        }),
    );
    return name;
}

/** The local `name`, which `declare` declares when something first reads it: Go allows none unused. */
export function onDemand(name: string, declare: () => void): () => Expr {
    let declared = false;
    return () => {
        if (!declared) {
            declared = true;
            declare();
        }
        return name;
    };
}

/**
 * A local of layout `id` that holds what `compute` gives, if something reads it. Its place in
 * `body` is reserved before the value is demanded: a delayed load still precedes the calls and
 * restoration that followed it in IR.
 */
export function defer(
    f: FunctionState,
    id: string,
    compute: (into: Statement[]) => Expr,
    body: Statement[],
    name = fresh(f),
    { pure = false, inline = false, load = false } = {},
): Leaf {
    const { locals, low } = f;
    locals.reference(name);
    const at: Statement[] = [];
    body.push(at);
    return {
        layout: id,
        key: name,
        expression: onDemand(name, () => {
            const expr = compute(at);
            at.push(
                locals.declaration(name, low.names.type(id), expr, {
                    pure,
                    inline,
                    load,
                    zeroInitial: same(expr, low.code.zero(id)),
                }),
            );
        }),
    };
}

/** A new box that holds `contents`, of layout `id`. */
export function newBox(f: FunctionState, id: string, contents: Expr, body: Statement[]): string {
    const { type } = f.low.names;
    const { go } = f.low.code;
    const box = fresh(f);
    body.push(
        f.locals.declaration(box, goText`*${type(id)}`, go`new(${type(id)})`),
        go`*${box} = ${contents}`,
    );
    return box;
}

export const ref = (f: FunctionState, slot: SlotRef): View =>
    f.storage.project(
        f.places.get(slot.place) ?? unsupported('Unavailable Go place'),
        positions(slot.path),
    );

/**
 * What a place holds once its value has moved out or been dropped. It is spelled, and its type
 * mentioned, only if something reads it.
 */
export const nothing = ({ code, layouts, names }: GoLowering): Leaf => {
    const { id } = layouts.unit;
    return {
        expression: () => code.zero(id),
        key: `${names.spelling(id)}{}`,
        layout: id,
    };
};

/**
 * Write the incoming lenses back. A lens that is only read is left as it was: what it is of may
 * be shared.
 */
export function flushParameters(
    f: FunctionState,
    body: Statement[],
    which: WrittenParameters = 'all',
): void {
    const { low, storage } = f;
    const written = writtenBack(f.parameters, which)
        .filter((p) => !p.readOnly)
        .map((p) => ({ ...p, data: storage.get(p.view) }));
    const at: Statement[] = [];
    body.push(at);
    f.writebacks.push({
        body: at,
        fallback: () => written.forEach((p) => flush(low, p.expression, p.layout, p.data, at)),
        destinations: () => written.flatMap((p) => destinations(f, p.expression, p.layout, p.data)),
    });
}

/** Each part of `data` with the pointer that it goes back through, for the lens `expression`. */
function destinations(
    f: FunctionState,
    expression: Expr,
    id: string,
    data: Data,
): WriteDestination[] {
    const { dot } = f.low.code;
    const l = f.low.layouts.layout(id);
    const target =
        l.fields.find((field) => field.name === 'replacement') ??
        l.fields.find((field) => field.name === 'read');
    if (target?.kind === 'pointer' && target.layout)
        return valueDestinations(f, dot(expression, target.name), target.layout, data);
    return l.fields
        .filter((field) => field.name.startsWith('item'))
        .flatMap((field, n) =>
            destinations(
                f,
                dot(expression, field.name),
                (field as { layout: string }).layout,
                f.storage.parts(data)[n]!,
            ),
        );
}

function valueDestinations(
    f: FunctionState,
    pointer: Expr,
    id: string,
    data: Data,
): WriteDestination[] {
    const { layout, onlyCase } = f.low.layouts;
    const { go, member } = f.low.code;
    // A split wrapper goes back whole, into its box.
    if (!Array.isArray(data) || onlyCase(id)) return [{ pointer, layout: id, data }];
    return layout(id).fields.flatMap((field, n) =>
        valueDestinations(
            f,
            go`&(*${pointer}).${member(field.name)}`,
            (field as { layout: string }).layout,
            data[n]!,
        ),
    );
}
