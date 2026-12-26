// The synchronous transfer subset from the plan: Unit, Bool, U8/U32/Int/U64, Float, String,
// Vector(U8), and closed (including empty and nested) records, plus closed checked-error rows
// with the same payload types. Everything else is refused with a field-qualified diagnostic.
import type { IRNominalType, IRScheme } from '../typed-ir/typed-ir.ts';
import { nominalCase, typeKey } from '../typed-ir/typed-ir.ts';
import type { SemanticEffects, SemanticFlow, SemanticType } from '../frontend/elaborated.ts';
import { declaringPackage, decodeDeclarationIdentity } from '../frontend/identity.ts';
import { compareCodePoints } from '../core/text.ts';
import { child, key } from '../keys.ts';
import {
    boundaryTypeKey,
    closeEffects,
    flipVariance,
    functionEffects,
    mentionsFunction,
    type Variance,
} from './function-types.ts';
import { stronglyConnected, uninhabitedNodes } from './wire-graph.ts';
import type {
    BoundaryDiagnostic,
    CheckedProgram,
    ErrorRow,
    ListContainers,
    OwnershipModel,
    ParameterOwnership,
    SourceMark,
    WireCase,
    WireFunctionPosition,
    WireFunctionShape,
    WireShape,
    WireSignature,
    WireTypeGraph,
    WireTypeId,
    WireTypeNode,
} from './types.ts';
import { ERROR_CASE_DISCRIMINATOR_BASE, RESOURCE_ABI_VERSION, listContainerKey } from './types.ts';

export type TransferPolicy = {
    authorizedOpaqueTypes: ReadonlySet<string>;
    suspendingEffects: ReadonlySet<string>;
    /** Resource identities the selected platform authorizes: its own and its dependencies'. */
    authorizedResources: ReadonlySet<string>;
    /** ABI 2 is required before any resource may cross. */
    abiVersion: number;
    /** Internal gate: accept declared nominal sums (see `BoundarySpec.allowNominalSums`). */
    allowNominalSums?: boolean;
    /**
     * Let the prelude `Option` cross as the nominal sum `[None, Some(t)]` (public form `{tag: 'None'}`
     * and `{tag: 'Some', items: [value]}`). Only the TypeScript profiles, which share the program's
     * tagged representation; the other profiles keep refusing it (task 07).
     */
    allowOption?: boolean;
    /**
     * The reference interface (ABI 3): runtime values cross unchanged, so the validator admits what
     * the structural wire format cannot express (non-empty tuples, `Vector(t)` as its own
     * container, declared opaque nominals) and keeps a value's container and nominal identity in
     * the graph. Only the TypeScript profiles set it.
     */
    reference?: boolean;
    /**
     * Some suspending operation in the program is not attributed to a bound runtime service (a
     * legacy ambient-task program), so no function type can be proven to run synchronously.
     */
    unattributedTasks?: boolean;
    /**
     * The effects a function type may not carry: caller-declared suspending effects plus the
     * program's attributed runtime service effects. Defaults to `suspendingEffects`.
     */
    functionSuspendingEffects?: ReadonlySet<string>;
};

/** Whether function types cross at all; only the reference interface has function values. */
const admitsFunctions = (policy: TransferPolicy): boolean => policy.reference === true;

/** Type identity under the policy; see `boundaryTypeKey` for what a function adds. */
const identityKey = (type: SemanticType, policy: TransferPolicy): string =>
    admitsFunctions(policy) ? boundaryTypeKey(type) : typeKey(type);

export type SignatureRole = {
    id: string;
    role: 'operation' | 'wrapper';
    loc?: SourceMark;
    /** Quantified variables the checked declaration introduced. */
    quantified?: readonly string[];
    /** Caller-stated completion convention. */
    convention?: 'sync' | 'suspending';
};

export type SignatureCheck = {
    diagnostics: BoundaryDiagnostic[];
    signature?: SemanticType & { tag: 'fn' };
    wire?: WireSignature;
    ownership?: OwnershipModel;
    errors?: ErrorRow;
    effects?: SemanticEffects;
    /** The wire nodes this signature needed, for merging into the boundary graph. */
    graph: WireTypeGraph;
    /** Which container (`List` or `Vector`) each wire list position of this signature uses. */
    containers: ListContainers;
};

const diag = (
    code: string,
    message: string,
    path: readonly string[],
    loc?: SourceMark,
    help: readonly string[] = [],
): BoundaryDiagnostic => ({
    stage: 'backend',
    code,
    message: path.length ? `${describe(path)}: ${message}` : message,
    ...(loc ? { primary: { ...loc, label: message } } : {}),
    related: [],
    help: [...help],
    path: [...path],
});

export function describe(path: readonly string[]): string {
    return path.reduce((text, part, index) => {
        if (index === 0) return part;
        return part.startsWith('field ') ||
            part.startsWith('parameter ') ||
            part.startsWith('case ') ||
            // A union payload is addressed through its case: `case "Found".payload 0`.
            (part.startsWith('payload ') && path[index - 1]?.startsWith('case '))
            ? `${text}.${part}`
            : `${text}[${part}]`;
    }, '');
}

type ScalarTag = Exclude<
    WireShape['tag'],
    'record' | 'resource' | 'union' | 'list' | 'tuple' | 'vector' | 'opaque' | 'fn'
>;

/**
 * Canonical order and numbering for a tagged row's cases: code point order of case names,
 * numbered from the error-row base. Checked-error rows and value unions share this one rule.
 */
function numberCases<T extends { name: string }>(
    entries: readonly T[],
): { entry: T; discriminator: number }[] {
    return [...entries]
        .sort((a, b) => compareCodePoints(a.name, b.name))
        .map((entry, index) => ({ entry, discriminator: ERROR_CASE_DISCRIMINATOR_BASE + index }));
}

const recordId = (
    nominalId: string | undefined,
    fields: readonly { name: string; type: WireTypeId }[],
): WireTypeId =>
    key(
        nominalId === undefined ? 'record' : 'nominal',
        nominalId ?? null,
        child(key('fields', ...fields.map((field) => child(key('field', field.name, field.type))))),
    );

const unionId = (cases: readonly WireCase[], nominalId: string | undefined): WireTypeId => {
    const rows = cases.map((entry) =>
        child(
            key('case', entry.name, entry.discriminator, child(key('payload', ...entry.payload))),
        ),
    );
    return nominalId === undefined
        ? key('union', child(key('cases', ...rows)))
        : key('nominal-union', nominalId, child(key('cases', ...rows)));
};

