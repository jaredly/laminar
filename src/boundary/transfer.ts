// The synchronous transfer subset from the plan: Unit, Bool, U8/U32/Int/U64, Float, String,
// Vector(U8), and closed (including empty and nested) records, plus closed checked-error rows
// with the same payload types. Everything else is refused with a field-qualified diagnostic.
import type { IRNominalType, IRScheme } from '../typed-ir/typed-ir.ts';
import { nominalCase, typeKey } from '../typed-ir/typed-ir.ts';
import type { SemanticEffects, SemanticFlow, SemanticType } from '../frontend/elaborated.ts';
import { compareCodePoints } from './fingerprint.ts';
import type {
    BoundaryDiagnostic,
    CheckedProgram,
    ErrorRow,
    ListContainers,
    OwnershipModel,
    ParameterOwnership,
    SourceMark,
    WireCase,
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
    /** Resource identities the selected platform package owns and authorizes. */
    authorizedResources: ReadonlySet<string>;
    /** Owner identity stamped onto resource wire nodes (the selected platform). */
    resourceOwnerId: string;
    /** ABI 2 is required before any resource may cross. */
    abiVersion: number;
    /** Internal gate: accept declared nominal sums (see `BoundarySpec.allowNominalSums`). */
    allowNominalSums?: boolean;
};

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

type ScalarTag = Exclude<WireShape['tag'], 'record' | 'resource' | 'union' | 'list'>;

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

