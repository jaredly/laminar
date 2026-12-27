// Target-neutral interface between boundary emission and a backend-owned target. A target
// claims the profiles it emits and returns that target's files and complete assembly recipe;
// `emitBoundary` owns the work and recipe fields shared by every profile.
import type { AssemblyAsset, BoundaryProfile, ValidatedBoundary } from './types.ts';
import type {
    AssemblyRecipe,
    EmitOptions,
    EmittedFile,
    GeneratedInputFingerprint,
    RecipeGeneratedInput,
} from './emit/types.ts';

/** The complete, ordered assembly recipe returned by a target. */
export type TargetRecipe = AssemblyRecipe;

/** Recipe fields every target shares; neutral emission computes them once. */
export type SharedRecipeFields = {
    readonly schemaVersion: 1;
    readonly profile: BoundaryProfile;
    readonly targetKey: string;
    readonly abiVersion: number;
    readonly generatorVersion: number;
    readonly abiFingerprint: string;
    readonly loweringFingerprint: string;
    readonly assets: readonly AssemblyAsset[];
    readonly additionalFingerprints: readonly GeneratedInputFingerprint[];
};

/** Inputs the neutral driver supplies to a target's `emit`. */
export type TargetEmitContext = {
    readonly options: EmitOptions;
    /** Shared recipe values the target places, in its own order, in the returned recipe. */
    readonly sharedRecipe: SharedRecipeFields;
    /** Serialized canonical `bindings.json` staged by every target. */
    readonly bindingsJson: string;
    /** Arena bound for the direct Wasm profiles; absent for every other profile. */
    readonly maxMemoryPages?: number;
    /** Generated schema artifact files staged before the target's files. */
    readonly prefixFiles: readonly EmittedFile[];
    /** Recipe `generated` inputs for `prefixFiles` followed by the target's own files. */
    readonly generatedInputs: (files: readonly EmittedFile[]) => readonly RecipeGeneratedInput[];
    /** The dependency-free host adapter interpreter, embedded in generated TS products. */
    readonly hostInterpreterSource: () => string;
};

export type TargetEmission = {
    readonly files: readonly EmittedFile[];
    /** The complete recipe, including the shared fields from `ctx.sharedRecipe`. */
    readonly recipe: TargetRecipe;
    /**
     * The boundary's ABI fingerprint with the layouts that emission published, where a host shares
     * the program's own values. The recipe has it too. Absent: the boundary's own.
     */
    readonly abiFingerprint?: string;
};

export interface BoundaryTarget {
    readonly profiles: readonly BoundaryProfile[];
    /** Source files and the target-specific part of the recipe for a validated boundary. */
    emit(boundary: ValidatedBoundary, ctx: TargetEmitContext): TargetEmission;
}

/** Profile-to-target lookup used by `emitBoundary`. */
export type BoundaryTargets = ReadonlyMap<BoundaryProfile, BoundaryTarget>;

/** Build a registry from targets, rejecting duplicate profile claims. */
export function createBoundaryTargets(targets: readonly BoundaryTarget[]): BoundaryTargets {
    const registry = new Map<BoundaryProfile, BoundaryTarget>();
    for (const target of targets) {
        for (const profile of target.profiles) {
            if (registry.has(profile))
                throw new Error(`Duplicate boundary target for profile ${profile}`);
            registry.set(profile, target);
        }
    }
    return registry;
}
