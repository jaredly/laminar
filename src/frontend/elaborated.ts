import {
    eachParameter,
    effectSealer,
    fieldsOnly,
    needsProperty,
    schemeEffects,
    semanticNeeds,
    semanticRecord,
    serializedLensMode,
    throwsProperty,
    unionRow,
    releasedProperty,
    type Bound,
    type BindingId,
    type DefinitionId,
    type NodeId,
    type PlaceId,
    type PlaceState,
    type RowConstraint,
    type SemanticEffects,
    type SemanticFlow,
    type SemanticType,
    type Step,
    type TypeVariableId,
} from '../core/semantic.ts';
import { TypeTable } from '../core/type-table.ts';
import { normalizeBorrowed } from './normalize-borrowed.ts';
import { normalizeVectors } from './normalize-vectors.ts';
import type { Decl, Linear, WrittenName } from './ast.ts';
import type { WalkMode } from './where-clauses.ts';
import type { LiteralValue } from './literal-data.ts';
import type { Diagnostic } from '../diagnostics.ts';
import { structuralEqual } from '../structural-equal.ts';
import { FIXED, type FlowTy, type Scheme, type Solver, type Ty } from './types.ts';
import { verifyIR } from '../verification.ts';

/** Compile-time member selection, or a forwarded clause of the enclosing definition. */
export type MethodEvidence<T, V = string> = {
    definition: string;
    arguments: { parameter: string; type: T }[];
    type: T;
    /** Which method of the enclosing definition's `where` clause this passes on. */
    constraint?: number;
    /** What the member's own clause is given. */
    evidence?: MethodEvidence<T, V>[];
    /**
     * Variables that everything above may mention and each use of the method fills in: what a
     * requirement with `each` is given (see `MethodRequirement`).
     */
    each?: V[];
    /** A member of the recursion group, whose arguments are known once it is finished. */
    recursive?: true;
};

// The semantic vocabulary lives in core; re-exported here so existing import sites keep
// working.
export type {
    BindingId,
    DefinitionId,
    NodeId,
    PlaceId,
    PlaceState,
    SemanticEffects,
    SemanticFlow,
    SemanticType,
    Step,
    TypeVariableId,
} from '../core/semantic.ts';
export {
    effectSealer,
    fieldsOnly,
    needsProperty,
    OPENED,
    releasedProperty,
    schemeEffects,
    semanticNeeds,
    semanticRecord,
    semanticUnion,
    throwsProperty,
    UNWRAP,
} from '../core/semantic.ts';

/**
 * What a name gives access to. `shared` and `mut` are values the name holds: only a `mut` one
 * can be written. The rest are lenses: `lens` is read-only, `mut-lens` is writable, and
 * `own-lens` is the whole of an owned lens, whose holder ends it (even once it has moved on).
 */
export type BindingAccess = 'shared' | 'mut' | 'lens' | 'mut-lens' | 'own-lens';

export type BindingRecord = {
    /** Declaring source spelling, separate from canonical module identity. */
    displayName?: string;
    id: BindingId;
    name: string;
    declaration?: NodeId;
    /**
     * For a name of an arm with several patterns, where each pattern after the first binds it, in
     * the order of the patterns. `declaration` is where the first does.
     */
    alternatives?: NodeId[];
    definition?: DefinitionId;
    place: PlaceId;
    path: Step[];
    /**
     * For each field name in `path`, in order, the record that it is a field of where the binding
     * is declared: its names and row, with unit for the type of each field. A place can hold a
     * record with other fields elsewhere, so this is what says where the field is.
     */
    records?: SemanticType[];
    kind: 'global' | 'local' | 'alias' | 'capture' | 'projection';
    borrow?: string;
    access: BindingAccess;
    initialType: SemanticType;
};
/**
 * A place that the body of a loop uses from outside it, whole or in part, at one type. `permit` is
 * the loan it is reached through where the loop is.
 */
