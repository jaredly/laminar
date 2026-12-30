import type { FnArg, Lens, Term, Type } from '../ast.ts';
import { ELEMENT, vectorImports } from '../normalize-vectors.ts';
import type { ReadOnly, View } from './context.ts';
import {
    FIXED,
    TypeDiagnostic,
    OWN_LENS,
    READ_LENS,
    WRITE_LENS,
    flow,
    lensFits,
    type FlowTy,
    type Solver,
    type Ty,
} from '../types.ts';
import { nativeDefinition } from '../../definition-names.ts';

/**
 * The mode a written lens type has: a bare `~A` is read-only, `mut ~A` is a writable borrow
 * and `own ~A` is owned.
 */
export const annotatedLensMode = (access: (Type & { type: 'lens' })['access']): Ty =>
    access === 'own' ? OWN_LENS : access === 'mut' ? WRITE_LENS : READ_LENS;

/**
 * The mode a lens parameter written `~x`, `mut ~x` or `own ~x` has. `desugarPlain`
 * decides it.
 */
export const parameterLensMode = (a: FnArg): Ty =>
    a.lensMode === 'own' ? OWN_LENS : a.lensMode === 'read' ? READ_LENS : WRITE_LENS;

/*
 * Where a lens of one mode may go where another is expected. The rule itself is `lensFits`; it
 * is applied in the places below and nowhere else, and only to modes that are known. A mode that
 * is not is unified, and unifying two known modes is exact.
 */

/** A lens argument of a direct call, as the call sets it up before the callee is matched. */
export type LensActual = {
    read: Ty;
    /** What the callee writes back; fresh until the callee says. */
    replacement: Ty;
    replaceable: Ty | undefined;
    /** The mode the argument is passed as; fresh until the callee says. */
    lensMode: Ty;
    effects: number;
    /** Whether the argument is a read-only lens, which no callee may write through. */
    readOnly: boolean;
    loc: number;
    /** The parameter needs more than a read-only argument gives; returns if it is allowed. */
    refuse: (parameter: 'write' | 'own') => void;
};

/**
 * A lens argument as the parameter it goes to takes it. A writable lens that goes to a
 * read-only parameter is passed as a read-only one, whatever the caller's place is, and the
 * caller's place is left as the call found it.
 *
 * A read-only argument is read-only wherever it goes. Where the parameter is not known yet,
 * the call is what says so: it takes the lens read-only, and a callee that writes cannot fit.
 * Whether a writable argument may move into an owned parameter is not a question of modes, so
 * the call decides it.
 */
export function lensArgument(
    solver: Solver,
    expected: FlowTy | undefined,
    actual: LensActual,
): FlowTy {
    const known = expected?.tag === 'flow' ? solver.lensMode(expected.lensMode) : 'unknown';
    const parameter = known === 'unknown' && actual.readOnly ? 'read' : known;
    if (parameter === 'read') {
        solver.unify(actual.lensMode, READ_LENS, actual.loc);
        solver.unify(actual.replacement, actual.read, actual.loc);
        return flow(actual.read, actual.read, FIXED, READ_LENS, actual.effects);
    }
    if (actual.readOnly && parameter !== 'unknown' && !lensFits('read', parameter))
        actual.refuse(parameter);
    return flow(
        actual.read,
        actual.replacement,
        actual.replaceable,
        actual.lensMode,
        actual.effects,
    );
}

/**
 * A lens position of a function value that is about to be used, left open to become what the
 * use expects where the rule allows it. A function that takes `~A` may be given a writable
 * lens, and the lens of one that gives `mut ~A` may only be read. `takes` is whether lenses go
 * into the function here: its parameters, and the results of the functions it is given.
 *
 * Either way the position is what it was unless the use says otherwise. `settle` checks what
 * follows once it is known: a lens that changes what it focuses on cannot be read-only.
 */
export function openLens(
    solver: Solver,
    t: FlowTy & { tag: 'flow' },
    takes: boolean,
    loc: number,
): { opened: FlowTy; settle: () => void } | undefined {
    solver.settleOpenLens(t, loc);
    const mode = solver.lensMode(t.lensMode);
    if (mode === 'unknown') return undefined;
    const other = takes ? 'write' : 'read';
    if (mode === other || !(takes ? lensFits(other, mode) : lensFits(mode, other)))
        return undefined;
    const opened = flow(
        t.read,
        t.write,
        // A read-only lens is fixed, but a use that writes says for itself what it replaces.
        takes ? solver.fresh() : solver.openMode(t.replaceable),
        solver.openMode(t.lensMode),
        t.effects,
    ) as FlowTy & { tag: 'flow' };
    return {
        opened,
        settle: () => {
            solver.settleOpenLens(opened, loc);
            // One that writes, as it did, is as replaceable as it was.
            if (!takes && solver.lensMode(opened.lensMode) === mode)
                solver.unifyReplaceable(opened.replaceable, t.replaceable, loc);
        },
    };
}

