/**
 * Compiler entry points for tests that inspect optimized or generated IR from fixtures which
 * predate the removal of the ambient output globals. The bundled display operations are bound
 * as internal service bindings so those fixtures keep their output oracle; production source
 * never resolves `print` or `write`. Explicit platform selections are left alone.
 */
import * as compiler from '../../src/compiler.ts';
import { internalOutputBindings, needsInternalOutput } from './internal-output.ts';

export * from '../../src/compiler.ts';

const dual = (source: string) => /^\s*\/\/\s*laminar: dual/m.test(source);

function optionsFor<T extends { platformSelection?: unknown; serviceBindings?: unknown }>(
    source: string,
    options: T | undefined,
): T {
    const explicitPlatform = options?.platformSelection
        ? (options.platformSelection as { kind?: string }).kind !== 'compatibility'
        : false;
    if (explicitPlatform || options?.serviceBindings || !needsInternalOutput(source))
        return options ?? ({} as T);
    return { ...options, serviceBindings: internalOutputBindings(dual(source)) } as T;
}

export const checkSource: typeof compiler.checkSource = (source, options) =>
    compiler.checkSource(source, optionsFor(source, options));

export const checkSourceWithItems: typeof compiler.checkSourceWithItems = (source, options) =>
    compiler.checkSourceWithItems(source, optionsFor(source, options));

export const compileSource: typeof compiler.compileSource = (source, options) =>
    compiler.compileSource(source, optionsFor(source, options));

export const compileLinear: typeof compiler.compileLinear = (source, options) =>
    compiler.compileLinear(source, optionsFor(source, options));

export const compileLinearWithDiagnostics: typeof compiler.compileLinearWithDiagnostics = (
    source,
    options,
) => compiler.compileLinearWithDiagnostics(source, optionsFor(source, options));

export const compileLibrary: typeof compiler.compileLibrary = (source, options) =>
    compiler.compileLibrary(source, optionsFor(source, options));

export const compileWasmSource: typeof compiler.compileWasmSource = (source, options) =>
    compiler.compileWasmSource(source, optionsFor(source, options));
