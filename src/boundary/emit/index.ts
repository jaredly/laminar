// `emitBoundary`: pure generation of both synchronous native boundaries. It compiles the
// checked program, emits C or Go source and a declarative assembly recipe, and inventories the
// bytes. It never writes files, invokes a toolchain or reads a manifest; stage 3 does that.
import { stableHash } from '../../stable-hash.ts';
import { lowerC } from '../../backends/c/lower.ts';
import { printC } from '../../backends/c/syntax.ts';
import { lowerGo } from '../../backends/go/lower.ts';
import { printGo } from '../../backends/go/syntax.ts';
import type { ValidatedBoundary } from '../types.ts';
import { compileBoundary } from './plan.ts';
import { generateC } from './c.ts';
import { generateGo } from './go.ts';
import type {
    AssemblyRecipe,
    EmitOptions,
    EmittedBoundary,
    EmittedFile,
    EmittedFileInventoryEntry,
    EmittedFileRole,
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
    RecipeSourceRoot,
} from './types.ts';

const textFile = (path: string, role: EmittedFileRole, text: string): EmittedFile => {
    const bytes = new TextEncoder().encode(text);
    return { path, role, text, bytes, sha256: stableHash(text) };
};

const generatedInputs = (files: readonly EmittedFile[]): RecipeGeneratedInput[] =>
    files
        .filter((file) => file.role !== 'recipe' && file.role !== 'asset')
        .map((file) => ({ path: file.path, role: file.role, sha256: file.sha256 }));

/** Emit the bindings, program source and assembly recipe for a validated boundary. */
export function emitBoundary(
    boundary: ValidatedBoundary,
    options: EmitOptions = {},
): EmittedBoundary {
    const compiled = compileBoundary(boundary, options);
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

    const files: EmittedFile[] = [];
    let recipe: AssemblyRecipe;
    if (boundary.profile === 'c-native') {
        const unit = lowerC(compiled.concrete, { boundary: compiled.c });
        const generated = generateC(boundary, compiled.c);
        files.push(
            textFile('generated/bindings.h', 'binding', generated.header),
            textFile('generated/bindings_internal.h', 'binding', generated.internalHeader),
            textFile('generated/bindings.c', 'binding', generated.bindings),
            textFile('generated/program.c', 'source', printC(unit)),
            textFile('generated/bindings.json', 'binding', bindingsJson),
        );
        recipe = {
            schemaVersion: 1,
            kind: 'c-native',
            profile: 'c-native',
            targetKey: boundary.targetKey,
            abiVersion: boundary.abiVersion,
            generatorVersion: boundary.generatorVersion,
            abiFingerprint: boundary.abiFingerprint,
            output: 'executable',
            bindings: 'generated/bindings.json',
            sources: ['generated/program.c'],
            sourceRoots: ['generated'],
            includeRoots: ['generated'],
            assets: boundary.assembly?.assets ?? [],
            generated: generatedInputs(files),
            additionalFingerprints: options.additionalFingerprints ?? [],
        };
    } else {
        const goFile = lowerGo(compiled.concrete, { boundary: compiled.go });
        files.push(
            textFile('laminar_generated/bindings/bindings.go', 'binding', generateGo(compiled.go)),
            textFile('laminar_generated/bindings/program.go', 'source', printGo(goFile)),
            textFile('laminar_generated/bindings/bindings.json', 'binding', bindingsJson),
        );
        recipe = {
            schemaVersion: 1,
            kind: 'go-native',
            profile: 'go-native',
            targetKey: boundary.targetKey,
            abiVersion: boundary.abiVersion,
            generatorVersion: boundary.generatorVersion,
            abiFingerprint: boundary.abiFingerprint,
            output: 'executable',
            module: '.',
            bindings: 'laminar_generated/bindings/bindings.json',
            assets: boundary.assembly?.assets ?? [],
            generated: generatedInputs(files),
            additionalFingerprints: options.additionalFingerprints ?? [],
        };
    }

    files.push(textFile('build/recipe.json', 'recipe', JSON.stringify(recipe, null, 2) + '\n'));

    const inventory: EmittedFileInventoryEntry[] = files.map((file) => ({
        path: file.path,
        role: file.role,
        sha256: file.sha256,
        bytes: file.bytes.length,
    }));
    return {
        profile: boundary.profile,
        targetKey: boundary.targetKey,
        abiVersion: boundary.abiVersion,
        generatorVersion: boundary.generatorVersion,
        abiFingerprint: boundary.abiFingerprint,
        files,
        inventory,
        recipe,
    };
}
