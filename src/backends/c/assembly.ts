// The `c-native` assembly driver: stage declared C host inputs, validate includes, invoke the C
// compiler and describe its flags and untracked-input rules
// (docs/done/boundary-assembly-drivers.md).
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
    type AssemblyDriverContext,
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
import {
    collidesWithReserved,
    GENERATED_DIRECTORY,
    isUnder,
    joinRelative,
} from '@/src/boundary/assemble/path.ts';
import {
    describeToolFailure,
    fingerprintParts,
    probe,
    probeToolchain,
    runTool,
    ToolchainError,
    type ResolvedPkgConfig,
    type ResolvedToolchain,
} from '@/src/boundary/assemble/toolchain.ts';

/** The build options that a C compiler's flags depend on. */
export type CFlagOptions = Pick<BuildOptions, 'optimization' | 'sanitizers'>;

export const cCompilerFlags = (options: CFlagOptions): string[] => {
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

/**
 * Compiles a staged recipe. `variant` is for a product other than its ordinary executable: the
 * path of the output below the stage, and flags that follow the sources.
 */
export function invokeC(
    emitted: EmittedBoundary,
    toolchain: ResolvedToolchain,
    environment: NodeJS.ProcessEnv,
    stage: string,
    options: CFlagOptions,
    variant: { output?: string; flags?: readonly string[] } = {},
): AssemblyDiagnostic | undefined {
    const recipe = emitted.recipe;
    if (recipe.profile !== 'c-native') throw Error('invokeC called for a non-C recipe');
    const product = variant.output ?? recipe.executable;
    const output = join(stage, product);
    mkdirSync(dirname(output), { recursive: true });
    const includeDirs = [...new Set([...recipe.includeRoots, ...recipe.sourceRoots])];
    const args = cCompilerFlags(options);
    for (const include of includeDirs) args.push(`-I${join(stage, include)}`);
    if (toolchain.pkgConfig) args.push(...toolchain.pkgConfig.cflags);
    for (const source of recipe.sources) args.push(join(stage, source));
    args.push('-o', output, ...(variant.flags ?? []));
    args.push(...(toolchain.pkgConfig?.libs ?? []), '-lm');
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
            return diag('assembly/tool-failure', `C build did not produce ${product}`, 'tool');
        if (process.platform !== 'win32' && (stat.mode & 0o111) === 0) chmodSync(output, 0o755);
    } catch (error) {
        return diag(
            'assembly/tool-failure',
            `C build did not produce ${product}: ${(error as Error).message}`,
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
 * Split pkg-config flag output into arguments using POSIX shell quoting rules (single quotes,
 * double quotes and backslash escapes), without invoking a shell.
 */
export function parsePkgConfigFlags(text: string): string[] {
    const tokens: string[] = [];
    let current = '';
    let inToken = false;
    let quote: "'" | '"' | null = null;
    for (let index = 0; index < text.length; index++) {
        const ch = text[index]!;
        if (quote === "'") {
            if (ch === "'") quote = null;
            else current += ch;
            continue;
        }
        if (quote === '"') {
            if (ch === '"') {
                quote = null;
                continue;
            }
            if (ch === '\\' && index + 1 < text.length) {
                const next = text[index + 1]!;
                if (next === '\n') {
                    index++;
                    continue;
                }
                if (next === '"' || next === '$' || next === '`' || next === '\\') {
                    current += next;
                    index++;
                    continue;
                }
            }
            current += ch;
            continue;
        }
        if (ch === "'" || ch === '"') {
            quote = ch;
            inToken = true;
            continue;
        }
        if (ch === '\\' && index + 1 < text.length) {
            const next = text[index + 1]!;
            index++;
            if (next === '\n') continue;
            current += next;
            inToken = true;
            continue;
        }
        if (/\s/.test(ch)) {
            if (inToken) {
                tokens.push(current);
                current = '';
                inToken = false;
            }
            continue;
        }
        current += ch;
        inToken = true;
    }
    if (inToken) tokens.push(current);
    return tokens;
}

/** Convert `-I<dir>` and `-I <dir>` flags into `-isystem <dir>` pairs. */
export function pkgConfigSystemCFlags(tokens: readonly string[]): string[] {
    const flags: string[] = [];
    for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index]!;
        if (token === '-I') {
            const dir = tokens[index + 1];
            if (dir !== undefined) {
                flags.push('-isystem', dir);
                index++;
            }
        } else if (token.startsWith('-I') && token.length > 2) {
            flags.push('-isystem', token.slice(2));
        } else {
            flags.push(token);
        }
    }
    return flags;
}

function resolvePkgConfig(
    modules: readonly string[],
    environment: NodeJS.ProcessEnv,
): ResolvedPkgConfig {
    const versionCheck = runTool('pkg-config', ['--version'], {
        env: environment,
        timeout: 20000,
    });
    if (versionCheck.error || versionCheck.status !== 0)
        throw new ToolchainError(
            `c-native assembly needs pkg-config to resolve ${modules
                .map((module) => JSON.stringify(module))
                .join(', ')}: ${describeToolFailure(versionCheck)}`,
            'assembly/tool-missing',
        );
    const runModuleFlag = (flag: string, module: string): string => {
        const result = runTool('pkg-config', [flag, '--', module], {
            env: environment,
            timeout: 20000,
        });
        if (result.error || result.status !== 0)
            throw new ToolchainError(
                `pkg-config module ${JSON.stringify(module)} is unavailable (${flag} failed): ${describeToolFailure(result)}`,
                'assembly/library-missing',
            );
        return result.stdout;
    };
    const libraries: { readonly module: string; readonly version: string }[] = [];
    const cflags: string[] = [];
    const libs: string[] = [];
    for (const module of modules) {
        const version = runModuleFlag('--modversion', module).trim();
        if (!version)
            throw new ToolchainError(
                `pkg-config module ${JSON.stringify(module)} reported no version`,
                'assembly/library-missing',
            );
        libraries.push({ module, version });
        cflags.push(
            ...pkgConfigSystemCFlags(parsePkgConfigFlags(runModuleFlag('--cflags', module))),
        );
        libs.push(...parsePkgConfigFlags(runModuleFlag('--libs', module)));
    }
    return { libraries, cflags, libs };
}

function resolveCToolchain(ctx: ToolchainDriverContext): ResolvedToolchain {
    const { target, environment } = ctx;
    let command: string;
    if (target.toolchain.compiler === 'clang') command = 'clang';
    else if (target.toolchain.compiler === 'gcc') command = 'gcc';
    else
        throw new ToolchainError(
            `c-native assembly needs clang or gcc, not ${target.toolchain.compiler}`,
        );
    const pkgConfig = ctx.pkgConfig?.length
        ? resolvePkgConfig(ctx.pkgConfig, environment)
        : undefined;
    const resolved = probeToolchain({
        id: command,
        command,
        versionArgs: ['--version'],
        target,
        environment,
        ...(pkgConfig ? { fingerprintFields: { libraries: pkgConfig.libraries } } : {}),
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
    return pkgConfig ? { ...resolved, pkgConfig } : resolved;
}

/** Stage declared C host inputs and scan quoted includes; shared by c-native and c-android. */
export function stageCInputs(
    emitted: EmittedBoundary,
    ctx: { readonly materializer: AssemblyDriverContext['materializer'] },
): { entries: StagedEntry[]; problems: InputProblem[] } {
    const recipe = emitted.recipe;
    if (recipe.profile !== 'c-native' && recipe.profile !== 'c-android')
        throw Error('C assembly driver called for a non-C recipe');
    const entries: StagedEntry[] = [];
    const problems: InputProblem[] = [];
    const generatedRoot = joinRelative(recipe.module, GENERATED_DIRECTORY);
    const generatedPaths = new Set(
        emitted.files.map((file) => file.path).filter((path) => isUnder(path, generatedRoot)),
    );
    const generatedRoots =
        recipe.profile === 'c-android' && recipe.abiTargets?.length
            ? [
                  ...new Set([
                      generatedRoot,
                      ...recipe.abiTargets.map((target) => target.generatedDirectory),
                  ]),
              ]
            : [generatedRoot];

    const inputs = recipe.inputs;
    const collected = new Map<string, MaterializedTree>();
    const add = (file: MaterializedTree, role: 'source' | 'binding'): void => {
        if (collected.has(file.inputPath)) return;
        collected.set(file.inputPath, file);
        if (collidesWithReserved(file.stagedPath)) {
            problems.push({
                code: 'assembly/c-reserved-input',
                message: `C host input ${JSON.stringify(file.inputPath)} occupies a reserved artifact path`,
            });
            return;
        }
        entries.push(staged(file.inputPath, file.stagedPath, role, file.bytes));
    };
    for (const root of [...(inputs?.sourceRoots ?? []), ...(inputs?.includeRoots ?? [])]) {
        const tree = collectTree(
            ctx.materializer,
            root,
            (path) => path,
            `source/include root ${JSON.stringify(root)}`,
        );
        problems.push(...tree.problems);
        for (const file of tree.files) add(file, 'source');
    }
    for (const source of inputs?.sources ?? []) {
        if (collected.has(source)) continue;
        const file = collectFile(
            ctx.materializer,
            source,
            source,
            `source ${JSON.stringify(source)}`,
        );
        problems.push(...file.problems);
        if (file.file) add(file.file, 'source');
    }
    if (inputs?.bindings && !collected.has(inputs.bindings)) {
        const file = collectFile(
            ctx.materializer,
            inputs.bindings,
            inputs.bindings,
            `binding file ${JSON.stringify(inputs.bindings)}`,
        );
        problems.push(...file.problems);
        if (file.file) add(file.file, 'binding');
    }
    problems.push(
        ...scanCIncludes({
            files: new Map([...collected].map(([path, file]) => [path, file.bytes])),
            sourceRoots: inputs?.sourceRoots ?? [],
            includeRoots: inputs?.includeRoots ?? [],
            generatedRoot,
            generatedRoots,
            generatedPaths,
        }),
    );
    return { entries, problems };
}

export const cAssemblyDriver: AssemblyDriver = {
    profiles: ['c-native'],
    toolName: (emitted) => emitted.target.toolchain.compiler,
    stage: (emitted, ctx) => stageCInputs(emitted, ctx),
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
