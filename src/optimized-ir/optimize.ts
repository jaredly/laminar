import { verifyIR } from '../verification.ts';
import { verifyTypedProgram } from '../typed-ir/verify-ir.ts';
import { borrowedArms, expandArms } from '../typed-ir/expand-arms.ts';
import type { IRUnit, TypedProgram } from '../typed-ir/typed-ir.ts';
import type { OptimizationMemo } from '../cache-types.ts';
import type { OptimizedProgram, OptimizationOptions } from './optimized-ir.ts';
import { settleBody } from './facts.ts';
import { simplifyUnit } from './simplify.ts';
import { canonicalizeUnitCopyReads } from './copy-read.ts';
import { canonicalizeUnitNativeCalls } from './native.ts';
import { clonePlain, freezeFresh } from './walk.ts';
import { verifyOptimizedProgram } from './verify.ts';

/**
 * One unit prepared: cloned, so the input is never mutated, then run through the passes, which
 * each read that unit alone (see `src/unit-cache.ts`), then frozen whole under verification.
 */
function optimizeUnit(unit: IRUnit, passes: boolean): IRUnit {
    const clone = clonePlain(unit);
    // Not an optimization: from here on, one pattern says what the view of a borrowed match is.
    expandArms(clone, borrowedArms);
    if (passes) {
        // Alias cleanup must precede recognizers so newly direct operations are
        // canonical in this envelope, rather than only on a second optimization.
        simplifyUnit(clone);
        canonicalizeUnitCopyReads(clone);
        canonicalizeUnitNativeCalls(clone);
    }
    return freezeFresh(clone);
}

/**
 * Single preparation boundary. No target-specific options and no input mutation.
 *
 * Units are prepared one at a time, and one the caller's `OptimizationMemo` (`src/unit-cache.ts`)
 * lowered is prepared once: later programs share the result, which nobody may change. Only what
 * is whole-program is made for every program: the clone of everything but the units. Facts are not
 * made here: a backend that reads any asks `factsOf`.
 * Without a memo every unit is prepared fresh. The memo is explicit: nothing global links a unit
 * to the cache that lowered it.
 */
export function optimizeTypedProgram(
    input: TypedProgram,
    options: OptimizationOptions = {},
    optimization?: OptimizationMemo,
): OptimizedProgram {
    if (verifyIR) verifyTypedProgram(input);
    const passes = options.optimize !== false;
    const body: TypedProgram = {
        ...clonePlain({ ...input, units: [] }),
        units: input.units.map((unit) => {
            const build = () => optimizeUnit(unit, passes);
            return optimization ? optimization.optimize(unit, passes, build) : build();
        }),
    };
    const result: OptimizedProgram = {
        format: 'laminar-optimized',
        version: 3,
        body,
        passesEnabled: passes,
    };
    freezeFresh(result);
    settleBody(body);
    if (verifyIR) verifyOptimizedProgram(result);
    return result;
}
export const prepareProgram = optimizeTypedProgram;
