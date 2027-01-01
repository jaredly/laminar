// Stage 3 assembly: write declared host inputs and generated files into the destination, invoke
// only the selected profile's tools with argument arrays, verify the inventory, then write the
// artifact description and mark the destination complete.
//
// Generation (`emitBoundary`) remains pure. `writeEmittedArtifact` stages an emitted inventory
// without invoking a foreign compiler; `assembleArtifact` builds a native executable. Profile-
// specific staging, tool invocation, flags and identity live behind `AssemblyDriver`; this file
// enforces path safety, collisions, inventory verification, caching and publishing.
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { stableHash } from '@/src/stable-hash.ts';
import {
    diag,
    digestBytes,
    staged,
    write,
    type AssemblyDiagnostic,
    type AssemblyDiagnosticCategory,
    type AssemblyDriver,
    type AssemblyDrivers,
    type AssemblyMode,
    type AssemblyStageState,
    type BuildOptions,
    type StagedEntry,
} from '@/src/backend/boundary-assemble.ts';
import { compareCodePoints } from '../../core/text.ts';
import type { EmittedBoundary } from '../emit/types.ts';
import {
    ARTIFACT_FILE_NAME,
    parseArtifactDescription,
    serializeArtifactDescription,
    type ArtifactDescriptionV1,
    type ArtifactExecution,
    type ArtifactFileEntry,
    type ArtifactFileRole,
    type ArtifactRequirements,
    type ArtifactState,
} from './artifact.ts';
import {
    collectFile,
    diskInputMaterializer,
    memoryInputMaterializer,
    type InputMaterializer,
    type InputProblem,
} from './inputs.ts';
import { computeAssemblyFingerprint } from './fingerprint.ts';
import { restoreAssemblyCache, storeAssemblyCache } from './cache.ts';
import {
    INCOMPLETE_FILE_NAME,
    claimDestination,
    completeDestination,
    destinationProblem,
} from './destination.ts';
import {
    collidesWithReserved,
    findPathCollisions,
    isPathProblem,
    normalizeRelativePath,
} from './path.ts';
import {
    localToolchainResolver,
    sanitizeEnvironment,
    ToolchainError,
    type ResolvedToolchain,
} from './toolchain.ts';

export type {
    AssemblyDiagnostic,
    AssemblyDiagnosticCategory,
    AssemblyMode,
    AssemblyOptimization,
    AssemblySanitizer,
    BuildOptions,
    CachePolicy,
    KnownToolchain,
} from '@/src/backend/boundary-assemble.ts';

export type CompletedArtifact = {
    /** Absolute artifact root (the destination). */
    readonly root: string;
    readonly description: ArtifactDescriptionV1;
    readonly files: readonly ArtifactFileEntry[];
    /** Deterministic assembly key; stage 4 consumes this instead of re-reading inputs. */
    readonly assemblyFingerprint: string;
    readonly cacheStatus?: 'hit' | 'miss' | 'disabled' | 'bypassed';
};

export type AssemblyFailure = {
    readonly ok: false;
    readonly diagnostics: readonly AssemblyDiagnostic[];
    readonly stagingPath?: string;
};

export type AssemblyResult =
    | { readonly ok: true; readonly value: CompletedArtifact }
    | AssemblyFailure;

const inputDiagnostics = (
    problems: readonly InputProblem[],
    category: AssemblyDiagnosticCategory,
): AssemblyDiagnostic[] => problems.map((problem) => diag(problem.code, problem.message, category));

const fileSha = (path: string): string => digestBytes(readFileSync(path));

const withStage = (
    diagnostics: readonly AssemblyDiagnostic[],
    stagingPath: string | undefined,
): AssemblyDiagnostic[] =>
    diagnostics.map((entry) =>
        entry.stagingPath ? entry : { ...entry, ...(stagingPath ? { stagingPath } : {}) },
    );

const failure = (
    diagnostics: readonly AssemblyDiagnostic[],
    stagingPath?: string,
): AssemblyFailure => ({
    ok: false,
    diagnostics: withStage(diagnostics, stagingPath),
    ...(stagingPath ? { stagingPath } : {}),
});

