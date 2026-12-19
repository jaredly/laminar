// `emitBoundary`: inventory generated code and a declarative assembly recipe. This adapter
// supplies the host interpreter text from disk; browser callers use the boundary targets in
// `src/backends/*/boundary.ts` directly.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { textFile } from './files.ts';
import { cBoundaryTarget } from '@/src/backends/c/boundary.ts';
import { goBoundaryTarget } from '@/src/backends/go/boundary.ts';
import { stableHash } from '@/src/stable-hash.ts';
import { tsBoundaryTarget } from '@/src/backends/ts/boundary.ts';
import { canonicalCheckedProgram, canonicalJson } from '../fingerprint.ts';
import { compareCodePoints } from '../../core/text.ts';
import type { AssemblyAsset, ValidatedBoundary } from '../types.ts';
import { stageHostPath } from '../assemble/path.ts';
import { wasmBoundaryTarget } from '@/src/backends/wasm/boundary.ts';
import { createBoundaryTargets, type BoundaryTargets, type TargetEmitContext } from '../target.ts';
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

let cachedInterpreterSource: string | undefined;
/** The dependency-free host adapter interpreter, embedded verbatim in a generated product. */
const hostInterpreterSource = (): string =>
    (cachedInterpreterSource ??= readFileSync(
        fileURLToPath(new URL('../../browser-host-interpreter.ts', import.meta.url)),
        'utf8',
    ));

const generatedInputs = (files: readonly EmittedFile[]): RecipeGeneratedInput[] =>
    files
        .filter((file) => file.role !== 'recipe' && file.role !== 'asset')
        .map((file) => ({ path: file.path, role: file.role, sha256: file.sha256 }));

/** The default profile registry. For now it wraps the backend targets until phase 6. */
export const defaultBoundaryTargets: BoundaryTargets = createBoundaryTargets([
    cBoundaryTarget,
    goBoundaryTarget,
    wasmBoundaryTarget,
    tsBoundaryTarget,
]);

/** Emit the bindings, program source and assembly recipe for a validated boundary. */
export function emitBoundary(
    boundary: ValidatedBoundary,
    targets: BoundaryTargets,
    options: EmitOptions = {},
): EmittedBoundary {
    const section = boundary.assemblySection?.section;
    // Only the direct Wasm profile lowers with an arena bound; it changes the emitted module.
    const maxMemoryPages =
        section?.kind === 'wasm-direct-node' || section?.kind === 'wasm-direct-browser'
            ? section.maxMemoryPages
            : undefined;
    const loweringFingerprint = `sha256:${stableHash(
        canonicalJson({
            schemaVersion: 1,
            compiler: options.compilerFingerprint ?? 'laminar-boundary-compiler-v1',
            abiFingerprint: boundary.abiFingerprint,
            program: canonicalCheckedProgram(boundary.program),
            optimization: { optimize: options.optimization?.optimize !== false },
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
    const assets: readonly AssemblyAsset[] = section?.assets ?? boundary.assembly?.assets ?? [];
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
        hostInterpreterSource,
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
        abiFingerprint: boundary.abiFingerprint,
        loweringFingerprint,
        ownerId: boundary.ownerId ?? 'unknown',
        adapterId: boundary.adapterId ?? boundary.profile,
        exports: boundary.bindings.exports.map((entry) => entry.symbol).sort(compareCodePoints),
        files,
        inventory,
        recipe: emission.recipe,
    };
}
