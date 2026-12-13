import { executionBehavior } from '../execution-behavior.ts';
// The internal boundary API's validation entrypoint. It is synchronous, deterministic and has
// no filesystem/network/subprocess access: unsupported shapes, incomplete maps, invalid foreign
// symbols, ABI/profile mismatches and suspending conventions all fail before any foreign tool.
import { BackendDiagnostic, targetConfig, targetKey } from '../backend/target.ts';
import type { TargetConfig } from '../backend/target.ts';
import type { SemanticEffects } from '../frontend/elaborated.ts';
import { abiFingerprint, canonicalJson, compareCodePoints } from './fingerprint.ts';
import { backendForProfile, resolveBindings } from './bindings.ts';
import { validateAssemblyDeclaration } from './assemble/manifest.ts';
import { decodeDeclarationIdentity } from '../frontend/identity.ts';
import {
    checkSignature,
    mergeWireGraphs,
    type SignatureCheck,
    type SignatureRole,
    type TransferPolicy,
} from './transfer.ts';
import type {
    BoundaryDiagnostic,
    BoundaryLanguagePolicy,
    BoundarySpec,
    CheckedProgram,
    ErrorRow,
    OwnershipModel,
    SourceMark,
    ValidatedBoundary,
    ValidatedOperation,
    ValidatedWrapper,
    Validation,
    WrapperExportInput,
} from './types.ts';
import {
    abiAvailableOnProfile,
    conventionsFor,
    DEFAULT_GENERATOR_VERSION,
    isReferenceAbi,
    REFERENCE_ABI_VERSION,
    SUPPORTED_ABI_VERSION,
    SUPPORTED_ABI_VERSIONS,
    invalid,
    sealValidatedBoundary,
    valid,
} from './types.ts';

const diag = (
    code: string,
    message: string,
    loc?: SourceMark,
    help: readonly string[] = [],
    path?: readonly string[],
): BoundaryDiagnostic => ({
    stage: 'backend',
    code,
    message,
    ...(loc ? { primary: { ...loc, label: message } } : {}),
    related: [],
    help: [...help],
    ...(path ? { path: [...path] } : {}),
});

