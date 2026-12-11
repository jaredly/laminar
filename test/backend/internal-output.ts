/**
 * The former `print`/`write` bindings, supplied by the test-only legacy platform selection.
 * Low-level linear-IR and backend fixtures whose output is their oracle use this to keep that
 * oracle; production source cannot resolve either name. New tests that need captured output
 * should prefer the in-repo test platform (`test/platforms/test-host.ts`).
 */
import { legacySelection } from '../platforms/legacy-host.ts';
import type { CompilerServiceBindings } from '../../src/runtime-services.ts';

/** Whether a fixture refers to either former output global as a bare name. */
export function needsInternalOutput(source: string): boolean {
    if (/\bfn\s+(?:print|write)\b/.test(source)) return false;
    return /(?<![A-Za-z0-9_.])(?:print|write)(?![A-Za-z0-9_])/.test(source);
}

export function internalOutputBindings(linearTypes = false): CompilerServiceBindings {
    return new Map(
        [...legacySelection(linearTypes).bindings].filter(
            ([name]) => name === 'print' || name === 'write',
        ),
    );
}
