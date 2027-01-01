// The TypeScript boundary target: the files and recipe for the `ts-node` and `ts-browser`
// profiles, plus the program/bindings source emitter. Browser-safe: the functions only emit
// compiler-owned text and IR; they do not read or stage authored host files or run toolchains.
import { GENERATED_DIRECTORY, joinRelative } from '@/src/boundary/assemble/path.ts';
import { textFile } from '@/src/boundary/emit/files.ts';
import { planReferenceBoundary, planTsBoundary } from './boundary-plan.ts';
import type { AssemblyRecipe, EmitOptions, EmittedFile } from '@/src/boundary/emit/types.ts';
import type { BoundaryTarget, TargetEmission } from '@/src/boundary/target.ts';
import { isReferenceAbi, isTsProfile, type ValidatedBoundary } from '@/src/boundary/types.ts';
import { generateTsBindings, generateTsReferenceBindings } from './boundary-bindings.ts';
import { generateHostAdapter, needsHostAdapter } from './boundary-host-adapter.ts';
import { runtimeSource, runtimeSupportFiles } from './build.ts';
import { operationsRouter, tsReuseFiles } from './boundary-reuse.ts';
import { lowerTs } from './lower.ts';
import { lifecycleErrorClass } from './lower/assemble.ts';
import { runtimeExportNames } from './runtimeExportNames.ts';
import { referenceExportTypes, referenceValuesSource } from './reference.ts';
import { referenceNames, referenceShape } from '@/src/backend/boundary-reference.ts';
import type { ReferenceBoundaryPlan, ReferenceValuePlan } from '@/src/backend/boundary-plan.ts';

type SourceOptions = Pick<EmitOptions, 'optimization' | 'optimizationMemo' | 'debug'> & {
    /** The runtime is imported from a shared module. */
    readonly sharedRuntime?: boolean;
    readonly hostModule?: string;
};

export const tsBoundaryTarget: BoundaryTarget = {
    profiles: ['ts-node', 'ts-browser'],
    emit(boundary, ctx): TargetEmission {
        const { options, sharedRecipe: shared } = ctx;
        const assembly = boundary.assemblySection;
        const ts =
            assembly?.profile === 'ts-node' || assembly?.profile === 'ts-browser'
                ? assembly.section
                : undefined;
        const browser = boundary.profile === 'ts-browser';
        // TypeScript host sources keep their declared layout: relative imports in authored
        // host modules are resolved from these exact paths after compilation.
        const moduleStage = ts ? ts.module : 'host';
        const entry = ts?.entry ?? 'main.ts';
        const operations = ts?.operations;
        const bindings = joinRelative(moduleStage, `${GENERATED_DIRECTORY}/program-bindings.json`);
        const generated = joinRelative(moduleStage, GENERATED_DIRECTORY);
        const reused = options.reusedTsOperations?.length ? options.reusedTsOperations : undefined;
        const files: EmittedFile[] = [
            ...tsProgramFiles(boundary, options, moduleStage),
            textFile(bindings, 'binding', ctx.bindingsJson),
            ...tsHostAdapterFiles(boundary, ctx.hostInterpreterSource, moduleStage),
        ];
        const stagedEntry = joinRelative(moduleStage, entry);
        const recipe: AssemblyRecipe = {
            schemaVersion: shared.schemaVersion,
            profile: browser ? 'ts-browser' : 'ts-node',
            targetKey: shared.targetKey,
            abiVersion: shared.abiVersion,
            generatorVersion: shared.generatorVersion,
            abiFingerprint: shared.abiFingerprint,
            loweringFingerprint: shared.loweringFingerprint,
            output: browser ? 'module' : 'executable',
            module: moduleStage,
            entry: stagedEntry,
            ...(operations ? { operations: joinRelative(moduleStage, operations) } : {}),
            ...(reused ? { operationsRouter: joinRelative(generated, operationsRouter) } : {}),
            ...(browser && ts?.page ? { page: joinRelative(moduleStage, ts.page) } : {}),
            bindings,
            executable: `dist/${stagedEntry.replace(/\.tsx?$/, '.js')}`,
            assets: shared.assets,
            ...(ts ? { inputs: { module: ts.module, bindings: ts.bindings } } : {}),
            generated: ctx.generatedInputs(files),
            additionalFingerprints: shared.additionalFingerprints,
        };
        return { files, recipe };
    },
};

/** The generated program, with the modules it and its host import. */
export function tsProgramFiles(
    boundary: ValidatedBoundary,
    options: SourceOptions & Pick<EmitOptions, 'reusedTsOperations'> = {},
    module = '.',
): EmittedFile[] {
    const directory = joinRelative(module, GENERATED_DIRECTORY);
    const reused = options.reusedTsOperations?.length ? options.reusedTsOperations : undefined;
    const runtime =
        runtimeSource('.js') +
        (reused ? `\nexport ${lifecycleErrorClass((type) => `: ${type}`)}\n` : '');
    const runtimeImport = reused
        ? `import { ${[...runtimeExportNames(), 'LifecycleError'].sort().join(', ')} } from './runtime.js';\nexport * from './runtime.js';`
        : runtime;
    const { program, bindings } = emitTsBoundarySource(boundary, runtimeImport, {
        ...options,
        ...(reused
            ? { sharedRuntime: true, hostModule: `./${operationsRouter.replace(/\.ts$/, '.js')}` }
            : {}),
    });
    const assembly = boundary.assemblySection;
    const operations = assembly?.profile === 'ts-node' ? assembly.section.operations : undefined;
    return [
        textFile(joinRelative(directory, 'program.ts'), 'source', program),
        ...(reused ? [textFile(joinRelative(directory, 'runtime.ts'), 'source', runtime)] : []),
        // program.ts imports the runtime's throw vocabulary from a sibling file.
        ...Object.entries(runtimeSupportFiles('.js')).map(([name, text]) =>
            textFile(joinRelative(directory, name), 'source', text),
        ),
        ...(bindings
            ? [textFile(joinRelative(directory, 'bindings.ts'), 'binding', bindings)]
            : []),
        ...(reused
            ? tsReuseFiles(
                  boundary,
                  directory,
                  reused,
                  operations && joinRelative(module, operations),
              )
            : []),
    ];
}

