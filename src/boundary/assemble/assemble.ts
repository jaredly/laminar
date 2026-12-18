// Stage 3 assembly: stage declared host inputs and generated files in a fresh directory, invoke
// only the selected profile's tools with argument arrays, verify the inventory, then publish the
// artifact atomically into an absent/empty destination.
//
// Generation (`emitBoundary`) remains pure. `writeEmittedArtifact` stages an emitted inventory
// without invoking a foreign compiler; `assembleArtifact` builds a native executable.
import { createHash } from 'node:crypto';
import {
    chmodSync,
    copyFileSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmdirSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { stableHash } from '@/src/stable-hash.ts';
import type { BoundaryDiagnostic } from '../types.ts';
import { isDirectWasmProfile } from '../types.ts';
import { canonicalJson } from '../fingerprint.ts';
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
    type ArtifactKind,
    type ArtifactRequirements,
    type ArtifactState,
} from './artifact.ts';
import {
    collectFile,
    collectTree,
    diskInputMaterializer,
    inspectGoModule,
    memoryInputMaterializer,
    scanCIncludes,
    type InputMaterializer,
    type InputProblem,
    type MaterializedTree,
} from './inputs.ts';
import { computeAssemblyFingerprint } from './fingerprint.ts';
import { restoreAssemblyCache, storeAssemblyCache } from './cache.ts';
import {
    collidesWithReserved,
    findPathCollisions,
    isPathProblem,
    joinRelative,
    normalizeRelativePath,
    stageHostPath,
} from './path.ts';
import {
    describeToolFailure,
    localToolchainResolver,
    runTool,
    sanitizeEnvironment,
    ToolchainError,
    type ResolvedToolchain,
    type ToolchainResolver,
} from './toolchain.ts';

const require = createRequire(import.meta.url);
const tscPath = (): string =>
    join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');

export type AssemblyMode = 'emit' | 'build';
export type AssemblyOptimization = 0 | 1 | 2 | 3 | 's';
export type AssemblySanitizer = 'address' | 'undefined' | 'thread' | 'memory';

/** Assembly cache is opt-in and requires an explicit storage directory. */
export type CachePolicy = {
    readonly mode?: 'disabled' | 'enabled';
    readonly directory?: string;
    readonly salt?: string;
};

export type KnownToolchain = {
    readonly id: string;
    readonly fingerprint: string | null;
    readonly runtime?: readonly string[];
};

export type BuildOptions = {
    /** Artifact destination. Must be absent or an empty directory. */
    readonly destination: string;
    /** Caller-supplied input materializer, rooted at the assembly root. */
    readonly inputs: InputMaterializer;
    /** Toolchain resolver. Required for `build`; never called by `emit`. */
    readonly resolver?: ToolchainResolver;
    /** Already-resolved toolchain identity for emitted artifacts (no probing). */
    readonly knownToolchain?: KnownToolchain;
    /** Caller-provided (ideally already sanitized) build environment. */
    readonly environment?: NodeJS.ProcessEnv;
    readonly optimization?: AssemblyOptimization;
    readonly sanitizers?: readonly AssemblySanitizer[];
    readonly cache?: CachePolicy;
    readonly mode?: AssemblyMode;
};

export type AssemblyDiagnosticCategory = 'validation' | 'input' | 'tool' | 'publish';

export type AssemblyDiagnostic = BoundaryDiagnostic & {
    readonly category: AssemblyDiagnosticCategory;
    /** Failed staging directory retained for inspection, when one was created. */
    readonly stagingPath?: string;
};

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

const diag = (
    code: string,
    message: string,
    category: AssemblyDiagnosticCategory,
    options: {
        stage?: BoundaryDiagnostic['stage'];
        path?: readonly string[];
        help?: readonly string[];
    } = {},
): AssemblyDiagnostic => ({
    stage: options.stage ?? (category === 'tool' ? 'build' : 'backend'),
    code,
    message,
    related: [],
    help: [...(options.help ?? [])],
    category,
    ...(options.path ? { path: [...options.path] } : {}),
});

const inputDiagnostics = (
    problems: readonly InputProblem[],
    category: AssemblyDiagnosticCategory,
): AssemblyDiagnostic[] => problems.map((problem) => diag(problem.code, problem.message, category));

const digestBytes = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const fileSha = (path: string): string => digestBytes(readFileSync(path));

const write = (root: string, path: string, bytes: Uint8Array): void => {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
};

type StagedEntry = {
    /** Assembly-root-relative input path; empty for generated content. */
    readonly inputPath: string;
    readonly stagedPath: string;
    readonly role: ArtifactFileRole;
    readonly bytes: Uint8Array;
    readonly sha256: string;
};

const staged = (
    inputPath: string,
    stagedPath: string,
    role: ArtifactFileRole,
    bytes: Uint8Array,
): StagedEntry => ({ inputPath, stagedPath, role, bytes, sha256: digestBytes(bytes) });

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

const moduleRelative = (inputPath: string, moduleRoot: string): string =>
    moduleRoot === '.' ? inputPath : inputPath.slice(moduleRoot.length + 1);

const stagedGeneratedPath = (emitted: EmittedBoundary, path: string): string => {
    if (path === 'build/recipe.json') return path;
    const recipe = emitted.recipe;
    if (emitted.profile === 'go-native' && recipe.kind === 'go-native' && recipe.module !== '.')
        return joinRelative(recipe.module, path);
    return path;
};

