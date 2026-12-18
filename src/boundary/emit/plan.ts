// Compile the validated boundary and derive the plain marshalling plans the backends consume.
// This is a pure function: it optimizes/specializes/lowers the checked program deterministically.
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import type { OptimizedProgram } from '@/src/optimized-ir/optimized-ir.ts';
import { compileOptimizedConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import type { ConcreteField, ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import {
    BRIDGE_VERSION,
    type WasmBoundary,
    type WasmBoundaryEntry,
    type WasmBoundaryHost,
    type WasmWireDefinition,
    type WasmWireType,
    type WasmWireUnion,
    type WasmWireValue,
} from '@/src/backends/wasm/bridge.ts';
import type { SemanticType } from '@/src/frontend/elaborated.ts';
import type {
    BoundaryErrorCasePlan,
    BoundaryErrorPlan,
    BoundarySignaturePlan,
    CBoundaryExportPlan,
    CBoundaryHostPlan,
    CBoundaryOptions,
    GoBoundaryExportPlan,
    GoBoundaryHostPlan,
    GoBoundaryOptions,
    ReferenceBoundaryPlan,
    ReferenceCasePlan,
    ReferenceCallPlan,
    ReferenceDeclarationPlan,
    ReferenceErrorPlan,
    ReferenceFieldPlan,
    ReferenceSignaturePlan,
    ReferenceTypePlan,
    ReferenceValuePlan,
    TsBoundaryOptions,
    TsRecordPlan,
    TsUnionAlias,
    TsUnionPlan,
    WireAggregatePlan,
    WireFieldPlan,
    WireListPlan,
    WireRecordPlan,
    WireUnionAlias,
    WireUnionPlan,
    WireValuePlan,
} from '@/src/backend/boundary-plan.ts';
import {
    LM_WIRE_MAX_DEPTH,
    cUnionNames,
    cUnionTypeName,
    encodeCaseIdentifier,
    goRecordTypeName,
    goUnionNames,
    goUnionTypeName,
    mapConcreteCase,
    tsRecordTypeName,
    tsUnionNames,
    tsUnionTypeName,
    tsUnionTypeText,
} from '@/src/backend/boundary-wire.ts';
import { stableHash } from '@/src/stable-hash.ts';
import { canonicalJson } from '../fingerprint.ts';
import { compareCodePoints } from '../../core/text.ts';
import {
    REFERENCE_HELPER_API_VERSION,
    REFERENCE_LAYOUT_VERSION,
    isReferenceAbi,
    listContainerKey,
} from '../types.ts';
import { wireChildren } from '../wire-graph.ts';
import type {
    ErrorRow,
    ListContainers,
    ValidatedBoundary,
    ValidatedOperation,
    ValidatedWrapper,
    WireShape,
    WireTypeId,
} from '../types.ts';
import type { EmitOptions } from './types.ts';

/** Sort record field names exactly as the compiler's record erasure does (`<` order). */
const concreteOrder = (names: readonly string[]): string[] =>
    [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

const utf8Hex = (text: string): string =>
    [...new TextEncoder().encode(text)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

const wireFingerprint = (shape: WireShape): string => {
    if (shape.tag === 'resource')
        return stableHash(
            canonicalJson({
                kind: 'resource',
                ownerId: shape.ownerId,
                identity: shape.identity,
            }),
        );
    if (shape.tag === 'union')
        return stableHash(
            canonicalJson({
                kind: 'union',
                ...(shape.nominalId !== undefined ? { nominalId: shape.nominalId } : {}),
                cases: shape.cases.map((entry) => [entry.name, entry.discriminator, entry.payload]),
            }),
        );
    if (shape.tag === 'list')
        return stableHash(canonicalJson({ kind: 'list', element: shape.element }));
    if (shape.tag === 'vector')
        return stableHash(canonicalJson({ kind: 'vector', element: shape.element }));
    if (shape.tag === 'tuple')
        return stableHash(canonicalJson({ kind: 'tuple', items: shape.items }));
    if (shape.tag === 'opaque')
        return stableHash(canonicalJson({ kind: 'opaque', nominalId: shape.nominalId }));
    if (shape.tag !== 'record') return stableHash(canonicalJson({ kind: shape.tag }));
    return stableHash(
        canonicalJson({
            kind: 'record',
            nominalId: shape.nominalId ?? null,
            fields: shape.fields.map((field) => [field.name, field.type]),
        }),
    );
};

/**
 * Where a plan is being built: the validation path of the position and the signature's list
 * containers. Without a site (the aggregate declaration walk) every list is a placeholder
 * `'list'`, because declarations depend only on fingerprints.
 */
type PlanSite = {
    readonly path: readonly string[];
    readonly containers: ListContainers | undefined;
};

/**
 * A plan that depends on its signature position: it holds a list (whose container is a position
 * fact) or a `ref` (whose first expansion is recorded against the position). Such a plan is not
 * reused across positions.
 */
const positional = (plan: WireValuePlan): boolean => {
    switch (plan.kind) {
        case 'list':
        case 'ref':
            return true;
        case 'record':
            return plan.fields.some((field) => positional(field.plan));
        case 'union':
            return plan.cases.some((entry) => entry.payload.some(positional));
        default:
            return false;
    }
};

/** A recursive nominal a signature walk named, to expand where the resolver first walked it. */
type PendingDefinition = {
    readonly id: WireTypeId;
    readonly site: PlanSite;
    /** Recursive nominals open at that position, before this one. */
    readonly open: ReadonlySet<WireTypeId>;
};

const NONE: ReadonlySet<WireTypeId> = new Set();

class WirePlans {
    /** Context-free plans: built without a site, or with no list or ref (from any site). */
    private readonly cache = new Map<WireTypeId, WireValuePlan>();
    /** Index of each node's strongly connected component, for nodes on a cycle only. */
    private readonly component = new Map<WireTypeId, number>();
    /**
     * The first expansion of each recursive nominal built at a signature position, by fingerprint.
     * It carries that position's list containers (a recursive nominal's lists use the same
     * containers wherever it appears, because they come from its declaration).
     */
    private readonly definitions = new Map<string, WireRecordPlan | WireUnionPlan>();
    private readonly pending: PendingDefinition[] = [];
    constructor(private readonly graph: ValidatedBoundary['wireTypes']) {
        // A copy plan cannot describe the reference interface's shapes (tuples, vectors, opaque
        // nominals); `planReferenceBoundary` is the plan for an ABI 3 boundary.
        for (const node of graph.nodes.values())
            if (
                node.shape.tag === 'tuple' ||
                node.shape.tag === 'vector' ||
                node.shape.tag === 'opaque'
            )
                throw Error(
                    `A ${node.shape.tag} has no wire plan; plan a reference-interface boundary with planReferenceBoundary`,
                );
        graph.components.forEach((members, index) => {
            for (const member of members)
                if (graph.cyclic.has(member)) this.component.set(member, index);
        });
    }

    private isNominal(id: WireTypeId): boolean {
        const shape = this.graph.nodes.get(id)?.shape;
        return (shape?.tag === 'record' || shape?.tag === 'union') && shape.nominalId !== undefined;
    }

    /** Is `child` reached from `parent` through a back-reference (see `WireRefPlan`)? */
    private isRef(parent: WireTypeId | undefined, child: WireTypeId): boolean {
        if (parent === undefined || !this.graph.cyclic.has(child) || !this.isNominal(child))
            return false;
        return this.component.get(parent) === this.component.get(child);
    }

    /**
     * A plan's only context-dependent part is each list's `container`, which comes from the
     * signature position (validation path) rather than the shared wire graph. Plans that contain
     * a list are therefore rebuilt per position and cached only when built without a site.
     */
    plan(id: WireTypeId, site?: PlanSite): WireValuePlan {
        return this.build(id, site, undefined, NONE);
    }

    private build(
        id: WireTypeId,
        site: PlanSite | undefined,
        parent: WireTypeId | undefined,
        open: ReadonlySet<WireTypeId>,
    ): WireValuePlan {
        const node = this.graph.nodes.get(id);
        if (!node) throw Error(`Missing wire type ${id}`);
        const fingerprint = wireFingerprint(node.shape);
        if (this.isRef(parent, id)) {
            // The resolver walks a recursive nominal once per position and not again below itself,
            // so the first expansion is queued unless the nominal is already open here.
            if (site && !open.has(id) && !this.definitions.has(fingerprint))
                this.pending.push({ id, site, open });
            return { kind: 'ref', fingerprint, target: node.shape.tag as 'record' | 'union' };
        }
        const cached = this.cache.get(id);
        if (cached && (site === undefined || !positional(cached))) return cached;
        const recursive = this.graph.cyclic.has(id);
        const inside = recursive && this.isNominal(id) ? new Set([...open, id]) : open;
        const child = (...segments: string[]): PlanSite | undefined =>
            site && { path: [...site.path, ...segments], containers: site.containers };
        let value: WireValuePlan;
        if (node.shape.tag === 'list') {
            const list: WireListPlan = {
                kind: 'list',
                fingerprint,
                container: (site?.containers?.get(listContainerKey(site.path)) ?? 'list') as
                    | 'list'
                    | 'vector',
                element: this.build(node.shape.element, child('element'), id, inside),
            };
            value = list;
        } else if (node.shape.tag === 'union') {
            value = {
                kind: 'union',
                fingerprint,
                ...(recursive ? { recursive: true as const } : {}),
                cases: node.shape.cases.map((entry) => ({
                    name: entry.name,
                    discriminator: entry.discriminator,
                    ident: encodeCaseIdentifier(entry.name),
                    payload: entry.payload.map((payload, index) =>
                        this.build(
                            payload,
                            child(`case ${JSON.stringify(entry.name)}`, `payload ${index}`),
                            id,
                            inside,
                        ),
                    ),
                })),
            };
        } else if (
            node.shape.tag === 'tuple' ||
            node.shape.tag === 'vector' ||
            node.shape.tag === 'opaque'
        ) {
            throw Error(`A ${node.shape.tag} has no wire plan`);
        } else if (node.shape.tag !== 'record') {
            value = { kind: node.shape.tag, fingerprint };
        } else {
            const order = concreteOrder(node.shape.fields.map((field) => field.name));
            const fields: WireFieldPlan[] = node.shape.fields.map((field) => ({
                name: field.name,
                hex: utf8Hex(field.name),
                concreteIndex: order.indexOf(field.name),
                plan: this.build(
                    field.type,
                    child(`field ${JSON.stringify(field.name)}`),
                    id,
                    inside,
                ),
            }));
            value = {
                kind: 'record',
                fingerprint,
                ...(recursive ? { recursive: true as const } : {}),
                ...(node.shape.tag === 'record' && node.shape.nominalId !== undefined
                    ? { nominal: node.shape.nominalId }
                    : {}),
                fields,
            };
        }
        if (site === undefined || !positional(value)) this.cache.set(id, value);
        if (
            site &&
            recursive &&
            this.isNominal(id) &&
            (value.kind === 'record' || value.kind === 'union') &&
            !this.definitions.has(fingerprint)
        )
            this.definitions.set(fingerprint, value);
        return value;
    }

    /** Expand every recursive nominal a signature walk referred to but did not expand itself. */
    private settle(): void {
        for (let item = this.pending.shift(); item; item = this.pending.shift())
            if (!this.definitions.has(wireFingerprint(this.graph.nodes.get(item.id)!.shape)))
                this.build(item.id, item.site, undefined, item.open);
    }

    /** The first expansion of the recursive nominal with this fingerprint, if any position has it. */
    definition(fingerprint: string): WireRecordPlan | WireUnionPlan | undefined {
        this.settle();
        return this.definitions.get(fingerprint);
    }

    /**
     * Every record, union and list, in the graph's single dependency order (an aggregate follows
     * all it contains), so a record of lists, a list of unions and a union of records all declare
     * validly. A recursive component is ordered by its by-value edges (every other child first;
     * a list's element and a `ref` do not count, they sit behind a pointer), with members visited
     * in id order so the result does not depend on which signature reached the component. Call
     * after building the signature plans: a recursive nominal's entry is its first expansion at a
     * signature position, which holds that position's list containers. Checked-error
     * declarations are separate and follow this sequence.
     */
    aggregates(): WireAggregatePlan[] {
        this.settle();
        return this.graph.components
            .flatMap((members) =>
                members.some((member) => this.graph.cyclic.has(member))
                    ? this.definitionOrder(members)
                    : members,
            )
            .map((id) => {
                const plan = this.plan(id);
                return (plan.kind === 'record' || plan.kind === 'union') && plan.recursive
                    ? (this.definitions.get(plan.fingerprint) ?? plan)
                    : plan;
            })
            .filter(
                (plan): plan is WireAggregatePlan =>
                    plan.kind === 'record' || plan.kind === 'union' || plan.kind === 'list',
            );
    }

    /** Postorder over by-value edges inside one recursive component (a DAG, see `isRef`). */
    private definitionOrder(members: readonly WireTypeId[]): WireTypeId[] {
        const inside = new Set(members);
        const seen = new Set<WireTypeId>();
        const out: WireTypeId[] = [];
        const visit = (id: WireTypeId): void => {
            if (seen.has(id)) return;
            seen.add(id);
            const shape = this.graph.nodes.get(id)!.shape;
            if (shape.tag !== 'list')
                for (const next of wireChildren(shape))
                    if (inside.has(next) && !this.isRef(id, next)) visit(next);
            out.push(id);
        };
        members.forEach(visit);
        return out;
    }
}

const errorFingerprint = (cases: readonly BoundaryErrorCasePlan[]): string =>
    stableHash(
        canonicalJson({
            cases: cases.map((entry) => ({
                name: entry.name,
                discriminator: entry.discriminator,
                payload: entry.payload.map((payload) =>
                    payload.kind === 'record'
                        ? { kind: 'record', fingerprint: payload.fingerprint }
                        : { kind: payload.kind, fingerprint: payload.fingerprint },
                ),
            })),
        }),
    );

function errorPlan(
    row: ErrorRow,
    wires: WirePlans,
    containers: ListContainers | undefined,
): BoundaryErrorPlan {
    const cases: BoundaryErrorCasePlan[] = row.cases.map((entry) => ({
        name: entry.name,
        discriminator: entry.discriminator,
        payload: entry.payload.map((id, index) =>
            wires.plan(id, {
                path: [
                    'signature',
                    `errors.case ${JSON.stringify(entry.name)}`,
                    `payload ${index}`,
                ],
                containers,
            }),
        ),
    }));
    return { fingerprint: errorFingerprint(cases), cases };
}

function signaturePlan(
    wire: { parameters: readonly WireTypeId[]; result: WireTypeId },
    errors: ErrorRow,
    wires: WirePlans,
    containers: ListContainers | undefined,
): BoundarySignaturePlan {
    return {
        parameters: wire.parameters.map((id, index) =>
            wires.plan(id, { path: [`parameter ${index}`], containers }),
        ),
        result: wires.plan(wire.result, { path: ['result'], containers }),
        errors: errorPlan(errors, wires, containers),
    };
}

/** Readable suffix from a foreign symbol; `host_`/`app_` are conventional prefixes. */
function suffixOf(symbol: string, role: 'host' | 'export'): string {
    const prefix = role === 'host' ? 'host_' : 'app_';
    return symbol.startsWith(prefix) && symbol.length > prefix.length
        ? symbol.slice(prefix.length)
        : symbol;
}

function unique(base: string, taken: Set<string>, separator = '_'): string {
    if (!taken.has(base)) {
        taken.add(base);
        return base;
    }
    for (let n = 2; ; n++) {
        const candidate = `${base}${separator}${n}`;
        if (!taken.has(candidate)) {
            taken.add(candidate);
            return candidate;
        }
    }
}

const goPascal = (suffix: string): string =>
    suffix
        .split(/[^A-Za-z0-9]+/)
        .filter(Boolean)
        .map((part) => part[0]!.toUpperCase() + part.slice(1))
        .join('');

const goWireType = (plan: WireValuePlan): string => {
    switch (plan.kind) {
        case 'unit':
            return 'struct{}';
        case 'bool':
            return 'bool';
        case 'u8':
            return 'uint8';
        case 'u32':
            return 'uint32';
        case 'int':
            return 'int64';
        case 'u64':
            return 'uint64';
        case 'float':
            return 'float64';
        case 'string':
            return 'string';
        case 'bytes':
            return '[]byte';
        case 'resource':
            return 'uint64';
        case 'record':
            return goRecordTypeName(plan.fingerprint);
        case 'union':
            return goUnionNames(plan).type;
        case 'ref':
            return plan.target === 'union'
                ? goUnionTypeName(plan.fingerprint)
                : goRecordTypeName(plan.fingerprint);
        case 'list':
            return `[]${goWireType(plan.element)}`;
    }
};

const goErrorType = (plan: BoundaryErrorPlan): string =>
    plan.cases.length ? `LmE_${plan.fingerprint}` : 'struct{}';

const cErrorType = (plan: BoundaryErrorPlan): string | null =>
    plan.cases.length ? `lm_e_${plan.fingerprint}` : null;

/** A signature position whose wire value is directly a union. */
type AliasSite = {
    readonly symbol: string;
    readonly base: string;
    readonly role: 'parameter' | 'result';
    readonly index?: number;
    readonly plan: WireUnionPlan;
};

const aliasSites = (
    symbol: string,
    base: string,
    signature: BoundarySignaturePlan,
): AliasSite[] => [
    ...signature.parameters.flatMap((plan, index): AliasSite[] =>
        plan.kind === 'union' ? [{ symbol, base, role: 'parameter', index, plan }] : [],
    ),
    ...(signature.result.kind === 'union'
        ? [{ symbol, base, role: 'result', plan: signature.result } as AliasSite]
        : []),
];

/**
 * Claim a readable alias per site. A candidate is accepted only when neither it nor any name
 * derived from it (constructors, helpers, tags) is already reserved, so a case named `outcome`
 * cannot shadow an unrelated generated type. Otherwise a numeric suffix is appended.
 */
function claimAliases(
    sites: readonly AliasSite[],
    reserved: Set<string>,
    suffix: (site: AliasSite) => string,
    separator: string,
    derived: (plan: WireUnionPlan, name: string) => readonly string[],
): WireUnionAlias[] {
    return sites.map((site) => {
        const stem = `${site.base}${suffix(site)}`;
        for (let n = 1; ; n++) {
            const name = n === 1 ? stem : `${stem}${separator}${n}`;
            const names = derived(site.plan, name);
            if (names.some((candidate) => reserved.has(candidate))) continue;
            names.forEach((candidate) => reserved.add(candidate));
            return {
                symbol: site.symbol,
                role: site.role,
                ...(site.index !== undefined ? { index: site.index } : {}),
                fingerprint: site.plan.fingerprint,
                name,
            };
        }
    });
}

const cDerived = (plan: WireUnionPlan, name: string): string[] => {
    const names = cUnionNames(plan, name);
    return [
        names.type,
        ...names.cases.flatMap((entry) => [entry.tag, entry.constructor, entry.is, entry.get]),
    ];
};
const goDerived = (plan: WireUnionPlan, name: string): string[] => {
    const names = goUnionNames(plan, name);
    return [
        names.type,
        ...names.cases.flatMap((entry) => [entry.tag, entry.constructor, entry.is, entry.get]),
    ];
};
const tsDerived = (plan: WireUnionPlan, name: string): string[] => {
    const names = tsUnionNames(plan, name);
    return [names.name, names.is, names.tags];
};

/** Reserve every union's fingerprint-based API names for one backend. */
const reserveUnionNames = (
    reserved: Set<string>,
    aggregates: readonly WireAggregatePlan[],
    derived: (plan: WireUnionPlan, name: string) => readonly string[],
    typeName: (fingerprint: string) => string,
): void => {
    for (const aggregate of aggregates)
        if (aggregate.kind === 'union')
            derived(aggregate, typeName(aggregate.fingerprint)).forEach((name) =>
                reserved.add(name),
            );
};

/** Suffix of a readable alias: `_arg0`/`_result` in C, `Arg0`/`Result` in Go and TypeScript. */
const aliasSuffix = (site: AliasSite, argument: string, result: string): string =>
    site.role === 'result' ? result : `${argument}${site.index}`;

/**
 * Plan the TypeScript profile's generated public union API from the wire graph alone. The
 * TypeScript profile never concretely lowers a boundary, so this is independent of
 * `compileBoundary`; it spells the same readable aliases the Go bindings use.
 */
export function planTsBoundary(boundary: ValidatedBoundary): TsBoundaryOptions {
    if (isReferenceAbi(boundary.abiVersion))
        throw Error('Boundary ABI 3 passes runtime values by reference; use planReferenceBoundary');
    const wires = new WirePlans(boundary.wireTypes);
    const taken = new Set<string>();
    const exports = boundary.roots.map((root) => ({
        symbol: root.binding.symbol,
        base: unique(`Lm${goPascal(suffixOf(root.binding.symbol, 'export'))}`, taken, ''),
        signature: signaturePlan(root.wire, root.errors, wires, root.containers),
    }));
    const hosts = boundary.operations.map((operation) => ({
        definition: operation.id,
        symbol: operation.binding.symbol,
        base: unique(`Lm${goPascal(suffixOf(operation.binding.symbol, 'host'))}`, taken, ''),
        signature: signaturePlan(operation.wire, operation.errors, wires, operation.containers),
    }));
    // After every signature: a recursive nominal's entry is its first expansion at a position.
    const aggregates = wires.aggregates();
    const unions: TsUnionPlan[] = aggregates.flatMap((aggregate) => {
        if (aggregate.kind !== 'union') return [];
        const names = tsUnionNames(aggregate);
        return [
            {
                fingerprint: aggregate.fingerprint,
                plan: aggregate,
                name: names.name,
                is: names.is,
                tags: names.tags,
                typeText: tsUnionTypeText(aggregate),
                cases: names.cases.map((entry) => ({
                    name: entry.name,
                    discriminator: entry.discriminator,
                    key: entry.key,
                    objectType: entry.objectType,
                })),
            },
        ];
    });
    const records: TsRecordPlan[] = aggregates.flatMap((aggregate) =>
        aggregate.kind === 'record' && aggregate.recursive
            ? [
                  {
                      fingerprint: aggregate.fingerprint,
                      plan: aggregate,
                      name: tsRecordTypeName(aggregate.fingerprint),
                  },
              ]
            : [],
    );
    const reserved = new Set<string>(taken);
    reserveUnionNames(reserved, aggregates, tsDerived, tsUnionTypeName);
    const sites = [...exports, ...hosts].flatMap((entry) =>
        aliasSites(entry.symbol, entry.base, entry.signature),
    );
    const unionAliases: TsUnionAlias[] = claimAliases(
        sites,
        reserved,
        (site) => aliasSuffix(site, 'Arg', 'Result'),
        '',
        tsDerived,
    ).map((alias) => ({ ...alias, target: tsUnionTypeName(alias.fingerprint) }));
    return {
        aggregates,
        unions,
        records,
        unionAliases,
        hosts: hosts.map(({ definition, symbol, signature }) => ({
            definition,
            symbol,
            signature,
        })),
        exports: exports.map(({ symbol, signature }) => ({ symbol, signature })),
    };
}

/**
 * Derives the reference interface's types from the wire graph. A plan depends only on the type, so
 * every node is planned once, whatever position reached it. A declared nominal is always a
 * `named` use, which is where recursion ends: Laminar has no structural recursive types, so every
 * cycle passes through one and no plan is ever expanded below itself.
 */
class ReferencePlans {
    private readonly cache = new Map<WireTypeId, ReferenceTypePlan>();
    constructor(private readonly graph: ValidatedBoundary['wireTypes']) {}

    private shapeOf(id: WireTypeId): WireShape {
        const node = this.graph.nodes.get(id);
        if (!node) throw Error(`Missing wire type ${id}`);
        return node.shape;
    }

    plan(id: WireTypeId): ReferenceTypePlan {
        const known = this.cache.get(id);
        if (known) return known;
        const shape = this.shapeOf(id);
        const fingerprint = wireFingerprint(shape);
        let plan: ReferenceTypePlan;
        switch (shape.tag) {
            case 'resource':
                plan = {
                    kind: 'resource',
                    fingerprint,
                    ownerId: shape.ownerId,
                    identity: shape.identity,
                };
                break;
            case 'tuple':
                plan = {
                    kind: 'tuple',
                    fingerprint,
                    items: shape.items.map((item) => this.plan(item)),
                };
                break;
            case 'list':
            case 'vector':
                plan = { kind: shape.tag, fingerprint, element: this.plan(shape.element) };
                break;
            case 'opaque':
                plan = {
                    kind: 'named',
                    fingerprint,
                    declaration: 'opaque',
                    nominal: shape.nominalId,
                };
                break;
            case 'record':
                plan =
                    shape.nominalId !== undefined
                        ? {
                              kind: 'named',
                              fingerprint,
                              declaration: 'record',
                              nominal: shape.nominalId,
                          }
                        : { kind: 'record', fingerprint, fields: this.fields(shape.fields) };
                break;
            case 'union':
                plan =
                    shape.nominalId !== undefined
                        ? {
                              kind: 'named',
                              fingerprint,
                              declaration: 'union',
                              nominal: shape.nominalId,
                          }
                        : { kind: 'union', fingerprint, cases: this.cases(shape.cases) };
                break;
            default:
                plan = { kind: shape.tag, fingerprint };
        }
        this.cache.set(id, plan);
        return plan;
    }

    private fields(fields: readonly { name: string; type: WireTypeId }[]): ReferenceFieldPlan[] {
        return fields.map((field) => ({ name: field.name, plan: this.plan(field.type) }));
    }

    private cases(
        cases: readonly { name: string; payload: readonly WireTypeId[] }[],
    ): ReferenceCasePlan[] {
        return cases.map((entry) => ({
            name: entry.name,
            tag: entry.name,
            payload: entry.payload.map((payload) => this.plan(payload)),
        }));
    }

    /** Every declared nominal in the graph, sorted by name and fingerprint. */
    declarations(): ReferenceDeclarationPlan[] {
        const out: ReferenceDeclarationPlan[] = [];
        for (const [id, node] of this.graph.nodes) {
            const shape = node.shape;
            const fingerprint = wireFingerprint(shape);
            const recursive = this.graph.cyclic.has(id) ? { recursive: true as const } : {};
            if (shape.tag === 'opaque')
                out.push({ kind: 'opaque', fingerprint, nominal: shape.nominalId });
            else if (shape.tag === 'record' && shape.nominalId !== undefined)
                out.push({
                    kind: 'record',
                    fingerprint,
                    nominal: shape.nominalId,
                    tag: shape.nominalId,
                    ...recursive,
                    fields: this.fields(shape.fields),
                });
            else if (shape.tag === 'union' && shape.nominalId !== undefined)
                out.push({
                    kind: 'union',
                    fingerprint,
                    nominal: shape.nominalId,
                    ...recursive,
                    cases: this.cases(shape.cases),
                });
        }
        return out.sort(
            (a, b) =>
                compareCodePoints(a.nominal, b.nominal) ||
                compareCodePoints(a.fingerprint, b.fingerprint),
        );
    }

    value(mode: ReferenceValuePlan['mode'], id: WireTypeId): ReferenceValuePlan {
        return { mode, plan: this.plan(id) };
    }

    errors(row: ErrorRow): ReferenceErrorPlan {
        const cases = row.cases.map((entry) => ({
            name: entry.name,
            payload: entry.payload.map((payload) => this.plan(payload)),
        }));
        return {
            fingerprint: stableHash(
                canonicalJson({
                    cases: cases.map((entry) => ({
                        name: entry.name,
                        payload: entry.payload.map((payload) => payload.fingerprint),
                    })),
                }),
            ),
            cases,
        };
    }

    signature(entry: ValidatedOperation | ValidatedWrapper): ReferenceSignaturePlan {
        return {
            parameters: entry.wire.parameters.map((id, index) =>
                this.value(entry.ownership.parameters[index]!, id),
            ),
            result: this.value(entry.ownership.result, entry.wire.result),
            errors: this.errors(entry.errors),
        };
    }
}

/**
 * Plan the TypeScript reference interface (ABI 3) of a validated boundary: what the host sees for
 * each exported wrapper and hosted operation, derived from the checked types and the runtime
 * layouts alone. It is pure and deterministic (declarations are sorted, signatures keep the
 * validated order) and imposes no wire-style copy or validation on any type. Emission of the
 * declarations and bindings from this plan is separate.
 */
export function planReferenceBoundary(boundary: ValidatedBoundary): ReferenceBoundaryPlan {
    if (!isReferenceAbi(boundary.abiVersion))
        throw Error(
            `Boundary ABI ${boundary.abiVersion} has no reference interface; plan it with planTsBoundary`,
        );
    const plans = new ReferencePlans(boundary.wireTypes);
    const call = (
        definition: string,
        symbol: string,
        entry: ValidatedOperation | ValidatedWrapper,
    ): ReferenceCallPlan => ({ definition, symbol, signature: plans.signature(entry) });
    return {
        abiVersion: boundary.abiVersion,
        layoutVersion: REFERENCE_LAYOUT_VERSION,
        helperApiVersion: REFERENCE_HELPER_API_VERSION,
        declarations: plans.declarations(),
        exports: boundary.roots.map((root) => call(root.definition, root.binding.symbol, root)),
        hosts: boundary.operations.map((operation) =>
            call(operation.id, operation.binding.symbol, operation),
        ),
    };
}

type LoweredConcreteBoundary = {
    readonly optimized: OptimizedProgram;
    readonly concrete: ConcreteProgram;
};

export type CompiledBoundary = LoweredConcreteBoundary & {
    readonly c: CBoundaryOptions;
    readonly go: GoBoundaryOptions;
};

/**
 * Data parameters are ordinary values. The one lens a wrapper accepts is a call-scoped borrow of
 * a resource (host-owned lending), a thin lens over the one-case resource cell the entry makes.
 */
const wrapperParameters = (
    signature: SemanticType,
): ({ kind: 'data' } | { kind: 'lens'; topology: { kind: 'thin' } })[] => {
    if (signature.tag !== 'fn') throw Error('A boundary wrapper must be a function');
    return signature.args.map((argument) =>
        argument.tag === 'flow'
            ? { kind: 'lens' as const, topology: { kind: 'thin' as const } }
            : { kind: 'data' as const },
    );
};

/**
 * Walk a wire plan alongside its concrete layout to find the `Vector(U8)` layout, if any. List
 * elements are walked through the `Vector` or `List` layout. Union payloads are walked exactly like
 * record fields, so bytes nested anywhere (including inside a
 * checked-error payload) discover the same concrete layout as a top-level byte value.
 */
function findBytesLayout(
    concrete: ConcreteProgram,
    plan: WireValuePlan,
    layoutId: string,
    definition: (fingerprint: string) => WireRecordPlan | WireUnionPlan | undefined,
    seen = new Set<string>(),
): string | undefined {
    const layouts = (id: string) => concrete.layouts.find((entry) => entry.id === id);
    const layout = layouts(layoutId);
    if (!layout) return undefined;
    if (plan.kind === 'bytes') return layoutId;
    if (plan.kind === 'ref') {
        // A recursive nominal's body is walked once per concrete layout: the plan has no content
        // below a ref, so the table lookup is the only way in, and `seen` ends any cycle.
        const key = `${plan.fingerprint}|${layoutId}`;
        const target = definition(plan.fingerprint);
        if (!target || seen.has(key)) return undefined;
        seen.add(key);
        return findBytesLayout(concrete, target, layoutId, definition, seen);
    }
    if (plan.kind === 'union') {
        for (const entry of plan.cases) {
            const mapped = mapConcreteCase(layouts, layoutId, entry);
            if (!mapped) continue;
            for (const [item, payload] of entry.payload.entries()) {
                const itemLayout = mapped.items[item];
                const found = itemLayout
                    ? findBytesLayout(concrete, payload, itemLayout, definition, seen)
                    : undefined;
                if (found) return found;
            }
        }
        return undefined;
    }
    if (plan.kind === 'list') {
        // A `Vector` stores its element layout under `elements`; a `List` is the prelude
        // `nil | cons(head, tail)` union whose head is the element. Either way the element
        // layout is found by name, so a byte vector inside a list still resolves its layout.
        if (layout.kind === 'vector') {
            const elements = layout.fields.find((field) => field.name === 'elements');
            const elementLayout =
                elements && elements.kind !== 'code' && elements.kind !== 'tag'
                    ? elements.layout
                    : undefined;
            return elementLayout
                ? findBytesLayout(concrete, plan.element, elementLayout, definition, seen)
                : undefined;
        }
        const mapped = mapConcreteCase(layouts, layoutId, { name: 'cons', payload: [0, 1] });
        const head = mapped?.items[0];
        return head ? findBytesLayout(concrete, plan.element, head, definition, seen) : undefined;
    }
    if (plan.kind !== 'record') return undefined;
    // A boxed nominal record is a one-case union around its record payload.
    if (layout.kind === 'union' && layout.fields.length === 1) {
        const variant = layout.fields[0]!;
        if (variant.kind !== 'code' && variant.kind !== 'tag' && variant.layout)
            return findBytesLayout(concrete, plan, variant.layout, definition, seen);
        return undefined;
    }
    for (const field of plan.fields) {
        const concreteField = layout.fields[field.concreteIndex];
        if (!concreteField || concreteField.kind !== 'value') continue;
        const found = findBytesLayout(concrete, field.plan, concreteField.layout, definition, seen);
        if (found) return found;
    }
    return undefined;
}

/**
 * The backend-neutral part of boundary compilation: optimize/specialize/lower the checked program
 * with every selected wrapper as a root, marking the complete declared operation table as hosted.
 * Each wrapper root becomes `ConcreteProgram.entries[index]`, so a backend can find its code and
 * ABI by index. Kept separate so the direct Wasm plan does not depend on the C or Go emitters.
 */
function lowerConcreteBoundary(
    boundary: ValidatedBoundary,
    optimization: EmitOptions['optimization'],
    optimizationMemo: EmitOptions['optimizationMemo'],
): LoweredConcreteBoundary {
    const optimized = prepareProgram(boundary.program, optimization, optimizationMemo);
    const roots = boundary.roots.map((root) => ({
        unit: root.unitId,
        arguments: [],
        parameters: wrapperParameters(root.signature),
    }));
    const concrete = compileOptimizedConcreteProgram(optimized, boundary.target, roots, {
        hostOperations: boundary.operations.map((operation) => operation.id),
    });
    return { optimized, concrete };
}

/**
 * Optimize and concretely lower the checked program, rooting every selected wrapper. Hosted
 * operations are marked as `host` wrappers so backends never look for a runtime native.
 */
export function compileBoundary(
    boundary: ValidatedBoundary,
    options: EmitOptions,
): CompiledBoundary {
    if (isReferenceAbi(boundary.abiVersion))
        throw Error(
            'Boundary ABI 3 exists only on the TypeScript profiles; there is no concrete lowering',
        );
    const { optimized, concrete } = lowerConcreteBoundary(
        boundary,
        options.optimization,
        options.optimizationMemo,
    );
    const wires = new WirePlans(boundary.wireTypes);
    const errors = new Map<string, BoundaryErrorPlan>();
    const rememberError = (plan: BoundaryErrorPlan) => errors.set(plan.fingerprint, plan);

    const cTaken = new Set<string>();
    const goTaken = new Set<string>();
    // Alias sites, in export-then-host order (the same order the plans are built in).
    const cSites: AliasSite[] = [];
    const goSites: AliasSite[] = [];
    let bytesLayout: string | undefined;

    const noteBytes = (plan: WireValuePlan, layoutId: string) => {
        bytesLayout ??= findBytesLayout(concrete, plan, layoutId, (fingerprint) =>
            wires.definition(fingerprint),
        );
    };
    /** Bytes may first appear in a checked-error payload rather than an argument/result. */
    const noteErrorBytes = (errorLayout: string | undefined, plan: BoundarySignaturePlan) => {
        if (!errorLayout) return;
        const layouts = (id: string) => concrete.layouts.find((entry) => entry.id === id);
        for (const casePlan of plan.errors.cases) {
            const mapped = mapConcreteCase(layouts, errorLayout, casePlan);
            if (!mapped) continue;
            casePlan.payload.forEach((payload, index) => {
                const itemLayout = mapped.items[index];
                if (itemLayout) noteBytes(payload, itemLayout);
            });
        }
    };

    const cExports: CBoundaryExportPlan[] = [];
    const goExports: GoBoundaryExportPlan[] = [];
    boundary.roots.forEach((root: ValidatedWrapper, index) => {
        const entry = concrete.entries[index];
        const code = concrete.code.find((candidate) => candidate.id === entry);
        if (!code) throw Error(`Missing concrete code for exported wrapper ${root.definition}`);
        const abi = concrete.abis.find((candidate) => candidate.id === code.abi);
        if (!abi) throw Error(`Missing ABI for exported wrapper ${root.definition}`);
        if (abi.arguments.length !== root.wire.parameters.length)
            throw Error(`Wrapper ${root.definition} lost a parameter during lowering`);
        const signature = signaturePlan(root.wire, root.errors, wires, root.containers);
        rememberError(signature.errors);
        root.wire.parameters.forEach((_, parameter) =>
            noteBytes(signature.parameters[parameter]!, abi.arguments[parameter]!),
        );
        noteBytes(signature.result, abi.result);
        noteErrorBytes(abi.error, signature);

        const suffix = suffixOf(root.binding.symbol, 'export');
        const base = unique(`lm_${suffix}`, cTaken);
        const goBase = unique(`Lm${goPascal(suffix)}`, goTaken, '');
        const errorType = cErrorType(signature.errors);
        const goError = goErrorType(signature.errors);
        cSites.push(...aliasSites(root.binding.symbol, base, signature));
        goSites.push(...aliasSites(root.binding.symbol, goBase, signature));

        cExports.push({
            symbol: root.binding.symbol,
            entry: index,
            signature,
            argsType: signature.parameters.length ? `${base}_args` : null,
            outcomeType: `${base}_outcome`,
            errorType,
        });
        goExports.push({
            symbol: root.binding.symbol,
            entry: index,
            signature,
            resultType: goWireType(signature.result),
            errorType: goError,
            outcomeAlias: `${goBase}Outcome`,
            runFunction: `lmBoundaryRun${index}`,
            argsType: signature.parameters.length ? `${goBase}Args` : null,
        });
    });

    const cHosts: CBoundaryHostPlan[] = [];
    const goHosts: GoBoundaryHostPlan[] = [];
    boundary.operations.forEach((operation: ValidatedOperation) => {
        const signature = signaturePlan(
            operation.wire,
            operation.errors,
            wires,
            operation.containers,
        );
        rememberError(signature.errors);
        const wrapper = concrete.wrappers.find(
            (candidate) => candidate.kind === 'host' && candidate.definition === operation.id,
        );
        if (wrapper) {
            const abi = concrete.abis.find((candidate) => candidate.id === wrapper.abi);
            if (abi) {
                if (abi.arguments.length !== operation.wire.parameters.length)
                    throw Error(`Operation ${operation.id} lost a parameter during lowering`);
                operation.wire.parameters.forEach((_, parameter) =>
                    noteBytes(signature.parameters[parameter]!, abi.arguments[parameter]!),
                );
                noteBytes(signature.result, abi.result);
                noteErrorBytes(abi.error, signature);
            }
        }

        const suffix = suffixOf(operation.binding.symbol, 'host');
        const base = unique(`lm_${suffix}`, cTaken);
        const goBase = unique(`Lm${goPascal(suffix)}`, goTaken, '');
        const errorType = cErrorType(signature.errors);
        cSites.push(...aliasSites(operation.binding.symbol, base, signature));
        goSites.push(...aliasSites(operation.binding.symbol, goBase, signature));

        cHosts.push({
            definition: operation.id,
            symbol: operation.binding.symbol,
            signature,
            argsType: null,
            outcomeType: `${base}_outcome`,
            errorType,
            ownership: operation.ownership.parameters,
        });
        goHosts.push({
            definition: operation.id,
            symbol: operation.binding.symbol,
            signature,
            resultType: goWireType(signature.result),
            errorType: goErrorType(signature.errors),
            outcomeAlias: `${goBase}Outcome`,
            ownership: operation.ownership.parameters,
        });
    });

    // After every signature: a recursive nominal's entry is its first expansion at a position.
    const aggregates = wires.aggregates();

    // Readable aliases come last so they never move an existing generated name. They avoid every
    // call base (and its `_outcome`/`_args`/`Outcome`/`Args` types) and every fingerprint API.
    const cReserved = new Set<string>();
    const goReserved = new Set<string>();
    for (const base of cTaken)
        [base, `${base}_outcome`, `${base}_args`].forEach((n) => cReserved.add(n));
    for (const base of goTaken)
        [base, `${base}Outcome`, `${base}Args`].forEach((n) => goReserved.add(n));
    reserveUnionNames(cReserved, aggregates, cDerived, cUnionTypeName);
    reserveUnionNames(goReserved, aggregates, goDerived, goUnionTypeName);
    const cAliases = claimAliases(
        cSites,
        cReserved,
        (site) => `_${aliasSuffix(site, 'arg', 'result')}`,
        '_',
        cDerived,
    );
    const goAliases = claimAliases(
        goSites,
        goReserved,
        (site) => aliasSuffix(site, 'Arg', 'Result'),
        '',
        goDerived,
    );

    return {
        optimized,
        concrete,
        c: {
            headers: ['bindings.h', 'bindings_internal.h'],
            exports: cExports,
            hosts: cHosts,
            aggregates,
            errors: [...errors.values()].sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : 1)),
            unionAliases: cAliases,
            ...(bytesLayout ? { bytesLayout } : {}),
        },
        go: {
            packageName: 'bindings',
            exports: goExports,
            hosts: goHosts,
            aggregates,
            errors: [...errors.values()].sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : 1)),
            unionAliases: goAliases,
            ...(bytesLayout ? { bytesLayout } : {}),
        },
    };
}

