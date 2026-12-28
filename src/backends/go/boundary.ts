// The Go boundary target: the files and recipe for a validated `go-native` boundary, plus the
// program/bindings source emitter.
import {
    executablePathForTriple,
    joinRelative,
    stageModulePath,
} from '@/src/boundary/assemble/path.ts';
import { textFile } from '@/src/boundary/emit/files.ts';
import { compileBoundary, compileReferenceBoundary } from '@/src/backend/boundary-compile.ts';
import type { AssemblyRecipe, EmitOptions, RecipeInputs } from '@/src/boundary/emit/types.ts';
import type { BoundaryTarget, TargetEmission } from '@/src/boundary/target.ts';
import { publishedFingerprint } from '@/src/boundary/fingerprint.ts';
import {
    isReferenceAbi,
    type AssemblyGoNativeSection,
    type ValidatedBoundary,
} from '@/src/boundary/types.ts';
import {
    generateGo,
    generateReferenceGo,
    methodSignature,
    moduleDeclarations,
} from './boundary-bindings.ts';
import { hotSource } from './hot-runtime.ts';
import { lowerGo } from './lower.ts';
import { withBindingNames } from './lower/hot.ts';
import { printGo } from './syntax.ts';

type SourceOptions = Pick<EmitOptions, 'optimization' | 'optimizationMemo' | 'hot'>;

const goInputs = (section: AssemblyGoNativeSection): RecipeInputs => ({
    bindings: section.bindings,
    module: section.module,
});

export const goBoundaryTarget: BoundaryTarget = {
    profiles: ['go-native'],
    emit(boundary, ctx): TargetEmission {
        const { options, sharedRecipe: shared } = ctx;
        const assembly = boundary.assemblySection;
        const executable = executablePathForTriple(boundary.target.triple);
        const reference = isReferenceAbi(boundary.abiVersion)
            ? emitGoReferenceSource(boundary, options)
            : undefined;
        const generated = reference ?? emitGoBoundarySource(boundary, options);
        const abiFingerprint = reference?.abiFingerprint ?? shared.abiFingerprint;
        const files = [
            textFile('laminar_generated/bindings/bindings.go', 'binding', generated.bindings),
            textFile('laminar_generated/bindings/program.go', 'source', generated.program),
            textFile('laminar_generated/bindings/bindings.json', 'binding', ctx.bindingsJson),
            ...('hot' in generated
                ? [textFile('laminar_generated/bindings/hot.go', 'binding', generated.hot!)]
                : []),
        ];
        const g = assembly?.profile === 'go-native' ? assembly.section : undefined;
        // With a caller manifest the whole module is staged under `host/<module>`, and the
        // generated package lives inside that module. Without one, stage-2 paths are unchanged.
        const moduleStage = g ? stageModulePath(g.module) : '.';
        const remap = (path: string): string =>
            moduleStage === '.' ? path : joinRelative(moduleStage, path);
        const recipe: AssemblyRecipe = {
            schemaVersion: shared.schemaVersion,
            profile: 'go-native',
            targetKey: shared.targetKey,
            abiVersion: shared.abiVersion,
            generatorVersion: shared.generatorVersion,
            abiFingerprint,
            loweringFingerprint: shared.loweringFingerprint,
            output: 'executable',
            module: moduleStage,
            bindings: remap('laminar_generated/bindings/bindings.json'),
            executable,
            assets: shared.assets,
            ...(g ? { inputs: goInputs(g) } : {}),
            generated: ctx
                .generatedInputs(files)
                .map((entry) =>
                    moduleStage === '.' ? entry : { ...entry, path: remap(entry.path) },
                ),
            additionalFingerprints: shared.additionalFingerprints,
        };
        return { files, recipe, abiFingerprint };
    },
};

/** Emit a Go program and its generated bindings package. A hot module is a package of its own. */
export function emitGoBoundarySource(boundary: ValidatedBoundary, options: SourceOptions = {}) {
    if (boundary.profile !== 'go-native')
        throw Error(`Cannot emit Go boundary source for profile ${boundary.profile}`);
    const { optimized, concrete, go } = compileBoundary(boundary, options);
    const { hot } = options;
    const file = lowerGo(concrete, { boundary: go, hot });
    const bindings = generateGo(go);
    const program = printGo(
        hot?.module ? withBindingNames(file, printGo(file), bindings, go.packageName) : file,
    );
    return {
        program,
        bindings,
        ...(hot && { hot: hotSource(go.packageName) }),
        optimized,
        concrete,
    };
}

/**
 * Emit Go for a boundary that passes the program's own values (ABI 3): the published types, the
 * functions for their values, the host's interface, the instance and its entries.
 */
export function emitGoReferenceSource(boundary: ValidatedBoundary, options: SourceOptions = {}) {
    if (boundary.profile !== 'go-native')
        throw Error(`Cannot emit Go boundary source for profile ${boundary.profile}`);
    const { optimized, concrete, called, crossing, entries, operations } = compileReferenceBoundary(
        boundary,
        options,
    );
    const { hot } = options;
    const packageName = 'bindings';
    const scheduler = !!boundary.scheduler;
    const file = lowerGo(concrete, {
        reference: { packageName, entries, operations, crossing, scheduler },
        hot,
    });
    const published = file.published!;
    const abiFingerprint = publishedFingerprint(
        boundary.abiFingerprint,
        [
            ...published.declarations.map((declaration) => declaration.text),
            ...published.entries.map(methodSignature),
            // It says when the host may call what, and when it is called.
            ...(scheduler ? ['scheduler'] : []),
        ],
        called,
    );
    const bindings = generateReferenceGo(
        packageName,
        boundary.conventions.entryPolicy,
        published,
        abiFingerprint,
        { scheduler, waits: operations.some((operation) => operation.waits) },
    );
    const own = moduleDeclarations(published).map((declaration) => declaration.text);
    const program = printGo(
        hot?.module ? withBindingNames(file, printGo(file), bindings, packageName, own) : file,
    );
    return {
        program,
        bindings,
        ...(hot && { hot: hotSource(packageName, { scheduler }) }),
        /** The fingerprint of the whole interface. The boundary's own has no layouts. */
        abiFingerprint,
        optimized,
        concrete,
    };
}
