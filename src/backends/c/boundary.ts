// The C boundary target: the files and recipe for the `c-native` profile, plus the
// program/bindings source emitter.
import { executablePathForTriple, stageHostPath } from '@/src/boundary/assemble/path.ts';
import { textFile } from '@/src/boundary/emit/files.ts';
import { compileBoundary, compileReferenceBoundary } from '@/src/backend/boundary-compile.ts';
import type { HotVersion } from '@/src/backend/hot.ts';
import { BackendDiagnostic } from '@/src/core/errors.ts';
import type {
    AssemblyRecipe,
    EmitOptions,
    EmittedFile,
    RecipeInputs,
} from '@/src/boundary/emit/types.ts';
import type { BoundaryTarget, TargetEmission } from '@/src/boundary/target.ts';
import {
    isCProfile,
    isReferenceAbi,
    type AssemblyCNativeSection,
    type ValidatedBoundary,
} from '@/src/boundary/types.ts';
import { publishedFingerprint } from '@/src/boundary/fingerprint.ts';
import { generateC, generateReferenceC } from './boundary-bindings.ts';
import { hotHeader, hotSource } from './hot-runtime.ts';
import { lowerC } from './lower.ts';
import type { COptions } from './lower/module.ts';
import { printC } from './syntax.ts';

type SourceOptions = Pick<EmitOptions, 'optimization' | 'optimizationMemo' | 'hot'>;

const cInputs = (section: AssemblyCNativeSection): RecipeInputs => ({
    bindings: section.bindings,
    sources: section.sources,
    sourceRoots: section.sourceRoots,
    includeRoots: section.includeRoots,
});

const stagedHostRoot = (root: string): string => (root === '.' ? 'host' : stageHostPath(root));

const stagedHostSource = (source: string): string => stageHostPath(source);

/** The hot reload runtime. A module has only the header: the host has the rest. */
const hotFiles = (hot: HotVersion | undefined): EmittedFile[] =>
    hot
        ? [
              textFile('generated/hot.h', 'binding', hotHeader),
              ...(hot.module ? [] : [textFile('generated/hot.c', 'source', hotSource)]),
          ]
        : [];

export const cBoundaryTarget: BoundaryTarget = {
    profiles: ['c-native'],
    emit(boundary, ctx): TargetEmission {
        const { options, sharedRecipe: shared } = ctx;
        const assembly = boundary.assemblySection;
        const executable = executablePathForTriple(boundary.target.triple);
        const reference = isReferenceAbi(boundary.abiVersion)
            ? emitReferenceProduct(boundary, options)
            : undefined;
        const generated = reference ?? emitCBoundarySource(boundary, options);
        const abiFingerprint = reference?.abiFingerprint ?? shared.abiFingerprint;
        const files = [
            textFile('generated/bindings.h', 'binding', generated.header),
            textFile('generated/bindings_internal.h', 'binding', generated.internalHeader),
            textFile('generated/bindings.c', 'binding', generated.bindings),
            textFile('generated/program.c', 'source', generated.program),
            textFile('generated/bindings.json', 'binding', ctx.bindingsJson),
            ...hotFiles(options.hot),
        ];
        const c = assembly?.profile === 'c-native' ? assembly.section : undefined;
        const recipe: AssemblyRecipe = {
            schemaVersion: shared.schemaVersion,
            profile: 'c-native',
            targetKey: shared.targetKey,
            abiVersion: shared.abiVersion,
            generatorVersion: shared.generatorVersion,
            abiFingerprint,
            loweringFingerprint: shared.loweringFingerprint,
            output: 'executable',
            bindings: 'generated/bindings.json',
            executable,
            sources: options.hot?.module
                ? // The rest of the program is in the host that loads it.
                  ['generated/program.c']
                : [
                      'generated/program.c',
                      'generated/bindings.c',
                      ...(options.hot ? ['generated/hot.c'] : []),
                      ...(c ? c.sources.map(stagedHostSource) : []),
                  ],
            sourceRoots: ['generated', ...(c ? c.sourceRoots.map(stagedHostRoot) : [])],
            includeRoots: ['generated', ...(c ? c.includeRoots.map(stagedHostRoot) : [])],
            ...(c?.pkgConfig?.length ? { pkgConfig: c.pkgConfig } : {}),
            assets: shared.assets,
            ...(c ? { inputs: cInputs(c) } : {}),
            generated: ctx.generatedInputs(files),
            additionalFingerprints: shared.additionalFingerprints,
        };
        return { files, recipe, abiFingerprint };
    },
};

/** The source of a whole program of ABI 3. What has no glue yet is refused, not left to fault. */
function emitReferenceProduct(boundary: ValidatedBoundary, options: SourceOptions) {
    const refuse = (what: string): never => {
        throw new BackendDiagnostic(
            'unsupported-boundary-abi',
            `${what} cannot be built yet on ${boundary.profile} with boundary ABI ${boundary.abiVersion} (runtime values by reference)`,
        );
    };
    if (options.hot) refuse('Hot reload');
    if (boundary.operations.length) refuse('A hosted operation');
    const source = emitCReferenceSource(boundary, options);
    if (source.entries.some((entry) => entry.parameters.includes('lens')))
        refuse('An entry that borrows data (`mut ~`)');
    return source;
}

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
 * helpers for them, the instance and the entries. An entry that lends data and a hosted operation
 * have no glue yet, so the target refuses to build a boundary with one.
 */
export function emitCReferenceSource(
    boundary: ValidatedBoundary,
    options: Pick<SourceOptions, 'optimization' | 'optimizationMemo'> &
        Pick<COptions, 'counters'> = {},
) {
    if (!isCProfile(boundary.profile))
        throw Error(`Cannot emit C boundary source for profile ${boundary.profile}`);
    const { optimized, concrete, crossing, entries } = compileReferenceBoundary(boundary, options);
    const unit = lowerC(concrete, {
        reference: {
            headers: ['bindings.h', 'bindings_internal.h'],
            entries,
            crossing,
        },
        counters: options.counters,
    });
    const published = unit.published!;
    const abiFingerprint = publishedFingerprint(
        boundary.abiFingerprint,
        published.map((declaration) => declaration.text),
    );
    return {
        ...generateReferenceC(boundary.conventions.entryPolicy, published, abiFingerprint),
        program: printC(unit),
        /** The fingerprint of the whole interface. The boundary's own has no layouts. */
        abiFingerprint,
        entries,
        optimized,
        concrete,
    };
}
