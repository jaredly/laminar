import { BackendDiagnostic } from '../backend/target.ts';
import { verifyTypedProgram } from '../typed-ir/verify-ir.ts';
import { verifyIR } from '../verification.ts';
import { graphNodes } from './walk.ts';
import type { OptimizedProgram } from './optimized-ir.ts';

/** Facts are not checked here: `factsOf` derives them from this body, so none can be stale. */
export function verifyOptimizedProgram(input: OptimizedProgram): void {
    const fail = (message: string): never => {
        throw new BackendDiagnostic('invalid-optimized-ir', message);
    };
    if (input.format !== 'laminar-optimized' || input.version !== 3)
        fail('Unsupported optimized IR format/version');
    verifyTypedProgram(input.body);
    if (typeof input.passesEnabled !== 'boolean') fail('Missing optimization policy');
    // Only under verification does the optimizer freeze what it makes. `graphNodes` also refuses
    // anything but plain objects and arrays, in every run.
    const nodes = graphNodes(input);
    if (verifyIR && nodes.some((node) => !Object.isFrozen(node)))
        fail('Optimized IR must be immutable');
}
