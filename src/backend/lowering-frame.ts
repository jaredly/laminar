import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Statement } from '@/src/backend/imperative/statements.ts';
import type {
    ConcreteBlock,
    ConcreteEach,
    ConcreteElement,
    ConcreteProgram,
} from '@/src/concrete-ir/concrete-ir.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import type { SemanticFlow } from '@/src/frontend/elaborated.ts';
import type { IRFunction, IRUnit, SlotRef } from '@/src/typed-ir/typed-ir.ts';
import { readOnlyLenses, type ReadOnlyLenses } from '@/src/typed-ir/read-only.ts';
import type { Completion, Lens } from '@/src/backend/lens-forward.ts';

/**
 * Per-function bookkeeping every target's block walk shares: which lens values a function
 * returns, what each value's layout and type are, and how a block's cleanup runs. Each
 * target keeps its own instruction dispatch and operand capture; this module only reads and
 * rearranges the state those walks build. `L` is the target's leaf, which is never built here.
 */

/** What the code being lowered only reads: `fn` of `unit`, or its entry without one. */
export const readingOf = (unit: IRUnit, fn: IRFunction | undefined): ReadOnlyLenses =>
    readOnlyLenses(unit, fn?.body ?? unit.entry, fn);

/**
 * Whether the lens that the wrapper `id` gives is only read. The code says so and not the type
 * it is called through, which may be the same for a function that gives a writable one: that
 * one is never of a shared value.
 */
export const givesReadOnly = (program: ConcreteProgram, id: string): boolean => {
    const wrapper = program.wrappers.find((w) => w.id === id);
    if (wrapper?.kind !== 'invoke') return false;
    const code = program.code.find((c) => c.id === wrapper.code);
    const result = program.semantic.program.units
        .find((u) => u.id === code?.unit)
        ?.functions.find((f) => f.id === code?.function)?.type.result;
    return result?.tag === 'flow' && result.lensMode === 'read';
};

/** Mark `id`, a lens value of block `b`, as returned, and the lens values its arms return. */
export const markReturned = (returned: Set<string>, b: ConcreteBlock, id: string): void => {
    returned.add(id);
    const found = b.instructions.find((s) => 'out' in s && s.out.id === id);
    if (found?.op === 'scope') markReturned(returned, found.body, found.body.result);
    else if (found?.op === 'case' || found?.op === 'case-focus')
        found.cases.forEach((a) => markReturned(returned, a.body, a.body.result));
};

/** Whether the callee in `value` takes argument `n` as an owned lens. */
export const movesArgument = (
    outputTypes: Map<string, SemanticFlow>,
    value: string,
    n: number,
): boolean => {
    const t = outputTypes.get(value);
    if (t?.tag !== 'plain' || t.value.tag !== 'fn') return false;
    const argument = t.value.args[n];
    return argument?.tag === 'flow' && argument.lensMode === 'own';
};

/** The number of statements in `s`, counting nested lists as their contents. */
export const countStatements = (s: Statement[]): number =>
    s.reduce<number>((n, x) => n + (Array.isArray(x) ? countStatements(x) : 1), 0);

/** What a pass of a concrete loop is given. */
export const loopElements = (each: ConcreteEach): ConcreteElement[] =>
    each.kind === 'list'
        ? [each.element]
        : [each.key, each.value].filter((part): part is ConcreteElement => !!part);

/** `each` for a target that has refused, by now, a walk over the slots of a table. */
export const listEach = (each: ConcreteEach | undefined) => {
    if (each?.kind === 'table')
        throw new BackendDiagnostic(
            'unsupported-table-loop',
            'A loop over a table was not refused',
        );
    return each;
};

/**
 * Record the layout and type of every value defined in `b` and in the blocks it holds.
 * `onOutput` sees each defined value as it is recorded, for a target that tracks more.
 */
