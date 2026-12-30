import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Statement } from '@/src/backend/imperative/statements.ts';
import type { LayoutLookup } from '@/src/backend/lens-storage.ts';
import type { Cell, Data, Storage, View } from '@/src/backend/storage.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { borrowedCompletionOrder } from '@/src/typed-ir/place-semantics.ts';
import type { ConcreteInstruction } from '@/src/concrete-ir/concrete-ir.ts';

/** What runs to end a lens, or the rest of a block, into `body`. */
export type Completion = (body: Statement[]) => void;

/** What ends the lens made for argument `index` of a call. */
export type ArgumentCompletion = { index: number; finish: Completion };

/**
 * What ends the lenses that a call was lent, each part last argument first: all of them, for a
 * call that threw or gave a plain value; those that a lens result releases, which end as it is
 * returned; and those that it keeps borrowed, which end with it.
 */
export function splitCompletions(
    finishes: readonly ArgumentCompletion[],
    released: readonly number[] = [],
): { all: Completion; released: Completion; retained: Completion } {
    const ordered = borrowedCompletionOrder(finishes);
    const run =
        (some: readonly ArgumentCompletion[]): Completion =>
        (body) =>
            some.forEach((one) => one.finish(body));
    return {
        all: run(ordered),
        released: run(ordered.filter((one) => released.includes(one.index))),
        retained: run(ordered.filter((one) => !released.includes(one.index))),
    };
}

/**
 * Which incoming lenses to write back. The caller ends a `released` one as the call returns, so it
 * is written back before the returned lens is, and what that lens runs writes only the `kept` ones.
 * A call that throws, or gives a plain value, writes back all of them.
 */
export type WrittenParameters = 'all' | 'kept' | 'released';

export const writtenBack = <P extends { released: boolean }>(
    parameters: readonly P[],
    which: WrittenParameters,
): P[] =>
    which === 'all'
        ? [...parameters]
        : parameters.filter((p) => p.released === (which === 'released'));

/**
 * A lens the function holds. `forwarded`: the lens is an existing runtime lens whose
 * restoration is entirely its own callback or direct write. `rest` is what must still run
 * after it (argument backing, block cleanup); a function may return it as is when `rest`
 * emits nothing. `E` is how the target spells the lens expression.
 */
export type Lens<L, E extends Expr = Expr> = {
    view: View<L>;
    finish: Completion;
    /**
     * It is only read (`readOnlyLenses`), and may be of a shared value. Its `finish` runs what
     * its producer left to run, and never writes what it focuses.
     */
    readOnly?: boolean;
    forwarded?: { expression: E; rest: Completion };
};

/**
 * How a lens-valued case can return its arm's lens as a runtime lens, so the function
 * returns whichever arm ran with no selector and no copied contents: `struct` when the
 * arm already is one (a call result, or a pointer into storage that outlives the frame)
 * and nothing else has to run, or `closure` when the arm's own restoration, the
 * enclosing cleanup and the incoming lenses' write-back become its callback. `after` is
 * the storage state once the arm's restoration has run.
 */
export type ForwardPlan<L> = {
    kind: 'struct' | 'closure';
    expression?: Expr;
    after: Map<Cell<L>, Data<L>>;
};

/** An instruction that defines a value: the rest are handled where the block is walked. */
export type Lowerable = Exclude<ConcreteInstruction, { op: 'bind' | 'borrow' | 'trap' | 'give' }>;

/** What the trial reads of the function being lowered. */
export type ForwardDeps<L extends { layout: string; address?: Expr; heap?: boolean }> = {
    storage: Pick<Storage<L>, 'snapshot' | 'reset' | 'get' | 'put'>;
    layout: LayoutLookup;
    /** The lenses this function was handed, which are written back when it ends. */
    parameters: { expression: Expr; layout: string; view: View<L> }[];
    /** Cleanup of the blocks being lowered whose result is the function's returned lens. */
    enclosingFinishes: Completion[];
    /** The view of an incoming lens as it was passed. */
    incoming: (expression: Expr, id: string) => View<L>;
    count: (s: Statement[]) => number;
};