/** Collects wire nodes dependency-first and deduplicates by canonical shape. */
class WireGraphBuilder {
    readonly nodes = new Map<WireTypeId, WireTypeNode>();
    readonly order: WireTypeId[] = [];
    /** Which container each wire list position used (`List` or `Vector`), by path key. */
    readonly containers = new Map<string, 'list' | 'vector'>();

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
        return this.add(JSON.stringify(['resource', ownerId, identity]), {
            tag: 'resource',
            ownerId,
            identity,
        });
    }

    record(nominalId: string | undefined, fields: { name: string; type: WireTypeId }[]) {
        const canonicalFields = [...fields];
        const id = JSON.stringify([
            nominalId === undefined ? 'record' : 'nominal',
            nominalId ?? null,
            canonicalFields.map((field) => [field.name, field.type]),
        ]);
        return this.add(id, {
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
    union(cases: readonly WireCase[], nominalId?: string) {
        const rows = cases.map((entry) => [entry.name, entry.discriminator, entry.payload]);
        const id = JSON.stringify(
            nominalId === undefined ? ['union', rows] : ['nominal-union', nominalId, rows],
        );
        return this.add(id, {
            tag: 'union',
            ...(nominalId !== undefined ? { nominalId } : {}),
            cases,
        });
    }

    /** The element id was added first (dependencies first); identity depends only on it. */
    list(element: WireTypeId) {
        return this.add(JSON.stringify(['list', element]), { tag: 'list', element });
    }

    graph(): WireTypeGraph {
        return { nodes: this.nodes, order: this.order };
    }
}

type ValueState = {
    /** Nominal identities currently being resolved, to reject recursive shapes. */
    nominals: readonly string[];
};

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

    if (state.nominals.length > 64)
        return fail('boundary/recursive-type', 'type nesting is too deep or recursive');

    switch (type.tag) {
        case 'variable':
            return fail(
                'boundary/unresolved-parameter',
                'type parameter was not discharged to a concrete type',
            );
        case 'tuple':
            if (type.items.length === 0) return builder.scalar('unit');
            return fail(
                'boundary/unsupported-tuple',
                'tuples are not transferable; use a closed record',
            );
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
            return fail(
                'boundary/function-field',
                'function values cannot cross the foreign boundary',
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
                    'Char is not in the version-1 transfer subset',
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
            if (name === 'Option')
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
                // `state.nominals`, so `List(List(Int))` is not mistaken for a recursive nominal.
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
                if (!policy.authorizedResources.has(name))
                    return fail(
                        'boundary/resource-unauthorized',
                        `resource ${name} is not authorized by the selected platform package`,
                    );
                if (policy.abiVersion < RESOURCE_ABI_VERSION)
                    return fail(
                        'boundary/resource-abi',
                        `resource handles require boundary ABI ${RESOURCE_ABI_VERSION}`,
                    );
                return builder.resource(policy.resourceOwnerId, name);
            }
            if (nominal.linear)
                return fail(
                    'boundary/resource',
                    'linear/resource values cannot cross the foreign boundary',
                );
            if (nominal.opaque)
                return fail(
                    'boundary/opaque-transfer',
                    `opaque type ${name} requires an explicit checked conversion wrapper`,
                    ['Expose a checked wrapper over a public wire record'],
                );
            if (state.nominals.includes(name))
                return fail(
                    'boundary/recursive-type',
                    `recursive nominal type ${name} needs a boxed representation not supported in version 1`,
                );
            const cases = nominal.cases;
            if (cases.length !== 1 || cases[0] !== name) {
                if (!policy.allowNominalSums)
                    return fail(
                        'boundary/unsupported-nominal',
                        `nominal type ${name} is not a transparent record`,
                    );
                return resolveNominalSum(
                    type,
                    cases,
                    path,
                    role,
                    nominalTypes,
                    imports,
                    policy,
                    builder,
                    { nominals: [...state.nominals, name] },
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
            const nextState: ValueState = { nominals: [...state.nominals, name] };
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
            return builder.record(name, fields);
        }
    }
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
 * Resolve a declared nominal sum (`type Msg := [Add(String), Done]`) onto the union wire shape.
 * Each case's payload is read from the program's checked constructors, with the type's arguments
 * filled in, and cases are ordered and numbered exactly like a structural union's. The result
 * carries the nominal's identity, so it never coincides with a structural union of the same
 * cases. `state` already includes this nominal.
 */
function resolveNominalSum(
    type: SemanticType & { tag: 'con' },
    caseNames: readonly string[],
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
    return failed ? undefined : builder.union(cases, type.name);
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
        diagnostics.push(
            diag(
                'boundary/lens',
                'lens and borrow conventions cannot cross the foreign boundary',
                path,
                role.loc,
            ),
        );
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
                { nominals: [] },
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
    signature: SemanticType,
    role: SignatureRole,
    policy: TransferPolicy,
): SignatureCheck {
    const diagnostics: BoundaryDiagnostic[] = [];
    const builder = new WireGraphBuilder();
    if (signature.tag !== 'fn') {
        diagnostics.push(
            diag(
                'boundary/unsupported-type',
                'boundary entries must be functions',
                ['signature'],
                role.loc,
            ),
        );
        return { diagnostics, graph: builder.graph(), containers: builder.containers };
    }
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
    const effects = signature.effects;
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
                !(role.role === 'wrapper' && argument.owned) &&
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
                    { nominals: [] },
                    true,
                    diagnostics,
                );
                if (resolved !== undefined) wireParameters.push(resolved);
                continue;
            }
            diagnostics.push(
                diag(
                    'boundary/lens',
                    'lens and borrow conventions cannot cross the foreign boundary',
                    path,
                    role.loc,
                ),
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
            { nominals: [] },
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
            { nominals: [] },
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

    const wire =
        wireResult !== undefined && wireParameters.length === signature.args.length
            ? { parameters: wireParameters, result: wireResult }
            : undefined;
    return {
        diagnostics,
        signature,
        wire,
        ownership: ownershipModel,
        errors,
        effects,
        graph: builder.graph(),
        containers: builder.containers,
    };
}

/** Merge per-signature graphs, keeping dependency order and dropping duplicate nodes. */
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
    return { nodes, order };
}

/** Canonical identity of a checked type, for tests and diagnostics. */
export const canonicalTypeKey = typeKey;