/** Materialize every declared host input, asset and generated file for one artifact. */
function materialize(
    emitted: EmittedBoundary,
    materializer: InputMaterializer,
): { entries: StagedEntry[]; problems: readonly InputProblem[]; vendored: boolean } {
    const entries: StagedEntry[] = [];
    const problems: InputProblem[] = [];
    const generatedPaths = new Set<string>();
    let vendored = false;

    for (const file of emitted.files) {
        const path = stagedGeneratedPath(emitted, file.path);
        entries.push(staged('', path, file.role, file.bytes));
        if (file.path.startsWith('generated/')) generatedPaths.add(file.path);
    }

    const recipe = emitted.recipe;
    if (recipe.kind === 'c-native' || recipe.kind === 'wasm-browser') {
        const inputs = recipe.inputs;
        const collected = new Map<string, MaterializedTree>();
        for (const root of [...(inputs?.sourceRoots ?? []), ...(inputs?.includeRoots ?? [])]) {
            const tree = collectTree(
                materializer,
                root,
                stageHostPath,
                `source/include root ${JSON.stringify(root)}`,
            );
            problems.push(...tree.problems);
            for (const file of tree.files) {
                if (!collected.has(file.inputPath)) {
                    collected.set(file.inputPath, file);
                    entries.push(staged(file.inputPath, file.stagedPath, 'source', file.bytes));
                }
            }
        }
        for (const source of inputs?.sources ?? []) {
            if (collected.has(source)) continue;
            const file = collectFile(
                materializer,
                source,
                stageHostPath(source),
                `source ${JSON.stringify(source)}`,
            );
            problems.push(...file.problems);
            if (file.file) {
                collected.set(file.file.inputPath, file.file);
                entries.push(
                    staged(file.file.inputPath, file.file.stagedPath, 'source', file.file.bytes),
                );
            }
        }
        if (inputs?.bindings && !collected.has(inputs.bindings)) {
            const file = collectFile(
                materializer,
                inputs.bindings,
                stageHostPath(inputs.bindings),
                `binding file ${JSON.stringify(inputs.bindings)}`,
            );
            problems.push(...file.problems);
            if (file.file) {
                collected.set(file.file.inputPath, file.file);
                entries.push(
                    staged(file.file.inputPath, file.file.stagedPath, 'binding', file.file.bytes),
                );
            }
        }
        problems.push(
            ...scanCIncludes({
                files: new Map([...collected].map(([path, file]) => [path, file.bytes])),
                sourceRoots: inputs?.sourceRoots ?? [],
                includeRoots: inputs?.includeRoots ?? [],
                generatedPaths,
            }),
        );
        if (recipe.kind === 'wasm-browser' && inputs?.module !== undefined) {
            // The JavaScript host directory is copied into `dist/` after the Wasm build.
            const tree = collectTree(
                materializer,
                inputs.module,
                stageHostPath,
                `JavaScript host module ${JSON.stringify(inputs.module)}`,
            );
            problems.push(...tree.problems);
            for (const file of tree.files)
                if (!entries.some((entry) => entry.stagedPath === file.stagedPath))
                    entries.push(staged(file.inputPath, file.stagedPath, 'source', file.bytes));
            if (!entries.some((entry) => entry.stagedPath === recipe.entry))
                problems.push({
                    code: 'assembly/js-missing-module',
                    message: `JavaScript entry ${JSON.stringify(recipe.entry)} is not in the declared host module`,
                });
        }
    } else if (recipe.kind === 'go-native') {
        const inputs = recipe.inputs;
        const moduleRoot = inputs?.module;
        const moduleStage = recipe.module;
        if (moduleRoot !== undefined) {
            const tree = collectTree(
                materializer,
                moduleRoot,
                (inputPath) => {
                    const relative = moduleRelative(inputPath, moduleRoot);
                    return joinRelative(moduleStage, relative);
                },
                `Go module ${JSON.stringify(moduleRoot)}`,
            );
            problems.push(...tree.problems);
            const moduleFiles = new Map<string, Uint8Array>();
            for (const file of tree.files) {
                const relative = moduleRelative(file.inputPath, moduleRoot);
                if (relative === 'laminar_generated' || relative.startsWith('laminar_generated/')) {
                    problems.push({
                        code: 'assembly/go-reserved-input',
                        message: `Host input ${JSON.stringify(
                            file.inputPath,
                        )} is under the reserved laminar_generated/ directory`,
                    });
                    continue;
                }
                moduleFiles.set(file.inputPath, file.bytes);
                entries.push(staged(file.inputPath, file.stagedPath, 'source', file.bytes));
            }
            const inspected = inspectGoModule(moduleRoot, moduleFiles);
            if (!inspected.ok) problems.push(...inspected.problems);
            else vendored = inspected.value.hasVendor;
            if (inputs?.bindings) {
                const relative =
                    moduleRoot === '.' || inputs.bindings === moduleRoot
                        ? inputs.bindings
                        : inputs.bindings.startsWith(`${moduleRoot}/`)
                          ? inputs.bindings.slice(moduleRoot.length + 1)
                          : undefined;
                const destination =
                    relative !== undefined
                        ? joinRelative(moduleStage, relative)
                        : stageHostPath(inputs.bindings);
                if (!entries.some((entry) => entry.stagedPath === destination)) {
                    const file = collectFile(
                        materializer,
                        inputs.bindings,
                        destination,
                        `binding file ${JSON.stringify(inputs.bindings)}`,
                    );
                    problems.push(...file.problems);
                    if (file.file)
                        entries.push(
                            staged(
                                file.file.inputPath,
                                file.file.stagedPath,
                                'binding',
                                file.file.bytes,
                            ),
                        );
                }
            }
        }
    } else if (recipe.kind === 'wasm-direct-node' || recipe.kind === 'wasm-direct-browser') {
        const inputs = recipe.inputs;
        const moduleRoot = inputs?.module;
        const moduleStage = recipe.module;
        if (moduleRoot !== undefined) {
            const tree = collectTree(
                materializer,
                moduleRoot,
                (inputPath) => joinRelative(moduleStage, moduleRelative(inputPath, moduleRoot)),
                `Wasm host module ${JSON.stringify(moduleRoot)}`,
            );
            problems.push(...tree.problems);
            for (const file of tree.files) {
                const relative = moduleRelative(file.inputPath, moduleRoot);
                if (relative === 'laminar_generated' || relative.startsWith('laminar_generated/')) {
                    problems.push({
                        code: 'assembly/wasm-direct-reserved-input',
                        message: `Host input ${JSON.stringify(
                            file.inputPath,
                        )} is under the reserved laminar_generated/ directory`,
                    });
                    continue;
                }
                entries.push(staged(file.inputPath, file.stagedPath, 'source', file.bytes));
            }
            // The entry and (when declared) the operations module are paths inside the staged
            // host module, not artifact-root paths.
            for (const [label, relative] of [
                ['entry', recipe.entry],
                ['operation module', recipe.operations],
            ] as const) {
                const destination = relative ? joinRelative(moduleStage, relative) : undefined;
                if (destination && !entries.some((entry) => entry.stagedPath === destination))
                    problems.push({
                        code: 'assembly/wasm-direct-missing-module',
                        message: `Wasm ${label} ${JSON.stringify(destination)} is not in the declared host module`,
                    });
            }
            if (inputs?.bindings) {
                const destination = stageHostPath(inputs.bindings);
                if (!entries.some((entry) => entry.stagedPath === destination)) {
                    const file = collectFile(
                        materializer,
                        inputs.bindings,
                        destination,
                        `binding file ${JSON.stringify(inputs.bindings)}`,
                    );
                    problems.push(...file.problems);
                    if (file.file)
                        entries.push(
                            staged(
                                file.file.inputPath,
                                file.file.stagedPath,
                                'binding',
                                file.file.bytes,
                            ),
                        );
                }
            }
        }
    } else {
        const inputs = recipe.inputs;
        const moduleRoot = inputs?.module;
        const moduleStage = recipe.module;
        if (moduleRoot !== undefined) {
            const tree = collectTree(
                materializer,
                moduleRoot,
                (inputPath) => joinRelative(moduleStage, moduleRelative(inputPath, moduleRoot)),
                `TypeScript host module ${JSON.stringify(moduleRoot)}`,
            );
            problems.push(...tree.problems);
            for (const file of tree.files) {
                const relative = moduleRelative(file.inputPath, moduleRoot);
                if (relative === 'laminar_generated' || relative.startsWith('laminar_generated/')) {
                    problems.push({
                        code: 'assembly/ts-reserved-input',
                        message: `Host input ${JSON.stringify(
                            file.inputPath,
                        )} is under the reserved laminar_generated/ directory`,
                    });
                    continue;
                }
                entries.push(staged(file.inputPath, file.stagedPath, 'source', file.bytes));
            }
            for (const [label, path] of [
                ['entry', recipe.entry],
                ['operation module', recipe.operations],
            ] as const) {
                if (path && !entries.some((entry) => entry.stagedPath === path))
                    problems.push({
                        code: 'assembly/ts-missing-module',
                        message: `TypeScript ${label} ${JSON.stringify(path)} is not in the declared host module`,
                    });
            }
            if (inputs?.bindings) {
                const destination = stageHostPath(inputs.bindings);
                if (!entries.some((entry) => entry.stagedPath === destination)) {
                    const file = collectFile(
                        materializer,
                        inputs.bindings,
                        destination,
                        `binding file ${JSON.stringify(inputs.bindings)}`,
                    );
                    problems.push(...file.problems);
                    if (file.file)
                        entries.push(
                            staged(
                                file.file.inputPath,
                                file.file.stagedPath,
                                'binding',
                                file.file.bytes,
                            ),
                        );
                }
            }
        }
    }

    for (const asset of recipe.assets) {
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
        if (entry.stagedPath === ARTIFACT_FILE_NAME) {
            problems.push({
                code: 'assembly/output-collision',
                message: 'No input may produce artifact.json',
            });
        }
    }
    return { entries, problems, vendored };
}

