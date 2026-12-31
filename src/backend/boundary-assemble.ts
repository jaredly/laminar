// Backend-neutral assembly driver contract and shared helpers
// (docs/done/boundary-assembly-drivers.md). A driver describes one profile family's staging,
// tool invocation, build flags, output recording and toolchain identity; the neutral assembler
// (`src/boundary/assemble/`) enforces path safety, collisions, inventory verification, caching
// and publishing. This module imports no `src/backends/`, `concrete-ir`, `optimized-ir` or
// `specialize` module.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TargetConfig } from '@/src/backend/target.ts';
import type { BoundaryDiagnostic, BoundaryProfile } from '@/src/boundary/types.ts';
import type { EmittedBoundary } from '@/src/boundary/emit/types.ts';
import type {
    ArtifactAndroidPackage,
    ArtifactFileRole,
    ArtifactKind,
} from '@/src/boundary/assemble/artifact.ts';
import type { AssemblyRecipe } from '@/src/boundary/emit/types.ts';
import type { InputMaterializer, InputProblem } from '@/src/boundary/assemble/inputs.ts';
import {
    describeToolFailure,
    type ResolvedToolchain,
    type ToolchainResolver,
} from '@/src/boundary/assemble/toolchain.ts';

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
    /** Command that prepares missing dependencies for this application, for diagnostics. */
    readonly prepareCommand?: string;
};

export type AssemblyDiagnosticCategory = 'validation' | 'input' | 'tool' | 'publish';

export type AssemblyDiagnostic = BoundaryDiagnostic & {
    readonly category: AssemblyDiagnosticCategory;
    /** Failed staging directory retained for inspection, when one was created. */
    readonly stagingPath?: string;
};

/** A staged artifact file before it is written to the staging directory. */
export type StagedEntry = {
    /** Assembly-root-relative input path; empty for generated content. */
    readonly inputPath: string;
    readonly stagedPath: string;
    readonly role: ArtifactFileRole;
    readonly bytes: Uint8Array;
    readonly sha256: string;
};

