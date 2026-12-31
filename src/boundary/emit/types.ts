// Stage 2 types: the pure, deterministic result of `emitBoundary`. Nothing here performs I/O;
// stage 3 consumes the files and the declarative recipe and does the assembling.
import type { HotVersion } from '@/src/backend/hot.ts';
import type { TargetConfig } from '@/src/backend/target.ts';
import type { OptimizationMemo } from '@/src/cache-types.ts';
import type { AndroidLibrary, AssemblyAsset, BoundaryProfile } from '../types.ts';

/** The optimization switch shared by every backend; structurally the IR's `OptimizationOptions`. */
export type BoundaryOptimizationOptions = {
    readonly optimize?: boolean;
};

/** An explicit additional generated-input fingerprint supplied by the caller. */
export type GeneratedInputFingerprint = {
    readonly id: string;
    readonly fingerprint: string;
};

/** A generated schema module with a path relative to the selected host module. */
export type SchemaArtifactFile = {
    readonly path: string;
    readonly text: string;
};

/** Authored TypeScript sources from a reused platform adapter, captured by the project loader. */
export type ReusedTsOperations = {
    readonly alias: string;
    readonly ownerId: string;
    readonly module: string;
    readonly operationsModule: string;
    readonly operations: readonly { readonly symbol: string; readonly providerSymbol: string }[];
    readonly files: readonly { readonly path: string; readonly bytes: Uint8Array }[];
};

/** Emission options: optimization plus caller-known extra generated inputs. */
export type EmitOptions = {
    /** Stable compiler build identity supplied by production integration. */
    readonly compilerFingerprint?: string;
    readonly optimization?: BoundaryOptimizationOptions;
    /** Emit the TypeScript backend's debug checks (affine closures, restoration, fullness). */
    readonly debug?: boolean;
    /** The host's optimizer memo; absent when the program is not lowered against a cache. */
    readonly optimizationMemo?: OptimizationMemo;
    readonly additionalFingerprints?: readonly GeneratedInputFingerprint[];
    /**
     * The dependency-free host adapter interpreter, read by the composition root. Required only
     * when a target embeds it (the ABI 3 TypeScript host adapter).
     */
    readonly hostInterpreterSource?: () => string;
    /**
     * Generated configuration modules the selected profile consumes. Native profiles stage
     * none, but still key their build by the schema fingerprint.
     */
    readonly schemaArtifacts?: readonly SchemaArtifactFile[];
    readonly reusedTsOperations?: readonly ReusedTsOperations[];
    /**
     * `embedded`: the adapter's product is a library an external host imports, so a Node direct
     * Wasm recipe has no launcher (`output: 'module'`). Browser profiles are always modules.
     */
    readonly product?: 'executable' | 'embedded';
    /**
     * Emits one version of a program that can be replaced while it runs, for the targets that
     * can do so. The emitter records in it which functions this version has.
     */
    readonly hot?: HotVersion;
    /** Application filename stem for `c-android` development defaults (project/APK name). */
    readonly androidAppName?: string;
    /** Resolved `android.json` packaging metadata for `c-android` (canonical, defaults applied). */
    readonly androidApp?: AndroidAppMetadata;
    /**
     * Per-ABI generated directory below `laminar_generated/` for multi-ABI c-android emission.
     * Absent for single-ABI builds, preserving the original `laminar_generated/` layout.
     */
    readonly androidGeneratedSubdirectory?: string;
};

/** Every emitted regular file carries one of the plan's inventory roles. */
export type EmittedFileRole = 'source' | 'binding' | 'recipe' | 'asset';

export type EmittedFile = {
    /** Normalized path relative to the artifact root, using `/` separators. */
    readonly path: string;
    readonly role: EmittedFileRole;
    /** Exact file bytes; `text` is the UTF-8 decoding used for generated text files. */
    readonly bytes: Uint8Array;
    readonly text: string;
    /** Lowercase hex SHA-256 of `bytes`. */
    readonly sha256: string;
};

export type EmittedFileInventoryEntry = {
    readonly path: string;
    readonly role: EmittedFileRole;
    readonly sha256: string;
    readonly bytes: number;
};

export type RecipeGeneratedInput = {
    readonly path: string;
    readonly role: EmittedFileRole;
    readonly sha256: string;
};

/** One declared host input source root. Stage 3 materializes and fingerprints it. */
export type RecipeSourceRoot = string;

/**
 * Declarative host-input declarations copied from the validated assembly declaration. Paths are
 * relative to the caller's assembly root; the assembly API (stage 3) is the only component that
 * reads them. Recipe `sources`/`sourceRoots`/`includeRoots` instead name the staged artifact paths.
 */
export type RecipeInputs = {
    /** The coordinator-assigned generated binding file. */
    readonly bindings?: string;
    readonly sources?: readonly string[];
    readonly sourceRoots?: readonly string[];
    readonly includeRoots?: readonly string[];
    /** Authored host module directory, relative to the caller's assembly root. */
    readonly module?: string;
};

/**
 * The declarative assembly recipe. Stage 2 keeps it as a typed object; stage 3 serializes it as
 * JSON at `build/recipe.json`, stages the declared host inputs and invokes tools. `sources` and
 * `sourceRoots` include the generated program source, so the recipe is useful even before the
 * caller supplies host sources. `profile` is the discriminant; there is no duplicate kind.
 */
