// Toolchain resolution, environment sanitization and subprocess execution for stage 3.
//
// Foreign tools are always invoked with argument arrays (never a shell). Builds run with an
// environment that cannot inject extra include roots, module flags or compiler flags; the
// fingerprint records a hash of the effective build environment without storing raw values.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { platform } from 'node:os';
import { dirname, join } from 'node:path';
import type { TargetConfig } from '../../backend/target.ts';
import { targetKey } from '../../backend/target.ts';
import { stableHash } from '../../stable-hash.ts';
import { canonicalJson } from '../fingerprint.ts';
import type { BoundaryProfile } from '../types.ts';

export type ResolvedToolchain = {
    /** Stable selected-toolchain identity, e.g. `clang` or `go`. */
    /** True only when compiler/linker, SDK or Go distribution and implicit inputs are tracked. */
    readonly cacheable?: boolean;
    readonly id: string;
    /** The executable invoked with argument arrays. */
    readonly compiler: string;
    readonly version: string;
    readonly fingerprint: string | null;
    readonly runtime: readonly string[];
    readonly sdk?: { readonly id: string; readonly fingerprint: string | null } | null;
};

export type ToolchainRequest = {
    readonly profile: BoundaryProfile;
    readonly target: TargetConfig;
    readonly environment: NodeJS.ProcessEnv;
};

export type ToolchainResolver = (request: ToolchainRequest) => ResolvedToolchain;

export class ToolchainError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ToolchainError';
    }
}

const fingerprintParts = (parts: unknown): string => `sha256:${stableHash(canonicalJson(parts))}`;

const probe = (
    command: string,
    args: readonly string[],
    environment: NodeJS.ProcessEnv,
): { status: number | null; text: string } => {
    const result = spawnSync(command, [...args], {
        encoding: 'utf8',
        env: environment,
        timeout: 20000,
    });
    return {
        status: result.status,
        text: (result.stdout || result.stderr || result.error?.message || '').trim(),
    };
};

/**
 * Resolve the local toolchain selected by the profile/target. This is the default resolver; the
 * caller may supply another through `BuildOptions`. Emission never calls a resolver.
 */
const tscPath = (): string => {
    const require = createRequire(import.meta.url);
    return join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');
};

export const localToolchainResolver: ToolchainResolver = (request) => {
    const { profile, target, environment } = request;
    let command: string;
    let versionArgs: string[];
    let id: string;
    if (profile === 'c-native') {
        if (target.toolchain.compiler === 'clang') command = 'clang';
        else if (target.toolchain.compiler === 'gcc') command = 'gcc';
        else
            throw new ToolchainError(
                `c-native assembly needs clang or gcc, not ${target.toolchain.compiler}`,
            );
        id = command;
        versionArgs = ['--version'];
    } else if (profile === 'emscripten-node' || profile === 'wasm-browser') {
        id = command = 'emcc';
        versionArgs = ['--version'];
    } else if (profile === 'go-native') {
        id = command = 'go';
        versionArgs = ['version'];
    } else {
        // The pinned compiler is invoked through the current Node executable, so resolution
        // never depends on a global `tsc` on PATH.
        id = 'tsc';
        command = process.execPath;
        versionArgs = [tscPath(), '--version'];
    }
    const version = probe(command, versionArgs, environment);
    if (version.status !== 0)
        throw new ToolchainError(
            `${id} is unavailable or failed to report its version: ${version.text || 'no output'}`,
        );

    let sdk: ResolvedToolchain['sdk'] = null;
    if (profile === 'c-native' && platform() === 'darwin') {
        const show = probe(
            '/usr/bin/xcrun',
            ['--show-sdk-path', '--show-sdk-version'],
            environment,
        );
        if (show.status === 0 && show.text)
            sdk = { id: 'apple-sdk', fingerprint: fingerprintParts({ sdk: show.text }) };
    }
    const fingerprint = fingerprintParts({
        schemaVersion: 1,
        id,
        version: version.text,
        targetKey: targetKey(target),
        sdk,
    });
    return {
        id,
        compiler: command,
        version: version.text,
        fingerprint,
        runtime: [target.runtime],
        sdk,
    };
};

export type EnvironmentProblem = { readonly code: string; readonly message: string };
export type SanitizedEnvironment = {
    readonly env: NodeJS.ProcessEnv;
    readonly fingerprint: string;
    readonly problems: readonly EnvironmentProblem[];
};

/**
 * Build-affecting variables that must not be injected by the caller: they would add untracked
 * include/module/workspace/compiler inputs. `BuildOptions.environment` is expected to be
 * sanitized; explicit unsafe values are rejected. Defaults from `process.env` are scrubbed.
 */