export const indexOutputs = (
    b: ConcreteBlock,
    layouts: Map<string, string>,
    types: Map<string, SemanticFlow>,
    onOutput?: (out: { id: string; type: SemanticFlow }) => void,
): void =>
    b.instructions.forEach((i) => {
        if ('out' in i && i.op !== 'trap') {
            layouts.set(i.out.id, i.out.layout);
            types.set(i.out.id, i.out.type);
        }
        if ('out' in i) onOutput?.(i.out);
        if (i.op === 'loop' && i.each)
            loopElements(i.each).forEach((e) => {
                layouts.set(e.id, e.layout);
                types.set(e.id, e.type);
            });
        if (i.op === 'scope' || i.op === 'loop') indexOutputs(i.body, layouts, types, onOutput);
        if (i.op === 'aslens') indexOutputs(i.cleanup, layouts, types, onOutput);
        if (i.op === 'case' || i.op === 'case-focus')
            i.cases.forEach((a) => indexOutputs(a.body, layouts, types, onOutput));
        if (i.op === 'try') {
            layouts.set(i.caught.id, i.caught.layout);
            indexOutputs(i.body, layouts, types, onOutput);
            indexOutputs(i.handler, layouts, types, onOutput);
        }
    });

/**
 * A borrow: loan `loan` of the unit denotes `lens`. A loan with owners also places its place
 * at the lens view. `unitLoans` is the loans of the unit being lowered.
 */
export const borrowLoan = <V, T extends { view: V }>(
    state: { loans: Map<string, T>; places: Map<string, V> },
    unitLoans: readonly { id: string; place: string; owners?: unknown }[],
    loanId: string,
    lens: T,
    unsupported: (message: string) => never,
): void => {
    const loan = unitLoans.find((l) => l.id === loanId);
    if (!loan) unsupported('Missing loan');
    // Direct subloans retain absolute paths into the original owner.
    // Only computed lenses introduce a new backing place.
    if (loan!.owners) state.places.set(loan!.place, lens.view);
    state.loans.set(loanId, lens);
};

/**
 * A give: the lens leaves its holder (a loan or an owned place) with its pending restoration,
 * and `out` denotes it. Nothing runs here.
 */
export const giveLens = <T>(
    state: { lenses: Map<string, T>; loans: Map<string, T>; held: Map<string, T> },
    out: string,
    from: { loan: string } | { place: string },
    unsupported: (message: string) => never,
): void => {
    const [holder, key] = 'loan' in from ? [state.loans, from.loan] : [state.held, from.place];
    state.lenses.set(out, holder.get(key) ?? unsupported('Missing owned lens'));
    holder.delete(key);
};

/**
 * The lens a block returns once its cleanup is part of it: running it runs the lens's own
 * restoration and then `finish`, unless a forwarding join already ran `finish` in its arms.
 */
export const finishedLens = <L, E extends Expr>(
    lens: Lens<L, E>,
    finish: Completion,
    consumed: Set<Completion>,
): Lens<L, E> => {
    const cleanup = (body: Statement[]) => {
        if (!consumed.has(finish)) finish(body);
    };
    return {
        view: lens.view,
        readOnly: lens.readOnly,
        finish: (body) => {
            lens.finish(body);
            cleanup(body);
        },
        ...(lens.forwarded
            ? {
                  forwarded: {
                      expression: lens.forwarded.expression,
                      rest: (body: Statement[]) => {
                          lens.forwarded!.rest(body);
                          cleanup(body);
                      },
                  },
              }
            : {}),
    };
};

/**
 * The cleanup of block `b`: end the loans it releases and the owned lenses it ends, and
 * `dropPlace` for each place it drops. `unsupported` reports a missing owned lens.
 */
export const blockCleanup = <T extends { finish: Completion }>(
    b: ConcreteBlock,
    owned: { loans: Map<string, T>; held: Map<string, T> },
    dropPlace: (slot: SlotRef, body: Statement[]) => void,
    unsupported: (message: string) => never,
): Completion => {
    return (body) =>
        b.cleanup.forEach((cl) => {
            if (cl.kind === 'release') {
                const lens = owned.loans.get(cl.loan);
                if (lens) lens.finish(body);
            } else if (cl.kind === 'end') {
                (owned.held.get(cl.slot.place) ?? unsupported('Missing owned lens')).finish(body);
            } else if (cl.kind === 'drop-place') {
                dropPlace(cl.slot, body);
            }
        });
};