/** Materialize every declared host input, asset and generated file for one artifact. */
function materialize(
    emitted: EmittedBoundary,
    driver: AssemblyDriver,
    materializer: InputMaterializer,
    options?: BuildOptions,
): { entries: StagedEntry[]; problems: readonly InputProblem[]; state: AssemblyStageState } {
    const entries: StagedEntry[] = [];
    const problems: InputProblem[] = [];

    for (const file of emitted.files) {
        entries.push(staged('', file.path, file.role, file.bytes));
    }

    const contribution = driver.stage(emitted, { materializer, ...(options ? { options } : {}) });
    entries.push(...contribution.entries);
    problems.push(...contribution.problems);

    for (const asset of emitted.recipe.assets) {
        const destination = normalizeRelativePath(asset.destination);
        if (isPathProblem(destination)) {
            problems.push({ code: destination.code, message: destination.message });
            continue;
        }
        if (!destination.startsWith('assets/')) {
            problems.push({
                code: 'assembly/asset-path',
                message: `Asset destination ${JSON.stringify(destination)} must start with "assets/"`,
            });
            continue;
        }
        if (collidesWithReserved(destination)) {
            problems.push({
                code: 'assembly/output-collision',
                message: `Asset destination ${JSON.stringify(destination)} collides with a generated path`,
            });
            continue;
        }
        const file = collectFile(
            materializer,
            asset.source,
            destination,
            `asset ${JSON.stringify(asset.source)}`,
        );
        problems.push(...file.problems);
        if (file.file)
            entries.push(staged(file.file.inputPath, destination, 'asset', file.file.bytes));
    }

    const collisions = findPathCollisions(
        entries.map((entry) => ({ path: entry.stagedPath, label: entry.inputPath || 'generated' })),
    );
    problems.push(
        ...collisions.map((problem) => ({ code: problem.code, message: problem.message })),
    );
    for (const entry of entries) {
        if ([ARTIFACT_FILE_NAME, INCOMPLETE_FILE_NAME].includes(entry.stagedPath)) {
            problems.push({
                code: 'assembly/output-collision',
                message: `No input may produce ${entry.stagedPath}`,
            });
        }
    }
    return { entries, problems, state: contribution.state ?? {} };
}

function inventoryStage(
    stage: string,
    expected: ReadonlyMap<string, ArtifactFileRole>,
): { files?: ArtifactFileEntry[]; diagnostics: AssemblyDiagnostic[] } {
    const diagnostics: AssemblyDiagnostic[] = [];
    const files: ArtifactFileEntry[] = [];
    const visit = (relative: string): void => {
        const absolute = relative === '.' ? stage : join(stage, relative);
        for (const name of readdirSync(absolute).sort()) {
            const child = relative === '.' ? name : `${relative}/${name}`;
            if (child === ARTIFACT_FILE_NAME || child === INCOMPLETE_FILE_NAME) continue;
            const stat = lstatSync(join(stage, child));
            if (stat.isSymbolicLink()) {
                diagnostics.push(
                    diag(
                        'assembly/publish-invalid',
                        `Staged path ${JSON.stringify(child)} is a symlink`,
                        'publish',
                    ),
                );
                continue;
            }
            if (stat.isDirectory()) {
                visit(child);
                continue;
            }
            if (!stat.isFile()) {
                diagnostics.push(
                    diag(
                        'assembly/publish-invalid',
                        `Staged path ${JSON.stringify(child)} is not a regular file`,
                        'publish',
                    ),
                );
                continue;
            }
            const role = expected.get(child);
            if (!role) {
                diagnostics.push(
                    diag(
                        'assembly/publish-invalid',
                        `Unexpected staged file ${JSON.stringify(child)}`,
                        'publish',
                    ),
                );
                continue;
            }
            files.push({
                path: child,
                role,
                sha256: fileSha(join(stage, child)),
                executable:
                    role === 'executable' &&
                    (process.platform === 'win32' || (stat.mode & 0o111) !== 0),
            });
        }
    };
    visit('.');
    for (const path of expected.keys()) {
        if (!files.some((file) => file.path === path))
            diagnostics.push(
                diag(
                    'assembly/publish-invalid',
                    `Expected artifact file ${JSON.stringify(path)} is missing`,
                    'publish',
                ),
            );
    }
    files.sort((a, b) => compareCodePoints(a.path, b.path));
    return { files, diagnostics };
}