function destinationProblem(destination: string): string | undefined {
    try {
        const stat = lstatSync(destination);
        if (!stat.isDirectory()) return 'destination exists and is not a directory';
        if (readdirSync(destination).length > 0) return 'destination exists and is not empty';
        return undefined;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        return `cannot inspect destination: ${(error as Error).message}`;
    }
}

function publish(stage: string, destination: string): string | undefined {
    const problem = destinationProblem(destination);
    if (problem) return problem;
    try {
        try {
            lstatSync(destination);
            rmdirSync(destination);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        renameSync(stage, destination);
        return undefined;
    } catch (error) {
        return `cannot publish artifact: ${(error as Error).message}`;
    }
}

function invocationDiagnostic(
    profile: string,
    stagingPath: string,
    stageName: string,
    command: string,
    args: readonly string[],
    result: {
        status: number | null;
        stderr: string;
        stdout: string;
        error?: Error;
        signal?: NodeJS.Signals | null;
    },
): AssemblyDiagnostic {
    const detail = describeToolFailure({
        status: result.status,
        signal: result.signal ?? null,
        stdout: result.stdout,
        stderr: result.stderr,
        ...(result.error ? { error: result.error } : {}),
    });
    return diag(
        'assembly/tool-failure',
        `${profile} ${stageName} failed: ${command} ${args.join(
            ' ',
        )}\n${detail}\nStaging: ${stagingPath}`,
        'tool',
        { stage: 'build' },
    );
}

function cCompilerFlags(options: BuildOptions): string[] {
    const args = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic'];
    // Apple SDK headers use Clang nullability extensions under strict C11.
    if (process.platform === 'darwin')
        args.push(
            '-Wno-nullability-extension',
            '-Wno-nullability-completeness',
            '-Wno-expansion-to-defined',
        );
    args.push(`-O${options.optimization ?? 0}`);
    const sanitizers = [...(options.sanitizers ?? [])];
    if (sanitizers.length)
        args.push(
            `-fsanitize=${[...new Set(sanitizers)].join(',')}`,
            '-fno-omit-frame-pointer',
            '-fno-sanitize-recover=all',
        );
    return args;
}

function invokeC(
    emitted: EmittedBoundary,
    toolchain: ResolvedToolchain,
    environment: NodeJS.ProcessEnv,
    stage: string,
    options: BuildOptions,
): AssemblyDiagnostic | undefined {
    const recipe = emitted.recipe;
    if (recipe.kind !== 'c-native') throw Error('invokeC called for a non-C recipe');
    const output = join(stage, recipe.executable);
    mkdirSync(dirname(output), { recursive: true });
    const includeDirs = [...new Set([...recipe.includeRoots, ...recipe.sourceRoots])];
    const args = cCompilerFlags(options);
    for (const include of includeDirs) args.push(`-I${join(stage, include)}`);
    for (const source of recipe.sources) args.push(join(stage, source));
    args.push('-o', output, '-lm');
    const result = runTool(toolchain.compiler, args, { cwd: stage, env: environment });
    if (result.status !== 0)
        return invocationDiagnostic(
            emitted.profile,
            stage,
            'C build',
            toolchain.compiler,
            args,
            result,
        );
    try {
        const stat = lstatSync(output);
        if (!stat.isFile())
            return diag(
                'assembly/tool-failure',
                `C build did not produce ${recipe.executable}`,
                'tool',
            );
        if ((stat.mode & 0o111) === 0) chmodSync(output, 0o755);
    } catch (error) {
        return diag(
            'assembly/tool-failure',
            `C build did not produce ${recipe.executable}: ${(error as Error).message}`,
            'tool',
        );
    }
    return undefined;
}

/**
 * Compile the same C boundary to a Node-facing Wasm module. This is a separate deployment
 * profile from native C: it proves the Emscripten environment, not native support.
 */
function invokeEmscripten(
    emitted: EmittedBoundary,
    toolchain: ResolvedToolchain,
    environment: NodeJS.ProcessEnv,
    stage: string,
    options: BuildOptions,
): AssemblyDiagnostic | undefined {
    const recipe = emitted.recipe;
    if (recipe.kind !== 'c-native' && recipe.kind !== 'wasm-browser')
        throw Error('invokeEmscripten called for a non-C recipe');
    const browser = recipe.kind === 'wasm-browser';
    // The browser bundle's Emscripten module is `dist/program.js`; the host entry is copied
    // beside it after the build.
    const output = join(stage, browser ? 'dist/program.js' : recipe.executable);
    mkdirSync(dirname(output), { recursive: true });
    const includeDirs = [...new Set([...recipe.includeRoots, ...recipe.sourceRoots])];
    const args = [
        '-std=c11',
        '-Wall',
        '-Wextra',
        '-Werror',
        ...(process.platform === 'darwin'
            ? [
                  '-Wno-nullability-extension',
                  '-Wno-nullability-completeness',
                  '-Wno-expansion-to-defined',
              ]
            : []),
        `-O${options.optimization ?? 0}`,
        ...(browser ? WASM_BROWSER_FLAGS : ['-sENVIRONMENT=node', '-sEXIT_RUNTIME=1']),
        ...(recipe.stackBytes ? [`-sSTACK_SIZE=${recipe.stackBytes}`] : []),
    ];
    for (const include of includeDirs) args.push(`-I${join(stage, include)}`);
    for (const source of recipe.sources) args.push(join(stage, source));
    args.push('-o', output, '-lm');
    // Emscripten's toolchain cache lives outside the artifact; keep it writable and shared.
    const emscriptenEnv = {
        ...environment,
        // A real (symlink-free) path: emcc records system-library sources relative to the cache,
        // and macOS's `/var/folders/...` temporary directory is a symlink, which breaks them.
        EM_CACHE:
            environment.EM_CACHE ?? join(realpathSync(tmpdir()), 'laminar-emscripten-cache-v1'),
    };
    // Every input is absolute, so the toolchain cwd is free. A shallow cwd keeps emcc's
    // relative system-library paths valid even when the artifact stages under a deep
    // temporary directory.
    const result = runTool(toolchain.compiler, args, {
        cwd: tmpdir(),
        env: emscriptenEnv,
    });
    if (result.status !== 0)
        return invocationDiagnostic(
            emitted.profile,
            stage,
            'Emscripten build',
            toolchain.compiler,
            args,
            result,
        );
    try {
        const stat = lstatSync(output);
        if (!stat.isFile())
            return diag(
                'assembly/tool-failure',
                `Emscripten build did not produce ${recipe.executable}`,
                'tool',
            );
        if (!browser) {
            const source = readFileSync(output, 'utf8');
            if (!source.startsWith('#!')) writeFileSync(output, `#!/usr/bin/env node\n${source}`);
            chmodSync(output, 0o755);
        } else {
            copyBrowserHost(emitted, stage);
        }
    } catch (error) {
        return diag(
            'assembly/tool-failure',
            `Emscripten build did not produce ${recipe.executable}: ${(error as Error).message}`,
            'tool',
        );
    }
    return undefined;
}

/**
 * Emscripten flags for the browser bundle: an ES module factory that also loads under Node so
 * the same bundle is testable headless. `EXIT_RUNTIME=0` keeps the runtime alive between the
 * page's repeated entries; host functions are exported with `EMSCRIPTEN_KEEPALIVE`.
 */
const WASM_BROWSER_FLAGS = [
    '-sENVIRONMENT=web,node',
    '-sMODULARIZE=1',
    '-sEXPORT_ES6=1',
    '-sEXPORT_NAME=createLaminarModule',
    '-sEXIT_RUNTIME=0',
    '-sALLOW_MEMORY_GROWTH=1',
    '-sEXPORTED_FUNCTIONS=_malloc,_free',
    '-sEXPORTED_RUNTIME_METHODS=ccall,cwrap,HEAPU8',
];

/**
 * Copy the host JavaScript module beside the Wasm output (`dist/<relative path>`) and the
 * generated schema modules into `dist/schema/`, so `dist/` is a self-contained ES module tree.
 */
function copyBrowserHost(emitted: EmittedBoundary, stage: string): void {
    const recipe = emitted.recipe;
    if (recipe.kind !== 'wasm-browser') return;
    const copy = (from: string, to: string): void => {
        mkdirSync(dirname(join(stage, to)), { recursive: true });
        copyFileSync(join(stage, from), join(stage, to));
    };
    const visit = (relative: string): void => {
        for (const name of readdirSync(join(stage, recipe.module, relative)).sort()) {
            const child = relative === '' ? name : `${relative}/${name}`;
            const absolute = join(stage, recipe.module, child);
            if (lstatSync(absolute).isDirectory()) visit(child);
            else copy(`${recipe.module}/${child}`, `dist/${child}`);
        }
    };
    visit('');
    for (const file of emitted.files)
        if (file.path.startsWith('laminar_generated/schema/') && file.path.endsWith('.js'))
            copy(file.path, `dist/schema/${file.path.slice('laminar_generated/schema/'.length)}`);
}

/** Record the Wasm sidecar emitted next to the JavaScript launcher. */
function recordEmscriptenOutputs(
    stage: string,
    expected: Map<string, ArtifactFileRole>,
    executable: string,
    browser = false,
): void {
    if (browser) {
        // The bundle is the whole `dist/` tree (entry, factory, wasm, schema modules).
        recordTree(stage, expected, 'dist', () => 'source');
        return;
    }
    const wasm = executable.replace(/\.js$/, '.wasm');
    if (lstatSync(join(stage, wasm), { throwIfNoEntry: false })?.isFile())
        expected.set(wasm, 'source');
}

function invokeGo(
    emitted: EmittedBoundary,
    toolchain: ResolvedToolchain,
    environment: NodeJS.ProcessEnv,
    stage: string,
    vendored: boolean,
): AssemblyDiagnostic | undefined {
    const recipe = emitted.recipe;
    if (recipe.kind !== 'go-native') throw Error('invokeGo called for a non-Go recipe');
    const moduleDir = join(stage, recipe.module);
    const output = join(stage, recipe.executable);
    mkdirSync(dirname(output), { recursive: true });
    const modFlag = vendored ? '-mod=vendor' : '-mod=readonly';
    if (vendored) {
        const verify = runTool(toolchain.compiler, ['list', modFlag, './...'], {
            cwd: moduleDir,
            env: environment,
        });
        if (verify.status !== 0)
            return invocationDiagnostic(
                emitted.profile,
                stage,
                'Go vendor verification',
                toolchain.compiler,
                ['list', modFlag, './...'],
                verify,
            );
    }
    const args = ['build', '-trimpath', '-buildvcs=false', modFlag, '-o', output, '.'];
    const result = runTool(toolchain.compiler, args, { cwd: moduleDir, env: environment });
    if (result.status !== 0)
        return invocationDiagnostic(
            emitted.profile,
            stage,
            'Go build',
            toolchain.compiler,
            args,
            result,
        );
    try {
        const stat = lstatSync(output);
        if (!stat.isFile())
            return diag(
                'assembly/tool-failure',
                `Go build did not produce ${recipe.executable}`,
                'tool',
            );
        if ((stat.mode & 0o111) === 0) chmodSync(output, 0o755);
    } catch (error) {
        return diag(
            'assembly/tool-failure',
            `Go build did not produce ${recipe.executable}: ${(error as Error).message}`,
            'tool',
        );
    }
    return undefined;
}

const TS_COMPILER_OPTIONS = {
    target: 'ES2022',
    module: 'NodeNext',
    moduleResolution: 'NodeNext',
    strict: true,
    noImplicitReturns: true,
    skipLibCheck: true,
    noEmitOnError: true,
    outDir: 'dist',
    rootDir: '.',
    types: [],
} as const;

/** The browser build: ES modules a page imports directly, with DOM types for the host. */
const TS_BROWSER_COMPILER_OPTIONS = {
    ...TS_COMPILER_OPTIONS,
    module: 'ES2022',
    moduleResolution: 'Bundler',
    lib: ['ES2022', 'DOM'],
} as const;

/**
 * Compile the staged TypeScript host and generated program with the pinned compiler, then make
 * the driver directly runnable. The compiled tree is recorded by `recordCompiledTree`.
 */
function invokeTs(
    emitted: EmittedBoundary,
    toolchain: ResolvedToolchain,
    environment: NodeJS.ProcessEnv,
    stage: string,
): AssemblyDiagnostic | undefined {
    const recipe = emitted.recipe;
    if (recipe.kind !== 'ts-node' && recipe.kind !== 'ts-browser')
        throw Error('invokeTs called for a non-TypeScript recipe');
    const browser = recipe.kind === 'ts-browser';
    // Node's module resolution reads the nearest package.json. Keep this file in the artifact
    // so `dist/` remains ESM after the build directory is published.
    writeFileSync(join(stage, 'package.json'), JSON.stringify({ type: 'module' }, null, 2));
    writeFileSync(
        join(stage, 'tsconfig.json'),
        JSON.stringify(
            {
                compilerOptions: browser ? TS_BROWSER_COMPILER_OPTIONS : TS_COMPILER_OPTIONS,
                include: [recipe.module, 'laminar_generated'],
            },
            null,
            2,
        ),
    );
    const args = [tscPath(), '--project', join(stage, 'tsconfig.json')];
    const result = runTool(toolchain.compiler, args, { cwd: stage, env: environment });
    if (result.status !== 0)
        return invocationDiagnostic(
            emitted.profile,
            stage,
            'TypeScript build',
            toolchain.compiler,
            args,
            result,
        );
    rmSync(join(stage, 'tsconfig.json'), { force: true });
    const output = join(stage, recipe.executable);
    try {
        const stat = lstatSync(output);
        if (!stat.isFile())
            return diag(
                'assembly/tool-failure',
                `TypeScript build did not produce ${recipe.executable}`,
                'tool',
            );
        if (!browser) {
            const source = readFileSync(output, 'utf8');
            if (!source.startsWith('#!')) writeFileSync(output, `#!/usr/bin/env node\n${source}`);
            chmodSync(output, 0o755);
        }
    } catch (error) {
        return diag(
            'assembly/tool-failure',
            `TypeScript build did not produce ${recipe.executable}: ${(error as Error).message}`,
            'tool',
        );
    }
    return undefined;
}

/**
 * Make the authored direct Wasm driver runnable. There is nothing to compile: the generated
 * loader and `.wasm` module are already staged, so only a shebang and the executable bit are
 * added. Node is needed to execute the host, never to build the artifact.
 */
function invokeWasmDirect(emitted: EmittedBoundary, stage: string): AssemblyDiagnostic | undefined {
    const recipe = emitted.recipe;
    if (recipe.kind !== 'wasm-direct-node')
        throw Error('invokeWasmDirect called for a non-direct-Wasm recipe');
    const output = join(stage, recipe.executable);
    try {
        const stat = lstatSync(output);
        if (!stat.isFile())
            return diag(
                'assembly/tool-failure',
                `Direct Wasm build did not produce ${recipe.executable}`,
                'tool',
            );
        const source = readFileSync(output, 'utf8');
        if (!source.startsWith('#!')) writeFileSync(output, `#!/usr/bin/env node\n${source}`);
        chmodSync(output, 0o755);
    } catch (error) {
        return diag(
            'assembly/tool-failure',
            `Direct Wasm build did not produce ${recipe.executable}: ${(error as Error).message}`,
            'tool',
        );
    }
    return undefined;
}

/** Record every file under `root`, assigning each file a role. */
function recordTree(
    stage: string,
    expected: Map<string, ArtifactFileRole>,
    root: string,
    role: (path: string) => ArtifactFileRole,
): void {
    const visit = (relative: string): void => {
        for (const name of readdirSync(join(stage, relative)).sort()) {
            const child = `${relative}/${name}`;
            const stat = lstatSync(join(stage, child));
            if (stat.isDirectory()) visit(child);
            else if (stat.isFile()) expected.set(child, role(child));
        }
    };
    if (lstatSync(join(stage, root), { throwIfNoEntry: false })?.isDirectory()) visit(root);
}

/** Record every compiled output, marking the recipe's entry as the executable. */
function recordCompiledTree(
    stage: string,
    expected: Map<string, ArtifactFileRole>,
    executable: string,
    browser = false,
): void {
    const visit = (relative: string): void => {
        const absolute = relative === '.' ? stage : join(stage, relative);
        for (const name of readdirSync(absolute).sort()) {
            const child = relative === '.' ? name : `${relative}/${name}`;
            const stat = lstatSync(join(stage, child));
            if (stat.isDirectory()) {
                visit(child);
                continue;
            }
            if (stat.isFile())
                expected.set(child, !browser && child === executable ? 'executable' : 'source');
        }
    };
    if (lstatSync(join(stage, 'dist'), { throwIfNoEntry: false })?.isDirectory()) visit('dist');
    if (lstatSync(join(stage, 'package.json'), { throwIfNoEntry: false })?.isFile())
        expected.set('package.json', 'source');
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
            if (child === ARTIFACT_FILE_NAME) continue;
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
                executable: role === 'executable' && (stat.mode & 0o111) !== 0,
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

function defaultToolchainId(emitted: EmittedBoundary): string {
    if (emitted.profile === 'c-native') return emitted.target.toolchain.compiler;
    if (emitted.profile === 'emscripten-node' || emitted.profile === 'wasm-browser') return 'emcc';
    if (isDirectWasmProfile(emitted.profile)) return 'laminar-wasm';
    return emitted.profile === 'go-native' ? 'go' : 'tsc';
}

/**
 * A deterministic toolchain identity for the direct Wasm profile. No tool is probed or invoked:
 * the identity is derived from what the compiler emitted, so a built artifact still satisfies the
 * non-null-fingerprint requirement without claiming an external tool.
 */
function wasmDirectToolchainIdentity(emitted: EmittedBoundary): {
    id: string;
    fingerprint: string;
} {
    return {
        id: 'laminar-wasm',
        fingerprint: `sha256:${stableHash(
            canonicalJson({
                loweringFingerprint: emitted.loweringFingerprint,
                generatorVersion: emitted.generatorVersion,
                bridgeVersion:
                    emitted.recipe.kind === 'wasm-direct-node' ||
                    emitted.recipe.kind === 'wasm-direct-browser'
                        ? emitted.recipe.bridgeVersion
                        : undefined,
                files: emitted.inventory.map((entry) => ({
                    path: entry.path,
                    role: entry.role,
                    sha256: entry.sha256,
                })),
            }),
        )}`,
    };
}

function assembleInternal(
    emitted: EmittedBoundary,
    options: BuildOptions,
    mode: AssemblyMode,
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

    const environment = sanitizeEnvironment(emitted.profile, options.environment);
    if (environment.problems.length)
        return failure(inputDiagnostics(environment.problems, 'validation'));

    const destination = resolve(options.destination);
    const problem = destinationProblem(destination);
    if (problem)
        return failure([diag('assembly/destination', `${destination}: ${problem}`, 'publish')]);

    // 1. Materialize and validate all declared inputs without touching the destination.
    const materialized = materialize(emitted, options.inputs);
    if (materialized.problems.length)
        return failure(inputDiagnostics(materialized.problems, 'input'));

    // 2. Resolve the toolchain. Emission never probes; build requires a real fingerprint. The
    // direct Wasm profile compiles nothing, so it neither resolves nor probes a toolchain.
    const toolFree = isDirectWasmProfile(emitted.profile);
    let toolchain: ResolvedToolchain | undefined;
    let toolchainIdentity: { id: string; fingerprint: string | null };
    let sdk: { id: string; fingerprint: string | null } | null = null;
    if (mode === 'build' && toolFree) {
        toolchainIdentity = wasmDirectToolchainIdentity(emitted);
    } else if (mode === 'build') {
        try {
            const resolved = (options.resolver ?? localToolchainResolver)({
                profile: emitted.profile,
                target: emitted.target,
                environment: environment.env,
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
                diag('assembly/toolchain-unavailable', error.message, 'tool', { stage: 'build' }),
            ]);
        }
    } else {
        toolchainIdentity = {
            id: options.knownToolchain?.id ?? defaultToolchainId(emitted),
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
        buildFlags:
            emitted.profile === 'c-native'
                ? [...cCompilerFlags(options), '-lm']
                : emitted.profile === 'wasm-browser'
                  ? [
                        'emcc',
                        ...WASM_BROWSER_FLAGS,
                        `-O${options.optimization ?? 0}`,
                        ...(emitted.recipe.stackBytes
                            ? [`-sSTACK_SIZE=${emitted.recipe.stackBytes}`]
                            : []),
                    ]
                  : emitted.profile === 'emscripten-node'
                    ? [
                          'emcc',
                          '-sENVIRONMENT=node',
                          '-sEXIT_RUNTIME=1',
                          `-O${options.optimization ?? 0}`,
                          ...(emitted.recipe.stackBytes
                              ? [`-sSTACK_SIZE=${emitted.recipe.stackBytes}`]
                              : []),
                      ]
                    : emitted.profile === 'go-native'
                      ? [
                            'build',
                            '-trimpath',
                            '-buildvcs=false',
                            materialized.vendored ? '-mod=vendor' : '-mod=readonly',
                        ]
                      : ['tsc', '--project', 'tsconfig.json'],
        cacheSalt: options.cache?.salt ?? '',
        runtime: [...runtime],
        ownerId: emitted.ownerId,
        adapterId: emitted.adapterId,
        exports: emitted.exports,
        ...(emitted.recipe.kind === 'wasm-direct-node' ||
        emitted.recipe.kind === 'wasm-direct-browser'
            ? { bridgeVersion: emitted.recipe.bridgeVersion }
            : {}),
    });

    const cacheEnabled = options.cache?.mode === 'enabled' && !!options.cache.directory;
    // A resolver must attest that system headers, linker, SDK/distribution and implicit inputs
    // are fully tracked. The default version probe cannot establish that, so bypass reuse.
    const untrackedInputs = materialized.entries.some((entry) => {
        if (entry.role === 'asset' || entry.role === 'recipe' || entry.role === 'binding')
            return false;
        const text = new TextDecoder().decode(entry.bytes);
        if (emitted.profile === 'c-native')
            return /\b__(?:FILE|BASE_FILE|DATE|TIME|TIMESTAMP)__\b|\\\r?\n|%:|\?\?=|#\s*(?:include_next|import)|\.incbin/.test(
                text,
            );
        return (
            /\.(?:s|S|syso|o|a)$/.test(entry.stagedPath) || /\/\/go:(?:linkname|cgo_)/.test(text)
        );
    });
    // The direct Wasm profile has no untracked foreign compiler inputs, so a built artifact is
    // reproducible from its inventory and host sources alone.
    const cacheEligible =
        mode === 'emit' || toolFree || (toolchain?.cacheable === true && !untrackedInputs);
    const cacheStatus = !cacheEnabled ? 'disabled' : !cacheEligible ? 'bypassed' : 'miss';

    // 3. Stage into a fresh sibling directory.
    let stage: string;
    try {
        mkdirSync(dirname(destination), { recursive: true });
        stage = mkdtempSync(join(dirname(destination), '.laminar-assemble-'));
    } catch (error) {
        return failure([
            diag(
                'assembly/destination',
                `Cannot create staging directory: ${(error as Error).message}`,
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
            const problem = publish(stage, destination);
            if (problem) return failure([diag('assembly/publish', problem, 'publish')], stage);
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
            const path = stagedGeneratedPath(emitted, entry.path);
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
            const failureDiagnostic =
                emitted.profile === 'c-native'
                    ? invokeC(emitted, toolchain!, environment.env, stage, options)
                    : emitted.profile === 'emscripten-node' || emitted.profile === 'wasm-browser'
                      ? invokeEmscripten(emitted, toolchain!, environment.env, stage, options)
                      : emitted.profile === 'go-native'
                        ? invokeGo(
                              emitted,
                              toolchain!,
                              environment.env,
                              stage,
                              materialized.vendored,
                          )
                        : isDirectWasmProfile(emitted.profile)
                          ? browserProduct
                              ? undefined
                              : invokeWasmDirect(emitted, stage)
                          : invokeTs(emitted, toolchain!, environment.env, stage);
            if (failureDiagnostic) return failure([failureDiagnostic], stage);
            // A TypeScript build produces a compiled tree the recipe cannot enumerate ahead of
            // time. Every output under dist/ becomes part of the artifact inventory.
            if (emitted.profile === 'ts-node' || emitted.profile === 'ts-browser')
                recordCompiledTree(
                    stage,
                    expected,
                    emitted.recipe.executable,
                    emitted.profile === 'ts-browser',
                );
            if (emitted.profile === 'emscripten-node' || emitted.profile === 'wasm-browser')
                recordEmscriptenOutputs(
                    stage,
                    expected,
                    emitted.recipe.executable,
                    emitted.profile === 'wasm-browser',
                );
        }

        // 5. Verify the complete inventory.
        const inventory = inventoryStage(stage, expected);
        if (inventory.diagnostics.length) return failure(inventory.diagnostics, stage);
        const files = inventory.files!;
        for (const entry of emitted.inventory) {
            const path = stagedGeneratedPath(emitted, entry.path);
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

        const kind: ArtifactKind = browserProduct
            ? emitted.profile === 'wasm-direct-node'
                ? 'library-source'
                : 'browser-module'
            : emitted.profile === 'ts-node' || emitted.profile === 'wasm-direct-node'
              ? 'node-script'
              : 'native-executable';
        const state: ArtifactState = mode === 'build' ? 'built' : 'emitted';
        const execution: ArtifactExecution | undefined =
            mode === 'build' && !browserProduct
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

        const publishProblem = publish(stage, destination);
        if (publishProblem)
            return failure([diag('assembly/publish', publishProblem, 'publish')], stage);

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
): AssemblyResult {
    return assembleInternal(emitted, options, 'emit');
}

/** Build the selected native executable and publish a complete artifact. */
export function assembleArtifact(emitted: EmittedBoundary, options: BuildOptions): AssemblyResult {
    return assembleInternal(emitted, options, 'build');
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
        if (normalized === ARTIFACT_FILE_NAME) {
            diagnostics.push(
                diag(
                    'assembly/output-collision',
                    'A library source may not produce artifact.json',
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

    let stage: string;
    try {
        mkdirSync(dirname(destination), { recursive: true });
        stage = mkdtempSync(join(dirname(destination), '.laminar-assemble-'));
    } catch (error) {
        return failure([
            diag(
                'assembly/destination',
                `Cannot create staging directory: ${(error as Error).message}`,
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
        const publishProblem = publish(stage, destination);
        if (publishProblem)
            return failure([diag('assembly/publish', publishProblem, 'publish')], stage);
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
