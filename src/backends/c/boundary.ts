// The C boundary target: the files and recipe for the `c-native` and `c-android` profiles, plus the
// program/bindings source emitter.
import {
    executablePathForTriple,
    GENERATED_DIRECTORY,
    isUnder,
    joinRelative,
    parentDir,
} from '@/src/boundary/assemble/path.ts';
import { textFile } from '@/src/boundary/emit/files.ts';
import { compileBoundary, compileReferenceBoundary } from '@/src/backend/boundary-compile.ts';
import type { HotVersion } from '@/src/backend/hot.ts';
import type {
    AssemblyRecipe,
    EmitOptions,
    EmittedFile,
    RecipeInputs,
} from '@/src/boundary/emit/types.ts';
import type { BoundaryTarget, TargetEmission } from '@/src/boundary/target.ts';
import {
    isCAndroidProfile,
    isCAssemblySection,
    isCProfile,
    isReferenceAbi,
    type AndroidLibrary,
    type AssemblyCCommonFields,
    type ValidatedBoundary,
} from '@/src/boundary/types.ts';
import { publishedFingerprint } from '@/src/boundary/fingerprint.ts';
import { androidRecipeMetadata, resolveRecipeAndroidApp } from './android-config.ts';
import { generateC, generateReferenceC } from './boundary-bindings.ts';
import { hotHeader, hotSource } from './hot-runtime.ts';
import { lowerC } from './lower.ts';
import type { COptions } from './lower/module.ts';
import { printC } from './syntax.ts';

type SourceOptions = Pick<EmitOptions, 'optimization' | 'optimizationMemo' | 'hot'>;

const cInputs = (section: AssemblyCCommonFields, module: string): RecipeInputs => ({
    bindings: section.bindings,
    module,
    sources: section.sources,
    sourceRoots: section.sourceRoots,
    includeRoots: section.includeRoots,
});

/** Pinned Android packaging template identity recorded in the recipe from this phase on. */
export const ANDROID_TEMPLATE_VERSION = 2;

function cAssemblySection(assembly: ValidatedBoundary['assemblySection']):
    | (AssemblyCCommonFields & {
          readonly androidLibraries?: readonly AndroidLibrary[];
          readonly pkgConfig?: readonly string[];
      })
    | undefined {
    return assembly && isCAssemblySection(assembly) ? assembly.section : undefined;
}

/** Common directory of the authored C source files. */
function hostRoot(sources: readonly string[]): string {
    let root = parentDir(sources[0] ?? '.');
    for (const source of sources) {
        const directory = parentDir(source);
        while (root !== '.' && !isUnder(directory, root)) root = parentDir(root);
    }
    return root;
}

/** The hot reload runtime. A module has only the header: the host has the rest. */
const hotFiles = (directory: string, hot: HotVersion | undefined): EmittedFile[] =>
    hot
        ? [
              textFile(joinRelative(directory, 'hot.h'), 'binding', hotHeader),
              ...(hot.module
                  ? []
                  : [textFile(joinRelative(directory, 'hot.c'), 'source', hotSource)]),
          ]
        : [];