const listId = (element: WireTypeId): WireTypeId => key('list', element);
const vectorId = (element: WireTypeId): WireTypeId => key('vector', element);
const tupleId = (items: readonly WireTypeId[]): WireTypeId => key('tuple', ...items);
const opaqueId = (nominalId: string): WireTypeId => key('opaque', nominalId);
const functionPosition = (position: WireFunctionPosition): string =>
    key('position', position.ownership, position.type);
const functionId = (shape: WireFunctionShape): WireTypeId =>
    key(
        'fn',
        shape.kind,
        child(key('effects', ...shape.effects)),
        child(
            key(
                'parameters',
                ...shape.parameters.map((parameter) => child(functionPosition(parameter))),
            ),
        ),
        child(functionPosition(shape.result)),
    );

/**
 * The id a nominal gets while it is being resolved, before its children exist: its name and
 * concrete type arguments (`Node(Msg)` and `Node(Int)` differ). Only a nominal on a cycle keeps
 * it as its final id; every other node's id is built from its children (see `finish`).
 */
const provisionalId = (identity: string): WireTypeId => key('nominal', identity);

/**
 * Collects wire nodes dependency-first and deduplicates by canonical shape. Nominal nodes are
 * added under their provisional id while resolving (so a recursive reference can name them
 * before they are complete); `finish` assigns final ids and the graph's component structure.
 */
class WireGraphBuilder {
    readonly nodes = new Map<WireTypeId, WireTypeNode>();
    readonly order: WireTypeId[] = [];
    /** Which container each wire list position used (`List` or `Vector`), by path key. */
    readonly containers = new Map<string, 'list' | 'vector'>();
    /** Provisional ids of nominal nodes (their id is not derived from their children). */
    private readonly provisional = new Set<WireTypeId>();
    /** Where each recursive nominal was first referenced from inside itself. */
    readonly backEdges = new Map<WireTypeId, readonly string[]>();

    private add(id: WireTypeId, shape: WireShape): WireTypeId {
        if (!this.nodes.has(id)) {
            this.nodes.set(id, { id, shape });
            this.order.push(id);
        }
        return id;
    }

    scalar(tag: ScalarTag) {
        return this.add(tag, { tag });
    }

    resource(ownerId: string, identity: string) {
        return this.add(key('resource', ownerId, identity), {
            tag: 'resource',
            ownerId,
            identity,
        });
    }

    /** A structural record, or a nominal one under its provisional id (`provisional`). */
    record(
        nominalId: string | undefined,
        fields: { name: string; type: WireTypeId }[],
        provisional?: WireTypeId,
    ) {
        const canonicalFields = [...fields];
        if (provisional !== undefined) this.provisional.add(provisional);
        return this.add(provisional ?? recordId(nominalId, canonicalFields), {
            tag: 'record',
            ...(nominalId !== undefined ? { nominalId } : {}),
            fields: canonicalFields,
        });
    }

    /**
     * `cases` are already in canonical order; payload ids were added (dependencies first). A
     * declared nominal sum carries its `nominalId`, which keeps it distinct from the structural
     * union with the same cases (as a nominal record differs from a structural one).
     */
    union(cases: readonly WireCase[], nominalId?: string, provisional?: WireTypeId) {
        if (provisional !== undefined) this.provisional.add(provisional);
        return this.add(provisional ?? unionId(cases, nominalId), {
            tag: 'union',
            ...(nominalId !== undefined ? { nominalId } : {}),
            cases,
        });
    }

    /** The element id was added first (dependencies first); identity depends only on it. */
    list(element: WireTypeId) {
        return this.add(listId(element), { tag: 'list', element });
    }

    /** Reference interface only: a `Vector(t)`, whose container is part of its identity. */
    vector(element: WireTypeId) {
        return this.add(vectorId(element), { tag: 'vector', element });
    }

    /** Reference interface only: a non-empty tuple of already-added items. */
    tuple(items: readonly WireTypeId[]) {
        return this.add(tupleId(items), { tag: 'tuple', items });
    }

    /** Reference interface only: a declared opaque nominal, identified by name and arguments. */
    opaque(nominalId: string) {
        return this.add(opaqueId(nominalId), { tag: 'opaque', nominalId });
    }

    /** Reference interface only: a function over already-added parameter and result types. */
    fn(shape: WireFunctionShape) {
        return this.add(functionId(shape), shape);
    }

    /** A reference from inside a nominal to itself, recorded at the position that closed it. */
    backEdge(id: WireTypeId, path: readonly string[]) {
        if (!this.backEdges.has(id)) this.backEdges.set(id, [...path]);
        return id;
    }

    /**
     * Assign final ids and order the graph. A nominal on a cycle keeps its provisional id, which
     * depends only on the type, never on which signature reached it first; every other node's id
     * is built from its children's final ids by the same formulas as before. Returns the final
     * graph and the map from the ids resolution handed out to final ids.
     */
    finish(): { graph: WireTypeGraph; remap: (id: WireTypeId) => WireTypeId } {
        const raw = this.nodes;
        const { cyclic: rawCyclic } = stronglyConnected(raw, this.order, compareCodePoints);
        const finals = new Map<WireTypeId, WireTypeId>();
        const shapes = new Map<WireTypeId, WireShape>();
        const finalOf = (id: WireTypeId): WireTypeId => {
            const known = finals.get(id);
            if (known !== undefined) return known;
            const node = raw.get(id);
            // A dangling reference (a nominal that failed to resolve): validation already failed.
            if (!node) return id;
            const shape = node.shape;
            let out = id;
            let mapped: WireShape = shape;
            // A recursive nominal's id is fixed up front: its children refer back to it.
            if (rawCyclic.has(id) && this.provisional.has(id)) finals.set(id, id);
            if (shape.tag === 'record') {
                const fields = shape.fields.map((field) => ({
                    name: field.name,
                    type: finalOf(field.type),
                }));
                mapped = { ...shape, fields };
                if (!rawCyclic.has(id) || !this.provisional.has(id))
                    out = recordId(shape.nominalId, fields);
            } else if (shape.tag === 'union') {
                const cases = shape.cases.map((entry) => ({
                    ...entry,
                    payload: entry.payload.map(finalOf),
                }));
                mapped = { ...shape, cases };
                if (!rawCyclic.has(id) || !this.provisional.has(id))
                    out = unionId(cases, shape.nominalId);
            } else if (shape.tag === 'list') {
                const element = finalOf(shape.element);
                mapped = { tag: 'list', element };
                out = listId(element);
            } else if (shape.tag === 'vector') {
                const element = finalOf(shape.element);
                mapped = { tag: 'vector', element };
                out = vectorId(element);
            } else if (shape.tag === 'tuple') {
                const items = shape.items.map(finalOf);
                mapped = { tag: 'tuple', items };
                out = tupleId(items);
            } else if (shape.tag === 'fn') {
                const position = (at: WireFunctionPosition): WireFunctionPosition => ({
                    ...at,
                    type: finalOf(at.type),
                });
                mapped = {
                    ...shape,
                    parameters: shape.parameters.map(position),
                    result: position(shape.result),
                };
                out = functionId(mapped);
            }
            finals.set(id, out);
            shapes.set(id, mapped);
            return out;
        };
        const nodes = new Map<WireTypeId, WireTypeNode>();
        const rawFinalOrder: WireTypeId[] = [];
        for (const id of this.order) {
            const final = finalOf(id);
            if (nodes.has(final)) continue;
            nodes.set(final, { id: final, shape: shapes.get(id)! });
            rawFinalOrder.push(final);
        }
        return { graph: orderedGraph(nodes, rawFinalOrder), remap: finalOf };
    }
}

