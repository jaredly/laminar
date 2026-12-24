import { BackendDiagnostic } from '../backend/target.ts';
import { verifyTypedProgram } from '../typed-ir/verify-ir.ts';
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
    if (graphNodes(input).some((node) => !Object.isFrozen(node)))
        fail('Optimized IR must be immutable');
}