const checkTargetProfile = (
    profile: BoundarySpec['profile'],
    target: TargetConfig,
    diagnostics: BoundaryDiagnostic[],
): void => {
    if (profile === 'wasm-direct-node') {
        if (
            target.abi !== 'wasm' ||
            target.runtime !== 'wasm-node' ||
            target.toolchain.compiler !== 'laminar-wasm' ||
            target.triple !== 'wasm32-unknown-unknown' ||
            target.pointerBits !== 32 ||
            target.byteOrder !== 'little'
        )
            diagnostics.push(
                diag(
                    'boundary/profile-target',
                    `Profile wasm-direct-node needs the 32-bit little-endian direct Wasm ABI, wasm-node runtime and laminar-wasm compiler, not ${target.abi}/${target.runtime}/${target.toolchain.compiler}`,
                ),
            );
        return;
    }
    if (profile === 'c-native') {
        if (target.abi !== 'c11' || target.runtime !== 'native')
            diagnostics.push(
                diag(
                    'boundary/profile-target',
                    `Profile c-native needs a native C11 target, not ${target.abi}/${target.runtime}`,
                ),
            );
        return;
    }
    if (profile === 'emscripten-node') {
        if (
            target.abi !== 'c11' ||
            target.runtime !== 'emscripten-node' ||
            target.toolchain.compiler !== 'emscripten'
        )
            diagnostics.push(
                diag(
                    'boundary/profile-target',
                    `Profile emscripten-node needs the C11 ABI, emscripten-node runtime and emscripten compiler, not ${target.abi}/${target.runtime}/${target.toolchain.compiler}`,
                ),
            );
        return;
    }
    if (profile === 'wasm-browser') {
        if (
            target.abi !== 'c11' ||
            target.runtime !== 'emscripten-browser' ||
            target.toolchain.compiler !== 'emscripten' ||
            target.triple !== 'wasm32-unknown-emscripten' ||
            target.pointerBits !== 32 ||
            target.byteOrder !== 'little'
        )
            diagnostics.push(
                diag(
                    'boundary/profile-target',
                    `Profile wasm-browser needs the 32-bit little-endian wasm32 C11 ABI, emscripten-browser runtime and emscripten compiler, not ${target.abi}/${target.runtime}/${target.toolchain.compiler}`,
                ),
            );
        return;
    }
    if (profile === 'ts-browser') {
        if (
            target.abi !== 'esnext' ||
            target.runtime !== 'js' ||
            target.toolchain.compiler !== 'tsc' ||
            !target.features.includes('browser')
        )
            diagnostics.push(
                diag(
                    'boundary/profile-target',
                    `Profile ts-browser needs the esnext ABI, js runtime, tsc toolchain and the "browser" feature, not ${target.abi}/${target.runtime}/${target.toolchain.compiler}`,
                ),
            );
        return;
    }
    if (profile === 'go-native') {
        if (target.abi !== 'go' || target.runtime !== 'go' || target.toolchain.compiler !== 'go')
            diagnostics.push(
                diag(
                    'boundary/profile-target',
                    `Profile go-native needs the Go ABI, Go runtime and Go compiler, not ${target.abi}/${target.runtime}/${target.toolchain.compiler}`,
                ),
            );
        return;
    }
    if (profile === 'ts-node') {
        if (
            target.abi !== 'esnext' ||
            target.runtime !== 'js' ||
            target.toolchain.compiler !== 'tsc'
        )
            diagnostics.push(
                diag(
                    'boundary/profile-target',
                    `Profile ts-node needs the esnext ABI, js runtime and tsc toolchain, not ${target.abi}/${target.runtime}/${target.toolchain.compiler}`,
                ),
            );
        return;
    }
    diagnostics.push(diag('boundary/profile-target', `Unknown profile ${JSON.stringify(profile)}`));
};

const wrapperLoc = (input: WrapperExportInput): SourceMark | undefined => input.loc;

/** Wire value kinds the direct Wasm bridge can carry in its first (stage 1) slice. */
const WASM_WIRE_KINDS: ReadonlySet<string> = new Set([
    'unit',
    'bool',
    'u8',
    'u32',
    'int',
    'u64',
    'float',
    'string',
]);

/** Readable source spelling of a declaration identity for diagnostics (`Console.line`). */
const definitionDisplayName = (identity: string): string => {
    const decoded = decodeDeclarationIdentity(identity);
    return decoded ? decoded.path.join('.') : identity;
};

/**
 * The direct Wasm bridge's first wire subset. It is checked here, against the complete declared
 * operation table and every selected wrapper, so an unsupported shape fails at validation rather
 * than when (or if) lowering reaches it. Only top-level parameter/result shapes are restricted:
 * supported kinds are all scalars, so any compound shape is refused whole.
 */
