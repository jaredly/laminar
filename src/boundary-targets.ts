// Node-side composition root for boundary emission (docs/plans/boundary-target-registry.md).
// It builds the default target registry from the backend-owned targets, supplies the host
// interpreter source read from disk, and re-exports the shared compile step. This is the only
// Node-side module that knows every backend; `src/boundary/` itself imports none of them.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cBoundaryTarget } from './backends/c/boundary.ts';
import { goBoundaryTarget } from './backends/go/boundary.ts';
import { createBoundaryTargets, type BoundaryTargets } from './boundary/target.ts';
import { tsBoundaryTarget } from './backends/ts/boundary.ts';
import { wasmBoundaryTarget } from './backends/wasm/boundary.ts';

let cachedInterpreterSource: string | undefined;
/** The dependency-free host adapter interpreter, embedded verbatim in a generated product. */
export function hostInterpreterSource(): string {
    return (cachedInterpreterSource ??= readFileSync(
        fileURLToPath(new URL('./browser-host-interpreter.ts', import.meta.url)),
        'utf8',
    ));
}

/** The default profile registry covering every shipped backend target. */
export const defaultBoundaryTargets: BoundaryTargets = createBoundaryTargets([
    cBoundaryTarget,
    goBoundaryTarget,
    wasmBoundaryTarget,
    tsBoundaryTarget,
]);

export { compileBoundary, type CompiledBoundary } from './backend/boundary-compile.ts';
