import type { Capture } from './constraints.ts';
import type { Bound } from './constraints.ts';
import { normalizeBorrowed } from './normalize-borrowed.ts';
import { normalizeVectors } from './normalize-vectors.ts';
import type { Decl, Linear } from './ast.ts';
import type { LiteralValue } from './literal-data.ts';
import type { Diagnostic } from '../diagnostics.ts';
import type { EffectEntry } from '../effects.ts';
import { type FlowTy, type RowConstraint, type Scheme, type Solver, type Ty } from './types.ts';

export type NodeId = string;
export type BindingId = string;
export type DefinitionId = string;
export type PlaceId = string;
const byName = (a: { name: string }, b: { name: string }) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
/** A row of dependencies, absorbing a remainder that substitution has made known. */
export function semanticNeeds(
    entries: { name: string; type: SemanticType }[],
    rest?: SemanticType,
): SemanticType {
    if (rest?.tag === 'needs') return semanticNeeds([...entries, ...rest.entries], rest.rest);
    if (rest?.tag === 'tuple' && !rest.items.length) rest = undefined;
    if (rest && !entries.length) return rest;
    // Stable, so entries of one name keep their order.
    return { tag: 'needs', entries: [...entries].sort(byName), ...(rest ? { rest } : {}) };
}
/** A function type's `needs` property: omitted when it needs nothing. */
export const needsProperty = (row: SemanticType | undefined): { needs?: SemanticType } =>
    !row ||
    (row.tag === 'needs' && !row.entries.length && !row.rest) ||
    // An unconstrained row specializes to unit.
    (row.tag === 'tuple' && !row.items.length)
        ? {}
        : { needs: row };
/** A function type's `throws` property: omitted when it throws nothing. */
export const throwsProperty = (row: SemanticType | undefined): { throws?: SemanticType } =>
    !row ||
    (row.tag === 'record' && !row.fields.length && !row.rest) ||
    // An unconstrained row specializes to unit.
    (row.tag === 'tuple' && !row.items.length)
        ? {}
        : { throws: row };
/** A record type, absorbing a remainder that substitution has made known. */
export function semanticRecord(
    fields: { name: string; type: SemanticType }[],
    rest?: SemanticType,
): SemanticType {
    if (rest?.tag === 'record') return semanticRecord([...fields, ...rest.fields], rest.rest);
    // An unconstrained row defaults to the unit type, which stands for no more fields.
    if (rest?.tag === 'tuple' && !rest.items.length) rest = undefined;
    if (rest && !fields.length) return rest;
    const sorted = [...fields].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { tag: 'record', fields: sorted, ...(rest ? { rest } : {}) };
}
/** A structural union over `row`. A row nothing constrained is the union with no cases. */
export function semanticUnion(row: SemanticType): SemanticType {
    return {
        tag: 'union',
        row: row.tag === 'tuple' && !row.items.length ? semanticRecord([]) : row,
    };
}
export type TypeVariableId = string;
/**
 * What calling a function, or ending a lens, may do (docs/plans/effects-tracking-plan.md),
 * as a scheme's effect table says it but written where it applies. `id` and the ids in
 * `includes` and `limits` are local: to one published signature or import, or to one
 * definition's body. A signature and its body name their sets separately. `names` and `includes` are
 * complete, so one set is known to be within another exactly when the other includes it.
 * Absent means nothing is ever performed. Not part of type identity (`typeKey`), and gone
 * before specialization.
 */