const checkWasmWireSubset = (
    role: 'operation' | 'entry',
    identity: string,
    check: SignatureCheck,
    loc: SourceMark | undefined,
    diagnostics: BoundaryDiagnostic[],
): void => {
    const display = definitionDisplayName(identity);
    const label = role === 'operation' ? 'Hosted operation' : 'Exported entry';
    if (!check.wire) return;
    const kindAt = (id: string): string => check.graph.nodes.get(id)?.shape.tag ?? 'unknown';
    check.wire.parameters.forEach((id, index) => {
        const kind = kindAt(id);
        if (WASM_WIRE_KINDS.has(kind)) return;
        diagnostics.push(
            diag(
                'boundary/wasm-wire-unsupported',
                `${label} ${display} parameter ${index} has unsupported wire kind ${kind}`,
                loc,
                [
                    'The first direct Wasm slice carries Unit, Bool, U8, U32, Int, U64, Float and String only',
                ],
                ['parameter ' + index],
            ),
        );
    });
    const resultKind = kindAt(check.wire.result);
    if (!WASM_WIRE_KINDS.has(resultKind))
        diagnostics.push(
            diag(
                'boundary/wasm-wire-unsupported',
                `${label} ${display} result has unsupported wire kind ${resultKind}`,
                loc,
                [
                    'The first direct Wasm slice carries Unit, Bool, U8, U32, Int, U64, Float and String only',
                ],
                ['result'],
            ),
        );
    // A checked entry cannot deliver a declared error to the host until stage 2.
    if (role === 'entry' && check.errors?.cases.length)
        diagnostics.push(
            diag(
                'boundary/wasm-entry-error',
                `${label} ${display} declares checked errors (${check.errors.cases
                    .map((entry) => entry.name)
                    .join(
                        ', ',
                    )}); the first direct Wasm slice cannot return one from a public entry`,
                loc,
            ),
        );
    // Hosted operations may raise a nullary case; payloads travel in stage 2.
    for (const entry of check.errors?.cases ?? [])
        if (entry.payload.length)
            diagnostics.push(
                diag(
                    'boundary/wasm-error-payload',
                    `${label} ${display} checked error case ${JSON.stringify(entry.name)} has a payload; the first direct Wasm slice supports nullary cases only`,
                    loc,
                ),
            );
};

/**
 * Validate the complete boundary contract and produce the opaque representation every later
 * stage consumes. The fixture builder and production callers feed the same inputs.
 */