export type LoopPlace<T> = {
    place: PlaceId;
    path: Step[];
    /** As `BindingRecord.records`. */
    records?: T[];
    type: T;
    permit?: string;
};
/** A loan. The `records` of its paths are as `BindingRecord.records`. */
export type ElaboratedLoan<T> = {
    id: string;
    node: NodeId;
    place: PlaceId;
    path: Step[];
    records?: T[];
    parent?: string;
    /** Present for independent computed focuses; absent for direct aliases. */
    owners?: { place: PlaceId; path: Step[]; records?: T[]; permit?: string }[];
};
/** What goes over the source of the `for` at `node`, and what its body uses from outside. */
type ElaboratedLoop<T, V> = {
    node: NodeId;
    mode: WalkMode;
    element: T;
    /** The built-in type that the source is, whose loops call no walker. */
    builtIn?: string;
    /** Otherwise, the walker, whose `env` and `view` are the types of those below. */
    evidence?: MethodEvidence<T, V>;
    /**
     * `mut` storage and writable lenses, and then read-only lenses, in the order the body first
     * uses them. No two overlap. A walker takes one lens on all of each: on `()` for none, on
     * the place itself for one, and on a tuple for several.
     */
    env: LoopPlace<T>[];
    view: LoopPlace<T>[];
    /** Shared values, which the function that a walker is given captures. */
    captured: LoopPlace<T>[];
    /** Places that are empty as a pass starts, and so as it ends: it uses them for itself alone. */
    local: LoopPlace<T>[];
};
type ElaboratedNode = {
    id: NodeId;
    kind: string;
    loc?: number;
    sourceName?: WrittenName;
};
export type Elaboration = {
    kind?: 'elaboration';
    sourceId?: string;
    schemaVersion: 1;
    id: string;
    source: Linear;
    declaration?: Decl;
    root: NodeId;
    nodes: (ElaboratedNode & { type?: SemanticFlow })[];
    bindings: BindingRecord[];
    uses: { node: NodeId; binding: BindingId; mode: 'value' | 'lens' }[];
    /**
     * Dot calls that selected a member, as a qualified call would have: the apply node, and
     * the callee occurrence to call with the receiver first. `lens` marks one that takes a lens
     * on its receiver, which a `where` clause states. Absent when no call resolved.
     */
    methodCalls?: { node: NodeId; callee: NodeId; lens?: true }[];
    /** Every `for`. Absent when there is none. */
    loops?: ElaboratedLoop<SemanticType, string>[];
    /** Pure closure conversion: exactly-once callbacks closed over the current dependencies. */
    supplies?: NodeId[];
    /** The `taken` copies that move what they name. */
    moves?: NodeId[];
    /**
     * The names and fields read for a scalar value, which the place keeps. Every other value
     * read moves. The checker says, since it decides per definition: a generic definition moves
     * whatever it is instantiated at.
     */
    copies?: NodeId[];
    /**
     * Defer mode: a function argument whose throws row exceeds the one its parameter states.
     * `node` is the argument. The cases in `actual` but not `expected` escape uncaught;
     * lowering wraps the value so the shared cases still pass through its typed channel.
     */
    throwsCoercions?: { node: NodeId; expected: SemanticType; actual: SemanticType }[];
    /**
     * Each `try` and each lens cleanup whose body may be cancelled as it waits: see `CANCELLED`.
     * `presence` is the argument of that case. A `try` throws it on, whatever its arms are, and
     * a cleanup discharges it, since a cleanup is never cancelled.
     */
    cancellations?: { node: NodeId; presence: SemanticType }[];
    borrows: ElaboratedLoan<SemanticType>[];
    /**
     * Places of shared values that some lens is of: plain bindings, and the focuses of lenses
     * that stand only on such places. Nothing writes them or moves out of them, so their lenses
     * are read-only, borrow nothing and may overlap; an alias of one is only another name for
     * it, without an entry in `borrows`. Absent when there are none.
     */
    shared?: PlaceId[];
    temporaryLenses: {
        node: NodeId;
        initial: NodeId;
        temporary: BindingId;
        cleanup: NodeId;
        dependencies: BindingId[];
        staged: PlaceState[];
        cleaned: PlaceState[];
    }[];
    instantiations: {
        node: NodeId;
        definition: DefinitionId;
        type: SemanticType;
        arguments: { parameter: TypeVariableId; type: SemanticType }[];
        constraint?: number;
        evidence?: MethodEvidence<SemanticType>[];
    }[];
    /**
     * Fields a record construction omits but fills from its nominal type's declared
     * defaults, in declaration order. Lowering inserts them beside the written fields.
     */
    recordDefaults?: {
        node: NodeId;
        fields: { name: string; type: SemanticType; value: LiteralValue }[];
    }[];
    /** `copy` marks a scalar, which the closure captures a copy of. */
    captures: { node: NodeId; from: BindingId; to: BindingId; type: SemanticType; copy?: true }[];
    /**
     * Bindings that give their owned lens away. `node` is the lens argument, or the closure
     * that captures it; `write` is then what the closure's body leaves in it. A temporary lens
     * moved straight into a call has no binding, so no entry.
     */
    lensMoves: {
        node: NodeId;
        binding: BindingId;
        write?: SemanticType;
        /** With `write`: what ending it, now the closure's to do, performs. */
        effects?: SemanticEffects;
    }[];
    /**
     * Assignments over a value partly moved out of a wrapper. What is left of it has no
     * layout of its own, so it is dropped where it is before the new value goes in.
     */
    discards: NodeId[];
    transitions: {
        node: NodeId;
        kind: 'move' | 'write' | 'borrow-open' | 'borrow-close';
        path: Step[];
        before: PlaceState;
        after: PlaceState;
    }[];
    branches: {
        node: NodeId;
        input: PlaceState[];
        restored?: PlaceState[];
        /** For a `try`: the places outside it as its `catch` finds them. */
        caught?: PlaceState[];
        /** Places a lens-valued branch shows as empty that nothing has moved. */
        held?: { place: PlaceId; path: Step[] }[];
        arms: {
            node: NodeId;
            restored?: PlaceState[];
            output: PlaceState[];
            transitions: [number, number];
            /** The arm always throws, so what follows the branch does not come from it. */
            diverges?: true;
            /** The arm ends in a recovery trap, so it has no state to agree with the others. */
            trapped?: true;
        }[];
        output: PlaceState[];
    }[];
    scopes: { node: NodeId; bindings: BindingId[]; exit: PlaceState[] }[];
    functions: {
        node: NodeId;
        parameters: BindingId[][];
        parameterPlaces: PlaceId[][];
        /** Which parameters the function owns: not lenses, and not plain (shared) values. */
        ownedParameters: boolean[];
        body: NodeId;
        transitions: [number, number];
        entry: PlaceState[];
        exit: PlaceState[];
        /**
         * The type its parameters and body have, where the closure is used as another: `node`
         * then has the type it is used at.
         */
        type?: SemanticType;
    }[];
    /**
     * Expressions that were not checked, each of which is a fatal trap. `node` has no
     * metadata but its type, and nothing inside it has any.
     */
    traps?: ElaboratedTrap[];
    signature: {
        quantified: TypeVariableId[];
        constraints?: {
            receiver: SemanticType;
            member: string;
            type: SemanticType;
            each?: TypeVariableId[];
        }[];
        bounds?: Bound[];
        callsOnce?: readonly number[];
        rows?: RowConstraint[];
        type: SemanticType;
        bodyType: SemanticType;
        bodyVariables: { variable: TypeVariableId; type: SemanticType }[];
        unresolved: TypeVariableId[];
    };
};