export { goWireType, goErrorType, cErrorType, suffixOf, utf8Hex, goPascal };

/** The concrete layout kind each scalar wire kind must have. */
const WASM_LAYOUT_KIND: Readonly<Record<string, string>> = {
    unit: 'unit',
    bool: 'bool',
    u8: 'u8',
    u32: 'u32',
    int: 'i64',
    u64: 'u64',
    float: 'f64',
    string: 'string',
};

/** The data layout id of a concrete field, or undefined when the field holds no data. */
const concreteFieldLayout = (field: ConcreteField | undefined): string | undefined =>
    field && field.kind !== 'code' && field.kind !== 'tag' ? field.layout : undefined;

/** The element layout of a concrete vector layout, found by the `elements` field's name. */
const vectorElementLayout = (concrete: ConcreteProgram, layoutId: string): string | undefined => {
    const layout = concrete.layouts.find((entry) => entry.id === layoutId);
    const elements = layout?.fields.find((field) => field.name === 'elements');
    const elementLayout = concreteFieldLayout(elements);
    return elementLayout;
};

/** Shared state of one direct Wasm boundary plan: the definition table `ref` nodes index. */
type WasmWireBuild = {
    readonly concrete: ConcreteProgram;
    readonly wires: WirePlans;
    readonly definitions: WasmWireDefinition[];
    /** `fingerprint|layout` of a recursive nominal to its definition id. */
    readonly keys: Map<string, number>;
};