const INJECTION_VARIABLES = [
    'CPATH',
    'C_INCLUDE_PATH',
    'CPLUS_INCLUDE_PATH',
    'CFLAGS',
    'CPPFLAGS',
    'CXXFLAGS',
    'LDFLAGS',
    'LIBRARY_PATH',
    'COMPILER_PATH',
    'GCC_EXEC_PREFIX',
    'GOFLAGS',
    'GOENV',
    'GOWORK',
    'GOTOOLCHAIN',
    'GOPROXY',
    'GOSUMDB',
    'CGO_ENABLED',
    'GO111MODULE',
    'GOEXPERIMENT',
    'GOROOT',
    'GOPATH',
    'GOOS',
    'GOARCH',
    'GOAMD64',
    'GOARM64',
    'GOARM',
    'SDKROOT',
    'DEVELOPER_DIR',
    'LD_PRELOAD',
    'DYLD_INSERT_LIBRARIES',
    'DYLD_LIBRARY_PATH',
    'CL',
    '_CL_',
] as const;

/** Values that cannot inject untracked inputs because assembly enforces them anyway. */
const SAFE_INJECTION_VALUES: Readonly<Record<string, string>> = {
    GOENV: 'off',
    GOWORK: 'off',
    GOTOOLCHAIN: 'local',
    GOPROXY: 'off',
    GOSUMDB: 'off',
    CGO_ENABLED: '0',
    GO111MODULE: 'on',
};

const ENVIRONMENT_KEYS =
    /^(PATH|HOME|GO[A-Z0-9_]*|CGO[A-Z0-9_]*|CC$|CXX$|CFLAGS$|CPPFLAGS$|CXXFLAGS$|LDFLAGS$|LIBRARY_PATH$|COMPILER_PATH$|GCC_EXEC_PREFIX$|SDKROOT$|DEVELOPER_DIR$|MACOSX_DEPLOYMENT_TARGET$|IPHONEOS_DEPLOYMENT_TARGET$|TMPDIR$|TMP$|TEMP$|LANG$|LC_[A-Z]*$|SOURCE_DATE_EPOCH$|SystemRoot$|SYSTEMROOT$|WINDIR$|PATHEXT$|USERPROFILE$)/;

/**
 * Sanitize the environment and hash the build-affecting subset. When the caller explicitly
 * supplies an environment, unsafe injection variables are reported instead of silently used;
 * `process.env` defaults are silently scrubbed so ordinary developer shells still work.
 */
export function sanitizeEnvironment(
    profile: BoundaryProfile,
    supplied: NodeJS.ProcessEnv | undefined,
): SanitizedEnvironment {
    // Only this allowlist reaches foreign tools. Unknown shell/runtime variables cannot
    // secretly influence a build while remaining absent from its environment fingerprint.
    const env: NodeJS.ProcessEnv = Object.fromEntries(
        Object.entries(supplied ?? process.env).filter(
            ([key]) =>
                ENVIRONMENT_KEYS.test(key) ||
                INJECTION_VARIABLES.includes(key as (typeof INJECTION_VARIABLES)[number]),
        ),
    );
    const problems: EnvironmentProblem[] = [];
    if (supplied) {
        for (const name of INJECTION_VARIABLES) {
            const value = env[name];
            if (value === undefined || value.trim() === '') continue;
            if (SAFE_INJECTION_VALUES[name] === value.trim()) continue;
            problems.push({
                code: 'assembly/unsupported-build-environment',
                message: `Build environment variable ${name} is not supported; it would inject untracked build inputs`,
            });
        }
    }
    for (const name of INJECTION_VARIABLES) delete env[name];
    delete env.CPATH;
    delete env.C_INCLUDE_PATH;
    delete env.CPLUS_INCLUDE_PATH;
    if (profile === 'go-native') {
        env.GOWORK = 'off';
        env.GOTOOLCHAIN = 'local';
        env.GOPROXY = 'off';
        env.GOSUMDB = 'off';
        env.CGO_ENABLED = '0';
        env.GOFLAGS = '';
        env.GOENV = 'off';
        env.GO111MODULE = 'on';
    }
    const relevant = Object.fromEntries(
        Object.entries(env)
            .filter(([key, value]) => value !== undefined && ENVIRONMENT_KEYS.test(key))
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ) as Record<string, string>;
    return {
        env,
        fingerprint: fingerprintParts({ environment: relevant }),
        problems,
    };
}

export type ToolRunResult = {
    readonly status: number | null;
    readonly signal: NodeJS.Signals | null;
    readonly stdout: string;
    readonly stderr: string;
    readonly error?: Error;
};

/** Run one tool with an argument array and no shell. */
export function runTool(
    command: string,
    args: readonly string[],
    options: { readonly cwd?: string; readonly env: NodeJS.ProcessEnv; readonly timeout?: number },
): ToolRunResult {
    const result = spawnSync(command, [...args], {
        cwd: options.cwd,
        env: options.env,
        encoding: 'utf8',
        timeout: options.timeout ?? 120000,
        maxBuffer: 64 * 1024 * 1024,
        shell: false,
    });
    return {
        status: result.status,
        signal: result.signal,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        ...(result.error ? { error: result.error } : {}),
    };
}

export const describeToolFailure = (result: ToolRunResult): string =>
    result.error?.message ||
    result.stderr.trim() ||
    (result.signal ? `terminated by ${result.signal}` : `exit status ${String(result.status)}`);
