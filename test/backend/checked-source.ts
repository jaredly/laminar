/**
 * Compiler entry points for tests that inspect optimized or generated IR from fixtures which
 * predate the removal of the ambient output and scheduler globals. The test-only explicit
 * platform selection in `test/platforms/legacy-host.ts` supplies the former bare names and
 * short effect spellings; production checking resolves neither. Callers that pass their own
 * `platformSelection` are left alone.
 */
import * as compiler from '@/src/compiler.ts';
import { checkTests as baseCheckTests } from '@/src/frontend.ts';
import { runTests as baseRunTests } from '@/src/test-runner.ts';
import { runCompiledTests as baseRunCompiledTests } from '@/src/compiled-test-runner.ts';
import { legacySelection, needsLegacyBindings } from '../platforms/legacy-host.ts';
import { testPlatformSelection } from '../platforms/test-platform.ts';

export * from '@/src/compiler.ts';

const dual = (source: string) => /^\s*\/\/\s*laminar: dual/m.test(source);

function optionsFor<
    T extends {
        platform?: unknown;
        platformSelection?: unknown;
        serviceBindings?: unknown;
        mode?: unknown;
    },
>(source: string, options: T | undefined, linear = false): T {
    const given = options?.platform ?? options?.platformSelection;
    const linearTypes = !linear && (options?.mode === 'dual' || dual(source));
    const merged = { ...(options ?? {}) } as T & {
        platform?: unknown;
        platformSelection?: unknown;
    };
    merged.platform =
        given ??
        (needsLegacyBindings(source) || options?.serviceBindings
            ? legacySelection(linearTypes)
            : testPlatformSelection());
    merged.platformSelection = merged.platform;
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

export const runTests: typeof baseRunTests = (source, options) =>
    baseRunTests(source, optionsFor(source, options));

export const runCompiledTests: typeof baseRunCompiledTests = (source, options) =>
    baseRunCompiledTests(source, optionsFor(source, options));

export const checkTests: typeof baseCheckTests = (source, options) =>
    baseCheckTests(source, optionsFor(source, options));
