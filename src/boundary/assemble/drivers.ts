// Temporary in-assembly drivers for phase 2 of docs/plans/boundary-assembly-drivers.md. Each
// profile family's staging, invocation, flags, untracked-input rules and toolchain identity moved
// here verbatim from `assemble.ts`; phases 3 and 4 move each driver next to its backend target
// (`src/backends/<target>/assembly.ts`) and register it in `src/boundary-targets.ts`.
import { createRequire } from 'node:module';
import { chmodSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stableHash } from '@/src/stable-hash.ts';
import type { EmittedBoundary } from '../emit/types.ts';
import { canonicalJson } from '../fingerprint.ts';
import {
    collectFile,
    collectTree,
    inspectGoModule,
    scanCIncludes,
    type InputProblem,
    type MaterializedTree,
} from './inputs.ts';
import { joinRelative, stageHostPath } from './path.ts';
import { runTool, type ResolvedToolchain } from './toolchain.ts';
import {
    diag,
    invocationDiagnostic,
    moduleRelative,
    recordCompiledTree,
    staged,
    type AssemblyBuildContext,
    type AssemblyDiagnostic,
    type AssemblyDriver,
    type BuildOptions,
    type StagedEntry,
} from '@/src/backend/boundary-assemble.ts';

const require = createRequire(import.meta.url);
const tscPath = (): string =>
    join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');

const cCompilerFlags = (options: BuildOptions): string[] => {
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
};

