// Temporary in-assembly drivers for phases 2–4 of docs/plans/boundary-assembly-drivers.md. Each
// profile family's staging, invocation, flags, untracked-input rules and toolchain identity moved
// here verbatim from `assemble.ts`; the C driver has moved to `src/backends/c/assembly.ts`, and
// phase 4 moves the remaining drivers next to their backend targets.
import { createRequire } from 'node:module';
import { chmodSync, lstatSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { EmittedBoundary } from '../emit/types.ts';
import { collectFile, collectTree, type InputProblem } from './inputs.ts';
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
    type StagedEntry,
} from '@/src/backend/boundary-assemble.ts';

const require = createRequire(import.meta.url);
const tscPath = (): string =>
    join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');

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

const toolchainOf = (ctx: AssemblyBuildContext): ResolvedToolchain => {
    if (!ctx.toolchain) throw Error('A probed build requires a resolved toolchain');
    return ctx.toolchain;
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

/** Temporary driver list until phase 4 registers the remaining backend-owned drivers. */
export const temporaryAssemblyDrivers: readonly AssemblyDriver[] = [tsAssemblyDriver];