export type ElaboratedTrap = {
    node: NodeId;
    diagnostic: Diagnostic;
    /** The file the trap reports. */
    trapPath?: string;
};

export type ElaborationContext = {
    /** Stable compilation-unit/definition namespace, independent of source locations. */
    id: string;
};

/** A checked declared interface whose invalid body is represented only by a fatal trap. */
export type RecoveredDefinition = {
    kind: 'recovery';
    id: DefinitionId;
    source: Linear & { type: 'fn' };
    declaration: Decl;
    scheme: Scheme;
    diagnostic: Diagnostic;
    sourceId?: string;
    sourcePath?: string;
    /** The file the trap reports, when its cause is in another one. */
    trapPath?: string;
};

/**
 * A top-level expression or test that cannot be checked, so the whole of it is the recovery
 * region. It has no type, and only ever traps.
 */
export type TrappedExpression = {
    kind: 'trapped';
    id: DefinitionId;
    /** A placeholder that holds the item's position; the item itself is never lowered. */
    source: Linear & { type: 'tuple' };
    diagnostic: Diagnostic;
    sourceId?: string;
    sourcePath?: string;
    trapPath?: string;
};

export type AnalysisDefinition = Elaboration | RecoveredDefinition | TrappedExpression;
export const isElaboration = (definition: AnalysisDefinition): definition is Elaboration =>
    !('kind' in definition);

/** A copy of plain data that keeps what it shares, without leaving the engine as `structuredClone` does. */
function cloneTree<T>(value: T, seen = new Map<object, object>()): T {
    if (!value || typeof value !== 'object') return value;
    const known = seen.get(value);
    if (known) return known as T;
    if (Array.isArray(value)) {
        const made: unknown[] = [];
        seen.set(value, made);
        for (const item of value) made.push(cloneTree(item, seen));
        return made as T;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return structuredClone(value);
    const made: Record<string, unknown> = {};
    seen.set(value, made);
    for (const key of Object.keys(value))
        made[key] = cloneTree((value as Record<string, unknown>)[key], seen);
    return made as T;
}

/** For `cloneTree`: every object of `trees` as it is, so that a copy goes on sharing them. */
function keeping(...trees: unknown[]): Map<object, object> {
    const kept = new Map<object, object>();
    const visit = (value: unknown): void => {
        if (!value || typeof value !== 'object' || kept.has(value)) return;
        kept.set(value, value);
        Object.values(value).forEach(visit);
    };
    trees.forEach(visit);
    return kept;
}

/** Private, so that nothing is frozen in a normal run: everything else uses `freezeChecked`. */
function freezeTree<T>(value: T): T {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        for (const child of Object.values(value)) freezeTree(child);
        Object.freeze(value);
    }
    return value;
}

/**
 * Freezes compiler data, everything reachable from it, only under `LAMINAR_VERIFY_IR`, so that a
 * write to shared data fails in tests. Nothing may rely on the value being frozen: a normal run
 * leaves it as it is.
 */
export const freezeChecked = <T>(value: T): T => (verifyIR ? freezeTree(value) : value);

/** The first item of `list` for each key, which is what searching it for that key would find. */
export function firstBy<T>(
    list: readonly T[] | undefined,
    keyOf: (item: T) => string,
): Map<string, T> {
    const first = new Map<string, T>();
    for (const item of list ?? []) {
        const key = keyOf(item);
        if (!first.has(key)) first.set(key, item);
    }
    return first;
}

