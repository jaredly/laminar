/**
 * Compiler entry points for tests that inspect optimized or generated IR from fixtures which
 * predate the removal of the ambient output and scheduler globals. The test-only explicit
 * platform selection in `test/platforms/legacy-host.ts` supplies the former bare names and
 * short effect spellings; production checking resolves neither. Callers that pass their own
 * `platformSelection` are left alone.
 */
import * as compiler from '@/src/compiler.ts';
import { legacySelection, needsLegacyBindings } from '../platforms/legacy-host.ts';

export * from '@/src/compiler.ts';

const dual = (source: string) => /^\s*\/\/\s*laminar: dual/m.test(source);

function optionsFor<
    T extends { platformSelection?: unknown; serviceBindings?: unknown; mode?: unknown },
>(source: string, options: T | undefined, linear = false): T {
    if (options?.platformSelection) return options;
    const linearTypes = !linear && (options?.mode === 'dual' || dual(source));
    const merged = { ...(options ?? {}) } as T & { platformSelection?: unknown };
    if (needsLegacyBindings(source)) merged.platformSelection = legacySelection(linearTypes);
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

export const analyzeProgram: typeof compiler.analyzeProgram = (entry, options) =>
    compiler.analyzeProgram(entry, optionsFor(entry.text, options));