/**
 * ABI 3 hands operations to `createProgram`; the plain-value adapter spares a host from writing
 * engine values (docs/plans/ts-browser-shared-host-ops.md).
 */
export function tsHostAdapterFiles(
    boundary: ValidatedBoundary,
    hostInterpreterSource: () => string,
    module = '.',
): EmittedFile[] {
    if (!isReferenceAbi(boundary.abiVersion) || !needsHostAdapter(boundary)) return [];
    const text = generateHostAdapter(boundary, hostInterpreterSource());
    return [
        textFile(joinRelative(module, `${GENERATED_DIRECTORY}/host-adapter.ts`), 'source', text),
    ];
}

/**
 * Debug builds: the declared shape of every export result and hosted parameter, as JSON literals the
 * program passes to its freezer (`__lm_ref_freeze`). Shapes name declarations through the shape table.
 */
function referenceFreezeShapes(plan: ReferenceBoundaryPlan): {
    results: Map<string, string>;
    hostParameters: Map<string, (string | undefined)[]>;
} {
    const names = referenceNames(plan.declarations);
    // Only `shared` values are frozen: an owned or lent value is one the host may write.
    const shape = (value: ReferenceValuePlan) =>
        value.mode === 'shared' ? JSON.stringify(referenceShape(value.plan, names)) : undefined;
    return {
        results: new Map(
            plan.exports.flatMap((entry) => {
                const text = shape(entry.signature.result);
                return text === undefined ? [] : [[entry.symbol, text] as const];
            }),
        ),
        hostParameters: new Map(
            plan.hosts.map((entry) => [entry.definition, entry.signature.parameters.map(shape)]),
        ),
    };
}

/**
 * Emit TypeScript using caller-supplied runtime source. For a copy ABI with hosted operations,
 * validate the boundary with the adapter's assembly declaration (host file bytes are not needed)
 * so the generated program imports the declared operations module.
 */
export function emitTsBoundarySource(
    boundary: ValidatedBoundary,
    runtime: string,
    options: SourceOptions = {},
) {
    if (!isTsProfile(boundary.profile))
        throw Error(`Cannot emit TypeScript boundary source for profile ${boundary.profile}`);
    const assembly = boundary.assemblySection;
    const ts =
        assembly?.profile === 'ts-node' || assembly?.profile === 'ts-browser'
            ? assembly.section
            : undefined;
    const operations = ts?.operations;
    const reference = isReferenceAbi(boundary.abiVersion)
        ? planReferenceBoundary(boundary)
        : undefined;
    // ABI 3 never imports an operations module: the authored host supplies createProgram(operations).
    if (boundary.operations.length && !operations && !reference && !options.hostModule)
        throw Error('A ts-node assembly with hosted operations must declare an operations module');
    const hostModule =
        boundary.operations.length && !reference
            ? (options.hostModule ?? (operations && `../${operations.replace(/\.tsx?$/, '.js')}`))
            : undefined;
    const exact = boundary.program.ints === 'exact';
    // A copy boundary needs public bindings for unions/lists; ABI 3 always emits declarations.
    const wireTags = reference
        ? new Set<string>()
        : new Set([...boundary.wireTypes.nodes.values()].map((node) => node.shape.tag));
    const tsPlan =
        wireTags.has('union') || wireTags.has('list') ? planTsBoundary(boundary) : undefined;
    const bindings = reference
        ? generateTsReferenceBindings(reference, exact)
        : tsPlan
          ? generateTsBindings(tsPlan)
          : undefined;
    const qualifier = 'LmPublic';
    const referenceSource = reference ? referenceValuesSource(reference, exact) : undefined;
    const lowered = lowerTs(boundary.program, {
        ...(tsPlan
            ? { boundary: tsPlan, ...(bindings ? { bindingsModule: './bindings.js' } : {}) }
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
                      ...(options.debug ? { freeze: referenceFreezeShapes(reference!) } : {}),
                      ...(options.sharedRuntime ? { sharedRuntime: true } : {}),
                  },
              }
            : {}),
        ...(options.optimization !== undefined ? { optimization: options.optimization } : {}),
        ...(options.debug ? { debug: true } : {}),
        ...(options.optimizationMemo !== undefined
            ? { optimizationMemo: options.optimizationMemo }
            : {}),
        entryGuard: true,
        ...(options.sharedRuntime && !reference ? { sharedLifecycleError: true } : {}),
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
    const program = `// Generated by Laminar's TypeScript platform backend.\n${runtime}\n${lowered.code}${
        referenceSource ? referenceSource.module : ''
    }`;
    return {
        program,
        bindings,
        optimized: lowered.optimized,
        suspending: lowered.suspending,
    };
}
