// Node-side composition root for boundary emission (docs/done/boundary-target-registry.md).
// It builds the default target registry from the backend-owned targets, supplies the host
// interpreter source read from disk, and re-exports the shared compile step. This is the only
// Node-side module that knows every backend; `src/boundary/` itself imports none of them.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cAssemblyDriver } from './backends/c/assembly.ts';
import { cBoundaryTarget } from './backends/c/boundary.ts';
import { goAssemblyDriver } from './backends/go/assembly.ts';
import { goBoundaryTarget } from './backends/go/boundary.ts';
import { createAssemblyDrivers, type AssemblyDrivers } from './backend/boundary-assemble.ts';
import { createBoundaryTargets, type BoundaryTargets } from './boundary/target.ts';
import { temporaryAssemblyDrivers } from './boundary/assemble/drivers.ts';
import { tsBoundaryTarget } from './backends/ts/boundary.ts';
import { wasmAssemblyDriver } from './backends/wasm/assembly.ts';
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

/**
 * The default assembly driver registry. The C driver is backend-owned; phases 4 of
 * docs/plans/boundary-assembly-drivers.md replaces the remaining temporary in-assembly drivers
 * with backend-owned drivers imported here.
 */
export const defaultAssemblyDrivers: AssemblyDrivers = createAssemblyDrivers([
    cAssemblyDriver,
    goAssemblyDriver,
    wasmAssemblyDriver,
    ...temporaryAssemblyDrivers,
]);

export { compileBoundary, type CompiledBoundary } from './backend/boundary-compile.ts';
