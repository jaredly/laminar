/** How Go spells a self tail call: see `backend/imperative/tail-calls.ts`. */
import { isExpr } from '../../backend/imperative/code.ts';
import {
    callArguments,
    flatten,
    loopTailCalls,
    splitTop,
    type TailDialect,
} from '../../backend/imperative/tail-calls.ts';
import type { Statement } from '../../backend/imperative/statements.ts';
import { printGoStatements, type GoFunction } from './syntax.ts';

/** The text between the braces that open at `open`, skipping string and rune literals. */
const closureText = (text: string, open: number): string | undefined => {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
        const c = text[i]!;
        if (c === '"' || c === "'") {
            for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
        } else if (c === '`') {
            i = text.indexOf('`', i + 1);
            if (i < 0) return undefined;
        } else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) return text.slice(open + 1, i);
    }
    return undefined;
};

/** Go declares a throwing call's three results at once, then passes the error on. */
const passedOn: TailDialect['passedOn'] = (before, value) => {
    const raised = /^(\w+)_value$/.exec(value)?.[1];
    if (!raised) return undefined;
    const failure = before.at(-1);
    const direct = before.at(-2);
    const legacy = direct !== undefined && isExpr(direct) && String(direct).startsWith('_, _ = ');
    const count = legacy ? 3 : 2;
    const call = before.at(-count);
    if (call === undefined || !isExpr(call)) return undefined;
    const text = String(call);
    const prefixes = [
        `${raised}_value, ${raised}_error, ${raised}_failed := `,
        `_, ${raised}_error, ${raised}_failed := `,
    ];
    const prefix = prefixes.find((p) => text.startsWith(p));
    if (!prefix) return undefined;
    if (!failure || isExpr(failure) || !('head' in failure)) return undefined;
    if (String(failure.head) !== `if ${raised}_failed`) return undefined;
    const exit = flatten(failure.body);
    if (exit.length !== 1) return undefined;
    const line = isExpr(exit[0]!) ? String(exit[0]) : undefined;
    const parts = line?.startsWith('return ') ? splitTop(line.slice(7)) : [];
    if (parts.length !== 3 || parts[1] !== `${raised}_error` || parts[2] !== 'true')
        return undefined;
    return { rest: before.slice(0, -count), call: text.slice(prefix.length) };
};

/**
 * The variables of a composite literal, each with the path to its field, such as
 * `T{item0: a, item1: U{item0: b}}`; undefined unless every field is a variable of its own,
 * a unit, or another such literal.
 */
const literalParts = (
    text: string,
    path = '',
    parts = new Map<string, string>(),
): Map<string, string> | undefined => {
    const made = /^[A-Za-z_]\w*\{(.*)\}$/s.exec(text);
    if (!made) return undefined;
    for (const field of splitTop(made[1]!)) {
        const entry = /^([A-Za-z_]\w*):\s*(.+)$/s.exec(field);
        if (!entry) return undefined;
        const [, name, value] = entry as unknown as [string, string, string];
        const at = `${path}.${name}`;
        if (value === 'Unit{}') continue;
        if (/^[A-Za-z_]\w*$/.test(value)) {
            if (parts.has(value)) return undefined;
            parts.set(value, at);
        } else if (!literalParts(value, at, parts)) return undefined;
    }
    return parts;
};

const returned: TailDialect['returned'] = (statement) => {
    const spelled = /^return (.+)$/s.exec(statement)?.[1];
    if (spelled === undefined) return undefined;
    // A function that may throw returns its result with no error beside it.
    const parts = splitTop(spelled);
    const value = parts.length === 3 && parts[2] === 'false' ? parts[0]! : spelled;
    if (value === 'Unit{}') return { unit: true };
    if (/^[A-Za-z_]\w*$/.test(value)) return { variable: value };
    const built = literalParts(value);
    return built?.size ? { parts: built } : undefined;
};

/** The text between the parentheses that open at the start of `text`. */
const parenthesized = (text: string): string | undefined => {
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '(') depth++;
        else if (text[i] === ')' && --depth === 0) return text.slice(1, i);
    }
    return undefined;
};

export function loopSelfTailCalls(fn: GoFunction): GoFunction {
    const header = /^func ([A-Za-z_]\w*)(?=\()/.exec(fn.signature);
    // A result may be parenthesized too, so the parameters end where their own do.
    const listed = header && parenthesized(fn.signature.slice(header[0].length));
    if (!header || listed === null || listed === undefined) return fn;
    const name = header[1]!;
    const parameters = splitTop(listed).map((p) => p.split(/\s+/)[0]!);
    if (parameters.includes('environment') || parameters.includes('_')) return fn;

    // A closure that mentions a parameter, or the address of one, could observe the
    // reassignment. A closure that only uses locals is fine: each pass through the loop body
    // declares its own. The address of a local is fine too, since what it points at
    // outlives the pass that declared it.
    const text = printGoStatements(flatten(fn.body)).join('\n');
    if (/\bdefer\s/.test(text)) return fn;
    if (parameters.some((p) => new RegExp(`&\\s*${p}\\b`).test(text))) return fn;
    const mentions = (code: string) => parameters.some((p) => new RegExp(`\\b${p}\\b`).test(code));
    for (const literal of text.matchAll(/\bfunc\s*\(/g)) {
        const open = text.indexOf('{', literal.index);
        if (open < 0 || closureText(text, open) === undefined) return fn;
        if (mentions(closureText(text, open)!)) return fn;
    }

    const reassign = (args: string[]): Statement[] | undefined => {
        if (args.length !== parameters.length) return undefined;
        const changed = parameters.flatMap((p, i) => (args[i] === p ? [] : [[p, args[i]!]]));
        // A parallel assignment evaluates every argument first.
        return changed.length
            ? [`${changed.map(([p]) => p).join(', ')} = ${changed.map(([, a]) => a).join(', ')}`]
            : [];
    };
    const loop = loopTailCalls(fn.body, {
        name,
        returned,
        statementCall: (statement) => statement,
        passedOn,
        passedOnUnit: (before) => {
            const call = before.at(-2);
            const legacy = before.at(-3);
            const raised =
                call !== undefined && isExpr(call)
                    ? /^(?:\w+_value|_), (\w+)_error,/.exec(String(call))?.[1]
                    : undefined;
            const old =
                legacy !== undefined && isExpr(legacy)
                    ? /^(\w+)_value,/.exec(String(legacy))?.[1]
                    : undefined;
            return raised || old ? passedOn(before, `${raised ?? old}_value`) : undefined;
        },
        reassign,
        jump: 'continue',
        loop: 'for',
    });
    return loop ? { signature: fn.signature, body: [loop] } : fn;
}