/**
 * Order a set of nodes whose ids are final: `order` is a dependency order (dependencies first,
 * recursive groups together) and equals `candidate` whenever the graph is acyclic and
 * `candidate` is already a dependency order.
 */
function orderedGraph(
    nodes: ReadonlyMap<WireTypeId, WireTypeNode>,
    candidate: readonly WireTypeId[],
): WireTypeGraph {
    const { components, cyclic } = stronglyConnected(nodes, candidate, compareCodePoints);
    return { nodes, order: components.flat(), components, cyclic };
}

type ValueState = {
    /**
     * Nominal types currently being resolved, outermost first, by their provisional id. A nominal
     * met again while still open is a recursive reference; the depth bounds distinct nesting.
     *
     * `variance` is recorded only for an instantiation over a function type. A function inside the
     * nominal's own declaration always states its effects, but one passed as a type argument may
     * be closed only as a result, so such a nominal is walked again when met the other way round.
     */
    open: readonly { readonly id: WireTypeId; readonly variance?: Variance }[];
    /** Which way values at this position cross, seen from the signature. */
    variance: Variance;
};

/** Distinct nominal types nested this deep are refused (guards runaway generic instantiation). */
const MAX_NOMINAL_DEPTH = 64;

const SCALARS: Record<string, ScalarTag> = {
    Int: 'int',
    U8: 'u8',
    U32: 'u32',
    U64: 'u64',
    Float: 'float',
    String: 'string',
    Bool: 'bool',
};

/**
 * Resolve one value type to a wire id, reporting problems at `path`. A nominal record is
 * resolved through its self-named constructor so its checked field sequence is used.
 */
