import { isExpr } from '@/src/backend/imperative/code.ts';
import type { Locals } from '@/src/backend/imperative/locals.ts';
import { isLocal, isScope, mapScope, visit } from '@/src/backend/imperative/statements.ts';
import type { Statement } from '../syntax.ts';

/** -Wall -Werror rejects unread locals and parameters; mark exactly those as used. */
export function suppressUnused(
    locals: Locals,
    body: Statement[],
    parameters: readonly string[],
): Statement[] {
    const used = locals.reads(body);
    const walk = (array: Statement[]): Statement[] =>
        array.flatMap((s): Statement[] => {
            if (Array.isArray(s)) return [walk(s)];
            if (isLocal(s) && s.kind === 'local' && !used.has(s.name))
                return [s, locals.template`(void)${s.name};`];
            if (isScope(s)) return [mapScope(s, (e) => e, walk)];
            return [s];
        });
    return [
        ...parameters.filter((n) => !used.has(n)).map((n) => locals.template`(void)${n};`),
        ...walk(body),
    ];
}

/**
 * `(void)name;` for each parameter of a helper whose body never reads it, ahead of the body.
 * Helper bodies are text, so a read is a whole-word mention outside a string literal and not
 * after `.` or `->`.
 */
export function markUnusedParameters(body: Statement[], parameters: readonly string[]): void {
    const texts: string[] = [];
    visit(body, (s) => {
        if (isLocal(s)) texts.push(String(s.value ?? ''));
        else if (isExpr(s)) texts.push(String(s));
    });
    const code = texts.join('\n').replace(/"(?:[^"\\]|\\.)*"/g, '""');
    const unused = parameters.filter((n) => !new RegExp(`(?<![.>\\w])${n}\\b`).test(code));
    body.unshift(...unused.map((n) => `(void)${n};`));
}
