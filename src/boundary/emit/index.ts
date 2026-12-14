// `emitBoundary`: pure generation of both synchronous native boundaries. It compiles the
// checked program, emits C or Go source and a declarative assembly recipe, and inventories the
// bytes. It never writes files, invokes a toolchain or reads a manifest; stage 3 does that.
import { stableHash, stableHashBytes } from '../../stable-hash.ts';
import { lowerC } from '../../backends/c/lower.ts';
import { printC } from '../../backends/c/syntax.ts';
import { lowerGo } from '../../backends/go/lower.ts';
import { printGo } from '../../backends/go/syntax.ts';
import { lowerTs } from '../../backends/ts/lower.ts';
import { runtimeSource } from '../../backends/ts/build.ts';
import { LM_WASM_RECURSIVE_STACK_BYTES } from '../../backend/boundary-wire.ts';
import { canonicalCheckedProgram, canonicalJson, compareCodePoints } from '../fingerprint.ts';
import type {
    AssemblyCNativeSection,
    AssemblyGoNativeSection,
    AssemblyWasmBrowserSection,
    AssemblyAsset,
    ValidatedBoundary,
} from '../types.ts';
import {
    executablePathForTriple,
    joinRelative,
    stageHostPath,
    stageModulePath,
} from '../assemble/path.ts';
import {
    compileBoundary,
    planReferenceBoundary,
    planTsBoundary,
    planWasmBoundary,
} from './plan.ts';
import { generateWasmLoader } from '../../backends/wasm/loader.ts';
import { BRIDGE_VERSION } from '../../backends/wasm/bridge.ts';
import { emitWasm } from '../../backends/wasm/emit.ts';
import { isDirectWasmProfile, isReferenceAbi } from '../types.ts';
import { generateTsBindings, generateTsReferenceBindings } from './ts.ts';
import { referenceExportTypes, referenceValuesSource } from '../../backends/ts/reference.ts';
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
    RecipeInputs,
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

const textFile = (path: string, role: EmittedFileRole, text: string): EmittedFile => {
    const bytes = new TextEncoder().encode(text);
    return { path, role, text, bytes, sha256: stableHash(text) };
};

/** An emitted file whose identity is its exact bytes, not a UTF-8 re-encoding (e.g. `.wasm`). */
const binaryFile = (path: string, role: EmittedFileRole, bytes: Uint8Array): EmittedFile => ({
    path,
    role,
    bytes,
    text: new TextDecoder().decode(bytes),
    sha256: stableHashBytes(bytes),
});

const generatedInputs = (files: readonly EmittedFile[]): RecipeGeneratedInput[] =>
    files
        .filter((file) => file.role !== 'recipe' && file.role !== 'asset')
        .map((file) => ({ path: file.path, role: file.role, sha256: file.sha256 }));

const cInputs = (section: AssemblyCNativeSection | AssemblyWasmBrowserSection): RecipeInputs => ({
    bindings: section.bindings,
    sources: section.sources,
    sourceRoots: section.sourceRoots,
    includeRoots: section.includeRoots,
});

const goInputs = (section: AssemblyGoNativeSection): RecipeInputs => ({
    bindings: section.bindings,
    module: section.module,
});

const stagedHostRoot = (root: string): string => (root === '.' ? 'host' : stageHostPath(root));

const stagedHostSource = (source: string): string => stageHostPath(source);

