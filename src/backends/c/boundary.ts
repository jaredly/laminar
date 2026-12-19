// The C boundary target: the files and recipe for the `c-native`, `emscripten-node` and
// `wasm-browser` profiles, plus the program/bindings source emitter. Phase 5 of
// docs/plans/boundary-target-registry.md moves `compileBoundary` out of
// `src/boundary/emit/plan.ts`; for now this target still imports it.
import {
    executablePathForTriple,
    joinRelative,
    stageHostPath,
} from '@/src/boundary/assemble/path.ts';
import { textFile } from '@/src/boundary/emit/files.ts';
import { compileBoundary } from '@/src/boundary/emit/plan.ts';
import type { AssemblyRecipe, EmitOptions, RecipeInputs } from '@/src/boundary/emit/types.ts';
import type { BoundaryTarget, TargetEmission } from '@/src/boundary/target.ts';
import {
    isCProfile,
    type AssemblyCNativeSection,
    type AssemblyWasmBrowserSection,
    type ValidatedBoundary,
} from '@/src/boundary/types.ts';
import { LM_WASM_RECURSIVE_STACK_BYTES } from '@/src/backend/boundary-wire.ts';
import { generateC } from './boundary-bindings.ts';
import { lowerC } from './lower.ts';
import { printC } from './syntax.ts';

type SourceOptions = Pick<EmitOptions, 'optimization' | 'optimizationMemo'>;

const cInputs = (section: AssemblyCNativeSection | AssemblyWasmBrowserSection): RecipeInputs => ({
    bindings: section.bindings,
    sources: section.sources,
    sourceRoots: section.sourceRoots,
    includeRoots: section.includeRoots,
});

const stagedHostRoot = (root: string): string => (root === '.' ? 'host' : stageHostPath(root));

const stagedHostSource = (source: string): string => stageHostPath(source);

export const cBoundaryTarget: BoundaryTarget = {
    profiles: ['c-native', 'emscripten-node', 'wasm-browser'],
    emit(boundary, ctx): TargetEmission {
        const { options, sharedRecipe: shared } = ctx;
        const section = boundary.assemblySection?.section;
        const executable =
            boundary.profile === 'emscripten-node'
                ? 'bin/program.js'
                : boundary.profile === 'wasm-browser'
                  ? 'dist/index.js'
                  : executablePathForTriple(boundary.target.triple);
        const generated = emitCBoundarySource(boundary, options);
        const files = [
            textFile('generated/bindings.h', 'binding', generated.header),
            textFile('generated/bindings_internal.h', 'binding', generated.internalHeader),
            textFile('generated/bindings.c', 'binding', generated.bindings),
            textFile('generated/program.c', 'source', generated.program),
            textFile('generated/bindings.json', 'binding', ctx.bindingsJson),
        ];
        const c =
            section?.kind === 'c-native' || section?.kind === 'wasm-browser' ? section : undefined;
        const wasm = section?.kind === 'wasm-browser' ? section : undefined;
        const common = {
            schemaVersion: shared.schemaVersion,
            kind: wasm ? ('wasm-browser' as const) : ('c-native' as const),
            profile: shared.profile,
            targetKey: shared.targetKey,
            abiVersion: shared.abiVersion,
            generatorVersion: shared.generatorVersion,
            abiFingerprint: shared.abiFingerprint,
            loweringFingerprint: shared.loweringFingerprint,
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
            assets: shared.assets,
            ...(boundary.wireTypes.cyclic.size && boundary.profile !== 'c-native'
                ? { stackBytes: LM_WASM_RECURSIVE_STACK_BYTES }
                : {}),
            ...(c ? { inputs: wasm ? { ...cInputs(c), module: wasm.module } : cInputs(c) } : {}),
            generated: ctx.generatedInputs(files),
            additionalFingerprints: shared.additionalFingerprints,
        };
        const recipe: AssemblyRecipe = wasm
            ? {
                  ...common,
                  kind: 'wasm-browser',
                  module: stageHostPath(wasm.module),
                  entry: stageHostPath(joinRelative(wasm.module, wasm.entry)),
              }
            : { ...common, kind: 'c-native' };
        return { files, recipe };
    },
};

/** Emit C for either the native ABI or the selected Emscripten profile. */
export function emitCBoundarySource(boundary: ValidatedBoundary, options: SourceOptions = {}) {
    if (!isCProfile(boundary.profile))
        throw Error(`Cannot emit C boundary source for profile ${boundary.profile}`);
    const { optimized, concrete, c } = compileBoundary(boundary, options);
    const unit = lowerC(concrete, { boundary: c });
    return { ...generateC(boundary, c), program: printC(unit), optimized, concrete };
}
