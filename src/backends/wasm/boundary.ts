// The direct Wasm boundary target: the files and recipe for the `wasm-direct-node` and
// `wasm-direct-browser` profiles, plus the direct Wasm boundary plan. Phase 5 of
// docs/plans/boundary-target-registry.md moves `WirePlans`, `signaturePlan` and
// `lowerConcreteBoundary` out of `src/boundary/emit/plan.ts` into `src/backend`; for now this
// module imports them.
import { joinRelative } from '@/src/boundary/assemble/path.ts';
import { binaryFile, textFile } from '@/src/boundary/emit/files.ts';
import { WirePlans, lowerConcreteBoundary, signaturePlan } from '@/src/boundary/emit/plan.ts';
import type { AssemblyRecipe, EmitOptions, EmittedFile } from '@/src/boundary/emit/types.ts';
import type { BoundaryTarget, TargetEmission } from '@/src/boundary/target.ts';
import { isReferenceAbi, type ValidatedBoundary } from '@/src/boundary/types.ts';
import type { BoundaryErrorCasePlan, WireValuePlan } from '@/src/backend/boundary-plan.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { LM_WIRE_MAX_DEPTH, mapConcreteCase } from '@/src/backend/boundary-wire.ts';
import {
    BRIDGE_VERSION,
    type WasmBoundary,
    type WasmBoundaryEntry,
    type WasmBoundaryHost,
    type WasmWireDefinition,
    type WasmWireUnion,
    type WasmWireValue,
} from './bridge.ts';
import { emitWasm } from './emit.ts';
import { generateWasmLoader } from './loader.ts';
import type { ConcreteField, ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';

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
const DIRECT_WIRE_MAX_DEPTH = LM_WIRE_MAX_DEPTH;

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

export const wasmBoundaryTarget: BoundaryTarget = {
    profiles: ['wasm-direct-node', 'wasm-direct-browser'],
    emit(boundary, ctx): TargetEmission {
        // Direct Wasm: emit the binary, the self-contained loader, its declarations and the
        // canonical binding map. No host source is compiled, so there is nothing for a toolchain
        // to do; assembly only stages the authored `.mjs` module and makes the entry runnable.
        const { options, sharedRecipe: shared } = ctx;
        const section = boundary.assemblySection?.section;
        const planned = planWasmBoundary(boundary, {
            optimization: options.optimization,
            optimizationMemo: options.optimizationMemo,
        });
        const wasm = emitWasm(planned.concrete, {
            boundary: planned.boundary,
            maxMemoryPages: ctx.maxMemoryPages,
        });
        // A browser profile is always an embedded module a page imports; a Node product is
        // embedded only when the adapter says so.
        const browser = boundary.profile === 'wasm-direct-browser';
        const embedded = browser || options.product === 'embedded';
        const loader = generateWasmLoader(planned.boundary, {
            abiVersion: shared.abiVersion,
            targetKey: shared.targetKey,
            generatorVersion: shared.generatorVersion,
            loweringFingerprint: shared.loweringFingerprint,
            host: browser ? 'browser' : 'node',
            embedded,
        });
        const files: EmittedFile[] = [
            binaryFile('laminar_generated/program.wasm', 'source', wasm),
            textFile('laminar_generated/loader.mjs', 'source', loader.loader),
            textFile('laminar_generated/loader.d.ts', 'binding', loader.declarations),
            textFile('laminar_generated/program-bindings.json', 'binding', loader.bindings),
        ];
        const w =
            section?.kind === 'wasm-direct-node' || section?.kind === 'wasm-direct-browser'
                ? section
                : undefined;
        const moduleStage = w ? w.module : 'host';
        const entry = w?.entry ?? 'main.mjs';
        const operations = w?.operations;
        // An embedded product is imported, never launched: no driver is made runnable, and the
        // recipe names the generated loader as its entry point.
        const recipe: AssemblyRecipe = {
            schemaVersion: shared.schemaVersion,
            kind: browser ? 'wasm-direct-browser' : 'wasm-direct-node',
            profile: shared.profile,
            targetKey: shared.targetKey,
            abiVersion: shared.abiVersion,
            generatorVersion: shared.generatorVersion,
            abiFingerprint: shared.abiFingerprint,
            loweringFingerprint: shared.loweringFingerprint,
            output: embedded ? 'module' : 'executable',
            module: moduleStage,
            entry,
            ...(operations ? { operations } : {}),
            bindings: 'laminar_generated/program-bindings.json',
            executable: embedded
                ? 'laminar_generated/loader.mjs'
                : joinRelative(moduleStage, entry),
            bridgeVersion: BRIDGE_VERSION,
            assets: shared.assets,
            ...(w
                ? {
                      inputs: {
                          module: w.module,
                          ...(w.bindings ? { bindings: w.bindings } : {}),
                      },
                  }
                : {}),
            generated: ctx.generatedInputs(files),
            additionalFingerprints: shared.additionalFingerprints,
        };
        return { files, recipe };
    },
};