export type SemanticEffects = {
    id: string;
    names: string[];
    includes: string[];
    /** Upper bounds, each of which holds: these names and whatever these sets hold. */
    limits?: { names: string[]; vars: string[] }[];
};
/** Collects the places that have an effect variable, then writes what each holds. */
export function effectSealer() {
    const places: { owner: { effects?: SemanticEffects }; id: number }[] = [];
    return {
        mark(owner: { effects?: SemanticEffects }, id: number): void {
            places.push({ owner, id });
        },
        /** `table` says what the marked variables hold, under the names `renamed` gives. */
        seal(
            prefix: string,
            table: (ids: number[]) => {
                renamed: ReadonlyMap<number, number>;
                entries: readonly EffectEntry[];
            },
        ): void {
            if (!places.length) return;
            const { renamed, entries } = table(places.map((p) => p.id));
            const found = new Map(entries.map((e) => [e.id, e]));
            const referenced = new Set(
                entries.flatMap((e) => [...e.includes, ...e.limits.flatMap((l) => l.vars)]),
            );
            const names = new Map<number, string>();
            const name = (id: number) => {
                let known = names.get(id);
                if (!known) names.set(id, (known = `${prefix}/e${names.size}`));
                return known;
            };
            // Named in the order they are met, so that the same types are written the same.
            const used = places.map(({ owner, id }) => {
                const entry = found.get(renamed.get(id) ?? id);
                const kept =
                    entry &&
                    (entry.names.length ||
                        entry.includes.length ||
                        entry.limits.length ||
                        referenced.has(entry.id));
                if (kept) name(entry.id);
                return { owner, entry: kept ? entry : undefined };
            });
            for (const { owner, entry } of used) {
                if (!entry) continue;
                const limits = entry.limits
                    .map((l) => ({ names: [...l.names].sort(), vars: l.vars.map(name).sort() }))
                    .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
                owner.effects = {
                    id: name(entry.id),
                    names: [...entry.names].sort(),
                    includes: entry.includes.map(name).sort(),
                    ...(limits.length ? { limits } : {}),
                };
            }
        },
    };
}
/** A table for `effectSealer` that is a scheme's own. */
export const schemeEffects = (entries: readonly EffectEntry[] | undefined) => () => ({
    renamed: new Map<number, number>(),
    entries: entries ?? [],
});
export type SemanticType =
    | { tag: 'variable'; id: TypeVariableId; rigid: boolean }
    | { tag: 'con'; name: string; args: SemanticType[] }
    | { tag: 'tuple'; items: SemanticType[] }
    /**
     * Record, fields sorted by name. `rest` is the row variable of an open record; specialization
     * replaces it, after which the runtime shape is the tuple of the fields in name order.
     */
    | { tag: 'record'; fields: { name: string; type: SemanticType }[]; rest?: SemanticType }
    /**
     * A structural union. `row` is a record from constructor labels to the tuple of their
     * arguments, or the row variable standing for all of them.
     */
    | { tag: 'union'; row: SemanticType }
    /**
     * `capture`: a closure restricted by what it captured. Not part of type identity.
     * `needs`: the dependencies a call supplies; absent means none. Specialization turns them
     * into an ordinary first parameter.
     * `throws`: the row of errors a call may throw, as a union's row is; absent means none.
     */
    | {
          tag: 'fn';
          args: SemanticFlow[];
          result: SemanticFlow;
          capture?: Capture;
          needs?: SemanticType;
          throws?: SemanticType;
          effects?: SemanticEffects;
      }
    /** A row of dependencies. A name may repeat; the first entry hides the later ones. */
    | { tag: 'needs'; entries: { name: string; type: SemanticType }[]; rest?: SemanticType };
export type SemanticFlow =
    /** `mode: 'shared'` marks a plain (shared, immutable) position; absent means owned (`mut`). */
    | { tag: 'plain'; value: SemanticType; mode?: 'shared' }
    /** `replaceable: false` marks a constructor of lenses, whose whole value has no storage. */
    /**
     * `owned: true` marks an owned lens position in a function type: its callee takes the lens
     * and ends it. Part of a function type's identity, because the calling convention differs.
     * A lens value itself carries no flag.
     */
    | {
          tag: 'flow';
          read: SemanticType;
          write: SemanticType;
          replaceable?: false;
          /** A quantified lens permission, retained until instantiation chooses fixed/storage. */
          replaceability?: SemanticType;
          owned?: true;
          /** Of ending the lens; only on an owned parameter and a result of a function type. */
          effects?: SemanticEffects;
      };
/**
 * One projection of a place: a tuple item by position, a record field by name, or `UNWRAP`.
 * Record erasure makes every step a position; what a wrapper holds is its position 0.
 */
export type Step = number | string;
/**
 * The step from a `:=` type over a record to the record it holds. No field has this name.
 */
