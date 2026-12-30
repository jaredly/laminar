import { same, type Expr } from '@/src/backend/imperative/code.ts';
import { writtenBack, type WrittenParameters } from '@/src/backend/lens-forward.ts';
import { Locals } from '@/src/backend/imperative/locals.ts';
import { isLocal, visit } from '@/src/backend/imperative/statements.ts';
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
import type { Cell, Data, Leaf, Storage, View } from '../storage.ts';
import { cSyntax, type Statement } from '../syntax.ts';
import { unsupported } from './layouts.ts';
import type { CLowering } from './module.ts';
import { flush, newStorage } from './storage.ts';

export type Lens = SharedLens<Leaf, string>;
export type Variable = { name: string; type: string; layout?: string };
/** Where an error goes: the nearest `try` being lowered, or out of the function. */
export type Handler = {
    label: string;
    error: string;
    layout: string;
    forwarding: readonly ErrorRoute[];
    /** Each way into the handler, with the storage it arrives with. */
    edges: {
        nested: Statement[];
        state: Map<Cell, Data>;
        lenses: Map<string, Lens>[];
    }[];
};
/** The value an instruction defined, and whether it goes if nothing reads it. */
export type Lowered = {
    expr: Expr;
    /** It only reads or aggregates, so an unused result is dropped. */
    removable?: boolean;
};

/** The instruction with a given `op`. */
export type Of<Op extends ConcreteInstruction['op']> = Extract<ConcreteInstruction, { op: Op }>;

/** Lowers a block and returns its result. Instructions that hold blocks are given this. */
export type LowerBlock = (f: FunctionState, block: ConcreteBlock, body: Statement[]) => Expr;

/** What is known at one point of the function being lowered, by the ids of the concrete IR. */
export class FunctionState {
    readonly locals = new Locals(cSyntax);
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
    /** Values whose type is shared: other holders may reference their allocations. */
    readonly sharedValues = new Set<string>();
    /** Values that a place still holds, given by a `borrow-read`. */
    readonly borrowed = new Set<string>();
    /** Lens-valued instructions whose result is the function's returned lens. */
    readonly returned = new Set<string>();

    /** A value nothing reads is never spelled, so it mentions no types. */
    readonly values = new Map<string, Expr | (() => Expr)>();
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
    readonly parameters: {
        expression: string;
        layout: string;
        view: View;
        readOnly: boolean;
        /** The returned lens does not keep it borrowed: see `flushParameters`. */
        released: boolean;
    }[] = [];
    /** Incoming lenses as passed, so a call that needs the same lens can forward one. */
    readonly physicalLenses: {
        expression: string;
        layout: string;
        data: Data;
    }[] = [];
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

    /** The frame locals that a restoration may have to keep. */
    readonly variables: Variable[];
    /** The layout of each local `declare` made, by name. */
    readonly declaredLayouts = new Map<string, string>();
    /** How many restoration contexts this function has made. */
    contexts = 0;
    /** How many locals `fresh` has named. */
    temporaries = 0;

    constructor(
        readonly low: CLowering,
        /** The function being lowered. */
        readonly code: ConcreteCode,
        /** Whether the program is built with optimization. */
        readonly optimize: boolean,
    ) {
        const { layouts, names } = low;
        this.storage = newStorage(low);
        this.abi = layouts.abi(code.abi);
        this.unit = layouts.program.semantic.program.units.find((u) => u.id === code.unit)!;
        this.source = this.unit.functions.find((fn) => fn.id === code.function);
        this.sourceNames = names.bodies.get(code.id)!;
        this.reading = readingOf(this.unit, this.source);
        const { parameterNames } = this.sourceNames;
        ['environment', ...parameterNames].forEach((n) => this.locals.reference(n));
        this.variables = code.parameters.map((p, i) => ({
            name: parameterNames[i]!,
            type: names.type(p.layout),
        }));
        indexOutputs(code.body, this.outputLayouts, this.outputTypes, (out) => {
            if (out.type.tag === 'plain' && out.type.mode === 'shared')
                this.sharedValues.add(out.id);
        });
        markReturned(this.returned, code.body, code.body.result);
    }
}

/** The name of a new local. */
export const fresh = (f: FunctionState): string => f.locals.reference(`v${f.temporaries++}`);

/** Declares a local that holds `expression`, of layout `id`, and returns its name. */
export function declare(
    f: FunctionState,
    id: string,
    expression: Expr,
    body: Statement[],
    name = fresh(f),
    options: { pure?: boolean; inline?: boolean; effect?: boolean } = {},
): string {
    const { refs, type } = f.low.names;
    // A declaration the passes prune mentions nothing: `mentionDeclared` records the
    // types of those that survive.
    f.declaredLayouts.set(name, id);
    const [declaredType, zeroed] = refs.ignoring(() => [type(id), f.low.code.zero(id)] as const);
    f.variables.push({ name, type: declaredType, layout: id });
    const zeroInitial = same(expression, zeroed);
    body.push(
        f.locals.declaration(name, declaredType, expression, {
            ...options,
            // A zero value nothing reads or writes has no purpose.
            pure: options.pure || zeroInitial,
            zeroInitial,
        }),
    );
    return name;
}

/** Mention the types of the declarations that survive in `body`. */
export function mentionDeclared(f: FunctionState, body: Statement[]): Statement[] {
    visit(body, (s) => {
        const id = isLocal(s) && s.kind === 'local' ? f.declaredLayouts.get(s.name) : undefined;
        if (id !== undefined) f.low.names.type(id);
    });
    return body;
}

/** A local that raw statements write through or address: never substituted or pruned. */
export function cell(
    f: FunctionState,
    name: string,
    ctype: string,
    init: Expr | undefined,
    body: Statement[],
): string {
    f.variables.push({ name, type: ctype });
    body.push(f.locals.declaration(name, ctype, init));
    f.locals.mutable(name);
    return name;
}

/** The value `id` if it has an expression, which a lens does not. */
export function spelled(f: FunctionState, id: string): Expr | undefined {
    const v = f.values.get(id);
    return typeof v === 'function' ? v() : v;
}

export const value = (f: FunctionState, id: string): Expr =>
    spelled(f, id) ?? unsupported('Indirect/function value requires phase 6');

export const ref = (f: FunctionState, slot: SlotRef): View =>
    f.storage.project(
        f.places.get(slot.place) ?? unsupported('Unavailable C place'),
        positions(slot.path),
    );

/** What a place holds once its value has moved out or been dropped. */
export const nothing = (low: CLowering): Data => {
    const { unit } = low.layouts;
    return { expression: low.code.zero(unit.id), layout: unit.id };
};

/**
 * Write the incoming lenses back. A lens that is only read is left as it was: what it is of may
 * be shared.
 */
export const flushParameters = (
    f: FunctionState,
    body: Statement[],
    which: WrittenParameters = 'all',
): void =>
    writtenBack(f.parameters, which).forEach(
        (p) => p.readOnly || flush(f.low, p.expression, p.layout, f.storage.get(p.view), body),
    );
