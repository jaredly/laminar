// The lowered-program half of boundary compilation: optimize, specialize and concretely lower the
// checked program, then derive the C and Go marshalling plans. This is the only boundary module
// that imports optimized-ir and concrete-ir; targets (and the neutral `src/boundary/emit/wire-plan.ts`)
// depend on it through this helper.
import { structureKey } from '@/src/keys.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import type { OptimizedProgram } from '@/src/optimized-ir/optimized-ir.ts';
import { compileOptimizedConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import { callableStructure } from '@/src/concrete-ir/callable-structure.ts';
import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import type { SemanticType } from '@/src/frontend/elaborated.ts';
import type {
    BoundaryErrorPlan,
    BoundarySignaturePlan,
    CBoundaryExportPlan,
    CBoundaryCallPlan,
    CBoundaryHostPlan,
    CBoundaryOptions,
    CrossingTypes,
    GoBoundaryCallPlan,
    GoBoundaryExportPlan,
    GoBoundaryHostPlan,
    GoBoundaryOptions,
    ReferenceArgument,
    ReferenceEntry,
    ReferenceOperation,
    WireRecordPlan,
    WireUnionPlan,
    WireValuePlan,
} from '@/src/backend/boundary-plan.ts';
import {
    claimTypeNames,
    cUnionTypeName,
    goUnionTypeName,
    mapConcreteCase,
} from '@/src/backend/boundary-wire.ts';
import { isReferenceAbi } from '@/src/boundary/types.ts';
import type {
    ErrorRow,
    ParameterOwnership,
    ValidatedBoundary,
    ValidatedOperation,
    ValidatedWrapper,
    WireTypeId,
} from '@/src/boundary/types.ts';
import type { EmitOptions } from '@/src/boundary/emit/types.ts';
import {
    WirePlans,
    aliasSites,
    aliasSuffix,
    cDerived,
    cErrorType,
    claimAliases,
    goDerived,
    goErrorType,
    goPascal,
    goWireType,
    reserveUnionNames,
    signaturePlan,
    unique,
    type AliasSite,
} from '@/src/boundary/emit/wire-plan.ts';

export type LoweredConcreteBoundary = {
    readonly optimized: OptimizedProgram;
    readonly concrete: ConcreteProgram;
};

export type CompiledBoundary = LoweredConcreteBoundary & {
    readonly c: CBoundaryOptions;
    readonly go: GoBoundaryOptions;
};

/**
 * Data parameters are ordinary values. A lens that a wrapper accepts lasts for the call and is thin:
 * one pointer, to the resource cell that the entry makes or to the host's variable (ABI 3). The
 * variable is whole, a tuple's too, so its items are never apart.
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
export function lowerConcreteBoundary(
    boundary: ValidatedBoundary,
    optimization: EmitOptions['optimization'],
    optimizationMemo: EmitOptions['optimizationMemo'],
    hot = false,
    published?: readonly SemanticType[],
): LoweredConcreteBoundary {
    const optimized = prepareProgram(boundary.program, optimization, optimizationMemo);
    const roots = boundary.roots.map((root) => ({
        unit: root.unitId,
        arguments: [],
        parameters: wrapperParameters(root.signature),
    }));
    const concrete = compileOptimizedConcreteProgram(optimized, boundary.target, roots, {
        hostOperations: boundary.operations.map((operation) => operation.id),
        // A function's slot goes with how it is called, which editing its body must not change.
        lendsAlways: hot,
        replaceable: hot,
        published,
    });
    return { optimized, concrete };
}

/**
 * Lowers a boundary whose values cross by reference (ABI 3), with the layout of every type that
 * crosses. The copying path below parts from this one first: a wire plan has no tuple, vector,
 * opaque type or function.
 */
export function compileReferenceBoundary(
    boundary: ValidatedBoundary,
    options: Pick<EmitOptions, 'optimization' | 'optimizationMemo' | 'hot'>,
): LoweredConcreteBoundary & {
    /** How the program calls the functions that the host holds: `callableStructure`. */
    readonly called: string;
    readonly crossing: CrossingTypes;
    readonly entries: readonly ReferenceEntry[];
    readonly operations: readonly ReferenceOperation[];
} {
    const values: { type: WireTypeId; semantic: SemanticType }[] = [];
    const errors: { row: ErrorRow; semantic: SemanticType }[] = [];
    const isResource = (type: WireTypeId): boolean =>
        boundary.wireTypes.nodes.get(type)!.shape.tag === 'resource';
    /** Adds what crosses in one signature, and says which of `values` and `errors` it is. */
    const cross = ({ signature, wire, errors: row }: ValidatedWrapper | ValidatedOperation) => {
        if (signature.tag !== 'fn') throw Error('A boundary signature must be a function');
        const flows = [...signature.args, signature.result].map((flow, index) => {
            const type = wire.parameters[index] ?? wire.result;
            if (isResource(type)) return undefined;
            // What is lent is a variable of the type that the lens reads.
            const semantic = flow.tag === 'flow' ? flow.read : flow.value;
            return values.push({ type, semantic }) - 1;
        });
        const error = row.cases.length
            ? errors.push({ row, semantic: { tag: 'union', row: signature.throws! } }) - 1
            : undefined;
        return { flows, error };
    };
    boundary.roots.forEach(cross);
    const crossed = boundary.operations.map(cross);
    const lowered = lowerConcreteBoundary(
        boundary,
        options.optimization,
        options.optimizationMemo,
        !!options.hot,
        [...values, ...errors].map((entry) => entry.semantic),
    );
    const { concrete } = lowered;
    options.hot?.hold(concrete);
    const layouts = concrete.published!;
    const once = <T extends { layout: string }>(entries: T[], key: (entry: T) => unknown): T[] => [
        ...new Map(entries.map((entry) => [structureKey(key(entry)), entry])).values(),
    ];
    const argument = (type: WireTypeId, ownership: ParameterOwnership): ReferenceArgument =>
        isResource(type)
            ? 'handle'
            : ownership !== 'borrowed'
              ? ownership === 'owned'
                  ? 'given'
                  : 'lent'
              : 'lens';
    const operations = boundary.operations.map(
        ({ id, binding, wire, ownership, waits }, n): ReferenceOperation => {
            const { flows, error } = crossed[n]!;
            const held = (index: number) =>
                flows[index] === undefined ? {} : { layout: layouts[flows[index]]! };
            return {
                definition: id,
                symbol: binding.symbol,
                types: wire,
                parameters: wire.parameters.map((type, index) => ({
                    how: argument(type, ownership.parameters[index]!),
                    ...held(index),
                })),
                result: {
                    ...held(wire.parameters.length),
                    alone: ownership.result === 'owned',
                },
                ...(error === undefined ? {} : { error: layouts[values.length + error]! }),
                ...(waits ? { waits } : {}),
            };
        },
    );
    return {
        ...lowered,
        called: callableStructure(concrete)(layouts),
        entries: boundary.roots.map(({ binding, wire, ownership }) => ({
            symbol: binding.symbol,
            types: wire,
            parameters: wire.parameters.map((type, n) => argument(type, ownership.parameters[n]!)),
            alone: ownership.result === 'owned',
        })),
        operations,
        crossing: {
            types: boundary.wireTypes,
            values: once(
                values.map(({ type }, n) => ({ type, layout: layouts[n]! })),
                (entry) => [entry.type, entry.layout],
            ),
            errors: once(
                errors.map(({ row }, n) => ({ row, layout: layouts[values.length + n]! })),
                (entry) => [entry.row, entry.layout],
            ),
        },
    };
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
        throw Error('Values cross unchanged on this boundary: use compileReferenceBoundary');
    const { optimized, concrete } = lowerConcreteBoundary(
        boundary,
        options.optimization,
        options.optimizationMemo,
        !!options.hot,
    );
    const wires = new WirePlans(boundary.wireTypes, boundary.sourceNames);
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

        const symbol = root.binding.symbol;
        const base = unique(`lm_${symbol}`, cTaken);
        const goBase = unique(`Lm${goPascal(symbol)}`, goTaken, '');
        const errorType = cErrorType(signature.errors);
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
            errorType: goErrorType(signature.errors),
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

        const symbol = operation.binding.symbol;
        const base = unique(`lm_${symbol}`, cTaken);
        const goBase = unique(`Lm${goPascal(symbol)}`, goTaken, '');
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
            ...(operation.waits ? { waits: operation.waits } : {}),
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
    // Readable names of the records, unions and error rows, claimed after every signature and
    // before any alias. A named union is declared under its source name, so it needs no alias.
    const cTypeNames = claimTypeNames('c', { aggregates, errors: [...errors.values()] }, cReserved);
    const cAliases = claimAliases(
        cSites.filter((site) => !site.plan.sourceNames),
        cReserved,
        (site) => `_${aliasSuffix(site, 'arg', 'result')}`,
        '_',
        cDerived,
    );
    const goTypeNames = claimTypeNames(
        'go',
        { aggregates, errors: [...errors.values()] },
        goReserved,
    );
    const goAliases = claimAliases(
        goSites.filter((site) => !site.plan.sourceNames),
        goReserved,
        (site) => aliasSuffix(site, 'Arg', 'Result'),
        '',
        goDerived,
    );

    // The C error spellings of signatures, now that the error rows have names.
    const cNamed = <T extends CBoundaryCallPlan>(call: T): T => ({
        ...call,
        errorType: cErrorType(call.signature.errors, cTypeNames),
    });

    // The Go spellings of signature types, now that the types have names.
    const goNamed = <T extends GoBoundaryCallPlan>(call: T): T => ({
        ...call,
        resultType: goWireType(call.signature.result, goTypeNames),
        errorType: goErrorType(call.signature.errors, goTypeNames),
    });

    return {
        optimized,
        concrete,
        c: {
            headers: ['bindings.h', 'bindings_internal.h'],
            exports: cExports.map(cNamed),
            hosts: cHosts.map(cNamed),
            aggregates,
            errors: [...errors.values()].sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : 1)),
            typeNames: cTypeNames,
            unionAliases: cAliases,
            ...(bytesLayout ? { bytesLayout } : {}),
        },
        go: {
            packageName: 'bindings',
            entryPolicy: boundary.conventions.entryPolicy,
            typeNames: goTypeNames,
            takenNames: [...goReserved],
            exports: goExports.map(goNamed),
            hosts: goHosts.map(goNamed),
            aggregates,
            errors: [...errors.values()].sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : 1)),
            unionAliases: goAliases,
            ...(bytesLayout ? { bytesLayout } : {}),
        },
    };
}

/** The concrete program of a boundary, however its values cross. */
export const compileConcreteBoundary = (
    boundary: ValidatedBoundary,
    options: Pick<EmitOptions, 'optimization' | 'optimizationMemo'>,
): ConcreteProgram =>
    isReferenceAbi(boundary.abiVersion)
        ? compileReferenceBoundary(boundary, options).concrete
        : compileBoundary(boundary, options).concrete;
