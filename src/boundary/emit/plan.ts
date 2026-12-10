// Compile the validated boundary and derive the plain marshalling plans the backends consume.
// This is a pure function: it optimizes/specializes/lowers the checked program deterministically.
import { prepareProgram } from '../../optimized-ir/optimize.ts';
import { compileOptimizedConcreteProgram } from '../../concrete-ir/lower-concrete.ts';
import type { ConcreteProgram } from '../../concrete-ir/concrete-ir.ts';
import type { SemanticType } from '../../frontend/elaborated.ts';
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
    WireFieldPlan,
    WireValuePlan,
} from '../../backend/boundary-plan.ts';
import { stableHash } from '../../stable-hash.ts';
import { canonicalJson } from '../fingerprint.ts';
import type {
    ErrorRow,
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
                cases: shape.cases.map((entry) => [entry.name, entry.discriminator, entry.payload]),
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

export const unionsNotImplemented = (): Error =>
    new Error(
        'Structural union wire values are validated but not yet implemented by the boundary emitters',
    );

class WirePlans {
    private readonly cache = new Map<WireTypeId, WireValuePlan>();
    constructor(private readonly graph: ValidatedBoundary['wireTypes']) {}

    plan(id: WireTypeId): WireValuePlan {
        const cached = this.cache.get(id);
        if (cached) return cached;
        const node = this.graph.nodes.get(id);
        if (!node) throw Error(`Missing wire type ${id}`);
        // Platform unions stage 1 gate: the wire graph and fingerprints know unions, but the
        // marshalling plan does not yet. Remove when stage 2 adds the union plan branch.
        if (node.shape.tag === 'union') throw unionsNotImplemented();
        const fingerprint = wireFingerprint(node.shape);
        if (node.shape.tag !== 'record') {
            const value: WireValuePlan = { kind: node.shape.tag, fingerprint };
            this.cache.set(id, value);
            return value;
        }
        const order = concreteOrder(node.shape.fields.map((field) => field.name));
        const fields: WireFieldPlan[] = node.shape.fields.map((field) => ({
            name: field.name,
            hex: utf8Hex(field.name),
            concreteIndex: order.indexOf(field.name),
            plan: this.plan(field.type),
        }));
        const value: WireValuePlan = { kind: 'record', fingerprint, fields };
        this.cache.set(id, value);
        return value;
    }

    records(): Extract<WireValuePlan, { kind: 'record' }>[] {
        return this.graph.order
            .map((id) => this.plan(id))
            .filter(
                (plan): plan is Extract<WireValuePlan, { kind: 'record' }> =>
                    plan.kind === 'record',
            );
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

function errorPlan(row: ErrorRow, wires: WirePlans): BoundaryErrorPlan {
    const cases: BoundaryErrorCasePlan[] = row.cases.map((entry) => ({
        name: entry.name,
        discriminator: entry.discriminator,
        payload: entry.payload.map((id) => wires.plan(id)),
    }));
    return { fingerprint: errorFingerprint(cases), cases };
}

function signaturePlan(
    wire: { parameters: readonly WireTypeId[]; result: WireTypeId },
    errors: ErrorRow,
    wires: WirePlans,
): BoundarySignaturePlan {
    return {
        parameters: wire.parameters.map((id) => wires.plan(id)),
        result: wires.plan(wire.result),
        errors: errorPlan(errors, wires),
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
            return `Lm_${plan.fingerprint}`;
    }
};

const goErrorType = (plan: BoundaryErrorPlan): string =>
    plan.cases.length ? `LmE_${plan.fingerprint}` : 'struct{}';

const cErrorType = (plan: BoundaryErrorPlan): string | null =>
    plan.cases.length ? `lm_e_${plan.fingerprint}` : null;

export type CompiledBoundary = {
    readonly concrete: ConcreteProgram;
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

/** Walk a wire plan alongside its concrete layout to find the `Vector(U8)` layout, if any. */
function findBytesLayout(
    concrete: ConcreteProgram,
    plan: WireValuePlan,
    layoutId: string,
): string | undefined {
    const layout = concrete.layouts.find((entry) => entry.id === layoutId);
    if (!layout) return undefined;
    if (plan.kind === 'bytes') return layoutId;
    if (plan.kind !== 'record') return undefined;
    // A boxed nominal record is a one-case union around its record payload.
    if (layout.kind === 'union' && layout.fields.length === 1) {
        const variant = layout.fields[0]!;
        if (variant.kind !== 'code' && variant.kind !== 'tag' && variant.layout)
            return findBytesLayout(concrete, plan, variant.layout);
        return undefined;
    }
    for (const field of plan.fields) {
        const concreteField = layout.fields[field.concreteIndex];
        if (!concreteField || concreteField.kind !== 'value') continue;
        const found = findBytesLayout(concrete, field.plan, concreteField.layout);
        if (found) return found;
    }
    return undefined;
}

/**
 * Optimize and concretely lower the checked program, rooting every selected wrapper. Hosted
 * operations are marked as `host` wrappers so backends never look for a runtime native.
 */
export function compileBoundary(
    boundary: ValidatedBoundary,
    options: EmitOptions,
): CompiledBoundary {
    const optimized = prepareProgram(boundary.program, options.optimization);
    const roots = boundary.roots.map((root) => ({
        unit: root.unitId,
        arguments: [],
        parameters: wrapperParameters(root.signature),
    }));
    const concrete = compileOptimizedConcreteProgram(optimized, boundary.target, roots, {
        hostOperations: boundary.operations.map((operation) => operation.id),
    });
    const wires = new WirePlans(boundary.wireTypes);
    const records = wires.records();
    const errors = new Map<string, BoundaryErrorPlan>();
    const rememberError = (plan: BoundaryErrorPlan) => errors.set(plan.fingerprint, plan);

    const cTaken = new Set<string>();
    const goTaken = new Set<string>();
    let bytesLayout: string | undefined;

    const noteBytes = (plan: WireValuePlan, layoutId: string) => {
        bytesLayout ??= findBytesLayout(concrete, plan, layoutId);
    };
    /** Bytes may first appear in a checked-error payload rather than an argument/result. */
    const noteErrorBytes = (errorLayout: string | undefined, plan: BoundarySignaturePlan) => {
        if (!errorLayout) return;
        const union = concrete.layouts.find((entry) => entry.id === errorLayout);
        if (!union) return;
        for (const casePlan of plan.errors.cases) {
            const variant = union.fields.find((field) => field.name === casePlan.name);
            if (!variant || variant.kind === 'code' || variant.kind === 'tag') continue;
            const payloadLayout = variant.layout;
            if (!payloadLayout) continue;
            casePlan.payload.forEach((payload, index) => {
                const field =
                    casePlan.payload.length === 1
                        ? undefined
                        : concrete.layouts.find((entry) => entry.id === payloadLayout)?.fields[
                              index
                          ];
                const concretePayload =
                    casePlan.payload.length === 1
                        ? payloadLayout
                        : field && field.kind === 'value'
                          ? field.layout
                          : undefined;
                if (concretePayload) noteBytes(payload, concretePayload);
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
        const signature = signaturePlan(root.wire, root.errors, wires);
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
        const signature = signaturePlan(operation.wire, operation.errors, wires);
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

    return {
        concrete,
        c: {
            headers: ['bindings.h', 'bindings_internal.h'],
            exports: cExports,
            hosts: cHosts,
            records,
            errors: [...errors.values()].sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : 1)),
            ...(bytesLayout ? { bytesLayout } : {}),
        },
        go: {
            packageName: 'bindings',
            exports: goExports,
            hosts: goHosts,
            records,
            errors: [...errors.values()].sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : 1)),
            ...(bytesLayout ? { bytesLayout } : {}),
        },
    };
}

export { goWireType, goErrorType, cErrorType, suffixOf, utf8Hex, goPascal };
