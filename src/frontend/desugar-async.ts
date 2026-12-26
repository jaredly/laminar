import { captureUses } from './captures.ts';
import type { AsyncCall, Id, Lens, Linear, Term } from './ast.ts';
import { shortTry } from './laminar-helpers.ts';
import { taskStart } from './task-library.ts';

/**
 * `async f(a, g(b))` as the lens `Task.start` gives on a task that makes the call:
 *
 *     let $async0 = g(b)
 *     Task.start(fn () { try f(a, $async0) })
 *
 * The caller evaluates the callee and the arguments, in the order a call does, so what they
 * throw is thrown there. An operand that only names, builds or copies something is left in the
 * call, where the closure captures it: that evaluates it too, and an argument that is a function
 * keeps what the callee says of its type. `moves` says whether reading a name empties it, as an
 * operand before one that is evaluated early may then not wait.
 */
export function desugarAsync(
    { call, loc }: Lens & { type: 'async' },
    moves: (name: string) => boolean,
    fresh: () => string,
): Lens {
    const early: { name: string; value: Term }[] = [];
    const operands: Term[] = [callee(call.fn), ...call.args];
    const last = operands.findLastIndex((n) => !inert(n));
    const [head, ...args] = operands.map((n, i): Term => {
        if (i > last || (inert(n) && !uses(n).some(moves))) return n;
        const name = fresh();
        early.push({ name, value: n });
        const id: Id = { type: 'id', text: name, loc: locOf(n, loc) };
        return n.type === 'lens' ? { type: 'lens', lens: id } : id;
    });
    const fn = withCallee(call.fn, head as Linear);
    const work: Linear = {
        type: 'fn',
        args: [],
        body: { ...shortTry(owned({ ...call, fn, args }, fresh()), call.loc), task: true },
        task: true,
        loc,
    };
    const start: Lens = {
        type: 'apply',
        fn: { type: 'id', text: taskStart, loc },
        args: [work],
        loc,
    };
    return early.reduceRight<Lens>(
        (body, { name, value }) => ({
            type: 'let',
            pat: { type: 'id', text: name, loc: locOf(value, loc) },
            value,
            evaluated: true,
            body,
            loc: locOf(value, loc),
        }),
        start,
    );
}

/** What `call` gives, as a value of the task's own to give away, copied if it is shared. */
const owned = (call: Linear & { type: 'apply' }, name: string): Linear => {
    const { loc } = call;
    return {
        type: 'let',
        pat: { type: 'id', text: name, loc },
        value: call,
        evaluated: true,
        body: {
            type: 'apply',
            fn: { type: 'id', text: 'dup', invented: true, loc },
            args: [{ type: 'lens', lens: { type: 'id', text: name, loc } }],
            taken: true,
            loc,
        },
        loc,
    };
};

/** What a call evaluates to know what it calls: of `r.m(x)`, which may be a method, only `r`. */
const callee = (fn: AsyncCall['fn']): Linear => (isMember(fn) ? fn.target : fn);
const withCallee = (fn: AsyncCall['fn'], evaluated: Linear): Linear =>
    isMember(fn) ? { ...fn, target: evaluated } : evaluated;
const isMember = (fn: Linear): fn is Linear & { type: 'field' } => fn.type === 'field';

const locOf = (n: Term, otherwise: number): number =>
    (n.type === 'lens' ? n.lens.loc : n.loc) ?? otherwise;

/** The names whose values `n` reads, and the lenses it hands on. */
function uses(n: Term): string[] {
    const { values, lenses } = captureUses(n, new Set());
    return [...values, ...lenses];
}

/** Whether evaluating `n` runs nothing and cannot fail. */
function inert(n: Term): boolean {
    switch (n.type) {
        case 'lens':
            return n.lens.type === 'id';
        case 'id':
        case 'number':
        case 'bool':
        case 'char':
        case 'fn':
            return true;
        case 'string':
            return !n.interp.length;
        case 'tuple':
        case 'vector':
            return n.items.every(inert);
        case 'constructor':
            return n.args.every(inert);
        case 'record':
            return n.fields.every((f) => inert(f.value));
        default:
            return false;
    }
}