/** The three spellings a target gives the trial. */
export type ForwardDialect = {
    /** A runtime lens of layout `id` that reads through `address` and restores nothing. */
    directLens: (id: string, address: Expr) => Expr;
    /**
     * The incoming lenses' write-back, written straight into `body`. A target whose own
     * flush queues a deferred write-back must not use it: a trial must leave nothing behind.
     */
    flushTrial: (body: Statement[]) => void;
    /** Take a mark of the target's own bookkeeping; the result puts it back. */
    mark: () => () => void;
};

/**
 * Run `rest` and the incoming lenses' write-back into a scratch body, then put storage back
 * (and whatever else `dialect.mark` saved). Whether the trial emitted nothing is `true`; a
 * state too early to restore is `false`.
 */
export const quiet = <L extends { layout: string; address?: Expr; heap?: boolean }>(
    deps: ForwardDeps<L>,
    dialect: ForwardDialect,
    rest: Completion,
): boolean => {
    const saved = deps.storage.snapshot(),
        unmark = dialect.mark();
    const trial: Statement[] = [];
    try {
        rest(trial);
        dialect.flushTrial(trial);
    } catch (error) {
        if (error instanceof BackendDiagnostic) return false;
        throw error;
    } finally {
        deps.storage.reset(saved);
        unmark();
    }
    return deps.count(trial) === 0;
};

/**
 * Whether a lens-valued case's arm can return its lens as a runtime lens, and how. The arm's
 * restoration, the enclosing cleanup and the incoming lenses' write-back are tried into
 * scratch bodies, then storage is put back; the plan records the states they reached.
 */
export const forwardable = <L extends { layout: string; address?: Expr; heap?: boolean }>(
    deps: ForwardDeps<L>,
    dialect: ForwardDialect,
    lens: Lens<L>,
    arm: { restored?: unknown[] },
    /** The layout of the arm's lens. */
    id: string,
    /** The layout of the case's lens, which can be another where one of its arms is scattered. */
    whole: string = id,
): ForwardPlan<L> | undefined => {
    const { storage, layout, parameters, enclosingFinishes, incoming, count } = deps;
    if (arm.restored?.length) return undefined;
    // An incoming lens that changes type has no live form to restore it to.
    if (parameters.some((p) => layout(p.layout).fields.some((f) => f.name === 'replacement')))
        return undefined;
    const saved = storage.snapshot(),
        unmark = dialect.mark();
    const l = layout(id),
        input = l.fields.find((f) => f.name === 'read');
    let silent: boolean, afterEnclosing: Map<Cell<L>, Data<L>>, afterFlush: Map<Cell<L>, Data<L>>;
    try {
        const trial: Statement[] = [];
        (lens.forwarded ? lens.forwarded.rest : lens.finish)(trial);
        const enclosing: Statement[] = [];
        for (let k = enclosingFinishes.length - 1; k >= 0; k--) enclosingFinishes[k]!(enclosing);
        afterEnclosing = storage.snapshot();
        const flushed: Statement[] = [];
        dialect.flushTrial(flushed);
        silent = count(trial) === 0 && count(enclosing) === 0 && count(flushed) === 0;
        // The write-back is part of the arm's own restoration when it runs from a
        // callback; the model then sees the incoming lenses as live again.
        parameters.forEach((p) =>
            storage.put(p.view, storage.get(incoming(p.expression, p.layout))),
        );
        afterFlush = storage.snapshot();
    } catch (error) {
        // Storage this early in the function may not be restorable yet.
        if (error instanceof BackendDiagnostic) return undefined;
        throw error;
    } finally {
        storage.reset(saved);
        unmark();
    }
    const d = lens.forwarded ? undefined : storage.get(lens.view);
    // A lens laid out another way than the case's has to be built again, in the case's layout.
    if (silent && id === whole) {
        if (lens.forwarded)
            return {
                kind: 'struct',
                expression: lens.forwarded.expression,
                after: afterEnclosing,
            };
        if (
            !l.fields.some((f) => f.name === 'replacement') &&
            input?.kind === 'pointer' &&
            input.layout &&
            d &&
            !Array.isArray(d) &&
            d.address &&
            d.heap &&
            d.layout === input.layout
        )
            return {
                kind: 'struct',
                expression: dialect.directLens(id, d.address),
                after: afterEnclosing,
            };
    }
    // Otherwise the arm's own restoration, the enclosing cleanup and the incoming lenses'
    // write-back all run from the callback of a struct built here.
    return { kind: 'closure', after: afterFlush };
};
