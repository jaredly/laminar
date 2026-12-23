import type { FnArg, Lens, Term, Type } from '../ast.ts';
import { vectorImports } from '../normalize-vectors.ts';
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
    /** Set when the argument is a read-only lens, which no callee may write through. */
    readOnly?: boolean;
    loc: number;
};

/**
 * The compatibility of a lens argument with the parameter it goes to, as far as a direct call
 * needs it: a writable lens may go where a read-only one is expected, and weakens there. The
 * callee reads through it and cannot write, so the argument is passed as the read-only lens
 * the parameter says, whatever the caller's place is, and the caller's place is left as the
 * call found it.
 *
 * A read-only argument is read-only wherever it goes. Where the parameter is not known yet,
 * the call is what says so: it takes the lens read-only, and a callee that writes cannot fit.
 * That it may not go to a writable or owned parameter is the call's to refuse, which it does
 * before this, because it can say where.
 *
 * Only a parameter that is already known to be read-only weakens. Nothing weakens a lens
 * in a return, a branch join or a function value. The full directional rule belongs here.
 */
export function lensArgument(
    solver: Solver,
    expected: FlowTy | undefined,
    actual: LensActual,
): FlowTy {
    const mode = expected?.tag === 'flow' ? solver.lensMode(expected.lensMode) : 'unknown';
    if (mode === 'read' || (actual.readOnly && mode === 'unknown')) {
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

/** How a message names the place a lens focuses: `x`, `x.f`, `x[...]`, `f(...)`. */
export function lensName(n: Lens | Term): string {
    if (n.type === 'lens') return lensName(n.lens);
    switch (n.type) {
        case 'id':
            return n.text;
        case 'field':
            return `${lensName(n.target)}.${n.name}`;
        case 'index':
            return `${lensName(n.target)}[...]`;
        case 'apply': {
            const target = n.args.find((a): a is Term & { type: 'lens' } => a.type === 'lens');
            if (n.fn.type === 'id' && n.fn.text === vectorImports.index && target)
                return `${lensName(target.lens)}[...]`;
            return n.fn.type === 'id' ? `${n.fn.text}(...)` : 'this lens';
        }
        default:
            return 'this lens';
    }
}
