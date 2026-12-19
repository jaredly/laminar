// The `c-native` assembly driver: stage declared C host inputs, validate includes, invoke the C
// compiler and describe its flags and untracked-input rules
// (docs/plans/boundary-assembly-drivers.md).
import { chmodSync, lstatSync, mkdirSync } from 'node:fs';
import { platform } from 'node:os';
import { dirname, join } from 'node:path';
import {
    diag,
    invocationDiagnostic,
    staged,
    type AssemblyBuildContext,
    type AssemblyDiagnostic,
    type AssemblyDriver,
    type BuildOptions,
    type StagedEntry,
    type ToolchainDriverContext,
} from '@/src/backend/boundary-assemble.ts';
import type { EmittedBoundary } from '@/src/boundary/emit/types.ts';
import {
    collectFile,
    collectTree,
    scanCIncludes,
    type InputProblem,
    type MaterializedTree,
} from '@/src/boundary/assemble/inputs.ts';
import { stageHostPath } from '@/src/boundary/assemble/path.ts';
import {
    fingerprintParts,
    probe,
    probeToolchain,
    runTool,
    ToolchainError,
    type ResolvedToolchain,
} from '@/src/boundary/assemble/toolchain.ts';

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

const toolchainOf = (ctx: AssemblyBuildContext): ResolvedToolchain => {
    if (!ctx.toolchain) throw Error('A probed build requires a resolved toolchain');
    return ctx.toolchain;
};

function resolveCToolchain(ctx: ToolchainDriverContext): ResolvedToolchain {
    const { target, environment } = ctx;
    let command: string;
    if (target.toolchain.compiler === 'clang') command = 'clang';
    else if (target.toolchain.compiler === 'gcc') command = 'gcc';
    else
        throw new ToolchainError(
            `c-native assembly needs clang or gcc, not ${target.toolchain.compiler}`,
        );
    return probeToolchain({
        id: command,
        command,
        versionArgs: ['--version'],
        target,
        environment,
        probeSdk: () => {
            if (platform() !== 'darwin') return null;
            const show = probe(
                '/usr/bin/xcrun',
                ['--show-sdk-path', '--show-sdk-version'],
                environment,
            );
            return show.status === 0 && show.text
                ? { id: 'apple-sdk', fingerprint: fingerprintParts({ sdk: show.text }) }
                : null;
        },
    });
}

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
    toolchain: () => ({ resolve: resolveCToolchain }),
};
