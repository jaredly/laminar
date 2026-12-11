/**
 * Compiler entry points for tests that inspect optimized or generated IR from fixtures which
 * predate the removal of the ambient output and scheduler globals. The bundled display
 * operations are bound as internal service bindings so those fixtures keep their output
 * oracle, and the test platform supplies the former bare `spawn`/`sleep`/`chan*` spellings.
 * Production source resolves neither; explicit platform selections are left alone.
 */
import * as compiler from '../../src/compiler.ts';
import { internalOutputBindings, needsInternalOutput } from './internal-output.ts';
import { legacyTaskSelection, needsLegacyTaskBindings } from '../platforms/test-host.ts';

export * from '../../src/compiler.ts';

const dual = (source: string) => /^\s*\/\/\s*laminar: dual/m.test(source);

function optionsFor<T extends { platformSelection?: unknown; serviceBindings?: unknown; mode?: unknown }>(
    source: string,
    options: T | undefined,
    linear = false,
): T {
    const explicitPlatform = options?.platformSelection
        ? (options.platformSelection as { kind?: string }).kind !== 'compatibility'
        : false;
    if (explicitPlatform) return options ?? ({} as T);
    const linearTypes = !linear && (options?.mode === 'dual' || dual(source));
    const merged = { ...(options ?? {}) } as T & {
        serviceBindings?: unknown;
        platformSelection?: unknown;
    };
    if (!merged.serviceBindings && needsInternalOutput(source))
        merged.serviceBindings = internalOutputBindings(linearTypes);
    if (needsLegacyTaskBindings(source))
        merged.platformSelection = legacyTaskSelection(linearTypes);
    return merged as T;
}

export const checkSource: typeof compiler.checkSource = (source, options) =>
    compiler.checkSource(source, optionsFor(source, options));

export const checkSourceWithItems: typeof compiler.checkSourceWithItems = (source, options) =>
    compiler.checkSourceWithItems(source, optionsFor(source, options));

export const compileSource: typeof compiler.compileSource = (source, options) =>
    compiler.compileSource(source, optionsFor(source, options));

export const compileLinear: typeof compiler.compileLinear = (source, options) =>
    compiler.compileLinear(source, optionsFor(source, options, true));

export const compileLinearWithDiagnostics: typeof compiler.compileLinearWithDiagnostics = (
    source,
    options,
) => compiler.compileLinearWithDiagnostics(source, optionsFor(source, options, true));

export const compileLibrary: typeof compiler.compileLibrary = (source, options) =>
    compiler.compileLibrary(source, optionsFor(source, options));

export const compileWasmSource: typeof compiler.compileWasmSource = (source, options) =>
    compiler.compileWasmSource(source, optionsFor(source, options));
