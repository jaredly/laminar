// Node-side composition root for boundary emission. It supplies the host interpreter source read
// from disk and re-exports the shared compile step; phase 6 of
// docs/plans/boundary-target-registry.md will build the default target registry here.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

let cachedInterpreterSource: string | undefined;
/** The dependency-free host adapter interpreter, embedded verbatim in a generated product. */
export function hostInterpreterSource(): string {
    return (cachedInterpreterSource ??= readFileSync(
        fileURLToPath(new URL('./browser-host-interpreter.ts', import.meta.url)),
        'utf8',
    ));
}

export { compileBoundary, type CompiledBoundary } from './backend/boundary-compile.ts';