export const UNWRAP = '*';
/**
 * The type of a `:=` type over a record while something under it is moved out: a name no
 * declaration can have, applied to the type itself and to the record as it is now. Once every
 * part is refilled the place has its own type again. No value of it is ever stored.
 */
export const OPENED = '%open';
export type PlaceState = {
    place: PlaceId;
    type: SemanticType;
    empty: Step[][];
    borrows: string[];
};
export type BindingRecord = {
    /** Declaring source spelling, separate from canonical module identity. */
    displayName?: string;
    id: BindingId;
    name: string;
    declaration?: NodeId;
    definition?: DefinitionId;
    place: PlaceId;
    path: Step[];
    kind: 'global' | 'local' | 'alias' | 'capture' | 'projection';
    borrow?: string;
    initialType: SemanticType;
};
export type Elaboration = {
    kind?: 'elaboration';
    sourceId?: string;
    schemaVersion: 1;
    id: string;
    source: Linear;
    declaration?: Decl;
    root: NodeId;
    nodes: { id: NodeId; kind: string; loc?: number; type?: SemanticFlow }[];
    bindings: BindingRecord[];
    uses: { node: NodeId; binding: BindingId; mode: 'value' | 'lens' }[];
    /**
     * Dot calls that selected a member, as a qualified call would have: the apply node, and
     * the callee occurrence to call with the receiver first. Absent when no call resolved.
     */
    methodCalls?: { node: NodeId; callee: NodeId }[];
    /** Pure closure conversion: exactly-once callbacks closed over the current dependencies. */
    supplies?: NodeId[];
    /**
     * Defer mode: a function argument whose throws row exceeds the one its parameter states.
     * `node` is the argument. The cases in `actual` but not `expected` escape uncaught;
     * lowering wraps the value so the shared cases still pass through its typed channel.
     */
    throwsCoercions?: { node: NodeId; expected: SemanticType; actual: SemanticType }[];
    borrows: {
        id: string;
        node: NodeId;
        place: PlaceId;
        path: Step[];
        parent?: string;
        /** Present for independent computed focuses; absent for direct aliases. */
        owners?: { place: PlaceId; path: Step[]; permit?: string }[];
    }[];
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
    }[];
    /**
     * Fields a record construction omits but fills from its nominal type's declared
     * defaults, in declaration order. Lowering inserts them beside the written fields.
     */
    recordDefaults?: {
        node: NodeId;
        fields: { name: string; type: SemanticType; value: LiteralValue }[];
    }[];
    captures: { node: NodeId; from: BindingId; to: BindingId; type: SemanticType }[];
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
    }[];
    /**
     * Expressions that were not checked, each of which is a fatal trap. `node` has no
     * metadata but its type, and nothing inside it has any.
     */
    traps?: ElaboratedTrap[];
    signature: {
        quantified: TypeVariableId[];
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
    definitions?: ReadonlyMap<string, DefinitionId>;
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

export function freezeTree<T>(value: T): T {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        for (const child of Object.values(value)) freezeTree(child);
        Object.freeze(value);
    }
    return value;
}

