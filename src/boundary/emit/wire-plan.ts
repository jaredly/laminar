// Wire-graph-only planning for the stage-2 host boundary: the marshalling plans and naming
// helpers derived from `ValidatedBoundary.wireTypes` alone. Nothing here needs a lowered program,
// so it imports no backend, concrete-ir, optimized-ir or specialize module. Lowered-program
// planning lives in `src/backend/boundary-compile.ts`; the TypeScript reference interface plan
// lives in `src/backends/ts/boundary-plan.ts`.
import { stableHash } from '@/src/stable-hash.ts';
import { canonicalJson } from '../fingerprint.ts';
import { listContainerKey } from '../types.ts';
import type {
    BoundarySourceNames,
    ErrorRow,
    ListContainers,
    ValidatedBoundary,
    WireShape,
    WireTypeId,
} from '../types.ts';
import { wireChildren } from '../wire-graph.ts';
import type {
    BoundaryErrorCasePlan,
    BoundaryErrorPlan,
    BoundarySignaturePlan,
    WireAggregatePlan,
    WireFieldPlan,
    WireListPlan,
    WireRecordPlan,
    WireUnionAlias,
    WireUnionPlan,
    WireValuePlan,
} from '@/src/backend/boundary-plan.ts';
import {
    cDeclaredType,
    cUnionNames,
    encodeCaseIdentifier,
    goDeclaredType,
    goUnionNames,
    type ClaimedTypeNames,
    tsUnionNames,
} from '@/src/backend/boundary-wire.ts';

/** Sort record field names exactly as the compiler's record erasure does (`<` order). */
export const concreteOrder = (names: readonly string[]): string[] =>
    [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

export const utf8Hex = (text: string): string =>
    [...new TextEncoder().encode(text)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

export const wireFingerprint = (shape: WireShape): string => {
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
    if (shape.tag === 'fn')
        return stableHash(
            canonicalJson({
                kind: 'fn',
                call: shape.kind,
                effects: shape.effects,
                parameters: shape.parameters.map((entry) => [entry.ownership, entry.type]),
                result: [shape.result.ownership, shape.result.type],
            }),
        );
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

export class WirePlans {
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
    constructor(
        private readonly graph: ValidatedBoundary['wireTypes'],
        readonly sourceNames?: BoundarySourceNames,
    ) {
        // A copy plan cannot describe the reference interface's shapes (tuples, vectors, opaque
        // nominals, functions); `planReferenceBoundary` is the plan for an ABI 3 boundary.
        for (const node of graph.nodes.values())
            if (
                node.shape.tag === 'tuple' ||
                node.shape.tag === 'vector' ||
                node.shape.tag === 'opaque' ||
                node.shape.tag === 'fn'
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
        const sourceNames = this.sourceNames?.types.get(fingerprint);
        const named = sourceNames ? { sourceNames } : {};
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
                ...named,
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
            node.shape.tag === 'opaque' ||
            node.shape.tag === 'fn'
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
                ...named,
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

/** The identity of a checked-error row: its cases and the wire types of their payloads. */
export const errorRowFingerprint = (
    cases: readonly {
        readonly name: string;
        readonly discriminator: number;
        readonly payload: readonly { readonly kind: string; readonly fingerprint: string }[];
    }[],
): string =>
    stableHash(
        canonicalJson({
            cases: cases.map((entry) => ({
                name: entry.name,
                discriminator: entry.discriminator,
                payload: entry.payload.map(({ kind, fingerprint }) => ({ kind, fingerprint })),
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
    const fingerprint = errorRowFingerprint(cases);
    const sourceNames = wires.sourceNames?.errors.get(fingerprint);
    return { fingerprint, cases, ...(sourceNames ? { sourceNames } : {}) };
}

export function signaturePlan(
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

export function unique(base: string, taken: Set<string>, separator = '_'): string {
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

export const goPascal = (suffix: string): string =>
    suffix
        .split(/[^A-Za-z0-9]+/)
        .filter(Boolean)
        .map((part) => part[0]!.toUpperCase() + part.slice(1))
        .join('');

export const goWireType = (plan: WireValuePlan, names?: ClaimedTypeNames): string => {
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
        case 'union':
            return goDeclaredType(names, plan.kind, plan.fingerprint);
        case 'ref':
            return goDeclaredType(names, plan.target, plan.fingerprint);
        case 'list':
            return `[]${goWireType(plan.element, names)}`;
    }
};

export const goErrorType = (plan: BoundaryErrorPlan, names?: ClaimedTypeNames): string =>
    plan.cases.length ? goDeclaredType(names, 'error', plan.fingerprint) : 'struct{}';

/** The C spelling of a wire value: `lm_view` for strings and bytes, records and unions by name. */
export const cWireType = (plan: WireValuePlan, names?: ClaimedTypeNames): string => {
    switch (plan.kind) {
        case 'unit':
        case 'bool':
        case 'u8':
            return 'uint8_t';
        case 'u32':
            return 'uint32_t';
        case 'int':
            return 'int64_t';
        case 'u64':
            return 'uint64_t';
        case 'float':
            return 'double';
        case 'string':
        case 'bytes':
            return 'lm_view';
        case 'resource':
            return 'uint64_t';
        case 'record':
        case 'union':
            return cDeclaredType(names, plan.kind, plan.fingerprint);
        case 'ref':
            return cDeclaredType(names, plan.target, plan.fingerprint);
        case 'list':
            return `lm_l_${plan.fingerprint}`;
    }
};

export const cErrorType = (plan: BoundaryErrorPlan, names?: ClaimedTypeNames): string | null =>
    plan.cases.length ? cDeclaredType(names, 'error', plan.fingerprint) : null;

/** A signature position whose wire value is directly a union. */
export type AliasSite = {
    readonly symbol: string;
    readonly base: string;
    readonly role: 'parameter' | 'result';
    readonly index?: number;
    readonly plan: WireUnionPlan;
};

export const aliasSites = (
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
export function claimAliases(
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

export const cDerived = (plan: WireUnionPlan, name: string): string[] => {
    const names = cUnionNames(plan, name);
    return [
        names.type,
        ...names.cases.flatMap((entry) => [entry.tag, entry.constructor, entry.is, entry.get]),
    ];
};
export const goDerived = (plan: WireUnionPlan, name: string): string[] => {
    const names = goUnionNames(plan, name);
    return [
        names.type,
        ...names.cases.flatMap((entry) => [entry.tag, entry.constructor, entry.is, entry.get]),
    ];
};
export const tsDerived = (plan: WireUnionPlan, name: string): string[] => {
    const names = tsUnionNames(plan, name);
    return [names.name, names.is, names.tags];
};

/** Reserve every union's fingerprint-based API names for one backend. */
export const reserveUnionNames = (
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
export const aliasSuffix = (site: AliasSite, argument: string, result: string): string =>
    site.role === 'result' ? result : `${argument}${site.index}`;
