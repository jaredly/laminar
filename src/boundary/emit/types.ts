// Stage 2 types: the pure, deterministic result of `emitBoundary`. Nothing here performs I/O;
// stage 3 consumes the files and the declarative recipe and does the assembling.
import type { TargetConfig } from '@/src/backend/target.ts';
import type { OptimizationMemo } from '@/src/cache-types.ts';
import type { AssemblyAsset, BoundaryProfile } from '../types.ts';

/** The optimization switch shared by every backend; structurally the IR's `OptimizationOptions`. */
export type BoundaryOptimizationOptions = {
    readonly optimize?: boolean;
};

/** An explicit additional generated-input fingerprint supplied by the caller. */
export type GeneratedInputFingerprint = {
    readonly id: string;
    readonly fingerprint: string;
};

/** A generated schema module staged alongside the emitted program. */
export type SchemaArtifactFile = {
    readonly path: string;
    readonly text: string;
};

/** Emission options: optimization plus caller-known extra generated inputs. */
export type EmitOptions = {
    /** Stable compiler build identity supplied by production integration. */
    readonly compilerFingerprint?: string;
    readonly optimization?: BoundaryOptimizationOptions;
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
    /**
     * `embedded`: the adapter's product is a library an external host imports, so a Node direct
     * Wasm recipe has no launcher (`output: 'module'`). Browser profiles are always modules.
     */
    readonly product?: 'executable' | 'embedded';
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
    /** The Go module root containing `go.mod`. */
    readonly module?: string;
};

/**
 * The declarative assembly recipe. Stage 2 keeps it as a typed object; stage 3 serializes it as
 * JSON at `build/recipe.json`, stages the declared host inputs and invokes tools. `sources` and
 * `sourceRoots` include the generated program source, so the recipe is useful even before the
 * caller supplies host sources.
 */
export type AssemblyRecipe = {
    readonly schemaVersion: 1;
    readonly profile: BoundaryProfile;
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
    readonly assets: readonly AssemblyAsset[];
    /** Declared host inputs; absent when no assembly declaration was supplied. */
    readonly inputs?: RecipeInputs;
    /**
     * The linear-memory stack an Emscripten build needs (`-sSTACK_SIZE`), present only when the
     * boundary has recursive types: the converters recurse to `LM_WIRE_MAX_DEPTH` levels, more
     * than Emscripten's 64 KiB default stack holds (an overflow is silent memory corruption).
     */
    readonly stackBytes?: number;
    readonly generated: readonly RecipeGeneratedInput[];
    readonly additionalFingerprints: readonly GeneratedInputFingerprint[];
} & (
    | {
          readonly kind: 'c-native';
          readonly sources: readonly string[];
          readonly sourceRoots: readonly RecipeSourceRoot[];
          readonly includeRoots: readonly string[];
      }
    | {
          readonly kind: 'go-native';
          readonly module: string;
      }
    | {
          readonly kind: 'wasm-browser';
          readonly sources: readonly string[];
          readonly sourceRoots: readonly RecipeSourceRoot[];
          readonly includeRoots: readonly string[];
          /** Staged host JavaScript directory copied beside the Wasm module. */
          readonly module: string;
          /** Staged host JavaScript entry. */
          readonly entry: string;
      }
    | {
          readonly kind: 'ts-browser';
          readonly module: string;
          readonly entry: string;
          readonly operations?: string;
      }
    | {
          readonly kind: 'ts-node';
          /** Staged host module directory, e.g. `host/ts`. */
          readonly module: string;
          /** Staged host driver file, relative to the artifact root. */
          readonly entry: string;
          /** Staged module exporting foreign hosted-operation implementations. */
          readonly operations?: string;
      }
    | {
          /**
           * Authored Node ESM host staged beside the generated direct Wasm module. No toolchain is
           * resolved or invoked: `entry` is relative to `module`, and `executable` is
           * `joinRelative(module, entry)`.
           */
          readonly kind: 'wasm-direct-node' | 'wasm-direct-browser';
          /** Staged host module directory, e.g. `host/wasm`. */
          readonly module: string;
          /** Authored host driver inside `module`. */
          readonly entry: string;
          /** Authored module exporting foreign hosted-operation implementations, inside `module`. */
          readonly operations?: string;
          /** The private loader/guest bridge version, independent of the public boundary ABI. */
          readonly bridgeVersion: 3;
      }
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