export const cBoundaryTarget: BoundaryTarget = {
    profiles: ['c-native', 'c-android'],
    emit(boundary, ctx): TargetEmission {
        const { options, sharedRecipe: shared } = ctx;
        const executable = executablePathForTriple(boundary.target.triple);
        const reference = isReferenceAbi(boundary.abiVersion)
            ? emitCReferenceSource(boundary, options)
            : undefined;
        const generated = reference ?? emitCBoundarySource(boundary, options);
        const abiFingerprint = reference?.abiFingerprint ?? shared.abiFingerprint;
        const c = cAssemblySection(boundary.assemblySection);
        const module = hostRoot(c?.sources ?? []);
        const generatedRoot = joinRelative(module, GENERATED_DIRECTORY);
        const directory = options.androidGeneratedSubdirectory
            ? joinRelative(generatedRoot, options.androidGeneratedSubdirectory)
            : generatedRoot;
        const bindings = joinRelative(directory, 'bindings.json');
        const programSource = joinRelative(directory, 'program.c');
        const bindingsSource = joinRelative(directory, 'bindings.c');
        const files = [
            textFile(joinRelative(directory, 'bindings.h'), 'binding', generated.header),
            textFile(
                joinRelative(directory, 'bindings_internal.h'),
                'binding',
                generated.internalHeader,
            ),
            textFile(bindingsSource, 'binding', generated.bindings),
            textFile(programSource, 'source', generated.program),
            textFile(bindings, 'binding', ctx.bindingsJson),
            ...hotFiles(directory, options.hot),
        ];
        const sources = options.hot?.module
            ? // The rest of the program is in the host that loads it.
              [programSource]
            : [
                  programSource,
                  bindingsSource,
                  ...(options.hot ? [joinRelative(directory, 'hot.c')] : []),
                  ...(c?.sources ?? []),
              ];
        const sourceRoots = [directory, ...(c?.sourceRoots ?? [])];
        const includeRoots = [directory, ...(c?.includeRoots ?? [])];
        const appName = options.androidAppName ?? 'app';
        const androidApp = isCAndroidProfile(boundary.profile)
            ? resolveRecipeAndroidApp(appName, options.androidApp)
            : undefined;
        const recipe: AssemblyRecipe = isCAndroidProfile(boundary.profile)
            ? {
                  schemaVersion: shared.schemaVersion,
                  profile: 'c-android',
                  targetKey: shared.targetKey,
                  abiVersion: shared.abiVersion,
                  generatorVersion: shared.generatorVersion,
                  abiFingerprint,
                  loweringFingerprint: shared.loweringFingerprint,
                  output: 'executable',
                  module,
                  bindings,
                  executable: `${androidApp!.name}.${androidApp!.artifact}`,
                  sources,
                  sourceRoots,
                  includeRoots,
                  ...(c && 'androidLibraries' in c && c.androidLibraries?.length
                      ? { androidLibraries: c.androidLibraries }
                      : {}),
                  abiTarget: boundary.target.triple,
                  abiTargets: [
                      {
                          abi: androidApp!.abi,
                          triple: boundary.target.triple,
                          targetKey: shared.targetKey,
                          abiFingerprint,
                          loweringFingerprint: shared.loweringFingerprint,
                          bindings,
                          generatedDirectory: directory,
                          sources: [...sources],
                          sourceRoots: [...sourceRoots],
                          includeRoots: [...includeRoots],
                      },
                  ],
                  templateVersion: ANDROID_TEMPLATE_VERSION,
                  appName: androidApp!.name,
                  app: androidRecipeMetadata(androidApp!),
                  assets: shared.assets,
                  ...(c ? { inputs: cInputs(c, module) } : {}),
                  generated: ctx.generatedInputs(files),
                  additionalFingerprints: shared.additionalFingerprints,
              }
            : {
                  schemaVersion: shared.schemaVersion,
                  profile: 'c-native',
                  targetKey: shared.targetKey,
                  abiVersion: shared.abiVersion,
                  generatorVersion: shared.generatorVersion,
                  abiFingerprint,
                  loweringFingerprint: shared.loweringFingerprint,
                  output: 'executable',
                  module,
                  bindings,
                  executable,
                  sources,
                  sourceRoots,
                  includeRoots,
                  ...(c && 'pkgConfig' in c && c.pkgConfig?.length
                      ? { pkgConfig: c.pkgConfig }
                      : {}),
                  assets: shared.assets,
                  ...(c ? { inputs: cInputs(c, module) } : {}),
                  generated: ctx.generatedInputs(files),
                  additionalFingerprints: shared.additionalFingerprints,
              };
        return { files, recipe, abiFingerprint };
    },
};

/** Emit C for the native C boundary profile. */
export function emitCBoundarySource(
    boundary: ValidatedBoundary,
    options: SourceOptions & Pick<COptions, 'counters'> = {},
) {
    if (!isCProfile(boundary.profile))
        throw Error(`Cannot emit C boundary source for profile ${boundary.profile}`);
    const { optimized, concrete, c } = compileBoundary(boundary, options);
    const { counters, hot } = options;
    const unit = lowerC(
        concrete,
        hot
            ? { boundary: { ...c, headers: [...c.headers, 'hot.h'] }, counters, hot }
            : { boundary: c, counters },
    );
    return { ...generateC(boundary, c), program: printC(unit), optimized, concrete };
}

/**
 * Emit C for a boundary that passes the program's own values (ABI 3): the published layouts, the
 * helpers for them, the instance, the host table and the entries.
 */
export function emitCReferenceSource(
    boundary: ValidatedBoundary,
    options: SourceOptions & Pick<COptions, 'counters'> = {},
) {
    if (!isCProfile(boundary.profile))
        throw Error(`Cannot emit C boundary source for profile ${boundary.profile}`);
    const { optimized, concrete, called, crossing, entries, operations } = compileReferenceBoundary(
        boundary,
        options,
    );
    const { counters, hot } = options;
    const unit = lowerC(concrete, {
        reference: {
            headers: ['bindings.h', 'bindings_internal.h', ...(hot ? ['hot.h'] : [])],
            entries,
            operations,
            crossing,
        },
        counters,
        hot,
    });
    const published = unit.published!;
    const abiFingerprint = publishedFingerprint(
        boundary.abiFingerprint,
        published.map((declaration) => declaration.text),
        called,
    );
    return {
        ...generateReferenceC(
            boundary.conventions.entryPolicy,
            operations.map(({ symbol }) => symbol),
            published,
            abiFingerprint,
        ),
        program: printC(unit),
        /** The fingerprint of the whole interface. The boundary's own has no layouts. */
        abiFingerprint,
        entries,
        optimized,
        concrete,
    };
}