function resolveValue(
    type: SemanticType,
    path: readonly string[],
    role: SignatureRole,
    nominalTypes: ReadonlyMap<string, IRNominalType>,
    imports: readonly IRScheme[],
    policy: TransferPolicy,
    builder: WireGraphBuilder,
    state: ValueState,
    /** True only for a top-level hosted-operation parameter or result. */
    allowResource: boolean,
    diagnostics: BoundaryDiagnostic[],
): WireTypeId | undefined {
    const fail = (code: string, message: string, help: string[] = []) => {
        diagnostics.push(diag(code, message, path, role.loc, help));
        return undefined;
    };

    if (state.open.length > MAX_NOMINAL_DEPTH)
        return fail(
            'boundary/type-too-deep',
            `type nesting is too deep (more than ${MAX_NOMINAL_DEPTH} distinct nominal types inside one another)`,
        );

    switch (type.tag) {
        case 'variable':
            return fail(
                'boundary/unresolved-parameter',
                'type parameter was not discharged to a concrete type',
            );
        case 'tuple': {
            if (type.items.length === 0) return builder.scalar('unit');
            if (!policy.reference)
                return fail(
                    'boundary/unsupported-tuple',
                    'tuples are not transferable; use a closed record',
                );
            // The reference interface passes the program's own tuple (a JavaScript array), so each
            // item is just another value; every independent item problem is reported.
            const items: WireTypeId[] = [];
            let complete = true;
            for (const [index, item] of type.items.entries()) {
                const resolved = resolveValue(
                    item,
                    [...path, `item ${index}`],
                    role,
                    nominalTypes,
                    imports,
                    policy,
                    builder,
                    state,
                    false,
                    diagnostics,
                );
                if (resolved === undefined) complete = false;
                else items.push(resolved);
            }
            return complete ? builder.tuple(items) : undefined;
        }
        case 'union': {
            return resolveUnion(
                type.row,
                path,
                role,
                nominalTypes,
                imports,
                policy,
                builder,
                state,
                diagnostics,
            );
        }
        case 'fn':
            if (!admitsFunctions(policy))
                return fail(
                    'boundary/function-field',
                    'function values cannot cross the foreign boundary',
                );
            return resolveFunction(
                type,
                path,
                role,
                nominalTypes,
                imports,
                policy,
                builder,
                state,
                diagnostics,
            );
        case 'needs':
            return fail(
                'boundary/unsupported-needs',
                'dependency rows cannot cross the foreign boundary',
            );
        case 'record': {
            if (type.rest)
                return fail(
                    'boundary/open-record',
                    'open record rows are not transferable; the record must be closed',
                );
            const fields: { name: string; type: WireTypeId }[] = [];
            for (const field of type.fields) {
                const resolved = resolveValue(
                    field.type,
                    [...path, `field ${JSON.stringify(field.name)}`],
                    role,
                    nominalTypes,
                    imports,
                    policy,
                    builder,
                    state,
                    false,
                    diagnostics,
                );
                if (resolved !== undefined) fields.push({ name: field.name, type: resolved });
            }
            if (fields.length !== type.fields.length) return undefined;
            return builder.record(undefined, fields);
        }
        case 'con': {
            const name = type.name;
            const scalar = SCALARS[name];
            if (scalar !== undefined) {
                if (type.args.length)
                    return fail(
                        'boundary/unsupported-type',
                        `type ${name} does not take type arguments here`,
                    );
                return builder.scalar(scalar);
            }
            if (name === 'Char')
                return fail(
                    'boundary/unsupported-type',
                    policy.reference
                        ? 'Char is not in the reference-interface subset yet'
                        : 'Char is not in the version-1 transfer subset',
                );
            if (name === 'Chan')
                return fail(
                    'boundary/resource',
                    'channel/handle resources cannot cross the foreign boundary',
                );
            if (name === 'Vector') {
                const [element] = type.args;
                if (
                    type.args.length === 1 &&
                    element?.tag === 'con' &&
                    element.name === 'U8' &&
                    !element.args.length
                )
                    return builder.scalar('bytes');
            }
            if (name === 'Option' && !policy.allowOption)
                return fail(
                    'boundary/unsupported-nominal',
                    'Option is not transferable yet; it is handled separately from lists',
                );
            if (name === 'Vector' || name === 'List') {
                if (type.args.length !== 1)
                    return fail(
                        'boundary/unsupported-type',
                        `${name} takes exactly one type argument, found ${type.args.length}`,
                    );
                // The element reports its own problems at `...[element]`; no extra list
                // diagnostic. Resources stay top-level only, and the prelude `List` never enters
                // the open stack, so `List(List(Int))` is not mistaken for a recursive nominal.
                const element = resolveValue(
                    type.args[0]!,
                    [...path, 'element'],
                    role,
                    nominalTypes,
                    imports,
                    policy,
                    builder,
                    state,
                    false,
                    diagnostics,
                );
                if (element === undefined) return undefined;
                // A reference keeps the program's container in the type's identity; the wire
                // copy folds both into one list and records the container per position.
                if (policy.reference)
                    return name === 'Vector' ? builder.vector(element) : builder.list(element);
                builder.containers.set(
                    listContainerKey(path),
                    name === 'Vector' ? 'vector' : 'list',
                );
                return builder.list(element);
            }
            const nominal = nominalTypes.get(name);
            if (!nominal)
                return fail(
                    'boundary/unsupported-type',
                    `unknown or non-transferable type ${name}`,
                );
            if (nominal.resource) {
                if (!allowResource)
                    return fail(
                        'boundary/resource-placement',
                        `resource ${name} may appear only as a top-level parameter or result of a hosted operation`,
                    );
                // The package that declares it, whichever platform is selected.
                const ownerId = declaringPackage(decodeDeclarationIdentity(name)?.sourceId);
                if (ownerId === undefined || !policy.authorizedResources.has(name))
                    return fail(
                        'boundary/resource-unauthorized',
                        `resource ${name} is not authorized by the selected platform package`,
                    );
                if (policy.abiVersion < RESOURCE_ABI_VERSION)
                    return fail(
                        'boundary/resource-abi',
                        `resource handles require boundary ABI ${RESOURCE_ABI_VERSION}`,
                    );
                return builder.resource(ownerId, name);
            }
            if (nominal.linear)
                return fail(
                    'boundary/resource',
                    'linear/resource values cannot cross the foreign boundary',
                );
            if (nominal.opaque && policy.reference) return builder.opaque(typeKey(type));
            if (nominal.opaque)
                return fail(
                    'boundary/opaque-transfer',
                    `opaque type ${name} requires an explicit checked conversion wrapper`,
                    ['Expose a checked wrapper over a public wire record'],
                );
            // The nominal's identity is its name and concrete arguments. One already open is a
            // recursive reference: it names the node being built, whose shape is not known yet.
            const identity = provisionalId(identityKey(type, policy));
            const variance = mentionsFunction(type) ? state.variance : undefined;
            if (state.open.some((entry) => entry.id === identity && entry.variance === variance)) {
                if (!policy.allowNominalSums)
                    return fail(
                        'boundary/recursive-type',
                        `recursive nominal type ${name} needs a boxed representation not supported in version 1`,
                    );
                return builder.backEdge(identity, path);
            }
            const cases = nominal.cases;
            const nextState: ValueState = {
                ...state,
                open: [...state.open, { id: identity, ...(variance ? { variance } : {}) }],
            };
            if (cases.length !== 1 || cases[0] !== name) {
                if (!policy.allowNominalSums)
                    return fail(
                        'boundary/unsupported-nominal',
                        `nominal type ${name} is not a transparent record`,
                    );
                return resolveNominalSum(
                    type,
                    cases,
                    identity,
                    path,
                    role,
                    nominalTypes,
                    imports,
                    policy,
                    builder,
                    nextState,
                    diagnostics,
                );
            }
            const payload = nominalCase(imports, type, name);
            if (!payload || payload.length !== 1)
                return fail(
                    'boundary/unsupported-nominal',
                    `nominal type ${name} has no single checked record backing`,
                );
            const [backing] = payload;
            if (!backing || backing.tag !== 'record')
                return fail(
                    'boundary/unsupported-nominal',
                    `nominal type ${name} does not wrap a closed record`,
                );
            if (backing.rest)
                return fail('boundary/open-record', `nominal record ${name} has an open row`);
            const fields: { name: string; type: WireTypeId }[] = [];
            for (const field of backing.fields) {
                const resolved = resolveValue(
                    field.type,
                    [...path, `field ${JSON.stringify(field.name)}`],
                    role,
                    nominalTypes,
                    imports,
                    policy,
                    builder,
                    nextState,
                    false,
                    diagnostics,
                );
                if (resolved !== undefined) fields.push({ name: field.name, type: resolved });
            }
            if (fields.length !== backing.fields.length) return undefined;
            return builder.record(name, fields, identity);
        }
    }
}

/**
 * Resolve a function type (decisions 4 and 6 to 8 of docs/done/ts-boundary-functions-plan.md). The
 * host calls it, or the program calls one the host wrote, with nothing in between: so its type
 * must say everything a call does, and every position follows the rules an exported entry's do.
 * Each independent problem is reported.
 */