/** Mutable construction is internal; finish emits a detached, frozen, serializable DTO. */
export class ElaborationBuilder {
    private ids = new WeakMap<object, NodeId>();
    private nodes: { id: NodeId; kind: string; loc?: number; type?: FlowTy }[] = [];
    private records = new Map<NodeId, (typeof this.nodes)[number]>();
    private nextPlace = 0;
    private nextBinding = 0;
    private nextBorrow = 0;
    readonly bindings: (Omit<BindingRecord, 'initialType'> & { initialType: Ty })[] = [];
    readonly uses: Elaboration['uses'] = [];
    readonly methodCalls: { node: NodeId; callee: NodeId }[] = [];
    readonly borrows: Elaboration['borrows'] = [];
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
        /** A use within the recursion group, whose arguments `finish` is given. */
        recursive?: true;
    }[] = [];
    readonly recordDefaults: {
        node: NodeId;
        fields: { name: string; type: Ty; value: LiteralValue }[];
    }[] = [];
    readonly captures: { node: NodeId; from: BindingId; to: BindingId; type: Ty }[] = [];
    readonly throwsCoercions: { node: NodeId; expected: Ty; actual: Ty }[] = [];
    readonly lensMoves: { node: NodeId; binding: BindingId; write?: Ty; effects?: number }[] = [];
    readonly discards: NodeId[] = [];
    readonly supplies = new Set<NodeId>();
    readonly traps: ElaboratedTrap[] = [];
    readonly transitions: {
        node: NodeId;
        kind: Elaboration['transitions'][number]['kind'];
        path: Step[];
        before: RawState;
        after: RawState;
    }[] = [];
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
    }[] = [];
    constructor(readonly context: ElaborationContext) {}
    node(value: object): NodeId {
        const previous = this.ids.get(value);
        if (previous) return previous;
        const id = `${this.context.id}/n${this.nodes.length}`;
        this.ids.set(value, id);
        const n = value as { type?: string; loc?: number };
        const record = { id, kind: n.type ?? 'generated', loc: n.loc };
        this.nodes.push(record);
        this.records.set(id, record);
        return id;
    }
    prepare(ast: Linear, declaration?: Decl): { ast: Linear; declaration?: Decl } {
        const copy = structuredClone({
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
        return freezeTree(copy);
    }
    record(node: object, type: FlowTy): void {
        const id = this.node(node);
        this.records.get(id)!.type = type;
    }
    place(): PlaceId {
        return `${this.context.id}/p${this.nextPlace++}`;
    }
    borrow(): string {
        return `${this.context.id}/loan${this.nextBorrow++}`;
    }
    binding(record: Omit<(typeof this.bindings)[number], 'id'>): BindingId {
        const id = `${this.context.id}/b${this.nextBinding++}`;
        this.bindings.push({ id, ...record });
        return id;
    }
    finish(
        source: Linear,
        declaration: Decl | undefined,
        solver: Solver,
        scheme: Scheme,
        bodyType: Ty,
        bodyVariables: Map<number, Ty>,
        /** For each member of the group used here, what its type parameters are given. */
        recursive: ReadonlyMap<DefinitionId, { parameter: TypeVariableId; type: Ty }[]>,
    ): Elaboration {
        const variable = (id: number) => {
            const index = scheme.quantified.indexOf(id);
            return index < 0 ? `${this.context.id}/t${id}` : `${this.context.id}/q${index}`;
        };
        const rawType = (t: Ty): Ty => solver.resolve(t);
        // The published type speaks of the scheme's variables; all else of the body's.
        const bodyEffects = effectSealer(),
            signatureEffects = effectSealer();
        let effects = bodyEffects;
        const type = (t: Ty): SemanticType => {
            t = rawType(t);
            switch (t.tag) {
                case 'meta': {
                    const replacement = bodyVariables.get(t.id);
                    if (replacement && !(replacement.tag === 'meta' && replacement.id === t.id))
                        return convert(replacement);
                    return { tag: 'variable', id: variable(t.id), rigid: false };
                }
                default:
                    return convert(t);
            }
        };
        const convert = (t: Ty): SemanticType => {
            switch (t.tag) {
                case 'meta':
                    return { tag: 'variable', id: variable(t.id), rigid: false };
                case 'rigid':
                    return { tag: 'variable', id: `${this.context.id}/r${t.id}`, rigid: true };
                case 'con':
                    return { ...t, args: t.args.map(type) };
                case 'tuple':
                    return { ...t, items: t.items.map(type) };
                case 'record': {
                    const fields = t.fields.map((f) => ({ name: f.name, type: type(f.type) }));
                    // `type` may expand a body variable, so absorb a remainder that became known.
                    return semanticRecord(fields, t.rest && type(t.rest));
                }
                case 'union':
                    return semanticUnion(type(t.row));
                case 'fn': {
                    const made: SemanticType & { tag: 'fn' } = {
                        tag: 'fn',
                        args: t.args.map((a) => position(a, false)),
                        result: position(t.result, true),
                        ...(t.capture ? { capture: t.capture } : {}),
                        ...needsProperty(t.needs && type(t.needs)),
                        ...throwsProperty(t.throws && type(t.throws)),
                    };
                    effects.mark(made, t.effects);
                    return made;
                }
                case 'needs':
                    return semanticNeeds(
                        t.entries.map((e) => ({ name: e.name, type: type(e.type) })),
                        t.rest && type(t.rest),
                    );
            }
        };
        const flow = (f: FlowTy): SemanticFlow => {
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
                ...(solver.lensOwnership(f.owned) === 'owned' ? { owned: true as const } : {}),
            };
        };
        /** A lens position of a function type, whose end someone performs. */
        const position = (f: FlowTy, result: boolean): SemanticFlow => {
            const made = flow(f);
            // The variable of a borrowed parameter means nothing.
            if (f.tag === 'flow' && made.tag === 'flow' && (result || made.owned))
                effects.mark(made, f.effects);
            return made;
        };
        const state = (s: RawState): PlaceState => ({ ...s, type: type(s.type) });
        const quantified = scheme.quantified.map(variable);
        const generic = new Set(quantified);
        const unresolved = new Set<string>();
        const body = type(bodyType);
        const scan = (t: SemanticType): void => {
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
        const scanFlow = (f: SemanticFlow) =>
            f.tag === 'plain' ? scan(f.value) : (scan(f.read), scan(f.write));
        scan(body);
        for (const node of this.nodes) if (node.type) scanFlow(flow(node.type));
        const result: Elaboration = {
            schemaVersion: 1,
            id: this.context.id,
            // Placeholders: the checker's own syntax objects are attached after the detaching
            // clone below, so the clone does not copy the whole syntax tree just to discard it.
            source: undefined as unknown as Linear,
            declaration: undefined,
            root: this.node(source),
            nodes: this.nodes.map((n) => ({ ...n, type: n.type ? flow(n.type) : undefined })),
            bindings: this.bindings.map((b) => ({ ...b, initialType: type(b.initialType) })),
            uses: this.uses,
            ...(this.methodCalls.length ? { methodCalls: this.methodCalls } : {}),
            borrows: this.borrows,
            temporaryLenses: this.temporaryLenses.map((m) => ({
                ...m,
                staged: m.staged.map(state),
                cleaned: m.cleaned.map(state),
            })),
            instantiations: this.instantiations.map(({ recursive: within, ...i }) => ({
                ...i,
                type: type(i.type),
                // These are already in this definition's own terms.
                arguments: within
                    ? recursive.get(i.definition)!.map((a) => ({ ...a, type: convert(a.type) }))
                    : i.arguments.map((a) => ({ ...a, type: type(a.type) })),
            })),
            captures: this.captures.map((c) => ({ ...c, type: type(c.type) })),
            ...(this.throwsCoercions.length
                ? {
                      throwsCoercions: this.throwsCoercions.map((c) => ({
                          node: c.node,
                          expected: type(c.expected),
                          actual: type(c.actual),
                      })),
                  }
                : {}),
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
                    binding: m.binding,
                    ...(m.write ? { write: type(m.write) } : {}),
                };
                if (m.effects !== undefined) effects.mark(made, m.effects);
                return made;
            }),
            transitions: this.transitions.map((e) => ({
                ...e,
                before: state(e.before),
                after: state(e.after),
            })),
            branches: this.branches.map((b) => ({
                ...b,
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
            scopes: this.scopes.map((s) => ({ ...s, exit: s.exit.map(state) })),
            functions: this.functions.map((f) => ({
                ...f,
                entry: f.entry.map(state),
                exit: f.exit.map(state),
            })),
            signature: {
                quantified,
                ...(scheme.bounds && { bounds: scheme.bounds }),
                ...(scheme.rows && { rows: scheme.rows }),
                ...(scheme.callsOnce && { callsOnce: scheme.callsOnce }),
                type: (() => {
                    effects = signatureEffects;
                    const published = type(scheme.body);
                    effects = bodyEffects;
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
        bodyEffects.seal(this.context.id, (ids) => solver.effects.generalize(ids));
        signatureEffects.seal(this.context.id, schemeEffects(scheme.effects));
        const detached = structuredClone(result);
        // Keep the indexed source objects used by the legacy occurrence-type map.
        detached.source = source;
        detached.declaration = declaration;
        return freezeTree(detached);
    }
}

export type RawState = { place: PlaceId; type: Ty; empty: Step[][]; borrows: string[] };