function runtimeRequirement(emitted: EmittedBoundary): readonly string[] {
    return [emitted.target.runtime];
}

function assembleInternal(
    emitted: EmittedBoundary,
    options: BuildOptions,
    mode: AssemblyMode,
    drivers: AssemblyDrivers,
): AssemblyResult {
    const diagnostics: AssemblyDiagnostic[] = [];
    if (!options.inputs)
        return failure([
            diag('assembly/missing-inputs', 'BuildOptions.inputs is required', 'validation'),
        ]);
    if (options.optimization !== undefined && ![0, 1, 2, 3, 's'].includes(options.optimization))
        diagnostics.push(
            diag(
                'assembly/invalid-option',
                `Unsupported optimization ${JSON.stringify(options.optimization)}`,
                'validation',
            ),
        );
    for (const sanitizer of options.sanitizers ?? [])
        if (!['address', 'undefined', 'thread', 'memory'].includes(sanitizer))
            diagnostics.push(
                diag(
                    'assembly/invalid-option',
                    `Unsupported sanitizer ${JSON.stringify(sanitizer)}`,
                    'validation',
                ),
            );
    if (diagnostics.length) return failure(diagnostics);

    const driver = drivers.get(emitted.recipe.profile);
    if (!driver)
        throw new Error(`No boundary assembly driver registered for profile ${emitted.profile}`);

    // The driver hook may supply target-specific environment defaults; obtain them before
    // sanitizing and fingerprinting the build environment.
    const declaredPkgConfig =
        emitted.recipe.profile === 'c-native' ? emitted.recipe.pkgConfig : undefined;
    const toolchainContribution = driver.toolchain?.({
        profile: emitted.profile,
        target: emitted.target,
        environment: options.environment ?? process.env,
        ...(declaredPkgConfig !== undefined ? { pkgConfig: declaredPkgConfig } : {}),
        recipe: emitted.recipe,
    });
    const environment = sanitizeEnvironment(
        options.environment,
        toolchainContribution?.environmentDefaults,
    );
    if (environment.problems.length)
        return failure(inputDiagnostics(environment.problems, 'validation'));

    const destination = resolve(options.destination);
    const problem = destinationProblem(destination);
    if (problem)
        return failure([diag('assembly/destination', `${destination}: ${problem}`, 'publish')]);

    // 1. Materialize and validate all declared inputs without touching the destination.
    const materialized = materialize(emitted, driver, options.inputs, options);
    if (materialized.problems.length)
        return failure(inputDiagnostics(materialized.problems, 'input'));

    // 2. Resolve the toolchain. Emission never probes; build requires a real fingerprint. The
    // direct Wasm profile compiles nothing, so it neither resolves nor probes a toolchain.
    const toolFree = driver.toolFree === true;
    let toolchain: ResolvedToolchain | undefined;
    let toolchainIdentity: { id: string; fingerprint: string | null };
    let sdk: { id: string; fingerprint: string | null } | null = null;
    if (mode === 'build' && toolFree) {
        if (!driver.toolchainIdentity)
            throw new Error(
                `Assembly driver for profile ${emitted.recipe.profile} is tool-free but has no toolchain identity`,
            );
        toolchainIdentity = driver.toolchainIdentity(emitted);
    } else if (mode === 'build') {
        try {
            const resolved = (options.resolver ?? localToolchainResolver)({
                profile: emitted.profile,
                target: emitted.target,
                environment: environment.env,
                driver,
                ...(declaredPkgConfig !== undefined ? { pkgConfig: declaredPkgConfig } : {}),
                recipe: emitted.recipe,
            });
            if (!resolved.fingerprint)
                return failure([
                    diag(
                        'assembly/toolchain-fingerprint',
                        'A built artifact requires a non-null toolchain fingerprint',
                        'tool',
                        { stage: 'build' },
                    ),
                ]);
            toolchain = resolved;
            toolchainIdentity = { id: resolved.id, fingerprint: resolved.fingerprint };
            sdk = resolved.sdk ?? null;
        } catch (error) {
            if (!(error instanceof ToolchainError)) throw error;
            return failure([
                diag(error.code ?? 'assembly/toolchain-unavailable', error.message, 'tool', {
                    stage: 'build',
                }),
            ]);
        }
    } else {
        toolchainIdentity = {
            id: options.knownToolchain?.id ?? driver.toolName(emitted),
            fingerprint: options.knownToolchain?.fingerprint ?? null,
        };
    }
    const runtime =
        toolchain?.runtime ?? options.knownToolchain?.runtime ?? runtimeRequirement(emitted);

    const hostInputPaths = materialized.entries.filter(
        (entry) => entry.inputPath !== '' && entry.role !== 'asset',
    );
    const assetShas = new Map<string, string>();
    for (const entry of materialized.entries)
        if (entry.role === 'asset') assetShas.set(entry.inputPath, entry.sha256);
    const bridgeVersion = driver.bridgeVersion?.(emitted);
    const assemblyFingerprint = computeAssemblyFingerprint({
        profile: emitted.profile,
        targetKey: emitted.targetKey,
        abiVersion: emitted.abiVersion,
        generatorVersion: emitted.generatorVersion,
        abiFingerprint: emitted.abiFingerprint,
        emitted: emitted.inventory.map((entry) => ({
            path: entry.path,
            role: entry.role,
            sha256: entry.sha256,
        })),
        hostInputs: hostInputPaths.map((entry) => ({
            path: entry.inputPath,
            sha256: entry.sha256,
        })),
        assets: emitted.recipe.assets.map((asset) => ({
            source: asset.source,
            destination: asset.destination,
            sha256: assetShas.get(asset.source) ?? '',
        })),
        toolchain: toolchainIdentity,
        sdk,
        mode,
        optimization: options.optimization ?? 0,
        sanitizers: options.sanitizers ?? [],
        environmentFingerprint: environment.fingerprint,
        buildFlags: driver.buildFlags(emitted, options, materialized.state),
        cacheSalt: options.cache?.salt ?? '',
        runtime: [...runtime],
        ownerId: emitted.ownerId,
        adapterId: emitted.adapterId,
        exports: emitted.exports,
        ...(bridgeVersion !== undefined ? { bridgeVersion } : {}),
    });

    const cacheEnabled = options.cache?.mode === 'enabled' && !!options.cache.directory;
    // A resolver must attest that system headers, linker, SDK/distribution and implicit inputs
    // are fully tracked. The default version probe cannot establish that, so bypass reuse.
    const untrackedInputs = materialized.entries.some((entry) => {
        if (entry.role === 'asset' || entry.role === 'recipe' || entry.role === 'binding')
            return false;
        return driver.untrackedInput?.(emitted, entry) ?? false;
    });
    // The direct Wasm profile has no untracked foreign compiler inputs, so a built artifact is
    // reproducible from its inventory and host sources alone.
    const cacheEligible =
        mode === 'emit' || toolFree || (toolchain?.cacheable === true && !untrackedInputs);
    const cacheStatus = !cacheEnabled ? 'disabled' : !cacheEligible ? 'bypassed' : 'miss';

    // 3. Claim the destination, which is built in place.
    const stage = destination;
    try {
        claimDestination(destination);
    } catch (error) {
        return failure([
            diag(
                'assembly/destination',
                `Cannot write the destination: ${(error as Error).message}`,
                'publish',
            ),
        ]);
    }

    if (cacheEnabled && cacheEligible) {
        const restored = restoreAssemblyCache(
            options.cache!.directory!,
            assemblyFingerprint,
            stage,
        );
        if (restored) {
            completeDestination(destination);
            return {
                ok: true,
                value: {
                    root: destination,
                    description: restored,
                    files: restored.files,
                    assemblyFingerprint,
                    cacheStatus: 'hit',
                },
            };
        }
    }
    const expected = new Map<string, ArtifactFileRole>();
    try {
        for (const entry of materialized.entries) {
            write(stage, entry.stagedPath, entry.bytes);
            expected.set(entry.stagedPath, entry.role);
        }
        const browserProduct = emitted.recipe.output === 'module';
        if (mode === 'build' && !browserProduct)
            expected.set(emitted.recipe.executable, 'executable');

        // Verify that generated content reached staging unchanged.
        for (const entry of emitted.inventory) {
            const path = entry.path;
            if (!expected.has(path))
                return failure(
                    [
                        diag(
                            'assembly/publish-invalid',
                            `Generated file ${JSON.stringify(path)} was not staged`,
                            'publish',
                        ),
                    ],
                    stage,
                );
        }

        // 4. Invoke only the selected profile's tools with argument arrays.
        if (mode === 'build') {
            if (!toolchain && !toolFree)
                return failure(
                    [diag('assembly/toolchain-unavailable', 'No toolchain was resolved', 'tool')],
                    stage,
                );
            const failureDiagnostic = driver.build?.(emitted, {
                stage,
                options,
                environment: environment.env,
                ...(toolchain ? { toolchain } : {}),
                state: materialized.state,
            });
            if (failureDiagnostic) return failure([failureDiagnostic], stage);
            // A build may produce files the recipe cannot enumerate ahead of time. The driver
            // records them before inventory verification.
            driver.recordOutputs?.(emitted, { stage, expected });
        }

        // 5. Verify the complete inventory.
        const inventory = inventoryStage(stage, expected);
        if (inventory.diagnostics.length) return failure(inventory.diagnostics, stage);
        const files = inventory.files!;
        for (const entry of emitted.inventory) {
            const path = entry.path;
            const found = files.find((file) => file.path === path);
            if (!found || found.sha256 !== entry.sha256)
                return failure(
                    [
                        diag(
                            'assembly/publish-invalid',
                            `Staged generated file ${JSON.stringify(path)} does not match its emitted hash`,
                            'publish',
                        ),
                    ],
                    stage,
                );
        }
        if (
            mode === 'build' &&
            !browserProduct &&
            !files.some((file) => file.role === 'executable')
        )
            return failure(
                [
                    diag(
                        'assembly/publish-invalid',
                        'A built artifact needs an executable file',
                        'publish',
                    ),
                ],
                stage,
            );

        const kindContext = { browserProduct, ...(toolchain ? { toolchain } : {}) };
        const kind = driver.artifactKind(emitted, kindContext);
        const android = driver.artifactAndroid?.(emitted, kindContext);
        const state: ArtifactState = mode === 'build' ? 'built' : 'emitted';
        const execution: ArtifactExecution | undefined =
            mode === 'build' && !browserProduct && kind !== 'android-apk' && kind !== 'android-aab'
                ? { command: emitted.recipe.executable, args: [], cwd: '.' }
                : undefined;
        const requirements: ArtifactRequirements = {
            toolchain: toolchainIdentity,
            runtime: [...runtime],
        };
        const descriptionValue: ArtifactDescriptionV1 = {
            schemaVersion: 1,
            state,
            kind,
            profile: emitted.profile,
            targetKey: emitted.targetKey,
            ownerId: emitted.ownerId,
            adapterId: emitted.adapterId,
            abiVersion: emitted.abiVersion,
            abiFingerprint: emitted.abiFingerprint,
            files,
            ...(execution ? { execution } : {}),
            ...(android ? { android } : {}),
            exports: [...emitted.exports],
            requirements,
        };
        const checked = parseArtifactDescription(descriptionValue);
        if (!checked.ok)
            return failure(
                checked.diagnostics.map((entry) => ({
                    ...entry,
                    category: 'publish' as const,
                })),
                stage,
            );
        writeFileSync(join(stage, ARTIFACT_FILE_NAME), serializeArtifactDescription(checked.value));

        completeDestination(destination);

        if (cacheEnabled && cacheEligible)
            storeAssemblyCache(
                options.cache!.directory!,
                assemblyFingerprint,
                destination,
                checked.value,
            );
        return {
            ok: true,
            value: {
                root: destination,
                description: checked.value,
                files: checked.value.files,
                assemblyFingerprint,
                cacheStatus,
            },
        };
    } catch (error) {
        return failure(
            [
                diag('assembly/internal', `Assembly failed: ${(error as Error).message}`, 'tool', {
                    stage: 'build',
                }),
            ],
            stage,
        );
    }
}

