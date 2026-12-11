/**
 * The bundled display operation, bound under its former source names for tests that inspect
 * generated IR or cleanup output. Production source cannot resolve `print` or `write`; they
 * survive only as internal compatibility plumbing until Stage 5. Tests that only need captured
 * output should prefer the in-repo test platform (`test/platforms/test-host.ts`); this helper
 * keeps low-level backend and linear-IR fixtures whose output is the oracle honest without
 * reaching for an example platform.
 */
import { bundledPlatformSelection } from '../../src/compatibility-platform.ts';
import type { CompilerServiceBindings } from '../../src/runtime-services.ts';

/** Whether a fixture refers to either former output global as a bare name. */
export function needsInternalOutput(source: string): boolean {
    if (/\bfn\s+(?:print|write)\b/.test(source)) return false;
    return /(?<![A-Za-z0-9_.])(?:print|write)(?![A-Za-z0-9_])/.test(source);
}

export function internalOutputBindings(linearTypes = false): CompilerServiceBindings {
    return new Map(
        [...bundledPlatformSelection(linearTypes).bindings].filter(
            ([name]) => name === 'print' || name === 'write',
        ),
    );
}
