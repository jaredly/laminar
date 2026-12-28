// The `go-native` assembly driver: stage declared Go host inputs, inspect the module for
// required files and vendoring, invoke the Go toolchain and describe its flags and
// untracked-input rules (docs/done/boundary-assembly-drivers.md).
import { chmodSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
    diag,
    invocationDiagnostic,
    moduleRelative,
    staged,
    type AssemblyBuildContext,
    type AssemblyDiagnostic,
    type AssemblyDriver,
    type StagedEntry,
    type ToolchainDriverContext,
} from '@/src/backend/boundary-assemble.ts';
import type { EmittedBoundary } from '@/src/boundary/emit/types.ts';
import {
    collectFile,
    collectTree,
    inspectGoModule,
    type InputProblem,
} from '@/src/boundary/assemble/inputs.ts';
import { joinRelative, stageHostPath } from '@/src/boundary/assemble/path.ts';
import {
    probeToolchain,
    runTool,
    type ResolvedToolchain,
} from '@/src/boundary/assemble/toolchain.ts';

/** What a build makes other than the program of the recipe, all below the stage. */
export type GoBuildVariant = {
    output?: string;
    /** The directory of the package to build, relative to the Go module. */
    package?: string;
    flags?: readonly string[];
};

/** Builds the main package of a staged Go module, or another one of its packages. */
export function invokeGo(
    emitted: EmittedBoundary,
    toolchain: ResolvedToolchain,
    environment: NodeJS.ProcessEnv,
    stage: string,
    vendored: boolean,
    variant: GoBuildVariant = {},
): AssemblyDiagnostic | undefined {
    const recipe = emitted.recipe;
    if (recipe.profile !== 'go-native') throw Error('invokeGo called for a non-Go recipe');
    const moduleDir = join(stage, recipe.module);
    const product = variant.output ?? recipe.executable;
    const output = join(stage, product);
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
    const args = [
        ...['build', '-trimpath', '-buildvcs=false', modFlag, ...(variant.flags ?? [])],
        ...['-o', output, variant.package ? `./${variant.package}` : '.'],
    ];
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
            return diag('assembly/tool-failure', `Go build did not produce ${product}`, 'tool');
        if ((stat.mode & 0o111) === 0) chmodSync(output, 0o755);
    } catch (error) {
        return diag(
            'assembly/tool-failure',
            `Go build did not produce ${product}: ${(error as Error).message}`,
            'tool',
        );
    }
    return undefined;
}

const toolchainOf = (ctx: AssemblyBuildContext): ResolvedToolchain => {
    if (!ctx.toolchain) throw Error('A probed build requires a resolved toolchain');
    return ctx.toolchain;
};

/**
 * Go tools must not read user workspace, module, proxy, toolchain or cgo configuration, and must
 * stay offline and reproducible.
 */
export const GO_ENVIRONMENT_DEFAULTS = {
    GOWORK: 'off',
    GOTOOLCHAIN: 'local',
    GOPROXY: 'off',
    GOSUMDB: 'off',
    CGO_ENABLED: '0',
    GOFLAGS: '',
    GOENV: 'off',
    GO111MODULE: 'on',
} as const;

const resolveGoToolchain = (ctx: ToolchainDriverContext): ResolvedToolchain =>
    probeToolchain({
        id: 'go',
        command: 'go',
        versionArgs: ['version'],
        target: ctx.target,
        environment: ctx.environment,
    });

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
            const inspected = inspectGoModule(moduleRoot, moduleFiles, {
                ...(ctx.options?.prepareCommand
                    ? { prepareCommand: ctx.options.prepareCommand }
                    : {}),
            });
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
    toolchain: () => ({
        environmentDefaults: GO_ENVIRONMENT_DEFAULTS,
        resolve: resolveGoToolchain,
    }),
};