function resolveFunction(
    type: SemanticType & { tag: 'fn' },
    path: readonly string[],
    role: SignatureRole,
    nominalTypes: ReadonlyMap<string, IRNominalType>,
    imports: readonly IRScheme[],
    policy: TransferPolicy,
    builder: WireGraphBuilder,
    state: ValueState,
    diagnostics: BoundaryDiagnostic[],
): WireTypeId | undefined {
    let failed = false;
    const fail = (
        code: string,
        message: string,
        help: readonly string[] = [],
        at: readonly string[] = path,
    ) => {
        diagnostics.push(diag(code, message, at, role.loc, help));
        failed = true;
    };
    if (policy.unattributedTasks)
        fail(
            'boundary/suspending',
            'a program that uses tasks or channels cannot pass functions to or from the host yet: its functions run on a scheduler and cannot be called directly',
        );
    if (type.capture === 'linear')
        fail(
            'boundary/function-linear',
            'a linear function must be called exactly once, which the host cannot promise; only reusable and `once` functions can cross',
        );
    const { needs, throws } = type;
    if (needs?.tag === 'variable')
        fail('boundary/unresolved-parameter', 'dependency row was not discharged');
    else if (needs)
        fail(
            'boundary/unsupported-needs',
            'a function that still needs dependencies cannot cross the foreign boundary',
        );
    if (throws?.tag === 'variable')
        fail('boundary/unresolved-parameter', 'error row was not discharged to concrete cases');
    else if (throws) {
        const cases = throws.tag === 'record' ? throws.fields.map((field) => field.name) : [];
        fail(
            'boundary/function-throws',
            `a function that can throw${cases.length ? ` ${cases.join(', ')}` : ''} cannot cross the foreign boundary yet; return the failure as data`,
        );
    }
    const effects = functionEffects(type, state.variance);
    if (!effects)
        fail(
            'boundary/function-effects',
            'a function that crosses the foreign boundary must say every effect it can have; its effect row is open',
            ['State its effects, such as `={![]}>` for none or `={!Name}>`'],
        );
    else {
        const suspending = policy.functionSuspendingEffects ?? policy.suspendingEffects;
        const blocked = effects.filter((name) => suspending.has(name));
        if (blocked.length) {
            const names = blocked.map(effectDisplayName).join(', ');
            fail(
                'boundary/suspending',
                `a function with a suspending effect is not supported: ${names}`,
                [`Suspending effects: ${names}`],
            );
        }
    }

    const resolve = (value: SemanticType, at: readonly string[], variance: Variance) =>
        resolveValue(
            value,
            at,
            role,
            nominalTypes,
            imports,
            policy,
            builder,
            { ...state, variance },
            false,
            diagnostics,
        );
    const parameters: WireFunctionPosition[] = [];
    for (const [index, argument] of type.args.entries()) {
        const at = [...path, `parameter ${index}`];
        const borrow = argument.tag === 'flow';
        if (borrow && !referenceBorrow(argument, policy)) {
            fail('boundary/lens', lensMessage(argument, policy, at), [], at);
            continue;
        }
        const resolved = borrow
            ? resolve(argument.read, at, 'both')
            : resolve(argument.value, at, flipVariance(state.variance));
        if (resolved !== undefined)
            parameters.push({
                ownership: borrow ? 'borrowed' : argument.mode === 'shared' ? 'shared' : 'owned',
                type: resolved,
            });
    }
    const resultPath = [...path, 'result'];
    if (type.result.tag === 'flow') {
        fail('boundary/lens', lensMessage(type.result, policy, resultPath), [], resultPath);
        return undefined;
    }
    const result = resolve(type.result.value, resultPath, state.variance);
    if (failed || !effects || result === undefined || parameters.length !== type.args.length)
        return undefined;
    return builder.fn({
        tag: 'fn',
        kind: type.capture === 'state' ? 'once' : 'reusable',
        effects,
        parameters,
        result: {
            ownership: type.result.mode === 'shared' ? 'shared' : 'owned',
            type: result,
        },
    });
}

/**
 * Resolve a union's row: a closed, nonempty record from case names to tuples of payload types.
 * Payloads are ordinary values (never resources) and keep the enclosing nominal recursion state;
 * independent payload problems are all reported.
 */
function resolveUnion(
    row: SemanticType,
    path: readonly string[],
    role: SignatureRole,
    nominalTypes: ReadonlyMap<string, IRNominalType>,
    imports: readonly IRScheme[],
    policy: TransferPolicy,
    builder: WireGraphBuilder,
    state: ValueState,
    diagnostics: BoundaryDiagnostic[],
): WireTypeId | undefined {
    const fail = (code: string, message: string) => {
        diagnostics.push(diag(code, message, path, role.loc));
        return undefined;
    };
    if (row.tag === 'variable')
        return fail(
            'boundary/unresolved-parameter',
            'union cases were not discharged to a concrete closed row',
        );
    if (row.tag !== 'record')
        return fail(
            'boundary/unsupported-union-row',
            'a union must be a closed record of case payloads',
        );
    if (row.rest)
        return fail('boundary/open-union', 'open union rows are not transferable; list every case');
    if (!row.fields.length)
        return fail('boundary/empty-union', 'a union with no cases is not transferable');
    const cases: WireCase[] = [];
    let failed = false;
    for (const { entry: field, discriminator } of numberCases(row.fields)) {
        const casePath = [...path, `case ${JSON.stringify(field.name)}`];
        if (field.type.tag !== 'tuple') {
            diagnostics.push(
                diag(
                    'boundary/unsupported-union-row',
                    'each union case must be a tuple of payload types',
                    casePath,
                    role.loc,
                ),
            );
            failed = true;
            continue;
        }
        const payload = resolvePayload(
            field.type.items,
            casePath,
            role,
            nominalTypes,
            imports,
            policy,
            builder,
            state,
            diagnostics,
        );
        if (payload === undefined) {
            failed = true;
            continue;
        }
        cases.push({ name: field.name, discriminator, payload });
    }
    return failed ? undefined : builder.union(cases);
}

/**
 * Resolve one case's positional payload types at `...payload <n>`. Every independent failure is
 * reported; the result is undefined when any payload failed.
 */
function resolvePayload(
    items: readonly SemanticType[],
    casePath: readonly string[],
    role: SignatureRole,
    nominalTypes: ReadonlyMap<string, IRNominalType>,
    imports: readonly IRScheme[],
    policy: TransferPolicy,
    builder: WireGraphBuilder,
    state: ValueState,
    diagnostics: BoundaryDiagnostic[],
): WireTypeId[] | undefined {
    const payload: WireTypeId[] = [];
    let failed = false;
    for (const [index, item] of items.entries()) {
        const resolved = resolveValue(
            item,
            [...casePath, `payload ${index}`],
            role,
            nominalTypes,
            imports,
            policy,
            builder,
            state,
            false,
            diagnostics,
        );
        if (resolved === undefined) failed = true;
        else payload.push(resolved);
    }
    return failed ? undefined : payload;
}

/**
 * Resolve a declared nominal sum (`type Msg = [Add(String), Done]`) onto the union wire shape.
 * Each case's payload is read from the program's checked constructors, with the type's arguments
 * filled in, and cases are ordered and numbered exactly like a structural union's. The result
 * carries the nominal's identity, so it never coincides with a structural union of the same
 * cases. `state` already includes this nominal, whose provisional id is `identity`.
 */