/** Emit the bindings, program source and assembly recipe for a validated boundary. */
export function emitBoundary(
    boundary: ValidatedBoundary,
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
    const executable =
        boundary.profile === 'emscripten-node'
            ? 'bin/program.js'
            : boundary.profile === 'wasm-browser'
              ? 'dist/index.js'
              : executablePathForTriple(boundary.target.triple);

    const files: EmittedFile[] = [];
    // Generated schema modules are staged for the profiles that consume them. They join the
    // recipe's generated inputs, so a schema change invalidates the build even when the Laminar
    // program is unchanged; native profiles stage none and are keyed by the fingerprint only.
    for (const artifact of options.schemaArtifacts ?? [])
        files.push(textFile(artifact.path, 'source', artifact.text));
    let recipe: AssemblyRecipe;
    if (
        boundary.profile === 'c-native' ||
        boundary.profile === 'emscripten-node' ||
        boundary.profile === 'wasm-browser'
    ) {
        const compiled = compileBoundary(boundary, options);
        const unit = lowerC(compiled.concrete, { boundary: compiled.c });
        const generated = generateC(boundary, compiled.c);
        files.push(
            textFile('generated/bindings.h', 'binding', generated.header),
            textFile('generated/bindings_internal.h', 'binding', generated.internalHeader),
            textFile('generated/bindings.c', 'binding', generated.bindings),
            textFile('generated/program.c', 'source', printC(unit)),
            textFile('generated/bindings.json', 'binding', bindingsJson),
        );
        const c =
            section?.kind === 'c-native' || section?.kind === 'wasm-browser' ? section : undefined;
        const wasm = section?.kind === 'wasm-browser' ? section : undefined;
        const common = {
            schemaVersion: 1 as const,
            kind: wasm ? ('wasm-browser' as const) : ('c-native' as const),
            profile: boundary.profile,
            targetKey: boundary.targetKey,
            abiVersion: boundary.abiVersion,
            generatorVersion: boundary.generatorVersion,
            abiFingerprint: boundary.abiFingerprint,
            loweringFingerprint,
            output: wasm ? ('module' as const) : ('executable' as const),
            bindings: 'generated/bindings.json',
            executable,
            sources: [
                'generated/program.c',
                'generated/bindings.c',
                ...(c ? c.sources.map(stagedHostSource) : []),
            ],
            sourceRoots: ['generated', ...(c ? c.sourceRoots.map(stagedHostRoot) : [])],
            includeRoots: ['generated', ...(c ? c.includeRoots.map(stagedHostRoot) : [])],
            assets,
            ...(boundary.wireTypes.cyclic.size && boundary.profile !== 'c-native'
                ? { stackBytes: LM_WASM_RECURSIVE_STACK_BYTES }
                : {}),
            ...(c ? { inputs: wasm ? { ...cInputs(c), module: wasm.module } : cInputs(c) } : {}),
            generated: generatedInputs(files),
            additionalFingerprints: options.additionalFingerprints ?? [],
        };
        recipe = wasm
            ? {
                  ...common,
                  kind: 'wasm-browser',
                  module: stageHostPath(wasm.module),
                  entry: stageHostPath(joinRelative(wasm.module, wasm.entry)),
              }
            : { ...common, kind: 'c-native' };
    } else if (boundary.profile === 'go-native') {
        const compiled = compileBoundary(boundary, options);
        const goFile = lowerGo(compiled.concrete, { boundary: compiled.go });
        files.push(
            textFile('laminar_generated/bindings/bindings.go', 'binding', generateGo(compiled.go)),
            textFile('laminar_generated/bindings/program.go', 'source', printGo(goFile)),
            textFile('laminar_generated/bindings/bindings.json', 'binding', bindingsJson),
        );
        const g = section?.kind === 'go-native' ? section : undefined;
        // With a caller manifest the whole module is staged under `host/<module>`, and the
        // generated package lives inside that module. Without one, stage-2 paths are unchanged.
        const moduleStage = g ? stageModulePath(g.module) : '.';
        const remap = (path: string): string =>
            moduleStage === '.' ? path : joinRelative(moduleStage, path);
        recipe = {
            schemaVersion: 1,
            kind: 'go-native',
            profile: 'go-native',
            targetKey: boundary.targetKey,
            abiVersion: boundary.abiVersion,
            generatorVersion: boundary.generatorVersion,
            abiFingerprint: boundary.abiFingerprint,
            loweringFingerprint,
            output: 'executable',
            module: moduleStage,
            bindings: remap('laminar_generated/bindings/bindings.json'),
            executable,
            assets,
            ...(g ? { inputs: goInputs(g) } : {}),
            generated: generatedInputs(files).map((entry) =>
                moduleStage === '.' ? entry : { ...entry, path: remap(entry.path) },
            ),
            additionalFingerprints: options.additionalFingerprints ?? [],
        };
    } else if (isDirectWasmProfile(boundary.profile)) {
        // Direct Wasm: emit the binary, the self-contained loader, its declarations and the
        // canonical binding map. No host source is compiled, so there is nothing for a toolchain
        // to do; assembly only stages the authored `.mjs` module and makes the entry runnable.
        const planned = planWasmBoundary(boundary, { optimization: options.optimization });
        const wasm = emitWasm(planned.concrete, { boundary: planned.boundary, maxMemoryPages });
        // A browser profile is always an embedded module a page imports; a Node product is
        // embedded only when the adapter says so.
        const browser = boundary.profile === 'wasm-direct-browser';
        const embedded = browser || options.product === 'embedded';
        const loader = generateWasmLoader(planned.boundary, {
            abiVersion: boundary.abiVersion,
            targetKey: boundary.targetKey,
            generatorVersion: boundary.generatorVersion,
            loweringFingerprint,
            host: browser ? 'browser' : 'node',
            embedded,
        });
        files.push(
            binaryFile('laminar_generated/program.wasm', 'source', wasm),
            textFile('laminar_generated/loader.mjs', 'source', loader.loader),
            textFile('laminar_generated/loader.d.ts', 'binding', loader.declarations),
            textFile('laminar_generated/program-bindings.json', 'binding', loader.bindings),
        );
        const w =
            section?.kind === 'wasm-direct-node' || section?.kind === 'wasm-direct-browser'
                ? section
                : undefined;
        const moduleStage = w ? w.module : 'host';
        const entry = w?.entry ?? 'main.mjs';
        const operations = w?.operations;
        // An embedded product is imported, never launched: no driver is made runnable, and the
        // recipe names the generated loader as its entry point.
        recipe = {
            schemaVersion: 1,
            kind: browser ? 'wasm-direct-browser' : 'wasm-direct-node',
            profile: boundary.profile,
            targetKey: boundary.targetKey,
            abiVersion: boundary.abiVersion,
            generatorVersion: boundary.generatorVersion,
            abiFingerprint: boundary.abiFingerprint,
            loweringFingerprint,
            output: embedded ? 'module' : 'executable',
            module: moduleStage,
            entry,
            ...(operations ? { operations } : {}),
            bindings: 'laminar_generated/program-bindings.json',
            executable: embedded
                ? 'laminar_generated/loader.mjs'
                : joinRelative(moduleStage, entry),
            bridgeVersion: BRIDGE_VERSION,
            assets,
            ...(w
                ? {
                      inputs: {
                          module: w.module,
                          ...(w.bindings ? { bindings: w.bindings } : {}),
                      },
                  }
                : {}),
            generated: generatedInputs(files),
            additionalFingerprints: options.additionalFingerprints ?? [],
        };
    } else {
        const ts =
            section?.kind === 'ts-node' || section?.kind === 'ts-browser' ? section : undefined;
        const browser = boundary.profile === 'ts-browser';
        // TypeScript host sources keep their declared layout: relative imports in authored
        // host modules are resolved from these exact paths after compilation.
        const moduleStage = ts ? ts.module : 'host';
        const entry = ts?.entry ?? 'main.ts';
        const operations = ts?.operations;
        // The reference interface (ABI 3) never imports an operations module: authored host entry
        // code constructs the program and supplies its operations (`createProgram(operations)`).
        if (boundary.operations.length && !operations && !isReferenceAbi(boundary.abiVersion))
            throw Error(
                'A ts-node assembly with hosted operations must declare an operations module',
            );
        const hostModule =
            operations && boundary.operations.length && !isReferenceAbi(boundary.abiVersion)
                ? `../${joinRelative(moduleStage, operations.replace(/\.tsx?$/, '.js'))}`
                : undefined;
        const reference = isReferenceAbi(boundary.abiVersion)
            ? planReferenceBoundary(boundary)
            : undefined;
        const exact = boundary.program.ints === 'exact';
        // Public structural-union API: a separate generated module the host imports for
        // constructors and types. The program imports only its types, never the reverse. A
        // boundary with lists but no union still needs the adapter plan, but no bindings module.
        // The reference interface (ABI 3) always has a declarations module and no adapters: values
        // cross unchanged, and the program's wrappers are typed by those declarations.
        const wireTags = reference
            ? new Set<string>()
            : new Set([...boundary.wireTypes.nodes.values()].map((node) => node.shape.tag));
        const hasUnion = wireTags.has('union');
        const tsPlan = hasUnion || wireTags.has('list') ? planTsBoundary(boundary) : undefined;
        const bindingsTs = reference
            ? generateTsReferenceBindings(reference, exact)
            : tsPlan
              ? generateTsBindings(tsPlan)
              : undefined;
        const qualifier = 'LmPublic';
        const referenceSource = reference ? referenceValuesSource(reference, exact) : undefined;
        const lowered = lowerTs(boundary.program, {
            ...(tsPlan
                ? { boundary: tsPlan, ...(bindingsTs ? { bindingsModule: './bindings.js' } : {}) }
                : {}),
            ...(reference
                ? {
                      bindingsModule: './bindings.js',
                      reference: {
                          qualifier,
                          exports: referenceExportTypes(reference, exact, qualifier),
                          hostErrors: new Map(
                              reference.hosts.map((host) => [
                                  host.definition,
                                  host.signature.errors.cases.map((entry) => entry.name),
                              ]),
                          ),
                          values: referenceSource!.values,
                      },
                  }
                : {}),
            ...(options.optimization !== undefined ? { optimization: options.optimization } : {}),
            entryGuard: true,
            exports: boundary.roots.map((root) => ({
                name: root.binding.symbol,
                definition: root.definition,
            })),
            ...(hostModule || (reference && boundary.operations.length)
                ? {
                      ...(hostModule ? { hostModule } : {}),
                      hostOperations: new Map(
                          boundary.operations.map((operation) => [
                              operation.id,
                              operation.binding.symbol,
                          ]),
                      ),
                  }
                : {}),
        });
        const program = `// Generated by Laminar's TypeScript platform backend.\n${runtimeSource()}\n${lowered.code}${
            referenceSource ? referenceSource.module : ''
        }`;
        files.push(
            textFile('laminar_generated/program.ts', 'source', program),
            ...(bindingsTs
                ? [textFile('laminar_generated/bindings.ts', 'binding', bindingsTs)]
                : []),
            textFile('laminar_generated/program-bindings.json', 'binding', bindingsJson),
        );
        const stagedEntry = joinRelative(moduleStage, entry);
        recipe = {
            schemaVersion: 1,
            kind: browser ? 'ts-browser' : 'ts-node',
            profile: browser ? 'ts-browser' : 'ts-node',
            targetKey: boundary.targetKey,
            abiVersion: boundary.abiVersion,
            generatorVersion: boundary.generatorVersion,
            abiFingerprint: boundary.abiFingerprint,
            loweringFingerprint,
            output: browser ? 'module' : 'executable',
            module: moduleStage,
            entry: stagedEntry,
            ...(operations ? { operations: joinRelative(moduleStage, operations) } : {}),
            bindings: 'laminar_generated/program-bindings.json',
            executable: `dist/${stagedEntry.replace(/\.tsx?$/, '.js')}`,
            assets,
            ...(ts ? { inputs: { module: ts.module, bindings: ts.bindings } } : {}),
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
        recipe,
    };
}
