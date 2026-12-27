// The target-neutral `emitBoundary` driver: it computes the fingerprints, `bindings.json`, the
// inventory and `build/recipe.json` shared by every profile, and delegates the target's source
// files and recipe to the registered `BoundaryTarget`. It imports nothing from a backend; the
// default registry lives in the composition root `src/boundary-targets.ts`, and browser callers
// pass the targets they need from `src/backends/*/boundary.ts` directly.
import { textFile } from './files.ts';
import { stableHash } from '@/src/stable-hash.ts';
import { canonicalCheckedProgram, canonicalJson } from '../fingerprint.ts';
import { compareCodePoints } from '../../core/text.ts';
import type { AssemblyAsset, ValidatedBoundary } from '../types.ts';
import { type BoundaryTargets, type TargetEmitContext } from '../target.ts';
import type {
    EmitOptions,
    EmittedBoundary,
    EmittedFile,
    EmittedFileInventoryEntry,
    RecipeGeneratedInput,
} from './types.ts';

export type {
    AssemblyRecipe,
    EmitOptions,
    EmittedBoundary,
    EmittedFile,
    EmittedFileInventoryEntry,
    EmittedFileRole,
    GeneratedInputFingerprint,
    RecipeGeneratedInput,
    RecipeInputs,
    RecipeSourceRoot,
    SchemaArtifactFile,
} from './types.ts';

const missingHostInterpreterSource = (): string => {
    throw new Error(
        'Boundary emission needs the host interpreter source; pass hostInterpreterSource in EmitOptions',
    );
};

const generatedInputs = (files: readonly EmittedFile[]): RecipeGeneratedInput[] =>
    files
        .filter((file) => file.role !== 'recipe' && file.role !== 'asset')
        .map((file) => ({ path: file.path, role: file.role, sha256: file.sha256 }));

/** Emit the bindings, program source and assembly recipe for a validated boundary. */
export function emitBoundary(
    boundary: ValidatedBoundary,
    targets: BoundaryTargets,
    options: EmitOptions = {},
): EmittedBoundary {
    const assembly = boundary.assemblySection;
    // Only the direct Wasm profile lowers with an arena bound; it changes the emitted module.
    const maxMemoryPages =
        assembly?.profile === 'wasm-direct-node' || assembly?.profile === 'wasm-direct-browser'
            ? assembly.section.maxMemoryPages
            : undefined;
    // Only a checked program reaches a boundary, so its phase tells no two of them apart.
    const { phase: _phase, ...program } = boundary.program;
    const loweringFingerprint = `sha256:${stableHash(
        canonicalJson({
            schemaVersion: 1,
            compiler: options.compilerFingerprint ?? 'laminar-boundary-compiler-v1',
            abiFingerprint: boundary.abiFingerprint,
            program: canonicalCheckedProgram(program),
            optimization: { optimize: options.optimization?.optimize !== false },
            ...(options.debug ? { debug: true } : {}),
            ...(maxMemoryPages !== undefined ? { maxMemoryPages } : {}),
            languagePolicy: boundary.languagePolicy,
            additionalFingerprints: options.additionalFingerprints ?? [],
        }),
    )}`;
    const bindingsJson = JSON.stringify(
        {
            schemaVersion: boundary.bindings.schemaVersion,
            abiVersion: boundary.bindings.abiVersion,
            hosted: boundary.bindings.hosted.map((entry) => ({
                operation: entry.identity,
                symbol: entry.symbol,
            })),
            exports: boundary.bindings.exports.map((entry) => ({
                definition: entry.identity,
                symbol: entry.symbol,
            })),
        },
        null,
        2,
    );
    const assets: readonly AssemblyAsset[] =
        assembly?.section.assets ?? boundary.assembly?.assets ?? [];
    // Generated schema modules are staged for the profiles that consume them. They join the
    // recipe's generated inputs, so a schema change invalidates the build even when the Laminar
    // program is unchanged; native profiles stage none and are keyed by the fingerprint only.
    const prefixFiles: EmittedFile[] = [];
    for (const artifact of options.schemaArtifacts ?? [])
        prefixFiles.push(textFile(artifact.path, 'source', artifact.text));
    const target = targets.get(boundary.profile);
    if (!target) throw new Error(`No boundary target registered for profile ${boundary.profile}`);
    const ctx: TargetEmitContext = {
        options,
        sharedRecipe: {
            schemaVersion: 1,
            profile: boundary.profile,
            targetKey: boundary.targetKey,
            abiVersion: boundary.abiVersion,
            generatorVersion: boundary.generatorVersion,
            abiFingerprint: boundary.abiFingerprint,
            loweringFingerprint,
            assets,
            additionalFingerprints: options.additionalFingerprints ?? [],
        },
        bindingsJson,
        maxMemoryPages,
        prefixFiles,
        generatedInputs: (files) => generatedInputs([...prefixFiles, ...files]),
        hostInterpreterSource: options.hostInterpreterSource ?? missingHostInterpreterSource,
    };
    const emission = target.emit(boundary, ctx);
    const files: EmittedFile[] = [
        ...prefixFiles,
        ...emission.files,
        textFile('build/recipe.json', 'recipe', JSON.stringify(emission.recipe, null, 2) + '\n'),
    ];

    const inventory: EmittedFileInventoryEntry[] = files.map((file) => ({
        path: file.path,
        role: file.role,
        sha256: file.sha256,
        bytes: file.bytes.length,
    }));
    return {
        profile: boundary.profile,
        target: boundary.target,
        targetKey: boundary.targetKey,
        abiVersion: boundary.abiVersion,
        generatorVersion: boundary.generatorVersion,
        abiFingerprint: emission.abiFingerprint ?? boundary.abiFingerprint,
        loweringFingerprint,
        ownerId: boundary.ownerId ?? 'unknown',
        adapterId: boundary.adapterId ?? boundary.profile,
        exports: boundary.bindings.exports.map((entry) => entry.symbol).sort(compareCodePoints),
        files,
        inventory,
        recipe: emission.recipe,
    };
}
