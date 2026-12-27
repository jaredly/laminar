// Preparation of a Go platform's third-party modules: fetch them from the network/proxy into
// the Go module cache and vendor them under the module's `vendor/` tree. Assembly itself stays
// offline and fingerprint-driven; this is the explicit step allowed to use the network.
import { spawnSync } from 'node:child_process';
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmdirSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { parseGoModText } from './boundary/assemble/inputs.ts';
import { validateAssemblyDeclaration } from './boundary/index.ts';
import { usesDefaultPlatform } from './default-platform.ts';
import { CompileError } from './frontend.ts';
import { parseSource, type Parse } from './parse.ts';
import { defaultAssemblyDeclaration, readLocalPlatformApplication } from './platform-project.ts';
import type { SourceUnit } from './sources.ts';

export type ToolResult = {
    readonly status: number | null;
    readonly stdout: string;
    readonly stderr: string;
    readonly error?: Error;
};

export type GoToolRunner = (
    command: string,
    args: readonly string[],
    options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv; readonly timeout: number },
) => ToolResult;

export type GoDepsOptions = {
    readonly file: string;
    readonly text: string;
    /** Explicit CLI target; only `go` is supported for Go module preparation. */
    readonly target?: string;
    readonly parse?: Parse;
    /** Environment to start from (defaults to `process.env`); tests use it to pick a proxy. */
    readonly environment?: NodeJS.ProcessEnv;
    /** Tool invocation override for tests; defaults to spawning Go with argument arrays. */
    readonly run?: GoToolRunner;
    readonly timeout?: number;
};

export type GoDepsResult = {
    readonly moduleDir: string;
    readonly platformId: string;
    /** `none` when go.mod has no external requirements, `current` when vendor is up to date. */
    readonly status: 'none' | 'current' | 'vendored';
    readonly toolchainVersion: string;
};

const defaultRunner: GoToolRunner = (command, args, options) => {
    const result = spawnSync(command, [...args], {
        cwd: options.cwd,
        env: options.env,
        encoding: 'utf8',
        timeout: options.timeout,
        maxBuffer: 64 * 1024 * 1024,
    });
    return {
        status: result.status,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        ...(result.error ? { error: result.error } : {}),
    };
};

const outputOf = (result: ToolResult): string =>
    (result.stderr || result.stdout || result.error?.message || '').trim();

const checksumProblem = (text: string): boolean =>
    /checksum|SECURITY ERROR|missing go\.sum|GOSUMDB|verifying module/i.test(text);