/**
 * The recursion cap of the direct Wasm profiles: the shared `LM_WIRE_MAX_DEPTH` (1000 levels).
 * Phase 6 of the stage 3 plan measures that the guest and loader hold this many levels on V8
 * (Node and Chromium); `test/boundary/recursive-conformance.test.ts` records the numbers.
 */
export const DIRECT_WIRE_MAX_DEPTH = LM_WIRE_MAX_DEPTH;

/**
 * Convert one wire plan and its concrete ABI layout into a bridge wire type. Validation has
 * already refused unsupported shapes; this re-checks as defense in depth and never guesses a
 * layout. `layoutId` is undefined for an unreachable declared operation, which gets an empty
 * layout and no concrete checks. A recursive nominal becomes a `ref` into the boundary's
 * definition table; resources are ABI 2, and the bridge refuses them here rather than misencoding
 * them.
 */
function wasmWireValue(
    wireBuild: WasmWireBuild,
    plan: WireValuePlan,
    layoutId: string | undefined,
    symbol: string,
    path: string,
    /** Convert a recursive nominal's own body rather than naming it (see the `ref` rule below). */
    expand = false,
): WasmWireValue {
    const { concrete } = wireBuild;
    const unsupported = (what: string): never => {
        throw new BackendDiagnostic('unsupported-wasm', `${symbol} ${path}: ${what}`);
    };
    const layout =
        layoutId === undefined
            ? undefined
            : concrete.layouts.find((entry) => entry.id === layoutId);
    if (layoutId !== undefined && !layout) unsupported(`missing concrete layout ${layoutId}`);
    const checkKind = (kind: string): void => {
        if (layout && layout.kind !== kind)
            unsupported(`wire ${kind} does not match concrete layout ${layout.kind} (${layoutId})`);
    };
    const child = (
        childPlan: WireValuePlan,
        childLayout: string | undefined,
        ...segments: string[]
    ): WasmWireValue =>
        wasmWireValue(
            wireBuild,
            childPlan,
            layoutId === undefined ? undefined : childLayout,
            symbol,
            segments.length ? `${path} ${segments.join(' ')}` : path,
        );
    // A recursive nominal is a named definition: every position of it, a back-reference or the
    // first expansion a signature walk made, becomes a `ref` into the boundary's definition table,
    // converted once per (nominal, concrete layout). A cycle is cut by claiming the id before the
    // body is converted, and a body's own refs find that claim.
    if (
        !expand &&
        (plan.kind === 'ref' ||
            ((plan.kind === 'record' || plan.kind === 'union') && plan.recursive))
    ) {
        const target = wireBuild.wires.definition(plan.fingerprint);
        if (target) {
            const key = `${plan.fingerprint}|${layoutId ?? ''}`;
            let id = wireBuild.keys.get(key);
            if (id === undefined) {
                id = wireBuild.definitions.length;
                wireBuild.keys.set(key, id);
                // Reserve the slot; the body below fills it in (it may refer back to `id`).
                wireBuild.definitions.push(undefined as never);
                const body = wasmWireValue(wireBuild, target, layoutId, symbol, path, true);
                if (body.tag !== 'record' && body.tag !== 'union')
                    unsupported('a recursive nominal must be a record or a union');
                wireBuild.definitions[id] = body as WasmWireDefinition;
            }
            return { tag: 'ref', id, layout: layoutId ?? '' };
        }
        if (plan.kind === 'ref') unsupported('a recursive nominal has no definition');
    }
    switch (plan.kind) {
        case 'unit':
        case 'bool':
        case 'u8':
        case 'u32':
        case 'int':
        case 'u64':
        case 'float':
        case 'string': {
            checkKind(WASM_LAYOUT_KIND[plan.kind]!);
            return plan.kind === 'string'
                ? { tag: 'string', layout: layoutId ?? '' }
                : { tag: 'scalar', scalar: plan.kind, layout: layoutId ?? '' };
        }
        case 'bytes': {
            // `Vector(U8)` crosses as bytes; its concrete layout is a vector of boxed `u8` slots.
            checkKind('vector');
            if (layout) {
                const element = vectorElementLayout(concrete, layoutId!);
                const elementLayout = element
                    ? concrete.layouts.find((entry) => entry.id === element)
                    : undefined;
                if (!elementLayout || elementLayout.kind !== 'u8')
                    unsupported(
                        `bytes expects a Vector(U8) concrete layout, got ${elementLayout?.kind ?? 'none'}`,
                    );
            }
            return { tag: 'bytes', layout: layoutId ?? '' };
        }
        case 'record': {
            // A nominal record is a one-case union around its field tuple (the case is named by
            // the nominal); every other record is the field tuple itself. An empty record lowers
            // to the unit layout; it still crosses as `{}`.
            let fieldsLayout = layout;
            let nominal: string | undefined;
            if (layout?.kind === 'union' && plan.nominal !== undefined) {
                const only = layout.fields.length === 1 ? layout.fields[0] : undefined;
                const innerId =
                    only && only.kind !== 'code' && only.kind !== 'tag' ? only.layout : undefined;
                fieldsLayout = innerId
                    ? concrete.layouts.find((entry) => entry.id === innerId)
                    : undefined;
                if (only?.name !== plan.nominal || !fieldsLayout)
                    unsupported(
                        `nominal record ${plan.nominal} does not match its concrete layout (${layoutId})`,
                    );
                nominal = plan.nominal;
            } else if (layout === undefined) nominal = plan.nominal;
            if (
                fieldsLayout &&
                fieldsLayout.kind !== 'record' &&
                !(plan.fields.length === 0 && fieldsLayout.kind === 'unit')
            )
                unsupported(
                    `wire record does not match concrete layout ${fieldsLayout.kind} (${fieldsLayout.id})`,
                );
            const fields = plan.fields.map((field) => {
                const fieldLayout = fieldsLayout
                    ? concreteFieldLayout(fieldsLayout.fields[field.concreteIndex])
                    : undefined;
                return {
                    name: field.name,
                    type: child(field.plan, fieldLayout, `field ${JSON.stringify(field.name)}`),
                };
            });
            return {
                tag: 'record',
                fields,
                ...(nominal !== undefined ? { nominal } : {}),
                layout: layoutId ?? '',
            };
        }
        case 'union': {
            checkKind('union');
            const cases = plan.cases.map((entry) => {
                const casePath = `case ${JSON.stringify(entry.name)}`;
                let items: readonly (string | undefined)[] = [];
                if (entry.payload.length && layout) {
                    const mapped = mapConcreteCase(
                        (id) => concrete.layouts.find((candidate) => candidate.id === id),
                        layoutId!,
                        entry,
                    );
                    if (!mapped)
                        throw new BackendDiagnostic(
                            'unsupported-wasm',
                            `${symbol} ${path}: ${casePath} has no concrete storage for its ${entry.payload.length} payload(s)`,
                        );
                    items = mapped.items;
                }
                return {
                    name: entry.name,
                    discriminator: entry.discriminator,
                    payload: entry.payload.map((payload, index) =>
                        child(payload, items[index], `${casePath} payload ${index}`),
                    ),
                };
            });
            return { tag: 'union', cases, layout: layoutId ?? '' };
        }
        case 'list': {
            if (plan.container === 'vector') {
                checkKind('vector');
                const elementLayout = layout ? vectorElementLayout(concrete, layoutId!) : undefined;
                return {
                    tag: 'vector',
                    element: child(plan.element, elementLayout, 'element'),
                    container: 'vector',
                    layout: layoutId ?? '',
                };
            }
            // A `List(t)` position is the prelude `nil | cons(head, tail)` union; the guest
            // converts it iteratively. The head is the first item of the `cons` case.
            checkKind('union');
            let headLayout: string | undefined;
            if (layout) {
                const layouts = (id: string) => concrete.layouts.find((entry) => entry.id === id);
                const cons = mapConcreteCase(layouts, layoutId!, {
                    name: 'cons',
                    payload: [0, 1],
                });
                const nil = mapConcreteCase(layouts, layoutId!, { name: 'nil', payload: [] });
                if (!cons || !nil || !cons.items[0])
                    unsupported(`a List needs a nil/cons union layout (${layoutId})`);
                headLayout = cons!.items[0];
            }
            return {
                tag: 'vector',
                element: child(plan.element, headLayout, 'element'),
                container: 'list',
                layout: layoutId ?? '',
            };
        }
        case 'ref':
            return unsupported('a recursive nominal has no definition');
        case 'resource':
            return unsupported('resources stay out of the direct Wasm bridge (ABI 2)');
    }
}