/** Stage an emitted inventory without invoking any foreign tool. */
export function writeEmittedArtifact(
    emitted: EmittedBoundary,
    options: BuildOptions,
    drivers: AssemblyDrivers,
): AssemblyResult {
    return assembleInternal(emitted, options, 'emit', drivers);
}

/** Build the selected native executable and publish a complete artifact. */
export function assembleArtifact(
    emitted: EmittedBoundary,
    options: BuildOptions,
    drivers: AssemblyDrivers,
): AssemblyResult {
    return assembleInternal(emitted, options, 'build', drivers);
}

/** Convenience re-exports for callers constructing materializers directly. */
export { diskInputMaterializer, memoryInputMaterializer };

// ---- library-source ---------------------------------------------------------------------

export type LibrarySourceFile = {
    readonly path: string;
    readonly bytes: Uint8Array;
    readonly role?: 'source' | 'binding';
};

export type LibrarySourceOptions = {
    readonly destination: string;
    readonly files: readonly LibrarySourceFile[];
    readonly ownerId: string;
    readonly adapterId: string;
    readonly profile?: string;
    readonly targetKey?: string;
    readonly abiVersion?: number;
    readonly abiFingerprint?: string;
    readonly exports?: readonly string[];
};

/**
 * Represent existing low-level `compileLibrary` output as a `library-source` artifact without
 * platform/toolchain selection. The C calling ABI is untouched; no tools are invoked.
 */