/** Locate the Go module an explicit platform application declares. */
export function resolveGoDepsModule(
    file: string,
    text: string,
    target: string | undefined,
    parse: Parse = parseSource,
): { moduleDir: string; packageRoot: string; platformId: string; module: string } {
    if (target !== undefined && target !== 'go')
        throw new CompileError(
            'usage',
            'platform/unsupported-target',
            `laminar deps supports --target go, not ${target}`,
        );
    const canonical = realpathSync(resolve(file));
    const application: SourceUnit = { id: canonical, path: canonical, text };
    if (usesDefaultPlatform(text, false, parse))
        throw new CompileError(
            'usage',
            'deps/no-platform',
            'laminar deps needs a platform application with a Go module; the default platform has none',
        );
    const { packageRoot, configured } = readLocalPlatformApplication(application, undefined, parse);
    const adapter = configured.adapters.find((candidate) => candidate.profile === 'go-native');
    if (!adapter)
        throw new CompileError(
            'usage',
            'platform/unsupported-adapter',
            `Platform ${configured.id} has no Go adapter (go-native); ${
                configured.adapters.length
                    ? `supported: ${configured.adapters.map((candidate) => candidate.profile).join(', ')}`
                    : 'it declares no adapters'
            }`,
        );
    const declaration = defaultAssemblyDeclaration({
        profile: 'go-native',
        abiVersion: adapter.abiVersion,
        foreignOperations: false,
        declaration: adapter.assembly,
    });
    const section = validateAssemblyDeclaration(
        { root: packageRoot, profile: 'go-native', declaration },
        'go-native',
    );
    if (!section.ok)
        throw new CompileError(
            'build',
            'assembly/invalid-declaration',
            section.diagnostics
                .map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`)
                .join('\n'),
        );
    if (section.value.profile !== 'go-native')
        throw new CompileError(
            'build',
            'assembly/invalid-declaration',
            'Expected a go-native declaration',
        );
    const module = section.value.section.module;
    return {
        moduleDir: module === '.' ? packageRoot : join(packageRoot, module),
        packageRoot,
        platformId: configured.id,
        module,
    };
}

/**
 * Check the module's required files and directives without walking the (possibly large) vendor
 * tree, and without requiring it to exist yet.
 */
function inspectModuleForPrepare(
    moduleDir: string,
    moduleRoot: string,
): { modulePath: string; requires: readonly { path: string; version: string }[] } {
    const goModPath = join(moduleDir, 'go.mod');
    const goSumPath = join(moduleDir, 'go.sum');
    if (!existsSync(join(moduleDir, 'go.mod')))
        throw new CompileError(
            'build',
            'assembly/go-mod-missing',
            `Go module ${JSON.stringify(moduleRoot)} must contain go.mod`,
        );
    if (!existsSync(goSumPath))
        throw new CompileError(
            'build',
            'assembly/go-sum-missing',
            `Go module ${JSON.stringify(
                moduleRoot,
            )} must contain go.sum (it may be empty when there are no dependencies)`,
        );
    const parsed = parseGoModText(readFileSync(goModPath, 'utf8'), moduleRoot);
    if (parsed.problems.length)
        throw new CompileError(
            'build',
            parsed.problems[0]!.code,
            parsed.problems.map((problem) => problem.message).join('\n'),
        );
    let hasMain = false;
    for (const name of readdirSync(moduleDir).sort()) {
        if (name.startsWith('_') || name.startsWith('.')) continue;
        if (!name.endsWith('.go')) continue;
        const path = join(moduleDir, name);
        try {
            if (!statSync(path).isFile()) continue;
        } catch {
            continue;
        }
        if (/^\s*package\s+main\b/m.test(readFileSync(path, 'utf8'))) {
            hasMain = true;
            break;
        }
    }
    if (!hasMain)
        throw new CompileError(
            'build',
            'assembly/go-main-missing',
            `Go module ${JSON.stringify(moduleRoot)} must contain package main at its root`,
        );
    return { modulePath: parsed.info.modulePath, requires: parsed.info.requires };
}

/** Environment overrides shared by preparation's Go invocations; network settings are kept. */
function preparationEnvironment(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return {
        ...base,
        GOWORK: 'off',
        GOTOOLCHAIN: 'local',
        CGO_ENABLED: '0',
        GOFLAGS: '',
        GOENV: 'off',
        GO111MODULE: 'on',
    };
}

/**
 * Run the generated-package-aware part of preparation: `go mod vendor` scans the module's
 * packages, including host imports of `laminar_generated/bindings`, which does not exist on a
 * fresh checkout. A minimal placeholder package is enough for package discovery and is removed
 * afterwards when this step created it.
 */
function withGeneratedPackageStub<T>(moduleDir: string, action: () => T): T {
    const generatedRoot = join(moduleDir, 'laminar_generated');
    const bindingsDir = join(generatedRoot, 'bindings');
    const hadRoot = existsSync(generatedRoot);
    const hadBindings = existsSync(bindingsDir);
    let stub: string | undefined;
    if (!hadBindings) {
        mkdirSync(bindingsDir, { recursive: true });
        stub = join(bindingsDir, 'bindings.go');
        writeFileSync(
            stub,
            '// Temporary placeholder written by `laminar deps` for Go package discovery.\npackage bindings\n',
        );
    }
    try {
        return action();
    } finally {
        if (stub !== undefined) rmSync(stub, { force: true });
        if (!hadBindings) {
            try {
                rmdirSync(bindingsDir);
            } catch {
                // Not empty, or already removed: leave whatever is there.
            }
        }
        if (!hadRoot) {
            try {
                rmdirSync(generatedRoot);
            } catch {
                // Not empty: leave authored or generated content alone.
            }
        }
    }
}

/**
 * Prepare a Go platform's third-party modules for offline assembly.
 *
 * A module with up-to-date vendor contents is left untouched. Otherwise `go mod download`
 * populates the module cache (the only network use) and `go mod vendor` rewrites `vendor/`.
 * Re-running is idempotent; a change to `go.mod`, `go.sum` or the needed packages makes the
 * offline freshness check fail and refreshes `vendor/`.
 */
export function prepareGoDependencies(options: GoDepsOptions): GoDepsResult {
    const { moduleDir, platformId, module } = resolveGoDepsModule(
        options.file,
        options.text,
        options.target,
        options.parse,
    );
    if (!existsSync(moduleDir) || !statSync(moduleDir).isDirectory())
        throw new CompileError(
            'build',
            'deps/module-missing',
            `Go module directory ${JSON.stringify(module)} does not exist in the platform package`,
        );
    const { requires } = inspectModuleForPrepare(moduleDir, module);
    if (requires.length === 0) {
        return { moduleDir, platformId, status: 'none', toolchainVersion: '' };
    }
    const env = preparationEnvironment(options.environment ?? process.env);
    const run = options.run ?? defaultRunner;
    const timeout = options.timeout ?? 300_000;
    const version = run('go', ['version'], { cwd: moduleDir, env, timeout: 60_000 });
    if (version.status !== 0)
        throw new CompileError(
            'build',
            'deps/go-toolchain',
            `Go toolchain is unavailable: ${
                outputOf(version) || 'go version failed'
            }. Install Go or put it on PATH; preparation uses the local toolchain (GOTOOLCHAIN=local).`,
        );
    const toolchainVersion = version.stdout.trim() || outputOf(version);
    const offlineEnv: NodeJS.ProcessEnv = { ...env, GOPROXY: 'off', GOSUMDB: 'off' };
    return withGeneratedPackageStub(moduleDir, () => {
        // A complete, current vendor tree is left exactly as it is.
        if (existsSync(join(moduleDir, 'vendor', 'modules.txt'))) {
            const check = run('go', ['list', '-mod=vendor', './...'], {
                cwd: moduleDir,
                env: offlineEnv,
                timeout,
            });
            if (check.status === 0)
                return { moduleDir, platformId, status: 'current' as const, toolchainVersion };
        }
        // Name the required modules explicitly: with no argument, Go only records go.mod
        // hashes, and `all` also downloads test-only modules of dependencies into go.sum.
        const downloadArgs = [
            'mod',
            'download',
            ...requires.map((requirement) => `${requirement.path}@${requirement.version}`),
        ];
        const download = run('go', downloadArgs, { cwd: moduleDir, env, timeout });
        if (download.status !== 0) {
            const detail = outputOf(download);
            const checksum = checksumProblem(detail);
            throw new CompileError(
                'build',
                checksum ? 'deps/checksum' : 'deps/download-failed',
                `${checksum ? 'Go module checksum verification failed' : 'Go module download failed'}: go ${downloadArgs.join(' ')}${
                    detail ? `\n${detail}` : ''
                }`,
            );
        }
        const vendorArgs = ['mod', 'vendor'] as const;
        const vendor = run('go', vendorArgs, { cwd: moduleDir, env, timeout });
        if (vendor.status !== 0) {
            const detail = outputOf(vendor);
            const checksum = checksumProblem(detail);
            throw new CompileError(
                'build',
                checksum ? 'deps/checksum' : 'deps/vendor-failed',
                `${checksum ? 'Go module checksum verification failed' : 'Go module vendoring failed'}: go ${vendorArgs.join(' ')}${
                    detail ? `\n${detail}` : ''
                }`,
            );
        }
        if (!existsSync(join(moduleDir, 'vendor', 'modules.txt')))
            throw new CompileError(
                'build',
                'deps/vendor-failed',
                `go mod vendor finished without writing vendor/modules.txt in ${moduleDir}`,
            );
        return { moduleDir, platformId, status: 'vendored' as const, toolchainVersion };
    });
}