function resolveNominalSum(
    type: SemanticType & { tag: 'con' },
    caseNames: readonly string[],
    identity: WireTypeId,
    path: readonly string[],
    role: SignatureRole,
    nominalTypes: ReadonlyMap<string, IRNominalType>,
    imports: readonly IRScheme[],
    policy: TransferPolicy,
    builder: WireGraphBuilder,
    state: ValueState,
    diagnostics: BoundaryDiagnostic[],
): WireTypeId | undefined {
    if (!caseNames.length) {
        diagnostics.push(
            diag(
                'boundary/empty-union',
                `nominal type ${type.name} has no cases and is not transferable`,
                path,
                role.loc,
            ),
        );
        return undefined;
    }
    const cases: WireCase[] = [];
    let failed = false;
    for (const { entry, discriminator } of numberCases(caseNames.map((name) => ({ name })))) {
        const casePath = [...path, `case ${JSON.stringify(entry.name)}`];
        const items = nominalCase(imports, type, entry.name);
        if (!items) {
            diagnostics.push(
                diag(
                    'boundary/unsupported-nominal',
                    `nominal type ${type.name} has no checked constructor for case ${entry.name}`,
                    casePath,
                    role.loc,
                ),
            );
            failed = true;
            continue;
        }
        const payload = resolvePayload(
            items,
            casePath,
            role,
            nominalTypes,
            imports,
            policy,
            builder,
            state,
            diagnostics,
        );
        if (payload === undefined) failed = true;
        else cases.push({ name: entry.name, discriminator, payload });
    }
    return failed ? undefined : builder.union(cases, type.name, identity);
}

/** True when `type` is an authorized resource the package may move across the boundary. */
function authorizedResource(
    type: SemanticType,
    policy: TransferPolicy,
    nominalTypes: ReadonlyMap<string, IRNominalType>,
): boolean {
    if (type.tag !== 'con' || type.args.length) return false;
    return !!nominalTypes.get(type.name)?.resource && policy.authorizedResources.has(type.name);
}

function authorizedResourceFlow(
    flow: SemanticFlow,
    policy: TransferPolicy,
    nominalTypes: ReadonlyMap<string, IRNominalType>,
): boolean {
    return flow.tag === 'flow' && authorizedResource(flow.read, policy, nominalTypes);
}

/**
 * A call-scoped borrow of aggregate storage (`~Pt`, `~Vector(Int)`): the one lens shape the
 * reference interface (ABI 3) bridges besides a resource borrow. The callee reads and updates the
 * caller's place and the caller restores it when the call ends, so it cannot outlive the call.
 * Owned lenses (the callee ends them), constructors of lenses (no storage of their own) and
 * lenses whose write type differs from their read type stay rejected.
 */
export function referenceBorrow(flow: SemanticFlow, policy: TransferPolicy): boolean {
    return (
        policy.reference === true &&
        flow.tag === 'flow' &&
        flow.lensMode !== 'own' &&
        flow.replaceable !== false &&
        identityKey(flow.read, policy) === identityKey(flow.write, policy)
    );
}

/** Why a lens position cannot cross; the reference interface says what it would accept. */
function lensMessage(flow: SemanticFlow, policy: TransferPolicy, path: readonly string[]): string {
    if (!policy.reference) return 'lens and borrow conventions cannot cross the foreign boundary';
    if (path[path.length - 1] === 'result')
        return 'a lens result would outlive the call and cannot cross the foreign boundary';
    return flow.tag === 'flow' && flow.lensMode === 'own'
        ? 'an owned lens hands its end to the callee and cannot cross the foreign boundary; pass the owned value instead'
        : 'only a call-scoped borrow of storage (`~T`, same read and write type) can cross the foreign boundary';
}

function ownership(
    signature: SemanticType & { tag: 'fn' },
    pathPrefix: readonly string[],
    role: SignatureRole,
    policy: TransferPolicy,
    nominalTypes: ReadonlyMap<string, IRNominalType>,
    allowBorrow: boolean,
    diagnostics: BoundaryDiagnostic[],
): OwnershipModel {
    const parameters: ParameterOwnership[] = [];
    for (const [index, argument] of signature.args.entries()) {
        parameters.push(
            flowOwnership(
                argument,
                [...pathPrefix, `parameter ${index}`],
                role,
                policy,
                nominalTypes,
                allowBorrow,
                diagnostics,
            ),
        );
    }
    // A borrowed result would outlive the synchronous call, so it is never allowed.
    const result = flowOwnership(
        signature.result,
        [...pathPrefix, 'result'],
        role,
        policy,
        nominalTypes,
        false,
        diagnostics,
    );
    return { parameters, result };
}

function flowOwnership(
    flow: SemanticFlow,
    path: readonly string[],
    role: SignatureRole,
    policy: TransferPolicy,
    nominalTypes: ReadonlyMap<string, IRNominalType>,
    allowBorrow: boolean,
    diagnostics: BoundaryDiagnostic[],
): ParameterOwnership {
    if (flow.tag === 'flow') {
        if (allowBorrow && authorizedResourceFlow(flow, policy, nominalTypes)) return 'borrowed';
        if (allowBorrow && referenceBorrow(flow, policy)) return 'borrowed';
        diagnostics.push(diag('boundary/lens', lensMessage(flow, policy, path), path, role.loc));
        return 'shared';
    }
    return flow.mode === 'shared' ? 'shared' : 'owned';
}

