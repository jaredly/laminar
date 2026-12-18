// Browser-safe source generation for validated platform boundaries. These functions only emit
// compiler-owned text and IR; they do not read or stage authored host files or run toolchains.
import { lowerC } from '@/src/backends/c/lower.ts';
import { printC } from '@/src/backends/c/syntax.ts';
import { lowerGo } from '@/src/backends/go/lower.ts';
import { printGo } from '@/src/backends/go/syntax.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import { referenceExportTypes, referenceValuesSource } from '@/src/backends/ts/reference.ts';
import { joinRelative } from '../assemble/path.ts';
import { isCProfile, isReferenceAbi, isTsProfile, type ValidatedBoundary } from '../types.ts';
import { generateC } from './c.ts';
import { generateGo } from './go.ts';
import { compileBoundary, planReferenceBoundary, planTsBoundary } from './plan.ts';
import { generateTsBindings, generateTsReferenceBindings } from './ts.ts';
import type { EmitOptions } from './types.ts';

type SourceOptions = Pick<EmitOptions, 'optimization' | 'optimizationMemo'>;

/** Emit C for either the native ABI or the selected Emscripten profile. */
export function emitCBoundarySource(boundary: ValidatedBoundary, options: SourceOptions = {}) {
    if (!isCProfile(boundary.profile))
        throw Error(`Cannot emit C boundary source for profile ${boundary.profile}`);
    const { optimized, concrete, c } = compileBoundary(boundary, options);
    const unit = lowerC(concrete, { boundary: c });
    return { ...generateC(boundary, c), program: printC(unit), optimized, concrete };
}

/** Emit a Go program and its generated bindings package. */
export function emitGoBoundarySource(boundary: ValidatedBoundary, options: SourceOptions = {}) {
    if (boundary.profile !== 'go-native')
        throw Error(`Cannot emit Go boundary source for profile ${boundary.profile}`);
    const { optimized, concrete, go } = compileBoundary(boundary, options);
    const file = lowerGo(concrete, { boundary: go });
    return { program: printGo(file), bindings: generateGo(go), optimized, concrete };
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
    const section = boundary.assemblySection?.section;
    const ts = section?.kind === 'ts-node' || section?.kind === 'ts-browser' ? section : undefined;
    const operations = ts?.operations;
    const reference = isReferenceAbi(boundary.abiVersion)
        ? planReferenceBoundary(boundary)
        : undefined;
    // ABI 3 never imports an operations module: the authored host supplies createProgram(operations).
    if (boundary.operations.length && !operations && !reference)
        throw Error('A ts-node assembly with hosted operations must declare an operations module');
    const hostModule =
        operations && boundary.operations.length && !reference
            ? `../${joinRelative(ts.module, operations.replace(/\.tsx?$/, '.js'))}`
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
                  },
              }
            : {}),
        ...(options.optimization !== undefined ? { optimization: options.optimization } : {}),
        ...(options.optimizationMemo !== undefined
            ? { optimizationMemo: options.optimizationMemo }
            : {}),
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
    const program = `// Generated by Laminar's TypeScript platform backend.\n${runtime}\n${lowered.code}${
        referenceSource ? referenceSource.module : ''
    }`;
    return { program, bindings, optimized: lowered.optimized };
}
