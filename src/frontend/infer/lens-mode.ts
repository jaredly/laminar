import type { FnArg, Type } from '../ast.ts';
import {
    FIXED,
    OWN_LENS,
    READ_LENS,
    WRITE_LENS,
    flow,
    type FlowTy,
    type Solver,
    type Ty,
} from '../types.ts';

/**
 * The mode a written lens type has. In dual mode a bare `~A` is read-only, `mut ~A` is a
 * writable borrow and `own ~A` is owned. The pure language keeps its older spelling, which
 * has no read-only lens: `~A` is a writable borrow and `mut ~A` is owned. (`own` is dual-only,
 * which the annotation reports.)
 */
export function annotatedLensMode(
    dual: boolean | undefined,
    access: (Type & { type: 'lens' })['access'],
): Ty {
    if (!dual) return access === 'mut' ? OWN_LENS : WRITE_LENS;
    return access === 'own' ? OWN_LENS : access === 'mut' ? WRITE_LENS : READ_LENS;
}

/** Whether a written lens type is an owned one: `own ~A` in dual mode, `mut ~A` in pure. */
export const writesOwnedLens = (dual: boolean | undefined, t: Type & { type: 'lens' }): boolean =>
    t.access === (dual ? 'own' : 'mut');

/**
 * The mode a lens parameter written `~x`, `mut ~x` or `own ~x` has. The dual-mode desugar
 * decides it, so a parameter of the pure language has no mark and is a writable borrow.
 */
export const parameterLensMode = (a: FnArg): Ty =>
    a.lensMode === 'own' ? OWN_LENS : a.lensMode === 'read' ? READ_LENS : WRITE_LENS;

/** A lens argument of a direct call, as the call sets it up before the callee is matched. */
export type LensActual = {
    read: Ty;
    /** What the callee writes back; fresh until the callee says. */
    replacement: Ty;
    replaceable: Ty | undefined;
    /** The mode the argument is passed as; fresh until the callee says. */
    lensMode: Ty;
    effects: number;
    loc: number;
};

/**
 * The compatibility of a lens argument with the parameter it goes to, as far as a direct call
 * needs it: a writable lens may go where a read-only one is expected, and weakens there. The
 * callee reads through it and cannot write, so the argument is passed as the read-only lens
 * the parameter says, whatever the caller's place is, and the caller's place is left as the
 * call found it.
 *
 * Only a parameter that is already known to be read-only weakens. Nothing here stops a
 * read-only lens going where a writable or owned one is expected, and nothing weakens a lens
 * in a return, a branch join or a function value. The full directional rule belongs here.
 */
export function lensArgument(
    solver: Solver,
    expected: FlowTy | undefined,
    actual: LensActual,
): FlowTy {
    if (expected?.tag === 'flow' && solver.lensMode(expected.lensMode) === 'read') {
        solver.unify(actual.lensMode, READ_LENS, actual.loc);
        solver.unify(actual.replacement, actual.read, actual.loc);
        return flow(actual.read, actual.read, FIXED, READ_LENS, actual.effects);
    }
    return flow(
        actual.read,
        actual.replacement,
        actual.replaceable,
        actual.lensMode,
        actual.effects,
    );
}