function invokeC(
    emitted: EmittedBoundary,
    toolchain: ResolvedToolchain,
    environment: NodeJS.ProcessEnv,
    stage: string,
    options: BuildOptions,
): AssemblyDiagnostic | undefined {
    const recipe = emitted.recipe;
    if (recipe.profile !== 'c-native') throw Error('invokeC called for a non-C recipe');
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

function invokeGo(
    emitted: EmittedBoundary,
    toolchain: ResolvedToolchain,
    environment: NodeJS.ProcessEnv,
    stage: string,
    vendored: boolean,
): AssemblyDiagnostic | undefined {
    const recipe = emitted.recipe;
    if (recipe.profile !== 'go-native') throw Error('invokeGo called for a non-Go recipe');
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
    if (recipe.profile !== 'ts-node' && recipe.profile !== 'ts-browser')
        throw Error('invokeTs called for a non-TypeScript recipe');
    const browser = recipe.profile === 'ts-browser';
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
    if (recipe.profile !== 'wasm-direct-node')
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
                    emitted.recipe.profile === 'wasm-direct-node' ||
                    emitted.recipe.profile === 'wasm-direct-browser'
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

const toolchainOf = (ctx: AssemblyBuildContext): ResolvedToolchain => {
    if (!ctx.toolchain) throw Error('A probed build requires a resolved toolchain');
    return ctx.toolchain;
};

export const cAssemblyDriver: AssemblyDriver = {
    profiles: ['c-native'],
    toolName: (emitted) => emitted.target.toolchain.compiler,
    stage: (emitted, ctx) => {
        const recipe = emitted.recipe;
        if (recipe.profile !== 'c-native')
            throw Error('C assembly driver called for a non-C recipe');
        const entries: StagedEntry[] = [];
        const problems: InputProblem[] = [];
        const generatedPaths = new Set<string>();
        for (const file of emitted.files)
            if (file.path.startsWith('generated/')) generatedPaths.add(file.path);

        const inputs = recipe.inputs;
        const collected = new Map<string, MaterializedTree>();
        for (const root of [...(inputs?.sourceRoots ?? []), ...(inputs?.includeRoots ?? [])]) {
            const tree = collectTree(
                ctx.materializer,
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
                ctx.materializer,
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
                ctx.materializer,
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
        return { entries, problems };
    },
    build: (emitted, ctx) =>
        invokeC(emitted, toolchainOf(ctx), ctx.environment, ctx.stage, ctx.options),
    artifactKind: (_emitted, ctx) => (ctx.browserProduct ? 'browser-module' : 'native-executable'),
    buildFlags: (_emitted, options) => [...cCompilerFlags(options), '-lm'],
    untrackedInput: (_emitted, entry) => {
        const text = new TextDecoder().decode(entry.bytes);
        return /\b__(?:FILE|BASE_FILE|DATE|TIME|TIMESTAMP)__\b|\\\r?\n|%:|\?\?=|#\s*(?:include_next|import)|\.incbin/.test(
            text,
        );
    },
};

export const goAssemblyDriver: AssemblyDriver = {
    profiles: ['go-native'],
    toolName: () => 'go',
    stagedPath: (emitted, path) => {
        if (path === 'build/recipe.json') return path;
        const recipe = emitted.recipe;
        if (recipe.profile === 'go-native' && recipe.module !== '.')
            return joinRelative(recipe.module, path);
        return path;
    },
    stage: (emitted, ctx) => {
        const recipe = emitted.recipe;
        if (recipe.profile !== 'go-native')
            throw Error('Go assembly driver called for a non-Go recipe');
        const entries: StagedEntry[] = [];
        const problems: InputProblem[] = [];
        let vendored = false;

        const inputs = recipe.inputs;
        const moduleRoot = inputs?.module;
        const moduleStage = recipe.module;
        if (moduleRoot !== undefined) {
            const tree = collectTree(
                ctx.materializer,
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
                        ctx.materializer,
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
        return { entries, problems, state: { vendored } };
    },
    build: (emitted, ctx) =>
        invokeGo(
            emitted,
            toolchainOf(ctx),
            ctx.environment,
            ctx.stage,
            ctx.state.vendored === true,
        ),
    artifactKind: (_emitted, ctx) => (ctx.browserProduct ? 'browser-module' : 'native-executable'),
    buildFlags: (_emitted, _options, state) => [
        'build',
        '-trimpath',
        '-buildvcs=false',
        state.vendored ? '-mod=vendor' : '-mod=readonly',
    ],
    untrackedInput: (_emitted, entry) => {
        const text = new TextDecoder().decode(entry.bytes);
        return (
            /\.(?:s|S|syso|o|a)$/.test(entry.stagedPath) || /\/\/go:(?:linkname|cgo_)/.test(text)
        );
    },
};

export const wasmAssemblyDriver: AssemblyDriver = {
    profiles: ['wasm-direct-node', 'wasm-direct-browser'],
    toolFree: true,
    toolName: () => 'laminar-wasm',
    toolchainIdentity: wasmDirectToolchainIdentity,
    stage: (emitted, ctx) => {
        const recipe = emitted.recipe;
        if (recipe.profile !== 'wasm-direct-node' && recipe.profile !== 'wasm-direct-browser')
            throw Error('Wasm assembly driver called for a non-direct-Wasm recipe');
        const entries: StagedEntry[] = [];
        const problems: InputProblem[] = [];

        const inputs = recipe.inputs;
        const moduleRoot = inputs?.module;
        const moduleStage = recipe.module;
        if (moduleRoot !== undefined) {
            const tree = collectTree(
                ctx.materializer,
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
                        ctx.materializer,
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
        return { entries, problems };
    },
    build: (emitted, ctx) => {
        if (emitted.recipe.output === 'module') return undefined;
        return invokeWasmDirect(emitted, ctx.stage);
    },
    artifactKind: (emitted, ctx) =>
        ctx.browserProduct
            ? emitted.profile === 'wasm-direct-node'
                ? 'library-source'
                : 'browser-module'
            : emitted.profile === 'wasm-direct-node'
              ? 'node-script'
              : 'native-executable',
    buildFlags: () => ['tsc', '--project', 'tsconfig.json'],
    bridgeVersion: (emitted) =>
        emitted.recipe.profile === 'wasm-direct-node' ||
        emitted.recipe.profile === 'wasm-direct-browser'
            ? emitted.recipe.bridgeVersion
            : undefined,
    untrackedInput: (_emitted, entry) => {
        const text = new TextDecoder().decode(entry.bytes);
        return (
            /\.(?:s|S|syso|o|a)$/.test(entry.stagedPath) || /\/\/go:(?:linkname|cgo_)/.test(text)
        );
    },
};

export const tsAssemblyDriver: AssemblyDriver = {
    profiles: ['ts-node', 'ts-browser'],
    toolName: () => 'tsc',
    stage: (emitted, ctx) => {
        const recipe = emitted.recipe;
        if (recipe.profile !== 'ts-node' && recipe.profile !== 'ts-browser')
            throw Error('TypeScript assembly driver called for a non-TypeScript recipe');
        const entries: StagedEntry[] = [];
        const problems: InputProblem[] = [];

        const inputs = recipe.inputs;
        const moduleRoot = inputs?.module;
        const moduleStage = recipe.module;
        if (moduleRoot !== undefined) {
            const tree = collectTree(
                ctx.materializer,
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
                        ctx.materializer,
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
        return { entries, problems };
    },
    build: (emitted, ctx) => invokeTs(emitted, toolchainOf(ctx), ctx.environment, ctx.stage),
    recordOutputs: (emitted, ctx) =>
        recordCompiledTree(
            ctx.stage,
            ctx.expected,
            emitted.recipe.executable,
            emitted.profile === 'ts-browser',
        ),
    artifactKind: (emitted, ctx) =>
        ctx.browserProduct
            ? 'browser-module'
            : emitted.profile === 'ts-node'
              ? 'node-script'
              : 'native-executable',
    buildFlags: () => ['tsc', '--project', 'tsconfig.json'],
    untrackedInput: (_emitted, entry) => {
        const text = new TextDecoder().decode(entry.bytes);
        return (
            /\.(?:s|S|syso|o|a)$/.test(entry.stagedPath) || /\/\/go:(?:linkname|cgo_)/.test(text)
        );
    },
};

/** Temporary driver list until phases 3 and 4 register backend-owned drivers. */
export const temporaryAssemblyDrivers: readonly AssemblyDriver[] = [
    cAssemblyDriver,
    goAssemblyDriver,
    wasmAssemblyDriver,
    tsAssemblyDriver,
];
