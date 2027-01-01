// TypeScript boundary planning: the copy ABI's generated public union API (`planTsBoundary`) and
// the ABI 3 reference interface (`planReferenceBoundary`). Both derive from the wire graph alone.
import { stableHash } from '@/src/stable-hash.ts';
import { canonicalJson } from '@/src/boundary/fingerprint.ts';
import { compareCodePoints } from '@/src/core/text.ts';
import { TS_REFERENCE_VERSIONS, isReferenceAbi, isTsProfile } from '@/src/boundary/types.ts';
import type {
    ErrorRow,
    ValidatedBoundary,
    ValidatedOperation,
    ValidatedWrapper,
    WireShape,
    WireTypeId,
} from '@/src/boundary/types.ts';
import type {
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
} from '@/src/backend/boundary-plan.ts';
import {
    claimTypeNames,
    tsDeclaredType,
    tsRecordTypeName,
    tsUnionNames,
    tsUnionTypeName,
    tsUnionTypeText,
} from '@/src/backend/boundary-wire.ts';
import {
    WirePlans,
    aliasSites,
    aliasSuffix,
    claimAliases,
    goPascal,
    reserveUnionNames,
    signaturePlan,
    tsDerived,
    unique,
    wireFingerprint,
} from '@/src/boundary/emit/wire-plan.ts';

/**
 * Plan the TypeScript profile's generated public union API from the wire graph alone. The
 * TypeScript profile never concretely lowers a boundary, so this is independent of
 * `compileBoundary`; it spells the same readable aliases the Go bindings use.
 */
export function planTsBoundary(boundary: ValidatedBoundary): TsBoundaryOptions {
    if (isReferenceAbi(boundary.abiVersion))
        throw Error('Boundary ABI 3 passes runtime values by reference; use planReferenceBoundary');
    const wires = new WirePlans(boundary.wireTypes, boundary.sourceNames);
    const taken = new Set<string>();
    const exports = boundary.roots.map((root) => ({
        symbol: root.binding.symbol,
        base: unique(`Lm${goPascal(root.binding.symbol)}`, taken, ''),
        signature: signaturePlan(root.wire, root.errors, wires, root.containers),
    }));
    const hosts = boundary.operations.map((operation) => ({
        definition: operation.id,
        symbol: operation.binding.symbol,
        base: unique(`Lm${goPascal(operation.binding.symbol)}`, taken, ''),
        signature: signaturePlan(operation.wire, operation.errors, wires, operation.containers),
    }));
    // After every signature: a recursive nominal's entry is its first expansion at a position.
    const aggregates = wires.aggregates();
    // Readable names come after every signature, and never move a fingerprint name. The copy ABI
    // declares no checked-error rows, so only records and unions take names here.
    const reserved = new Set<string>(taken);
    reserveUnionNames(reserved, aggregates, tsDerived, tsUnionTypeName);
    const typeNames = claimTypeNames('ts', { aggregates, errors: [] }, reserved);
    const unions: TsUnionPlan[] = aggregates.flatMap((aggregate) => {
        if (aggregate.kind !== 'union') return [];
        const declared = tsDeclaredType(typeNames, 'union', aggregate.fingerprint);
        const names = tsUnionNames(
            aggregate,
            declared ?? tsUnionTypeName(aggregate.fingerprint),
            typeNames,
        );
        return [
            {
                fingerprint: aggregate.fingerprint,
                plan: aggregate,
                name: names.name,
                is: names.is,
                tags: names.tags,
                typeText: tsUnionTypeText(aggregate, typeNames),
                aliases: typeNames.unions.get(aggregate.fingerprint)?.aliases ?? [],
                cases: names.cases.map((entry) => ({
                    name: entry.name,
                    discriminator: entry.discriminator,
                    key: entry.key,
                    objectType: entry.objectType,
                })),
            },
        ];
    });
    const records: TsRecordPlan[] = aggregates.flatMap((aggregate) => {
        if (aggregate.kind !== 'record') return [];
        const claimed = typeNames.records.get(aggregate.fingerprint);
        // A record is declared by name when it has one, or when it recurs and needs an alias.
        if (!claimed && !aggregate.recursive) return [];
        return [
            {
                fingerprint: aggregate.fingerprint,
                plan: aggregate,
                name: claimed?.name ?? tsRecordTypeName(aggregate.fingerprint),
                aliases: claimed?.aliases ?? [],
            },
        ];
    });
    const sites = [...exports, ...hosts].flatMap((entry) =>
        aliasSites(entry.symbol, entry.base, entry.signature),
    );
    // A union with a source name is spelled by that name, so only unnamed unions get an alias.
    const unionAliases: TsUnionAlias[] = claimAliases(
        sites.filter((site) => !site.plan.sourceNames),
        reserved,
        (site) => aliasSuffix(site, 'Arg', 'Result'),
        '',
        tsDerived,
    ).map((alias) => ({ ...alias, target: tsUnionTypeName(alias.fingerprint) }));
    return {
        aggregates,
        unions,
        records,
        typeNames,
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
            case 'fn':
                plan = {
                    kind: 'fn',
                    fingerprint,
                    call: shape.kind,
                    parameters: shape.parameters.map((parameter) => ({
                        mode: parameter.ownership,
                        plan: this.plan(parameter.type),
                    })),
                    result: {
                        mode: shape.result.ownership,
                        plan: this.plan(shape.result.type),
                    },
                };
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
    if (!isTsProfile(boundary.profile))
        throw Error(`Cannot plan the TypeScript reference interface for ${boundary.profile}`);
    const plans = new ReferencePlans(boundary.wireTypes);
    const call = (
        definition: string,
        symbol: string,
        entry: ValidatedOperation | ValidatedWrapper,
    ): ReferenceCallPlan => ({
        definition,
        symbol,
        signature: plans.signature(entry),
        ...(entry.waits ? { waits: true } : {}),
    });
    return {
        abiVersion: boundary.abiVersion,
        ...TS_REFERENCE_VERSIONS,
        declarations: plans.declarations(),
        exports: boundary.roots.map((root) => call(root.definition, root.binding.symbol, root)),
        hosts: boundary.operations.map((operation) =>
            call(operation.id, operation.binding.symbol, operation),
        ),
    };
}
