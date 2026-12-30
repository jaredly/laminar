/**
 * Neither C at `-O0` nor Go eliminates tail calls, so a function that ends by calling itself
 * would grow the stack on every step. This pass turns the recognisable case into a loop: the
 * function body moves into a loop, and each self call in tail position reassigns the
 * parameters and continues. The targets share what counts as a tail call, and each says how
 * it spells one.
 *
 * A call is in tail position when nothing runs between it and the function's `return`:
 * either it assigns the variable the function returns (`v = f(...)` then `return v`), possibly
 * through the variables of enclosing branches (`t = f(...)` in a branch, then `v = t`), or the
 * function returns unit and the call is a statement, or its result is only taken apart into
 * the variables the function puts back together to return. All are checked on the finished
 * statement tree, which has all of the function's cleanup in it, so a call whose result is
 * used, or which is followed by a drop or a restoration, is left alone.
 */
import { isExpr } from './code.ts';
import { isBranch, isLocal, type Block, type Single, type Statement } from './statements.ts';

export type TailDialect = {
    /** The function's own name, as its calls spell it. */
    name: string;
    /**
     * What the function's final statement returns, or undefined if it is not understood.
     * `parts` is a result built from variables, each with the path to where it goes.
     */
    returned: (
        statement: string,
    ) => { variable: string } | { unit: true } | { parts: Map<string, string> } | undefined;
    /** The call a statement makes, if the statement is only that. */
    statementCall: (statement: string) => string | undefined;
    /**
     * A call that may throw, ending `before` and giving the value `value`, whose error is
     * passed on exactly as it is: nothing is unwound or converted on the way. Calling itself
     * like that is still a tail call. Gives the call and the statements ahead of it.
     */
    passedOn: (
        before: Statement[],
        value: string,
    ) => { rest: Statement[]; call: string } | undefined;
    /** A discarded unit result can still have a checked-error pass-through edge. */
    passedOnUnit?: (before: Statement[]) => { rest: Statement[]; call: string } | undefined;
    /**
     * The statements that give the parameters the arguments of the next call, evaluating every
     * argument before replacing any parameter; or undefined if this call has to stay a call.
     */
    reassign: (args: string[]) => Statement[] | undefined;
    /** Whether a statement does nothing, so that a call before it is still the last thing. */
    inert?: (statement: Single) => boolean;
    /** The statement that starts the next pass of the loop. */
    jump: string;
    /** The head of a loop that only `return` leaves. */
    loop: Block['head'];
};

/** Split at commas outside brackets and string or character literals. */
export const splitTop = (text: string): string[] => {
    const parts: string[] = [];
    let depth = 0,
        start = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text[i]!;
        if (c === '"' || c === "'") {
            for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
        } else if (c === '`') i = text.indexOf('`', i + 1);
        else if ('([{'.includes(c)) depth++;
        else if (')]}'.includes(c)) depth--;
        else if (c === ',' && depth === 0) {
            parts.push(text.slice(start, i).trim());
            start = i + 1;
        }
        if (i < 0) return [];
    }
    if (text.slice(start).trim()) parts.push(text.slice(start).trim());
    return parts;
};

/** The arguments of `name(...)` when the whole text is exactly that one call. */
export const callArguments = (text: string, name: string): string[] | undefined => {
    const open = name.length;
    if (!text.startsWith(`${name}(`) || !text.endsWith(')')) return undefined;
    let depth = 0;
    for (let i = open; i < text.length; i++) {
        const c = text[i]!;
        if (c === '"' || c === "'") {
            for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
        } else if (c === '`') i = text.indexOf('`', i + 1);
        else if ('([{'.includes(c)) depth++;
        else if (')]}'.includes(c) && --depth === 0 && i !== text.length - 1) return undefined;
        if (i < 0) return undefined;
    }
    return splitTop(text.slice(open + 1, -1));
};

export const flatten = (list: Statement[]): Single[] =>
    list.flatMap((s) => (Array.isArray(s) ? flatten(s) : [s]));