export function writeLibrarySourceArtifact(options: LibrarySourceOptions): AssemblyResult {
    const destination = resolve(options.destination);
    const problem = destinationProblem(destination);
    if (problem)
        return failure([diag('assembly/destination', `${destination}: ${problem}`, 'publish')]);
    const entries: StagedEntry[] = [];
    const diagnostics: AssemblyDiagnostic[] = [];
    for (const file of options.files) {
        const normalized = normalizeRelativePath(file.path);
        if (isPathProblem(normalized)) {
            diagnostics.push(diag(normalized.code, normalized.message, 'validation'));
            continue;
        }
        if (normalized === ARTIFACT_FILE_NAME || normalized === INCOMPLETE_FILE_NAME) {
            diagnostics.push(
                diag(
                    'assembly/output-collision',
                    `A library source may not produce ${normalized}`,
                    'validation',
                ),
            );
            continue;
        }
        entries.push(staged(normalized, normalized, file.role ?? 'source', file.bytes));
    }
    for (const collision of findPathCollisions(
        entries.map((entry) => ({ path: entry.stagedPath })),
    ))
        diagnostics.push(diag(collision.code, collision.message, 'validation'));
    if (diagnostics.length) return failure(diagnostics);

    const stage = destination;
    try {
        claimDestination(destination);
    } catch (error) {
        return failure([
            diag(
                'assembly/destination',
                `Cannot write the destination: ${(error as Error).message}`,
                'publish',
            ),
        ]);
    }
    try {
        const expected = new Map<string, ArtifactFileRole>();
        for (const entry of entries) {
            write(stage, entry.stagedPath, entry.bytes);
            expected.set(entry.stagedPath, entry.role);
        }
        const inventory = inventoryStage(stage, expected);
        if (inventory.diagnostics.length) return failure(inventory.diagnostics, stage);
        const files = inventory.files!;
        const abiFingerprint =
            options.abiFingerprint ??
            `sha256:${stableHash(
                JSON.stringify({
                    kind: 'library-source',
                    ownerId: options.ownerId,
                    adapterId: options.adapterId,
                    files: files.map((file) => [file.path, file.sha256]),
                }),
            )}`;
        const description: ArtifactDescriptionV1 = {
            schemaVersion: 1,
            state: 'emitted',
            kind: 'library-source',
            profile: options.profile ?? 'library-source',
            targetKey: options.targetKey ?? 'unspecified',
            ownerId: options.ownerId,
            adapterId: options.adapterId,
            abiVersion: options.abiVersion ?? 1,
            abiFingerprint,
            files,
            exports: [...(options.exports ?? [])],
            requirements: {
                toolchain: { id: 'none', fingerprint: null },
                runtime: [],
            },
        };
        const checked = parseArtifactDescription(description);
        if (!checked.ok)
            return failure(
                checked.diagnostics.map((entry) => ({ ...entry, category: 'publish' as const })),
                stage,
            );
        writeFileSync(join(stage, ARTIFACT_FILE_NAME), serializeArtifactDescription(checked.value));
        completeDestination(destination);
        return {
            ok: true,
            value: {
                root: destination,
                description: checked.value,
                files: checked.value.files,
                assemblyFingerprint: abiFingerprint,
            },
        };
    } catch (error) {
        return failure([diag('assembly/internal', (error as Error).message, 'publish')], stage);
    }
}
