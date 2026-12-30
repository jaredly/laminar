// Toolchain resolution, environment sanitization and subprocess execution for stage 3.
//
// Foreign tools are always invoked with argument arrays (never a shell). Builds run with an
// environment that cannot inject extra include roots, module flags or compiler flags; the
// fingerprint records a hash of the effective build environment without storing raw values.
import { spawnSync } from 'node:child_process';
import type { TargetConfig } from '@/src/backend/target.ts';
import { targetKey } from '@/src/backend/target.ts';
import type { AssemblyDriver, ToolchainDriverContext } from '@/src/backend/boundary-assemble.ts';
import { stableHash } from '@/src/stable-hash.ts';
import { canonicalJson } from '../fingerprint.ts';
import type { BoundaryProfile } from '../types.ts';

export type ResolvedLibrary = {
    /** pkg-config module name as declared in the assembly manifest. */
    readonly module: string;
    /** Version reported by `pkg-config --modversion`. */
    readonly version: string;
};

/** Resolved pkg-config flags and versions, probed once when the toolchain is resolved. */
export type ResolvedPkgConfig = {
    readonly libraries: readonly ResolvedLibrary[];
    /** Compiler flags, with `-I` include directories converted to `-isystem` pairs. */
    readonly cflags: readonly string[];
    /** Linker flags in declared module order. */
    readonly libs: readonly string[];
};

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
    /** pkg-config modules resolved for this build; absent when none were declared. */
    readonly pkgConfig?: ResolvedPkgConfig;
};

export type ToolchainRequest = {
    readonly profile: BoundaryProfile;
    readonly target: TargetConfig;
    readonly environment: NodeJS.ProcessEnv;
    /** Driver whose `toolchain` hook supplies the local probe. */
    readonly driver: AssemblyDriver;
    /** pkg-config modules declared by the recipe, when the profile uses them. */
    readonly pkgConfig?: readonly string[];
};

export type ToolchainResolver = (request: ToolchainRequest) => ResolvedToolchain;

export class ToolchainError extends Error {
    /** Diagnostic code reported by assembly for this failure. */
    readonly code?: string;

    constructor(message: string, code?: string) {
        super(message);
        this.name = 'ToolchainError';
        this.code = code;
    }
}

/** Stable fingerprint of arbitrary toolchain metadata. */
export const fingerprintParts = (parts: unknown): string =>
    `sha256:${stableHash(canonicalJson(parts))}`;

/** Run a short toolchain probe and capture its trimmed combined output. */
export const probe = (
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
 * Probe a tool's version and build a resolved toolchain with the standard fingerprint shape.
 * Neutral: drivers decide the command, version arguments and optional SDK probe.
 */
export function probeToolchain(options: {
    readonly id: string;
    readonly command: string;
    readonly versionArgs: readonly string[];
    readonly target: TargetConfig;
    readonly environment: NodeJS.ProcessEnv;
    readonly probeSdk?: () => ResolvedToolchain['sdk'];
    /** Additional fingerprint-visible facts, e.g. resolved pkg-config libraries. */
    readonly fingerprintFields?: Readonly<Record<string, unknown>>;
}): ResolvedToolchain {
    const version = probe(options.command, options.versionArgs, options.environment);
    if (version.status !== 0)
        throw new ToolchainError(
            `${options.id} is unavailable or failed to report its version: ${version.text || 'no output'}`,
        );
    const sdk = options.probeSdk?.() ?? null;
    const fingerprint = fingerprintParts({
        schemaVersion: 1,
        id: options.id,
        version: version.text,
        targetKey: targetKey(options.target),
        sdk,
        ...(options.fingerprintFields ?? {}),
    });
    return {
        id: options.id,
        compiler: options.command,
        version: version.text,
        fingerprint,
        runtime: [options.target.runtime],
        sdk,
    };
}

/**
 * Resolve the local toolchain selected by the profile/target. This is the default resolver; the
 * caller may supply another through `BuildOptions`. Emission never calls a resolver. The probe
 * itself lives in the selected driver's `toolchain` hook.
 */
export const localToolchainResolver: ToolchainResolver = (request) => {
    const ctx: ToolchainDriverContext = {
        profile: request.profile,
        target: request.target,
        environment: request.environment,
        ...(request.pkgConfig !== undefined ? { pkgConfig: request.pkgConfig } : {}),
    };
    const resolve = request.driver.toolchain?.(ctx).resolve;
    if (!resolve)
        throw new ToolchainError(`No local toolchain resolver for profile ${request.profile}`);
    return resolve(ctx);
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
    /^(PATH|HOME|GO[A-Z0-9_]*|CGO[A-Z0-9_]*|CC$|CXX$|CFLAGS$|CPPFLAGS$|CXXFLAGS$|LDFLAGS$|LIBRARY_PATH$|COMPILER_PATH$|GCC_EXEC_PREFIX$|PKG_CONFIG_PATH$|SDKROOT$|DEVELOPER_DIR$|MACOSX_DEPLOYMENT_TARGET$|IPHONEOS_DEPLOYMENT_TARGET$|TMPDIR$|TMP$|TEMP$|LANG$|LC_[A-Z]*$|SOURCE_DATE_EPOCH$|SystemRoot$|SYSTEMROOT$|WINDIR$|PATHEXT$|USERPROFILE$)/;

// Windows environment names are case-insensitive and commonly arrive as `Path`, `windir`, etc.
// Normalize them to upper case so the allowlist, injection checks and fingerprint are stable.
const normalizeEnvironmentKey = (key: string): string =>
    process.platform === 'win32' ? key.toUpperCase() : key;

/**
 * Sanitize the environment and hash the build-affecting subset. When the caller explicitly
 * supplies an environment, unsafe injection variables are reported instead of silently used;
 * `process.env` defaults are silently scrubbed so ordinary developer shells still work.
 * Target-specific defaults come from the selected driver's `toolchain` hook and are applied
 * after scrubbing, before fingerprinting.
 */
export function sanitizeEnvironment(
    supplied: NodeJS.ProcessEnv | undefined,
    defaults: Readonly<Record<string, string>> = {},
): SanitizedEnvironment {
    // Only this allowlist reaches foreign tools. Unknown shell/runtime variables cannot
    // secretly influence a build while remaining absent from its environment fingerprint.
    const env: NodeJS.ProcessEnv = {};
    for (const [rawKey, value] of Object.entries(supplied ?? process.env)) {
        if (value === undefined) continue;
        const key = normalizeEnvironmentKey(rawKey);
        if (
            ENVIRONMENT_KEYS.test(key) ||
            INJECTION_VARIABLES.includes(key as (typeof INJECTION_VARIABLES)[number])
        )
            env[key] = value;
    }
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
    for (const [name, value] of Object.entries(defaults))
        env[normalizeEnvironmentKey(name)] = value;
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