/**
 * The declared error row as a union wire type, or undefined when the row is empty. The row's
 * concrete layout is a union; each case's payload layouts come from `mapConcreteCase` by case
 * name. An unreachable declaration (no concrete ABI) has an empty layout and no checks.
 */
function wasmWireErrors(
    wireBuild: WasmWireBuild,
    cases: readonly BoundaryErrorCasePlan[],
    errorLayoutId: string | undefined,
    symbol: string,
): WasmWireUnion | undefined {
    const { concrete } = wireBuild;
    if (!cases.length) return undefined;
    const errorLayout =
        errorLayoutId === undefined
            ? undefined
            : concrete.layouts.find((entry) => entry.id === errorLayoutId);
    if (errorLayoutId !== undefined && !errorLayout)
        throw new BackendDiagnostic(
            'unsupported-wasm',
            `${symbol}: missing concrete error layout ${errorLayoutId}`,
        );
    if (errorLayout && errorLayout.kind !== 'union')
        throw new BackendDiagnostic(
            'unsupported-wasm',
            `${symbol}: error row is not a concrete union layout (${errorLayout.kind})`,
        );
    const converted = cases.map((entry) => {
        let items: readonly (string | undefined)[] = [];
        if (entry.payload.length && errorLayout) {
            const mapped = mapConcreteCase(
                (id) => concrete.layouts.find((candidate) => candidate.id === id),
                errorLayoutId!,
                entry,
            );
            if (!mapped)
                throw new BackendDiagnostic(
                    'unsupported-wasm',
                    `${symbol}: checked error case ${JSON.stringify(entry.name)} has no concrete storage for its ${entry.payload.length} payload(s)`,
                );
            items = mapped.items;
        }
        return {
            name: entry.name,
            discriminator: entry.discriminator,
            payload: entry.payload.map((payload, index) =>
                wasmWireValue(
                    wireBuild,
                    payload,
                    errorLayoutId === undefined ? undefined : items[index],
                    symbol,
                    `errors.case ${JSON.stringify(entry.name)} payload ${index}`,
                ),
            ),
        };
    });
    return { tag: 'union', cases: converted, layout: errorLayoutId ?? '' };
}