function resolveErrors(
    row: SemanticType | undefined,
    pathPrefix: readonly string[],
    role: SignatureRole,
    nominalTypes: ReadonlyMap<string, IRNominalType>,
    imports: readonly IRScheme[],
    policy: TransferPolicy,
    builder: WireGraphBuilder,
    diagnostics: BoundaryDiagnostic[],
): ErrorRow {
    if (!row) return { cases: [] };
    if (row.tag === 'tuple' && row.items.length === 0) return { cases: [] };
    if (row.tag === 'variable') {
        diagnostics.push(
            diag(
                'boundary/unresolved-parameter',
                'error row was not discharged to concrete cases',
                [...pathPrefix, 'errors'],
                role.loc,
            ),
        );
        return { cases: [] };
    }
    if (row.tag !== 'record') {
        diagnostics.push(
            diag(
                'boundary/unsupported-error-row',
                'checked errors must be a closed record of case payloads',
                [...pathPrefix, 'errors'],
                role.loc,
            ),
        );
        return { cases: [] };
    }
    if (row.rest) {
        diagnostics.push(
            diag(
                'boundary/open-record',
                'open error rows are not transferable; list every case',
                [...pathPrefix, 'errors'],
                role.loc,
            ),
        );
        return { cases: [] };
    }
    const cases: WireCase[] = [];
    for (const { entry: field, discriminator } of numberCases(row.fields)) {
        const path = [...pathPrefix, `errors.case ${JSON.stringify(field.name)}`];
        if (field.type.tag !== 'tuple') {
            diagnostics.push(
                diag(
                    'boundary/unsupported-error-row',
                    'each error case must be a tuple of payload types',
                    path,
                    role.loc,
                ),
            );
            continue;
        }
        const payload: WireTypeId[] = [];
        for (const [index, item] of field.type.items.entries()) {
            const resolved = resolveValue(
                item,
                [...path, `payload ${index}`],
                role,
                nominalTypes,
                imports,
                policy,
                builder,
                { open: [], variance: 'result' },
                false,
                diagnostics,
            );
            if (resolved !== undefined) payload.push(resolved);
        }
        cases.push({ name: field.name, discriminator, payload });
    }
    return { cases };
}

/**
 * Validate a checked function signature for the synchronous transfer subset. Both hosted
 * operations and exported wrappers use this; only the needs diagnostic differs.
 */
export function checkSignature(
    program: CheckedProgram,
    declared: SemanticType,
    role: SignatureRole,
    policy: TransferPolicy,
): SignatureCheck {
    const diagnostics: BoundaryDiagnostic[] = [];
    const builder = new WireGraphBuilder();
    if (declared.tag !== 'fn') {
        diagnostics.push(
            diag(
                'boundary/unsupported-type',
                'boundary entries must be functions',
                ['signature'],
                role.loc,
            ),
        );
        return {
            diagnostics,
            graph: builder.finish().graph,
            containers: builder.containers,
        };
    }
    // Function types are compared and described apart from this signature, so their effect sets
    // must not refer to its other ones.
    const signature = admitsFunctions(policy) ? closeEffects(declared) : declared;
    if (signature.capture !== undefined)
        diagnostics.push(
            diag(
                'boundary/resource',
                'captured or affine function values cannot cross the foreign boundary',
                ['signature'],
                role.loc,
            ),
        );
    // Absent means the supported synchronous convention; only an explicit non-sync fails.
    if (role.convention !== undefined && role.convention !== 'sync')
        diagnostics.push(
            diag(
                'boundary/suspending',
                'suspending operations are not supported in version 1',
                ['signature'],
                role.loc,
            ),
        );
    // An entry that calls a function it is given includes that function's effects, which are closed
    // when the parameter states them. Any other set is published exactly as it was declared.
    const effects = declared.effects?.includes.length ? signature.effects : declared.effects;
    if (effects?.names.some((name) => policy.suspendingEffects.has(name)))
        diagnostics.push(
            diag(
                'boundary/suspending',
                'a suspending effect makes this signature unsupported in version 1',
                ['signature'],
                role.loc,
                [`Suspending effects: ${[...policy.suspendingEffects].join(', ')}`],
            ),
        );
    if (effects?.includes.length)
        diagnostics.push(
            diag(
                'boundary/unresolved-parameter',
                'effect parameters must be discharged before crossing the boundary',
                ['signature'],
                role.loc,
            ),
        );
    if (role.quantified?.length)
        diagnostics.push(
            diag(
                'boundary/unresolved-parameter',
                `type parameters must be discharged before export (${role.quantified.join(', ')})`,
                ['signature'],
                role.loc,
            ),
        );
    if (signature.needs)
        diagnostics.push(
            diag(
                role.role === 'wrapper' ? 'boundary/wrapper-needs' : 'boundary/unsupported-needs',
                role.role === 'wrapper'
                    ? 'an exported wrapper must not still need dependencies'
                    : 'a hosted operation must not need dependencies',
                ['signature'],
                role.loc,
            ),
        );

    const nominalTypes = new Map(
        (program.nominalTypes ?? []).map((entry) => [entry.name, entry] as const),
    );
    // Only a hosted operation may take or return a resource value, and only at the top level of
    // its signature. An exported wrapper is a foreign entry point too and gets exactly one
    // resource form: a call-scoped `~R` borrow parameter (host-owned lending, ABI 2). It can
    // never take an owned resource or return one, so the program can neither release nor keep it.
    const allowResources = role.role === 'operation';
    const allowBorrowedParameters = allowResources || role.role === 'wrapper';
    const wireParameters: WireTypeId[] = [];
    for (const [index, argument] of signature.args.entries()) {
        const path = [`parameter ${index}`];
        if (argument.tag === 'flow') {
            // A `~Resource` borrow is the one flow convention ABI 2 accepts. Any other lens
            // (including an aggregate view) still cannot cross.
            // An owned lens position (the callee takes the lens and ends it) is not a call-scoped
            // borrow; a wrapper never accepts one.
            if (
                allowBorrowedParameters &&
                !(role.role === 'wrapper' && argument.lensMode === 'own') &&
                authorizedResourceFlow(argument, policy, nominalTypes)
            ) {
                const resolved = resolveValue(
                    argument.read,
                    path,
                    role,
                    nominalTypes,
                    program.imports,
                    policy,
                    builder,
                    { open: [], variance: 'both' },
                    true,
                    diagnostics,
                );
                if (resolved !== undefined) wireParameters.push(resolved);
                continue;
            }
            if (allowBorrowedParameters && referenceBorrow(argument, policy)) {
                // A call-scoped borrow of aggregate storage (ABI 3): the host lends a place the
                // callee reads and updates, and restores it when the call ends.
                const resolved = resolveValue(
                    argument.read,
                    path,
                    role,
                    nominalTypes,
                    program.imports,
                    policy,
                    builder,
                    { open: [], variance: 'both' },
                    allowResources,
                    diagnostics,
                );
                if (resolved !== undefined) wireParameters.push(resolved);
                continue;
            }
            diagnostics.push(
                diag('boundary/lens', lensMessage(argument, policy, path), path, role.loc),
            );
            continue;
        }
        const resolved = resolveValue(
            argument.value,
            path,
            role,
            nominalTypes,
            program.imports,
            policy,
            builder,
            { open: [], variance: 'parameter' },
            allowResources,
            diagnostics,
        );
        if (resolved !== undefined) wireParameters.push(resolved);
    }
    let wireResult: WireTypeId | undefined;
    if (signature.result.tag === 'flow') {
        diagnostics.push(
            diag(
                'boundary/lens',
                'lens results cannot cross the foreign boundary',
                ['result'],
                role.loc,
            ),
        );
    } else {
        wireResult = resolveValue(
            signature.result.value,
            ['result'],
            role,
            nominalTypes,
            program.imports,
            policy,
            builder,
            { open: [], variance: 'result' },
            allowResources,
            diagnostics,
        );
    }
    const errors = resolveErrors(
        signature.throws,
        ['signature'],
        role,
        nominalTypes,
        program.imports,
        policy,
        builder,
        diagnostics,
    );
    const ownershipModel = ownership(
        signature,
        ['signature'],
        role,
        policy,
        nominalTypes,
        allowBorrowedParameters,
        diagnostics,
    );

    // Resolution handed out provisional ids; settle them into the final graph.
    const { graph, remap } = builder.finish();
    reportUnproductiveCycles(graph, builder.backEdges, role, diagnostics);
    // Only with every parameter and the operation's own effects known, so that paths and names are.
    if (
        role.role === 'operation' &&
        admitsFunctions(policy) &&
        wireParameters.length === signature.args.length &&
        !effects?.includes.length
    )
        reportHiddenEffects(
            graph,
            wireParameters.map(remap),
            new Set(effects?.names),
            role,
            diagnostics,
        );
    const wire =
        wireResult !== undefined && wireParameters.length === signature.args.length
            ? { parameters: wireParameters.map(remap), result: remap(wireResult) }
            : undefined;
    return {
        diagnostics,
        signature: declared,
        wire,
        ownership: ownershipModel,
        errors: {
            cases: errors.cases.map((entry) => ({
                ...entry,
                payload: entry.payload.map(remap),
            })),
        },
        effects,
        graph,
        containers: builder.containers,
    };
}