/** The body as a loop, or undefined if it makes no self call that can become a jump. */
export function loopTailCalls(statements: Statement[], dialect: TailDialect): Block | undefined {
    const body = flatten(statements);
    const last = body[body.length - 1];
    if (last === undefined || !isExpr(last)) return undefined;
    const returned = dialect.returned(String(last));
    if (!returned) return undefined;

    let replaced = 0;
    const jump = (call: string): Statement[] | undefined => {
        const args = callArguments(call, dialect.name);
        const assigned = args && dialect.reassign(args);
        if (!assigned) return undefined;
        replaced++;
        return [...assigned, dialect.jump];
    };
    /**
     * `t = f(...)` and then `a = t.first`, `b = t.second` for exactly the parts of the
     * result, which puts each back where it was.
     */
    const takenApart = (all: Single[], parts: Map<string, string>): Statement[] | undefined => {
        let start = all.length;
        const assigned = new Set<string>();
        let whole: string | undefined;
        while (start > 0) {
            const s = all[start - 1]!;
            if (!isLocal(s) || s.kind !== 'set') break;
            const path = parts.get(s.name);
            const value = String(s.value);
            if (path === undefined || assigned.has(s.name) || !value.endsWith(path)) break;
            const from = value.slice(0, -path.length);
            if (whole !== undefined && from !== whole) break;
            whole = from;
            assigned.add(s.name);
            start--;
        }
        const call = all[start - 1];
        if (assigned.size !== parts.size || !call || !isLocal(call) || call.name !== whole)
            return undefined;
        const before = all.slice(0, start - 1);
        const value = String(call.value);
        const raising = dialect.passedOn(before, value);
        const out = jump(raising ? raising.call : value);
        return out && [...(raising ? raising.rest : before), ...out];
    };
    /** Rewrites the calls that end `list`, which leaves the function's result in `result`. */
    const tail = (list: Statement[], result: NonNullable<typeof returned>): Statement[] => {
        const all = flatten(list);
        let length = all.length;
        while (length && dialect.inert?.(all[length - 1]!)) length--;
        const flat = all.slice(0, length);
        const end = flat[flat.length - 1];
        if (end === undefined) return all;
        const before = flat.slice(0, -1);
        if ('unit' in result) {
            const raising = dialect.passedOnUnit?.(flat);
            const out = raising && jump(raising.call);
            if (out) return [...raising!.rest, ...out];
        }
        if (isExpr(end)) {
            const call = 'unit' in result ? dialect.statementCall(String(end)) : undefined;
            const out = call === undefined ? undefined : jump(call);
            return out ? [...before, ...out] : all;
        }
        if (isLocal(end)) {
            if ('parts' in result) return takenApart(flat, result.parts) ?? all;
            if ('unit' in result || end.name !== result.variable) return all;
            // A branch gives its value to a variable of its own, copied here to the result, which
            // this may declare. An arm that jumps skips the copy, and the others still reach it.
            const branch = before[before.length - 1];
            const copied = String(end.value);
            if (branch && isBranch(branch) && /^[A-Za-z_]\w*$/.test(copied))
                return [...tail(before, { variable: copied }), end];
            // What is declared here has to stay, so only an assignment can become a jump.
            if (end.kind !== 'set') return all;
            const raising = dialect.passedOn(before, String(end.value));
            if (raising) {
                const out = jump(raising.call);
                return out ? [...raising.rest, ...out] : all;
            }
            const out = jump(String(end.value));
            return out ? [...before, ...out] : all;
        }
        if ('head' in end) return all;
        if (end.kind === 'if')
            return [
                ...before,
                { ...end, arms: end.arms.map((a) => ({ ...a, body: tail(a.body, result) })) },
            ];
        return [
            ...before,
            { ...end, cases: end.cases.map((c) => ({ ...c, body: tail(c.body, result) })) },
        ];
    };

    const rewritten = [...tail(body.slice(0, -1), returned), last];
    return replaced ? { head: dialect.loop, body: rewritten } : undefined;
}
