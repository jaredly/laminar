import { verifyIR } from '../verification.ts';
import { verifyTypedProgram } from '../typed-ir/verify-ir.ts';
import type { TypedProgram } from '../typed-ir/typed-ir.ts';
import type { OptimizedProgram, OptimizationOptions } from './optimized-ir.ts';
import { simplifyProgram } from './simplify.ts';
import { canonicalizeCopyReads } from './copy-read.ts';
import { canonicalizeNativeCalls } from './native.ts';
import { graphNodes, indexProgram } from './walk.ts';
import { verifyOptimizedProgram } from './verify.ts';

/** Single preparation boundary. No target-specific options and no input mutation. */
export function optimizeTypedProgram(
    input: TypedProgram,
    options: OptimizationOptions = {},
): OptimizedProgram {
    if (verifyIR) verifyTypedProgram(input);
    // Validate before cloning: structuredClone can silently erase custom prototypes.
    graphNodes(input);
    const body = structuredClone(input);
    if (options.optimize !== false) {
        // Alias cleanup must precede recognizers so newly direct operations are
        // canonical in this envelope, rather than only on a second optimization.
        simplifyProgram(body);
        canonicalizeCopyReads(body);
        canonicalizeNativeCalls(body);
    }
    const result: OptimizedProgram = {
        format: 'laminar-optimized',
        version: 3,
        body,
        passesEnabled: options.optimize !== false,
        facts: indexProgram(body),
    };
    for (const node of graphNodes(result).reverse()) Object.freeze(node);
    if (verifyIR) verifyOptimizedProgram(result);
    return result;
}
export const prepareProgram = optimizeTypedProgram;