type SharedAssemblyRecipe = {
    readonly schemaVersion: 1;
    readonly targetKey: string;
    readonly abiVersion: number;
    readonly generatorVersion: number;
    readonly abiFingerprint: string;
    readonly loweringFingerprint: string;
    /** `module`: an embedded or browser product imported by a host rather than a runnable executable. */
    readonly output: 'executable' | 'module';
    /** Artifact-relative path of the generated canonical binding map. */
    readonly bindings: string;
    /** Artifact-relative path of the built native executable (`.exe` for Windows targets). */
    readonly executable: string;
    /** Staged host module directory, relative to the artifact root. */
    readonly module: string;
    readonly assets: readonly AssemblyAsset[];
    /** Declared host inputs; absent when no assembly declaration was supplied. */
    readonly inputs?: RecipeInputs;
    readonly generated: readonly RecipeGeneratedInput[];
    readonly additionalFingerprints: readonly GeneratedInputFingerprint[];
};

type CNativeRecipeFields = {
    readonly sources: readonly string[];
    readonly sourceRoots: readonly RecipeSourceRoot[];
    readonly includeRoots: readonly string[];
    /** pkg-config modules resolved at build; absent when none are declared. */
    readonly pkgConfig?: readonly string[];
};

/** Optional `android.json` packaging metadata; the Android build driver applies defaults. */
export type AndroidAppMetadata = {
    readonly applicationId?: string;
    readonly label?: string;
    readonly versionName?: string;
    readonly versionCode?: number;
    readonly minSdk?: number;
    readonly compileSdk?: number;
    readonly targetSdk?: number;
    readonly abis?: readonly string[];
    readonly orientation?: string;
    readonly icon?: string;
    readonly artifact?: 'apk' | 'aab';
};

/**
 * One emitted native ABI target of a c-android package. Each ABI carries its own generated C
 * inventory (with its own `LM_ABI_FINGERPRINT`), target key and ABI fingerprint so no library
 * claims another ABI's target identity.
 */
export type AndroidAbiTarget = {
    readonly abi: string;
    readonly triple: string;
    readonly targetKey: string;
    readonly abiFingerprint: string;
    readonly loweringFingerprint: string;
    readonly bindings: string;
    readonly generatedDirectory: string;
    readonly sources: readonly string[];
    readonly sourceRoots: readonly RecipeSourceRoot[];
    readonly includeRoots: readonly string[];
};

type CAndroidRecipeFields = {
    readonly sources: readonly string[];
    readonly sourceRoots: readonly RecipeSourceRoot[];
    readonly includeRoots: readonly string[];
    /** Prepared Android libraries resolved at build; absent when none are declared. */
    readonly androidLibraries?: readonly AndroidLibrary[];
    /** The primary Android ABI triple this emission's check target describes. */
    readonly abiTarget: string;
    /** Every ABI target in package order; the primary target is the first entry. */
    readonly abiTargets?: readonly AndroidAbiTarget[];
    /** Pinned Android packaging template version. */
    readonly templateVersion: number;
    /** Application filename stem; the project name and stable package filename stem. */
    readonly appName: string;
    /** Canonical app identity from `android.json` with development defaults applied. */
    readonly app?: AndroidAppMetadata;
};

type TsRecipeFields = {
    /** Staged host driver file, relative to the artifact root. */
    readonly entry: string;
    /** Staged module exporting foreign hosted-operation implementations. */
    readonly operations?: string;
    /** Staged module routing hosted operations of a composite to their implementations. */
    readonly operationsRouter?: string;
};

type TsBrowserRecipeFields = {
    /** Staged HTML page inside `module`; the build copies it to `dist/` beside the compiled entry. */
    readonly page?: string;
};

type WasmDirectRecipeFields = {
    /** Authored host driver inside `module`. */
    readonly entry: string;
    /** Authored module exporting foreign hosted-operation implementations, inside `module`. */
    readonly operations?: string;
    /** The private loader/guest bridge version, independent of the public boundary ABI. */
    readonly bridgeVersion: 3;
};

export type AssemblyRecipe = SharedAssemblyRecipe &
    (
        | ({ readonly profile: 'c-native' } & CNativeRecipeFields)
        | ({ readonly profile: 'c-android' } & CAndroidRecipeFields)
        | { readonly profile: 'go-native' }
        | ({ readonly profile: 'ts-node' } & TsRecipeFields)
        | ({ readonly profile: 'ts-browser' } & TsRecipeFields & TsBrowserRecipeFields)
        | ({ readonly profile: 'wasm-direct-node' } & WasmDirectRecipeFields)
        | ({ readonly profile: 'wasm-direct-browser' } & WasmDirectRecipeFields)
    );

/**
 * The complete emission product. It has no output directory, process handle or absolute path:
 * assembly (stage 3) is the only component allowed to touch the filesystem.
 */
export type EmittedBoundary = {
    readonly profile: BoundaryProfile;
    /** The resolved target. Pure data; contains no output directory or process handle. */
    readonly target: TargetConfig;
    readonly targetKey: string;
    readonly abiVersion: number;
    readonly generatorVersion: number;
    readonly abiFingerprint: string;
    readonly loweringFingerprint: string;
    /** Caller-owned identities carried into `artifact.json`. */
    readonly ownerId: string;
    readonly adapterId: string;
    /** Foreign symbols of the exported wrappers, sorted for deterministic inventories. */
    readonly exports: readonly string[];
    readonly files: readonly EmittedFile[];
    readonly inventory: readonly EmittedFileInventoryEntry[];
    readonly recipe: AssemblyRecipe;
};