/**
 * The mode of the lens a call gives, where the callee does not say. As in a definition, only
 * a function whose borrowed lenses are all read-only gives a read-only one.
 */
export const calledResultMode = (borrowed: readonly Ty[], solver: Solver): Ty =>
    borrowed.length && borrowed.every((mode) => solver.lensMode(mode) === 'read')
        ? READ_LENS
        : WRITE_LENS;

/**
 * Whether `definition` is `v[i]`, which takes a writable lens and gives one, but only picks a
 * part. The lens it gives may do what the vector's may, so it takes a read-only one too.
 */
export const picksPart = (definition: string | undefined): boolean =>
    definition === nativeDefinition(vectorImports.index);

/** What says that a lens built from `views` is read-only: any part of it that is. */
export const readOnlyPart = (views: readonly View[]): ReadOnly | null =>
    views.find((v) => v.readOnly)?.readOnly ?? null;

/** How a message names the place a lens focuses: `x`, `x.f`, `x[...]`, `f(...)`. */
export function lensName(n: Lens | Term): string {
    if (n.type === 'lens') return lensName(n.lens);
    switch (n.type) {
        case 'id':
            return sharedName(n.text);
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
        case 'let':
            // `normalizeVectors` makes `v[i].x` a view of the element and then its field.
            return n.pat.type === 'id' && n.pat.text.startsWith(ELEMENT)
                ? lensName(n.body)
                : 'this lens';
        default:
            return 'this lens';
    }
}

/** How a message names the binding `name`, which may be one that the compiler made. */
export const placeName = (name: string): string =>
    name.startsWith('%value')
        ? 'the assigned value'
        : name.startsWith('$') && !name.startsWith(ELEMENT)
          ? 'a matched value'
          : `\`${sharedName(name)}\``;

/*
 * A lens of a shared value can only be read. What says so is the binding the value has, so that
 * is what a message names, wherever the lens is written through.
 */

/** The place that a lens of the constant `name` is of: a plain binding of what reading it gives. */
export const constantView = (name: string): string => `${CONSTANT_VIEW}${name}`;
const CONSTANT_VIEW = '$constant ';
/** How a message names the binding `text`, which may be a view of what source names. */
export const sharedName = (text: string): string =>
    text.startsWith(ELEMENT)
        ? sharedName(text.slice(ELEMENT.length))
        : text.startsWith(CONSTANT_VIEW)
          ? text.slice(CONSTANT_VIEW.length)
          : text;
/** Whether the plain binding `text` holds a constant that a lens is made of. */
export const viewsConstant = (text: string): boolean => text.startsWith(CONSTANT_VIEW);

/** A plain binding used as storage that can be written. */
export const plainLens = (name: string, loc: number): TypeDiagnostic =>
    new TypeDiagnostic(
        'plain-lens',
        loc,
        `${name} is not mut, so it can be lent only to be read, not written; declare it \`mut\`, or copy it with \`dup(${name})\``,
    );

/** Why the constant `name` cannot be written or handed out as a place, whole or in part. */
export function notAPlace(name: string, at: { loc: number; end?: number }): TypeDiagnostic {
    const error = new TypeDiagnostic(
        'constant-place',
        at.loc,
        `\`${name}\` is a constant, not a place, so it can be lent only to be read, not written`,
    );
    error.end = at.end;
    error.help.push(`bind it with \`let\` first (\`let mut x = dup(${name})\`), and use that`);
    return error;
}

/**
 * Why the shared value that `readOnly` is a lens of cannot be written, or lent to be: its
 * binding is not one that can. Nothing if the lens is of a parameter.
 */
export const unwritable = ({ name, source }: ReadOnly, loc: number): TypeDiagnostic | undefined =>
    source === 'constant'
        ? notAPlace(name, { loc })
        : source === 'shared'
          ? plainLens(name, loc)
          : undefined;