/**
 * Plan the direct Wasm boundary: the lowered concrete program plus the private bridge's entry and
 * hosted-operation tables. Operation IDs are the index in `boundary.operations`, so the table is
 * deterministic and the generated loader can emit the same mapping. Entry `entry` is the index
 * into `ConcreteProgram.entries`, which was rooted in `boundary.roots` order.
 */
export function planWasmBoundary(
    boundary: ValidatedBoundary,
    options: {
        readonly optimization?: EmitOptions['optimization'];
        readonly optimizationMemo?: EmitOptions['optimizationMemo'];
        /**
         * The recursion cap in levels; `LM_WIRE_MAX_DEPTH` unless the direct profiles' wire cap is
         * lowered (see `DIRECT_WIRE_MAX_DEPTH`). Tests raise it to measure engine headroom.
         */
        readonly maxDepth?: number;
    } = {},
): {
    readonly concrete: ConcreteProgram;
    readonly boundary: WasmBoundary;
} {
    if (isReferenceAbi(boundary.abiVersion))
        throw Error(
            'Boundary ABI 3 exists only on the TypeScript profiles; the direct Wasm bridge uses ABI 1',
        );
    const { concrete } = lowerConcreteBoundary(
        boundary,
        options.optimization,
        options.optimizationMemo,
    );
    const wires = new WirePlans(boundary.wireTypes);
    const wireBuild: WasmWireBuild = { concrete, wires, definitions: [], keys: new Map() };

    const entries: WasmBoundaryEntry[] = boundary.roots.map((root, index) => {
        const entryId = concrete.entries[index];
        const code = concrete.code.find((candidate) => candidate.id === entryId);
        if (!code)
            throw new BackendDiagnostic(
                'unsupported-wasm',
                `Exported entry ${root.definition} has no concrete code`,
            );
        const abi = concrete.abis.find((candidate) => candidate.id === code.abi);
        if (!abi)
            throw new BackendDiagnostic(
                'unsupported-wasm',
                `Exported entry ${root.definition} has no concrete ABI`,
            );
        if (abi.arguments.length !== root.wire.parameters.length)
            throw new BackendDiagnostic(
                'unsupported-wasm',
                `Exported entry ${root.definition} lost a parameter during lowering`,
            );
        const signature = signaturePlan(root.wire, root.errors, wires, root.containers);
        const symbol = root.binding.symbol;
        return {
            symbol,
            entry: index,
            parameters: signature.parameters.map((plan, parameter) =>
                wasmWireValue(
                    wireBuild,
                    plan,
                    abi.arguments[parameter],
                    symbol,
                    `parameter ${parameter}`,
                ),
            ),
            result: wasmWireValue(wireBuild, signature.result, abi.result, symbol, 'result'),
            errors: wasmWireErrors(wireBuild, signature.errors.cases, abi.error, symbol),
        };
    });

    const hosts: WasmBoundaryHost[] = boundary.operations.map((operation, operationId) => {
        const symbol = operation.binding.symbol;
        const signature = signaturePlan(
            operation.wire,
            operation.errors,
            wires,
            operation.containers,
        );
        const wrapper = concrete.wrappers.find(
            (candidate) => candidate.kind === 'host' && candidate.definition === operation.id,
        );
        const abi = wrapper
            ? concrete.abis.find((candidate) => candidate.id === wrapper.abi)
            : undefined;
        if (abi && abi.arguments.length !== operation.wire.parameters.length)
            throw new BackendDiagnostic(
                'unsupported-wasm',
                `Hosted operation ${operation.id} lost a parameter during lowering`,
            );
        return {
            definition: operation.id,
            symbol,
            operationId,
            parameters: signature.parameters.map((plan, parameter) =>
                wasmWireValue(
                    wireBuild,
                    plan,
                    abi?.arguments[parameter],
                    symbol,
                    `parameter ${parameter}`,
                ),
            ),
            // An unused declaration has no concrete wrapper (and so no ABI); it is never called,
            // but the loader still inventories it. Its wire kind is enough.
            result: wasmWireValue(wireBuild, signature.result, abi?.result, symbol, 'result'),
            errors: wasmWireErrors(wireBuild, signature.errors.cases, abi?.error, symbol),
        };
    });

    return {
        concrete,
        boundary: {
            bridgeVersion: BRIDGE_VERSION,
            entryPolicy: boundary.conventions.entryPolicy,
            definitions: wireBuild.definitions,
            maxDepth: options.maxDepth ?? DIRECT_WIRE_MAX_DEPTH,
            entries,
            hosts,
        },
    };
}