/** What `ElaborationBuilder.finish` makes, and what its ids were while the body was checked. */
export type FinishedElaboration = {
    elaboration: Elaboration;
    /** The record of each binding, by the id that the builder gave it. */
    bindings: ReadonlyMap<BindingId, BindingRecord>;
    /** The solver's variable behind each variable of the body that is no parameter. */
    variables: ReadonlyMap<TypeVariableId, number>;
};

/**
 * Mutable construction is internal; finish emits a detached, serializable DTO, which is frozen
 * under verification.
 *
 * The ids of bindings (`b0`) and places (`p0`) are the builder's own, numbered as the checker meets
 * them, which counts more than the definition holds. They have no definition in them, so that one
 * that `finish` writes without giving it its final number refers to nothing.
 */
export class ElaborationBuilder {
    private ids = new WeakMap<object, NodeId>();
    private nodes: (ElaboratedNode & { type?: FlowTy })[] = [];
    private records = new Map<NodeId, (typeof this.nodes)[number]>();
    private nextPlace = 0;
    private nextBinding = 0;
    private nextBorrow = 0;
    /** `access` is asked for by `finish`, since a name's place can still change until then. */
    readonly bindings: (Omit<BindingRecord, 'initialType' | 'access' | 'records'> & {
        records?: Ty[];
        initialType: Ty;
        access: () => BindingAccess;
    })[] = [];
    readonly uses: Elaboration['uses'] = [];
    readonly methodCalls: { node: NodeId; callee: NodeId; lens?: true }[] = [];
    readonly loops: ElaboratedLoop<Ty, number>[] = [];
    readonly borrows: ElaboratedLoan<Ty>[] = [];
    readonly temporaryLenses: {
        node: NodeId;
        initial: NodeId;
        temporary: BindingId;
        cleanup: NodeId;
        dependencies: BindingId[];
        staged: RawState[];
        cleaned: RawState[];
    }[] = [];
    readonly instantiations: {
        node: NodeId;
        definition: DefinitionId;
        type: Ty;
        arguments: { parameter: TypeVariableId; type: Ty }[];
        constraint?: number;
        evidence?: MethodEvidence<Ty, number>[];
        /** A use within the recursion group, whose arguments `finish` is given. */
        recursive?: true;
    }[] = [];
    readonly recordDefaults: {
        node: NodeId;
        fields: { name: string; type: Ty; value: LiteralValue }[];
    }[] = [];
    readonly captures: {
        node: NodeId;
        from: BindingId;
        to: BindingId;
        type: Ty;
        copy?: true;
    }[] = [];
    readonly throwsCoercions: { node: NodeId; expected: Ty; actual: Ty }[] = [];
    readonly cancellations: { node: NodeId; presence: Ty }[] = [];
    readonly lensMoves: { node: NodeId; binding: BindingId; write?: Ty; effects?: number }[] = [];
    readonly discards: NodeId[] = [];
    readonly supplies = new Set<NodeId>();
    readonly moves = new Set<NodeId>();
    readonly copies = new Set<NodeId>();
    readonly shared = new Set<PlaceId>();
    readonly traps: ElaboratedTrap[] = [];
    readonly transitions: {
        node: NodeId;
        kind: Elaboration['transitions'][number]['kind'];
        path: Step[];
        before: RawState;
        after: RawState;
    }[] = [];
    /** Take back transitions that turned out not to happen, keeping the regions right. */
    dropTransitions(dropped: ReadonlySet<object>): void {
        if (!dropped.size) return;
        /** How many of the first `n` transitions are kept, for each `n`. */
        const kept = [0];
        for (const t of this.transitions) kept.push(kept.at(-1)! + (dropped.has(t) ? 0 : 1));
        const region = ([start, end]: [number, number]): [number, number] => [
            kept[start]!,
            kept[end]!,
        ];
        for (const f of this.functions) f.transitions = region(f.transitions);
        for (const b of this.branches)
            for (const arm of b.arms) arm.transitions = region(arm.transitions);
        this.transitions.splice(
            0,
            this.transitions.length,
            ...this.transitions.filter((t) => !dropped.has(t)),
        );
    }
    readonly branches: {
        node: NodeId;
        input: RawState[];
        restored?: RawState[];
        caught?: RawState[];
        /** Places a lens-valued branch shows as empty that nothing has moved. */
        held?: { place: PlaceId; path: Step[] }[];
        arms: {
            node: NodeId;
            restored?: RawState[];
            output: RawState[];
            transitions: [number, number];
            diverges?: true;
            trapped?: true;
        }[];
        output: RawState[];
    }[] = [];
    readonly scopes: { node: NodeId; bindings: BindingId[]; exit: RawState[] }[] = [];
    readonly functions: {
        node: NodeId;
        parameters: BindingId[][];
        parameterPlaces: PlaceId[][];
        /** Which parameters the function owns: not lenses, and not plain (shared) values. */
        ownedParameters: boolean[];
        body: NodeId;
        transitions: [number, number];
        entry: RawState[];
        exit: RawState[];
        /** Set where the closure was converted (`Inferencer.convert`): what it was before. */
        type?: Ty;
    }[] = [];
    constructor(readonly context: ElaborationContext) {}
    node(value: object): NodeId {
        const previous = this.ids.get(value);
        if (previous) return previous;
        const id = `${this.context.id}/n${this.nodes.length}`;
        this.ids.set(value, id);
        const n = value as {
            type?: string;
            lent?: true;
            loc?: number;
            sourceName?: WrittenName;
        };
        const record = {
            id,
            // A `_` that is lent drops nothing.
            kind: n.lent ? 'lent' : (n.type ?? 'generated'),
            loc: n.loc,
            ...(n.sourceName && { sourceName: n.sourceName }),
        };
        this.nodes.push(record);
        this.records.set(id, record);
        return id;
    }
    prepare(ast: Linear, declaration?: Decl): { ast: Linear; declaration?: Decl } {
        const copy = cloneTree({
            ast: normalizeBorrowed(normalizeVectors(ast)),
            declaration,
        });
        const visit = (value: unknown): void => {
            if (!value || typeof value !== 'object') return;
            if (Array.isArray(value)) {
                value.forEach(visit);
                return;
            }
            if ('type' in value) {
                const id = this.node(value);
                Object.assign(value, { nodeId: id });
            }
            // Deterministic traversal survives serialization and source-location changes.
            for (const key of Object.keys(value).sort())
                if (key !== 'nodeId') visit((value as Record<string, unknown>)[key]);
        };
        visit(copy.ast);
        visit(copy.declaration);
        return freezeChecked(copy);
    }
    record(node: object, type: FlowTy): void {
        const id = this.node(node);
        this.records.get(id)!.type = type;
    }
    place(): PlaceId {
        return `p${this.nextPlace++}`;
    }
    borrow(): string {
        return `${this.context.id}/loan${this.nextBorrow++}`;
    }
    binding(record: Omit<(typeof this.bindings)[number], 'id'>): BindingId {
        const id = `b${this.nextBinding++}`;
        this.bindings.push({ id, ...record });
        return id;
    }
    /** `node`, in a later pattern of an arm, also binds the name `id` that its first one declares. */
    bindAgain(id: BindingId, node: object): void {
        const record = this.bindings.find((b) => b.id === id)!;
        (record.alternatives ??= []).push(this.node(node));
    }
    /**
     * The elaboration, which says only what its own definition does: a check of the same definition
     * against another environment gives the same one if the names it uses mean the same. So global
     * bindings are in the order of their names, and bindings (`b`), places (`p`), type variables
     * (`t`) and rigid variables (`r`) have the numbers that `final` gives them.
     */
    finish(
        source: Linear,
        declaration: Decl | undefined,
        solver: Solver,
        scheme: Scheme,
        bodyType: Ty,
        bodyVariables: Map<number, Ty>,
        /** For each member of the group used here, what its type parameters are given. */
        recursive: ReadonlyMap<DefinitionId, { parameter: TypeVariableId; type: Ty }[]>,
    ): FinishedElaboration {
        const finals = new Map<string, string>();
        const counts = new Map<string, number>();
        /**
         * The id in the elaboration of what the checker calls `id`: a letter for its kind, and a
         * number that is how many others of that kind were written before it. Everything that
         * writes one of these has to ask this.
         */
        const final = (id: string): string => {
            let found = finals.get(id);
            if (found === undefined) {
                const series = id[0]!;
                const index = counts.get(series) ?? 0;
                counts.set(series, index + 1);
                finals.set(id, (found = `${this.context.id}/${series}${index}`));
            }
            return found;
        };
        const variables = new Map<TypeVariableId, number>();
        const variable = (id: number): TypeVariableId => {
            const index = scheme.quantified.indexOf(id);
            if (index >= 0) return `${this.context.id}/q${index}`;
            const found = final(`t${id}`);
            variables.set(found, id);
            return found;
        };
        const ordered = [
            ...this.bindings
                .filter((b) => b.kind === 'global')
                .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
            ...this.bindings.filter((b) => b.kind !== 'global'),
        ];
        for (const b of ordered) {
            final(b.id);
            final(b.place);
        }
        /**
         * Types that say what they perform in the same terms. Equal ones are one object, and what
         * the solver's types became is remembered, since it changes none of them from here on.
         */
        const terms = () => {
            const effects = effectSealer();
            return {
                effects,
                table: new TypeTable(effects),
                types: new Map<Ty, SemanticType>(),
                converted: new Map<Ty, SemanticType>(),
                flows: new Map<FlowTy, SemanticFlow>(),
                parameters: new Map<FlowTy, SemanticFlow>(),
                results: new Map<FlowTy, SemanticFlow>(),
            };
        };
        // The published type speaks of the scheme's variables; all else of the body's.
        const bodyTerms = terms(),
            signatureTerms = terms();
        let current = bodyTerms;
        const type = (t: Ty): SemanticType => {
            const { types } = current;
            let made = types.get(t);
            if (!made) {
                const pruned = solver.prune(t);
                const known = pruned.tag === 'meta' ? bodyVariables.get(pruned.id) : undefined;
                types.set(t, (made = convert(known ?? pruned)));
            }
            return made;
        };
        // The variables a clause binds, and those of the evidence given to one.
        const bound = new Map<number, string>(
            scheme.constraints?.flatMap(({ each = [] }, i) =>
                each.map((id, k) => [id, eachParameter(this.context.id, i, k)] as const),
            ),
        );
        const bind = (i: MethodEvidence<Ty, number>): void => {
            i.each?.forEach((id) => bound.set(id, final(`r${id}`)));
            i.evidence?.forEach(bind);
        };
        for (const i of this.instantiations) i.evidence?.forEach(bind);
        for (const { evidence } of this.loops) if (evidence) bind(evidence);
        const convert = (t: Ty): SemanticType => {
            const { converted } = current;
            let made = converted.get(t);
            if (!made) converted.set(t, (made = makeConverted(t)));
            return made;
        };
        const makeConverted = (t: Ty): SemanticType => {
            const { table } = current;
            switch (t.tag) {
                case 'meta':
                    return table.share({ tag: 'variable', id: variable(t.id), rigid: false });
                case 'rigid':
                    return table.share({
                        tag: 'variable',
                        id: bound.get(t.id) ?? final(`r${t.id}`),
                        rigid: !bound.has(t.id),
                    });
                case 'con':
                    return table.share({ tag: 'con', name: t.name, args: t.args.map(type) });
                case 'tuple':
                    return table.share({ tag: 'tuple', items: t.items.map(type) });
                case 'record': {
                    const fields = t.fields.map((f) => ({ name: f.name, type: type(f.type) }));
                    // `type` may expand a body variable, so absorb a remainder that became known.
                    return table.share(semanticRecord(fields, t.rest && type(t.rest)));
                }
                case 'union':
                    return table.share({ tag: 'union', row: table.share(unionRow(type(t.row))) });
                case 'fn':
                    return table.share(
                        {
                            tag: 'fn',
                            args: t.args.map(parameter),
                            result: result(t.result),
                            ...(t.capture ? { capture: t.capture } : {}),
                            ...needsProperty(t.needs && type(t.needs)),
                            ...throwsProperty(t.throws && type(t.throws)),
                            ...releasedProperty(t.released),
                        },
                        t.effects,
                    );
                case 'needs':
                    return table.share(
                        semanticNeeds(
                            t.entries.map((e) => ({ name: e.name, type: type(e.type) })),
                            t.rest && type(t.rest),
                        ),
                    );
            }
        };
        /** `f` converted, and not yet shared, since that takes what ending it performs. */
        const unsharedFlow = (f: FlowTy): SemanticFlow => {
            if (f.tag === 'plain')
                return {
                    tag: 'plain',
                    value: type(f.value),
                    ...(solver.ownership(f) === 'shared' ? { mode: 'shared' as const } : {}),
                };
            // Declaration checking can fill an otherwise unknown permission. Normalize
            // after applying that substitution, just as semantic instantiation does.
            const permission = type(solver.prune(f.replaceable));
            const flag = permission.tag === 'con' ? permission.name : undefined;
            return {
                tag: 'flow',
                read: type(f.read),
                write: type(f.write),
                ...(flag === '$fixed' ? { replaceable: false as const } : {}),
                ...(flag !== '$fixed' && flag !== '$replaceable'
                    ? { replaceability: permission }
                    : {}),
                ...serializedLensMode(f.lensMode),
            };
        };
        /** `f` with its lens mode known; a read-only lens writes what it reads, and is fixed. */
        const settled = (f: FlowTy): FlowTy => {
            if (f.tag === 'plain') return f;
            const lensMode = solver.prune(f.lensMode);
            return solver.lensMode(lensMode) === 'read'
                ? { ...f, lensMode, write: f.read, replaceable: FIXED }
                : { ...f, lensMode };
        };
        const flow = (f: FlowTy): SemanticFlow => {
            const { flows, table } = current;
            let made = flows.get(f);
            if (!made) flows.set(f, (made = table.share(unsharedFlow(f))));
            return made;
        };
        /** A position of a function type. Someone performs the end of a lens that is in one. */
        const parameter = (f: FlowTy): SemanticFlow => {
            const { parameters, table } = current;
            let made = parameters.get(f);
            if (!made) {
                made = unsharedFlow(settled(f));
                // The variable of a borrowed parameter means nothing.
                const owned = f.tag === 'flow' && made.tag === 'flow' && made.lensMode === 'own';
                parameters.set(f, (made = table.share(made, owned ? f.effects : undefined)));
            }
            return made;
        };
        const result = (f: FlowTy): SemanticFlow => {
            const { results, table } = current;
            let made = results.get(f);
            if (!made) {
                const effect = f.tag === 'flow' ? f.effects : undefined;
                results.set(f, (made = table.share(unsharedFlow(settled(f)), effect)));
            }
            return made;
        };
        const state = (s: RawState): PlaceState => ({
            ...s,
            place: final(s.place),
            type: type(s.type),
        });
        const unit = bodyTerms.table.share({ tag: 'tuple', items: [] });
        /**
         * `found` with its place and records converted. A row that was filled in brought field
         * types.
         */
        const recorded = <P extends { place: PlaceId; records?: Ty[] }>({
            records,
            ...found
        }: P) => ({
            ...found,
            place: final(found.place),
            ...(records && {
                records: records.map((r) => bodyTerms.table.share(fieldsOnly(type(r), unit))),
            }),
        });
        const quantified = scheme.quantified.map(variable);
        const generic = new Set(quantified);
        const unresolved = new Set<string>();
        const body = type(bodyType);
        // What was scanned before adds no variable, and says none earlier.
        const scanned = new Set<SemanticType | SemanticFlow>();
        const scan = (t: SemanticType): void => {
            if (scanned.has(t)) return;
            scanned.add(t);
            if (t.tag === 'variable') {
                if (!generic.has(t.id)) unresolved.add(t.id);
            } else if (t.tag === 'con') t.args.forEach(scan);
            else if (t.tag === 'tuple') t.items.forEach(scan);
            else if (t.tag === 'union') scan(t.row);
            else if (t.tag === 'record') {
                t.fields.forEach((f) => scan(f.type));
                if (t.rest) scan(t.rest);
            } else if (t.tag === 'needs') {
                t.entries.forEach((e) => scan(e.type));
                if (t.rest) scan(t.rest);
            } else {
                t.args.forEach(scanFlow);
                scanFlow(t.result);
                if (t.needs) scan(t.needs);
                if (t.throws) scan(t.throws);
            }
        };
        const scanFlow = (f: SemanticFlow): void => {
            if (scanned.has(f)) return;
            scanned.add(f);
            if (f.tag === 'plain') scan(f.value);
            else {
                scan(f.read);
                scan(f.write);
            }
        };
        scan(body);
        for (const node of this.nodes) if (node.type) scanFlow(flow(node.type));
        // A body that no call says may wait lowers as if the question had not come up.
        const cancellations = this.cancellations.flatMap(({ node, presence }) => {
            const found = type(presence);
            return found.tag === 'tuple' ? [] : [{ node, presence: found }];
        });
        cancellations.forEach((c) => scan(c.presence));
        const evidence = (i: MethodEvidence<Ty, number>): MethodEvidence<SemanticType> => ({
            definition: i.definition,
            type: type(i.type),
            ...(i.constraint !== undefined ? { constraint: i.constraint } : {}),
            arguments: (i.recursive ? recursive.get(i.definition)! : i.arguments).map((a) => ({
                ...a,
                type: i.recursive ? convert(a.type) : type(a.type),
            })),
            ...(i.evidence ? { evidence: i.evidence.map(evidence) } : {}),
            ...(i.each ? { each: i.each.map((id) => bound.get(id)!) } : {}),
        });
        // Converted in the order they were met, which is the order that effects are named in.
        const records = new Map<BindingId, BindingRecord>(
            this.bindings.map((b) => [
                b.id,
                {
                    ...recorded(b),
                    id: final(b.id),
                    access: b.access(),
                    initialType: type(b.initialType),
                },
            ]),
        );
        const made: Elaboration = {
            schemaVersion: 1,
            id: this.context.id,
            // Placeholders: the checker's own syntax objects are attached after the detaching
            // clone below, so the clone does not copy the whole syntax tree just to discard it.
            source: undefined as unknown as Linear,
            declaration: undefined,
            root: this.node(source),
            nodes: this.nodes.map((n) => ({ ...n, type: n.type ? flow(n.type) : undefined })),
            bindings: ordered.map((b) => records.get(b.id)!),
            uses: this.uses.map((u) => ({ ...u, binding: final(u.binding) })),
            ...(this.methodCalls.length ? { methodCalls: this.methodCalls } : {}),
            ...(this.loops.length
                ? {
                      loops: this.loops.map((l) => {
                          const places = (found: LoopPlace<Ty>[]) =>
                              found.map((p) => ({ ...recorded(p), type: type(p.type) }));
                          return {
                              node: l.node,
                              mode: l.mode,
                              element: type(l.element),
                              ...(l.builtIn ? { builtIn: l.builtIn } : {}),
                              ...(l.evidence ? { evidence: evidence(l.evidence) } : {}),
                              env: places(l.env),
                              view: places(l.view),
                              captured: places(l.captured),
                              local: places(l.local),
                          };
                      }),
                  }
                : {}),
            borrows: this.borrows.map(({ owners, ...loan }) => ({
                ...recorded(loan),
                ...(owners && { owners: owners.map(recorded) }),
            })),
            ...(this.shared.size ? { shared: [...this.shared].map(final) } : {}),
            temporaryLenses: this.temporaryLenses.map((m) => ({
                ...m,
                temporary: final(m.temporary),
                dependencies: m.dependencies.map(final),
                staged: m.staged.map(state),
                cleaned: m.cleaned.map(state),
            })),
            instantiations: this.instantiations.map(({ recursive: within, ...i }) => ({
                ...i,
                type: type(i.type),
                evidence: i.evidence?.map(evidence),
                // These are already in this definition's own terms.
                arguments: within
                    ? recursive.get(i.definition)!.map((a) => ({ ...a, type: convert(a.type) }))
                    : i.arguments.map((a) => ({ ...a, type: type(a.type) })),
            })),
            captures: this.captures.map((c) => ({
                ...c,
                from: final(c.from),
                to: final(c.to),
                type: type(c.type),
            })),
            ...(this.throwsCoercions.length
                ? {
                      throwsCoercions: this.throwsCoercions.map((c) => ({
                          node: c.node,
                          expected: type(c.expected),
                          actual: type(c.actual),
                      })),
                  }
                : {}),
            ...(cancellations.length ? { cancellations } : {}),
            ...(this.recordDefaults.length
                ? {
                      recordDefaults: this.recordDefaults.map((d) => ({
                          node: d.node,
                          fields: d.fields.map((f) => ({
                              name: f.name,
                              type: type(f.type),
                              value: f.value,
                          })),
                      })),
                  }
                : {}),
            discards: this.discards,
            ...(this.traps.length ? { traps: structuredClone(this.traps) } : {}),
            lensMoves: this.lensMoves.map((m) => {
                const made: Elaboration['lensMoves'][number] = {
                    node: m.node,
                    binding: final(m.binding),
                    ...(m.write ? { write: type(m.write) } : {}),
                };
                if (m.effects !== undefined) bodyTerms.effects.mark(made, m.effects);
                return made;
            }),
            transitions: this.transitions.map((e) => ({
                ...e,
                before: state(e.before),
                after: state(e.after),
            })),
            branches: this.branches.map((b) => ({
                ...b,
                ...(b.held && { held: b.held.map((h) => ({ ...h, place: final(h.place) })) }),
                input: b.input.map(state),
                restored: b.restored?.map(state),
                caught: b.caught?.map(state),
                output: b.output.map(state),
                arms: b.arms.map((a) => ({
                    ...a,
                    output: a.output.map(state),
                    restored: a.restored?.map(state),
                })),
            })),
            ...(this.supplies.size ? { supplies: [...this.supplies] } : {}),
            ...(this.moves.size ? { moves: [...this.moves] } : {}),
            ...(this.copies.size ? { copies: [...this.copies] } : {}),
            scopes: this.scopes.map((s) => ({
                ...s,
                bindings: s.bindings.map(final),
                exit: s.exit.map(state),
            })),
            functions: this.functions.map(({ type: made, ...f }) => {
                const own = made && type(made);
                const used = this.records.get(f.node)?.type;
                const differs =
                    own && used?.tag === 'plain' && !structuralEqual(own, type(used.value));
                return {
                    ...f,
                    parameters: f.parameters.map((p) => p.map(final)),
                    parameterPlaces: f.parameterPlaces.map((p) => p.map(final)),
                    entry: f.entry.map(state),
                    exit: f.exit.map(state),
                    ...(differs ? { type: own } : {}),
                };
            }),
            signature: {
                quantified,
                ...(scheme.constraints
                    ? {
                          constraints: scheme.constraints.map(({ each, ...c }) => ({
                              ...c,
                              receiver: type(c.receiver),
                              type: type(c.type),
                              ...(each ? { each: each.map((id) => bound.get(id)!) } : {}),
                          })),
                      }
                    : {}),
                ...(scheme.bounds && { bounds: scheme.bounds }),
                ...(scheme.rows && { rows: scheme.rows }),
                ...(scheme.callsOnce && { callsOnce: scheme.callsOnce }),
                type: (() => {
                    current = signatureTerms;
                    const published = type(scheme.body);
                    current = bodyTerms;
                    return published;
                })(),
                bodyType: body,
                bodyVariables: [...bodyVariables].map(([id, t]) => ({
                    variable: variable(id),
                    type: type(t),
                })),
                unresolved: [...unresolved],
            },
        };
        bodyTerms.effects.seal(this.context.id, (ids) => solver.effects.generalize(ids));
        signatureTerms.effects.seal(this.context.id, schemeEffects(scheme.effects));
        // What is frozen must not be the checker's own. What `made` holds of the source, which is
        // frozen already, is not copied, so that it shares the same objects in every run.
        const detached = verifyIR ? cloneTree(made, keeping(source, declaration)) : made;
        // Keep the indexed source objects used by the legacy occurrence-type map.
        detached.source = source;
        detached.declaration = declaration;
        freezeChecked(detached);
        return {
            elaboration: detached,
            bindings: new Map(ordered.map((b, i) => [b.id, detached.bindings[i]!])),
            variables,
        };
    }
}

export type RawState = { place: PlaceId; type: Ty; empty: Step[][]; borrows: string[] };