/**
 * A cycle needs a way out. In a recursive group where no value can be built (`type T = {next:
 * T}`, `type U = [Only(U)]`, or a group whose every union case leads back into it), no host or
 * program value exists to transfer. Reported once per group, at the position that closed it.
 */
function reportUnproductiveCycles(
    graph: WireTypeGraph,
    backEdges: ReadonlyMap<WireTypeId, readonly string[]>,
    role: SignatureRole,
    diagnostics: BoundaryDiagnostic[],
): void {
    if (!graph.cyclic.size) return;
    const empty = uninhabitedNodes(graph.nodes);
    for (const component of graph.components) {
        if (!component.some((id) => graph.cyclic.has(id) && empty.has(id))) continue;
        const closing = component.find((id) => backEdges.has(id));
        const shape = closing === undefined ? undefined : graph.nodes.get(closing)?.shape;
        const name =
            shape && (shape.tag === 'record' || shape.tag === 'union')
                ? shape.nominalId
                : undefined;
        diagnostics.push(
            diag(
                'boundary/recursive-type',
                `recursive type${
                    name === undefined ? '' : ` ${name}`
                } has no case without recursion, so no finite value exists`,
                closing === undefined ? ['signature'] : backEdges.get(closing)!,
                role.loc,
                [
                    'Give the type a case that does not contain itself, such as an empty list or a nullary case',
                ],
            ),
        );
    }
}

/**
 * A hosted operation may call any function it receives, so its own effects must cover theirs
 * (decision 8). It receives the functions in its parameters at any depth, what those return, and
 * what they pass to a function the host gives them; a function it supplies itself is not one.
 * An opaque value is not looked into: the host cannot call what it cannot see.
 */
function reportHiddenEffects(
    graph: WireTypeGraph,
    parameters: readonly WireTypeId[],
    declared: ReadonlySet<string>,
    role: SignatureRole,
    diagnostics: BoundaryDiagnostic[],
): void {
    const seen = { received: new Set<WireTypeId>(), supplied: new Set<WireTypeId>() };
    const visit = (id: WireTypeId, path: readonly string[], received: boolean): void => {
        const visited = received ? seen.received : seen.supplied;
        const shape = graph.nodes.get(id)?.shape;
        if (!shape || visited.has(id)) return;
        visited.add(id);
        switch (shape.tag) {
            case 'record':
                for (const field of shape.fields)
                    visit(field.type, [...path, `field ${JSON.stringify(field.name)}`], received);
                return;
            case 'union':
                for (const entry of shape.cases)
                    entry.payload.forEach((payload, index) =>
                        visit(
                            payload,
                            [...path, `case ${JSON.stringify(entry.name)}`, `payload ${index}`],
                            received,
                        ),
                    );
                return;
            case 'list':
            case 'vector':
                return visit(shape.element, [...path, 'element'], received);
            case 'tuple':
                return shape.items.forEach((item, index) =>
                    visit(item, [...path, `item ${index}`], received),
                );
            case 'fn': {
                const hidden = received ? shape.effects.filter((name) => !declared.has(name)) : [];
                if (hidden.length) {
                    const names = hidden.map(effectDisplayName).join(', ');
                    diagnostics.push(
                        diag(
                            'boundary/hidden-effects',
                            `the hosted operation receives a function with effects it does not declare: ${names}`,
                            path,
                            role.loc,
                            [`Add ${names} to the effects of the hosted operation`],
                        ),
                    );
                }
                shape.parameters.forEach((parameter, index) =>
                    visit(parameter.type, [...path, `parameter ${index}`], !received),
                );
                return visit(shape.result.type, [...path, 'result'], received);
            }
            default:
                return;
        }
    };
    parameters.forEach((id, index) => visit(id, [`parameter ${index}`], true));
}

/** Readable source spelling of an effect identity (`Console.Stdout`). */
const effectDisplayName = (identity: string): string =>
    decodeDeclarationIdentity(identity)?.path.join('.') ?? identity;

/**
 * Merge per-signature graphs, keeping dependency order and dropping duplicate nodes. Final ids
 * do not depend on which signature reached a node, so the same type is one node here.
 */
export function mergeWireGraphs(graphs: readonly WireTypeGraph[]): WireTypeGraph {
    const nodes = new Map<WireTypeId, WireTypeNode>();
    const order: WireTypeId[] = [];
    for (const graph of graphs) {
        for (const id of graph.order) {
            if (nodes.has(id)) continue;
            const node = graph.nodes.get(id);
            if (!node) continue;
            nodes.set(id, node);
            order.push(id);
        }
    }
    return orderedGraph(nodes, order);
}

/** Canonical identity of a checked type, for tests and diagnostics. */
export const canonicalTypeKey = typeKey;