export function validateBoundary(
    program: CheckedProgram,
    spec: BoundarySpec,
): Validation<ValidatedBoundary> {
    const diagnostics: BoundaryDiagnostic[] = [];

    if (
        !Number.isInteger(spec.abiVersion) ||
        !(SUPPORTED_ABI_VERSIONS as readonly number[]).includes(spec.abiVersion)
    )
        diagnostics.push(
            diag(
                'boundary/unsupported-abi',
                `Unsupported boundary ABI version ${String(spec.abiVersion)}; expected one of ${SUPPORTED_ABI_VERSIONS.join(', ')}`,
            ),
        );
    // The direct Wasm profile has one wire convention: ABI 1 (data only). Resources (ABI 2) and
    // the TypeScript reference interface (ABI 3) are separate designs and are refused by name.
    if (spec.profile === 'wasm-direct-node' && spec.abiVersion !== SUPPORTED_ABI_VERSION)
        diagnostics.push(
            diag(
                'boundary/unsupported-abi',
                `Profile wasm-direct-node supports only boundary ABI ${SUPPORTED_ABI_VERSION}, not ${String(spec.abiVersion)}`,
            ),
        );
    // The reference interface exists only where the program's values are the host's values, which
    // is the TypeScript profiles; any other profile refuses it by name rather than silently
    // falling back to the copying wire format.
    if (
        spec.profile !== 'wasm-direct-node' &&
        (SUPPORTED_ABI_VERSIONS as readonly number[]).includes(spec.abiVersion) &&
        !abiAvailableOnProfile(spec.abiVersion, spec.profile)
    )
        diagnostics.push(
            diag(
                'boundary/unsupported-abi',
                `Boundary ABI ${spec.abiVersion} (runtime values by reference) is available only on the ts-node and ts-browser profiles, not ${spec.profile}`,
                undefined,
                [
                    `Use ABI ${REFERENCE_ABI_VERSION - 1} or lower on ${spec.profile}; C, Go and WebAssembly reference interfaces are separate work`,
                ],
            ),
        );
    const referenceInterface =
        isReferenceAbi(spec.abiVersion) && abiAvailableOnProfile(spec.abiVersion, spec.profile);
    const generatorVersion = spec.generatorVersion ?? DEFAULT_GENERATOR_VERSION;
    if (!Number.isInteger(generatorVersion) || generatorVersion !== DEFAULT_GENERATOR_VERSION)
        diagnostics.push(
            diag(
                'boundary/unsupported-generator',
                `Invalid generated binding format version ${String(generatorVersion)}`,
            ),
        );
    const languagePolicy: BoundaryLanguagePolicy = spec.languagePolicy ?? {
        typeErrors: 'strict',
    };
    if (languagePolicy.typeErrors !== 'strict' && languagePolicy.typeErrors !== 'defer')
        diagnostics.push(
            diag(
                'boundary/invalid-language-policy',
                `Unknown type-error policy ${JSON.stringify(languagePolicy.typeErrors)}`,
            ),
        );

    let target: TargetConfig | undefined;
    try {
        target = targetConfig(spec.target);
    } catch (error) {
        if (!(error instanceof BackendDiagnostic)) throw error;
        diagnostics.push(diag('boundary/invalid-target', error.message));
    }
    if (target) checkTargetProfile(spec.profile, target, diagnostics);
    // There is no scheduler in the direct Wasm runtime; admit the declaration's effect only as a
    // clear rejection rather than letting a reachable task silently pass the synchronous contract.
    if (spec.profile === 'wasm-direct-node' && spec.scheduler)
        diagnostics.push(
            diag(
                'boundary/wasm-scheduler',
                'Profile wasm-direct-node has no scheduler; remove the adapter scheduler declaration',
            ),
        );

    if (program.runtimeAuthority && program.runtimeAuthority.ownerId !== spec.ownerId)
        diagnostics.push(
            diag(
                'boundary/runtime-authority',
                'Program runtime authority belongs to another selected platform',
            ),
        );
    const transferPolicy: TransferPolicy = {
        authorizedOpaqueTypes: new Set(spec.authorizedOpaqueTypes ?? []),
        authorizedResources: new Set(spec.authorizedResources ?? []),
        resourceOwnerId: spec.ownerId ?? '',
        abiVersion: spec.abiVersion,
        // Every profile converts nominal sums and recursive types (TypeScript: stage 4, C and the
        // profiles that convert through C: stage 7, Go: stage 8). An explicit `false` restores the
        // old rejection (tests of the gate).
        allowNominalSums: spec.allowNominalSums ?? true,
        // `Option` is an ordinary tagged value in the TypeScript program (`{tag: 'Some', items: [x]}`),
        // so it crosses as a nominal sum there (tea-ui's `Model` holds options); the other profiles
        // wait for task 07.
        allowOption: spec.profile === 'ts-node' || spec.profile === 'ts-browser',
        reference: referenceInterface,
        // Suspension of selected-platform operations comes from validated service metadata,
        // never from effect spelling; these are only extra caller-declared names.
        suspendingEffects: new Set(spec.suspendingEffects ?? []),
    };

    // The checked declaration table is independent of adapter bindings, so omitting an
    // unused operation or rewriting its signature cannot silently change the contract.
    const declarations = new Map(
        program.hostedDeclarations.map((entry) => [entry.definition, entry]),
    );
    for (const declaration of program.hostedDeclarations) {
        const service = program.runtimeAuthority?.bindings.find(
            (b) => b.operation === declaration.definition,
        );
        if (service) {
            if (canonicalJson(service.signature) !== canonicalJson(declaration))
                diagnostics.push(
                    diag(
                        'boundary/runtime-authority',
                        'Runtime binding disagrees with its checked declaration',
                    ),
                );
            if (spec.operations.some((o) => o.id === declaration.definition))
                diagnostics.push(
                    diag(
                        'boundary/runtime-operation',
                        'Runtime services do not use the synchronous foreign wire ABI',
                    ),
                );
            continue;
        }
        if (!spec.operations.some((operation) => operation.id === declaration.definition))
            diagnostics.push(
                diag(
                    'boundary/missing-operation',
                    `Missing checked hosted operation ${JSON.stringify(declaration.definition)}`,
                ),
            );
        if (program.units.some((unit) => unit.definition === declaration.definition))
            diagnostics.push(
                diag(
                    'boundary/host-operation-body',
                    `Hosted operation ${JSON.stringify(declaration.definition)} must not have an executable body`,
                ),
            );
    }
    if (program.effectsErased)
        diagnostics.push(
            diag(
                'boundary/erased-effects',
                'Boundary validation requires checked effect metadata before effect erasure',
            ),
        );

    // Operations: the complete adapter set, including ones the application never calls.
    const operationChecks = new Map<string, SignatureCheck>();
    const operationIds = new Set<string>();
    for (const operation of spec.operations) {
        if (operationIds.has(operation.id))
            diagnostics.push(
                diag(
                    'boundary/duplicate-operation',
                    `Duplicate hosted operation ID ${JSON.stringify(operation.id)}`,
                    operation.loc,
                ),
            );
        operationIds.add(operation.id);
        if (!operation.id.trim())
            diagnostics.push(
                diag('boundary/invalid-operation', 'Hosted operation ID must not be empty'),
            );
        if (!operation.ownerId.trim())
            diagnostics.push(
                diag(
                    'boundary/invalid-operation',
                    `Hosted operation ${JSON.stringify(operation.id)} needs a non-empty owner identity`,
                    operation.loc,
                ),
            );
        const declaration = declarations.get(operation.id);
        if (!declaration)
            diagnostics.push(
                diag(
                    'boundary/unknown-operation',
                    `No checked hosted declaration ${JSON.stringify(operation.id)}`,
                    operation.loc,
                ),
            );
        else if (canonicalJson(declaration.type) !== canonicalJson(operation.signature))
            diagnostics.push(
                diag(
                    'boundary/operation-signature',
                    `Hosted operation ${JSON.stringify(operation.id)} disagrees with its checked signature`,
                    operation.loc,
                ),
            );
        const role: SignatureRole = {
            id: operation.id,
            role: 'operation',
            loc: operation.loc,
            convention: operation.convention,
            quantified: declaration?.quantified,
        };
        const check = checkSignature(program, operation.signature, role, transferPolicy);
        operationChecks.set(operation.id, check);
        diagnostics.push(...check.diagnostics);
    }

    // Exported wrappers: found in the checked program by canonical definition identity.
    const wrapperChecks = new Map<
        string,
        { check: SignatureCheck; unitId: string; loc?: SourceMark }
    >();
    const exportDefinitions = new Set<string>();
    for (const exported of spec.exports) {
        if (exportDefinitions.has(exported.definition))
            diagnostics.push(
                diag(
                    'boundary/duplicate-export',
                    `Duplicate exported wrapper ${JSON.stringify(exported.definition)}`,
                    wrapperLoc(exported),
                ),
            );
        exportDefinitions.add(exported.definition);
        const unit = program.units.find(
            (candidate) => candidate.definition === exported.definition,
        );
        if (!unit) {
            diagnostics.push(
                diag(
                    'boundary/unknown-export',
                    `No checked definition ${JSON.stringify(exported.definition)} to export`,
                    wrapperLoc(exported),
                ),
            );
            continue;
        }
        const signature = unit.signature.type;
        const loc =
            wrapperLoc(exported) ??
            (unit.origins[0]
                ? {
                      ...(unit.origins[0].sourceId ? { sourceId: unit.origins[0].sourceId } : {}),
                      span: {
                          start: unit.origins[0].loc ?? 0,
                          end: (unit.origins[0].loc ?? 0) + 1,
                      },
                  }
                : undefined);
        const check = checkSignature(
            program,
            signature,
            {
                id: exported.definition,
                role: 'wrapper',
                loc,
                quantified: unit.signature.quantified,
            },
            transferPolicy,
        );
        wrapperChecks.set(exported.definition, { check, unitId: unit.id, loc });
        diagnostics.push(...check.diagnostics);
        // The TypeScript backend refuses a wrapper that can throw (`ts-export`), because an exported
        // entry has no way to deliver a program-level checked error to the host: failures travel as
        // result data. Say so at validation too, so the reference interface never plans a wrapper
        // the emitter would reject later; the two layers stay in agreement.
        if (referenceInterface && check.errors?.cases.length)
            diagnostics.push(
                diag(
                    'boundary/wrapper-throws',
                    `${exported.definition}: an exported wrapper cannot throw ${check.errors.cases
                        .map((entry) => entry.name)
                        .join(', ')}; return the failure as data`,
                    loc,
                    [],
                    ['signature', 'errors'],
                ),
            );
        // Host-owned lending is implemented for the C and TypeScript products; the Go entry
        // conversion does not exist yet, so say so instead of failing inside the lowering.
        if (spec.profile === 'go-native' && check.ownership?.parameters.includes('borrowed'))
            diagnostics.push(
                diag(
                    'boundary/unsupported-lending',
                    `${exported.definition}: the go-native profile does not accept a borrowed resource parameter on an exported wrapper yet`,
                    loc,
                ),
            );
    }

    // The direct Wasm profile's first wire subset. Walk the complete declared operation table
    // (including operations the program never calls) and every selected wrapper.
    if (spec.profile === 'wasm-direct-node') {
        for (const operation of spec.operations) {
            const check = operationChecks.get(operation.id);
            if (check)
                checkWasmWireSubset('operation', operation.id, check, operation.loc, diagnostics);
            if (operation.convention === 'suspending')
                diagnostics.push(
                    diag(
                        'boundary/wasm-suspending',
                        `Hosted operation ${definitionDisplayName(operation.id)} declares a suspending convention; wasm-direct-node is synchronous`,
                        operation.loc,
                    ),
                );
        }
        for (const exported of spec.exports) {
            const found = wrapperChecks.get(exported.definition);
            if (found)
                checkWasmWireSubset(
                    'entry',
                    exported.definition,
                    found.check,
                    found.loc,
                    diagnostics,
                );
        }
    }

    // Assembly section: structural/path validation only (no filesystem access). The selected
    // profile is the only one assembled; emission folds these declarations into the recipe.
    let assemblySection: ValidatedBoundary['assemblySection'];
    if (spec.assembly?.declaration !== undefined) {
        const section = validateAssemblyDeclaration(spec.assembly, spec.profile);
        if (!section.ok) diagnostics.push(...section.diagnostics);
        else assemblySection = section.value;
    }

    // Production package checking supplies validated authority; legacy low-level fixtures
    // retain the conservative name fallback until they also supply that metadata.
    try {
        const behavior = executionBehavior(
            program,
            spec.exports.map((e) => e.definition),
            operationIds,
        );
        // The TypeScript driver owns a scheduler, and a native adapter may opt in when its
        // runtime implements the task services itself (Go's goroutines, channels and timers).
        // Such an adapter's host still calls the exported entry synchronously, so the version-1
        // foreign-operation contract is unchanged. Other native profiles keep the synchronous
        // contract and have no task implementation.
        if (
            behavior.unknown ||
            (spec.profile !== 'ts-node' &&
                spec.profile !== 'ts-browser' &&
                !spec.scheduler &&
                (behavior.suspends || behavior.scheduler))
        )
            diagnostics.push(
                diag(
                    'boundary/suspending',
                    behavior.unknown
                        ? 'Unknown reachable execution behavior is unsupported at a boundary export'
                        : 'Reachable runtime services can suspend or require a scheduler; version 1 is synchronous',
                ),
            );
    } catch (error) {
        diagnostics.push(diag('boundary/runtime-authority', String(error)));
    }

    // Bindings: exactly one entry per operation and per selected wrapper.
    const bindingsResult = resolveBindings(spec.bindings, {
        operations: [...operationIds].sort(compareCodePoints),
        exports: [...exportDefinitions].sort(compareCodePoints),
        abiVersion: spec.abiVersion,
        backend: backendForProfile(spec.profile),
    });
    if (!bindingsResult.ok) diagnostics.push(...bindingsResult.diagnostics);

    if (diagnostics.length) return invalid(...diagnostics);
    if (!bindingsResult.ok) return invalid(...bindingsResult.diagnostics);

    const bindings = bindingsResult.value;
    const bindingByHosted = new Map(bindings.hosted.map((entry) => [entry.identity, entry]));
    const bindingByExport = new Map(bindings.exports.map((entry) => [entry.identity, entry]));

    const operations: ValidatedOperation[] = [];
    for (const supplied of spec.operations) {
        const check = operationChecks.get(supplied.id)!;
        const binding = bindingByHosted.get(supplied.id);
        if (!binding || !check.wire || !check.ownership || !check.errors) continue;
        operations.push({
            id: supplied.id,
            ownerId: supplied.ownerId,
            signature: supplied.signature,
            ...(check.effects ? { effects: check.effects } : {}),
            ownership: check.ownership,
            errors: check.errors,
            wire: check.wire,
            ...(check.containers.size ? { containers: check.containers } : {}),
            binding,
            ...(supplied.loc ? { loc: supplied.loc } : {}),
        });
    }

    const roots: ValidatedWrapper[] = [];
    for (const exported of spec.exports) {
        const found = wrapperChecks.get(exported.definition);
        if (!found) continue;
        const { check, unitId, loc } = found;
        const binding = bindingByExport.get(exported.definition);
        if (!binding || !check.wire || !check.ownership || !check.errors) continue;
        roots.push({
            definition: exported.definition,
            unitId,
            signature: check.signature!,
            ...(check.effects ? { effects: check.effects } : {}),
            ownership: check.ownership,
            errors: check.errors,
            wire: check.wire,
            ...(check.containers.size ? { containers: check.containers } : {}),
            binding,
            ...(loc ? { loc } : {}),
        });
    }

    const wireTypes = mergeWireGraphs([
        ...[...operationChecks.values()].map((check) => check.graph),
        ...[...wrapperChecks.values()].map((entry) => entry.check.graph),
    ]);

    const effects = new Map<string, SemanticEffects>();
    const ownership = new Map<string, OwnershipModel>();
    const errors = new Map<string, ErrorRow>();
    for (const operation of operations) {
        if (operation.effects) effects.set(operation.id, operation.effects);
        ownership.set(operation.id, operation.ownership);
        errors.set(operation.id, operation.errors);
    }
    for (const wrapper of roots) {
        if (wrapper.effects) effects.set(wrapper.definition, wrapper.effects);
        ownership.set(wrapper.definition, wrapper.ownership);
        errors.set(wrapper.definition, wrapper.errors);
    }

    const targetValue = target!;
    const abiFingerprintValue = abiFingerprint({
        profile: spec.profile,
        target: targetValue,
        targetKey: targetKey(targetValue),
        abiVersion: spec.abiVersion,
        generatorVersion,
        conventions: conventionsFor(spec.profile, spec.entryPolicy, spec.abiVersion),
        operations,
        roots,
        wireTypes,
        bindings,
    });

    return valid(
        sealValidatedBoundary({
            program,
            roots,
            operations,
            wireTypes,
            bindings,
            profile: spec.profile,
            target: targetValue,
            targetKey: targetKey(targetValue),
            abiVersion: spec.abiVersion,
            generatorVersion,
            abiFingerprint: abiFingerprintValue,
            conventions: conventionsFor(spec.profile, spec.entryPolicy, spec.abiVersion),
            effects,
            ownership,
            errors,
            ...(spec.assembly ? { assembly: spec.assembly } : {}),
            ...(assemblySection ? { assemblySection } : {}),
            languagePolicy,
            ...(spec.sources ? { sources: spec.sources } : {}),
            ...(spec.adapterId !== undefined ? { adapterId: spec.adapterId } : {}),
            ...(spec.ownerId !== undefined ? { ownerId: spec.ownerId } : {}),
        }),
    );
}