export const diag = (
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

export function invocationDiagnostic(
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

export const digestBytes = (bytes: Uint8Array): string =>
    createHash('sha256').update(bytes).digest('hex');

/** Write one staged entry below `root`, creating parent directories. */
export const write = (root: string, path: string, bytes: Uint8Array): void => {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
};

export const staged = (
    inputPath: string,
    stagedPath: string,
    role: ArtifactFileRole,
    bytes: Uint8Array,
): StagedEntry => ({ inputPath, stagedPath, role, bytes, sha256: digestBytes(bytes) });

/** Input-relative path inside a declared module root. */
export const moduleRelative = (inputPath: string, moduleRoot: string): string =>
    moduleRoot === '.' ? inputPath : inputPath.slice(moduleRoot.length + 1);

/** Record every file under `root`, assigning each file a role. */
export function recordTree(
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
export function recordCompiledTree(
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

export type ToolchainIdentity = {
    readonly id: string;
    readonly fingerprint: string | null;
};

/**
 * Stage state a driver may derive while staging declared host inputs and reuse while building.
 * `vendored` records that a declared Go module carries a `vendor/` tree whose contents the build
 * selects (`-mod=vendor`) and verifies before compiling.
 */
export type AssemblyStageState = {
    readonly vendored?: boolean;
};

export type AssemblyStageContribution = {
    /** Host input entries the driver staged; the assembler stages generated files and assets. */
    readonly entries: readonly StagedEntry[];
    readonly problems: readonly InputProblem[];
    readonly state?: AssemblyStageState;
};

export type AssemblyDriverContext = {
    readonly materializer: InputMaterializer;
    readonly options?: BuildOptions;
};

export type AssemblyBuildContext = {
    readonly stage: string;
    readonly options: BuildOptions;
    /** Sanitized build environment. */
    readonly environment: NodeJS.ProcessEnv;
    /** Absent for `toolFree` drivers; defined for every probed build. */
    readonly toolchain?: ResolvedToolchain;
    readonly state: AssemblyStageState;
};

export type AssemblyOutputContext = {
    readonly stage: string;
    /** Mutable expected inventory the driver adds build-produced files to. */
    readonly expected: Map<string, ArtifactFileRole>;
};

export type AssemblyKindContext = {
    /** True when the recipe's product is a module imported by a host, not a runnable executable. */
    readonly browserProduct: boolean;
    /** Resolved toolchain for built artifacts; absent during pure emission. */
    readonly toolchain?: ResolvedToolchain;
};

export type ToolchainDriverContext = {
    readonly profile: BoundaryProfile;
    readonly target: TargetConfig;
    readonly environment: NodeJS.ProcessEnv;
    /** pkg-config modules declared by the recipe, when the profile uses them. */
    readonly pkgConfig?: readonly string[];
    /** The emitted recipe, when a driver resolves profile-specific toolchain details from it. */
    readonly recipe?: AssemblyRecipe;
};

export type ToolchainContribution = {
    /** Environment defaults this target's tools need, applied before fingerprinting. */
    readonly environmentDefaults?: Readonly<Record<string, string>>;
    /** Special probing/resolution for this target's tools. */
    readonly resolve?: (ctx: ToolchainDriverContext) => ResolvedToolchain;
};

export interface AssemblyDriver {
    readonly profiles: readonly BoundaryProfile[];
    /** True when the profile compiles nothing and builds without probing an external tool. */
    readonly toolFree?: boolean;
    /** Toolchain identity recorded when no real probe runs (emission mode). */
    toolName(emitted: EmittedBoundary): string;
    /**
     * Deterministic toolchain identity for a `toolFree` build, derived from the emission instead
     * of probing an external tool. Required when `toolFree` is true.
     */
    toolchainIdentity?(emitted: EmittedBoundary): ToolchainIdentity;
    /** Stage declared host inputs and validate their profile-specific rules. */
    stage(emitted: EmittedBoundary, ctx: AssemblyDriverContext): AssemblyStageContribution;
    /** Invoke the selected toolchain, or record why no tool runs. */
    build?(emitted: EmittedBoundary, ctx: AssemblyBuildContext): AssemblyDiagnostic | undefined;
    /** Add files the build produced but the recipe could not enumerate ahead of time. */
    recordOutputs?(emitted: EmittedBoundary, ctx: AssemblyOutputContext): void;
    /** Artifact kind recorded in the description for a staged artifact. */
    artifactKind(emitted: EmittedBoundary, ctx: AssemblyKindContext): ArtifactKind;
    /** Optional package metadata recorded in an Android artifact description. */
    artifactAndroid?(
        emitted: EmittedBoundary,
        ctx: AssemblyKindContext,
    ): ArtifactAndroidPackage | undefined;
    /** Fingerprint-visible flags; `state` carries staging facts such as Go vendoring. */
    buildFlags(
        emitted: EmittedBoundary,
        options: BuildOptions,
        state: AssemblyStageState,
    ): readonly string[];
    /** Profile-specific fingerprint field, e.g. the direct Wasm private bridge version. */
    bridgeVersion?(emitted: EmittedBoundary): number | undefined;
    /**
     * True when `entry` carries an untracked foreign-tool input. The assembler skips assets,
     * recipe and binding entries before asking.
     */
    untrackedInput?(emitted: EmittedBoundary, entry: StagedEntry): boolean;
    /** Environment defaults or special probing for this target's tools. */
    toolchain?(ctx: ToolchainDriverContext): ToolchainContribution;
}

/** Profile-to-driver lookup passed explicitly through assembly. */
export type AssemblyDrivers = ReadonlyMap<BoundaryProfile, AssemblyDriver>;

/** Build a registry from drivers, rejecting duplicate profile claims. */
export function createAssemblyDrivers(drivers: readonly AssemblyDriver[]): AssemblyDrivers {
    const registry = new Map<BoundaryProfile, AssemblyDriver>();
    for (const driver of drivers) {
        for (const profile of driver.profiles) {
            if (registry.has(profile))
                throw new Error(`Duplicate boundary assembly driver for profile ${profile}`);
            registry.set(profile, driver);
        }
    }
    return registry;
}
