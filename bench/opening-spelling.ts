/**
 * `tea-ui-arms.ts` builds tea-ui sources of an earlier commit with today's compiler. This writes them
 * the way that compiler reads them: the lens, type declaration and `if` spellings have changed.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSource } from '../src/parse.ts';

type Edit = { pos: number; delete: number; insert: string };

const apply = (text: string, edits: Edit[]): string => {
    let out = text;
    for (const e of edits.sort((a, b) => b.pos - a.pos))
        out = out.slice(0, e.pos) + e.insert + out.slice(e.pos + e.delete);
    return out;
};

/** `type A := …` as `type A = …`, `type A = …` as `alias A = …`, and `if c then a` as `if c { a }`. */
const currentSyntax = (text: string): string =>
    braced(
        text
            .replace(/^(\s*)type\b([^=:\n]*) =(?!=)/gm, '$1alias$2 =')
            .replace(/^(\s*type\b[^=:\n]*) :=/gm, '$1 ='),
    );

/** The end of the expression at `start`: where its line, or the bracket around it, ends. */
function expressionEnd(text: string, start: number, stop?: string): number {
    let depth = 0;
    for (let i = start; i < text.length; i++) {
        const char = text[i]!;
        if (depth === 0 && stop !== undefined && text.startsWith(stop, i)) return i;
        if ('([{'.includes(char)) depth++;
        else if (')]}'.includes(char) && depth-- === 0) return i;
        else if (depth === 0 && (char === '\n' || char === ',')) return i;
    }
    return text.length;
}

function braced(text: string): string {
    const found = /\bif ([^\n{]*?) then /.exec(text);
    if (!found) return text;
    const start = found.index + found[0].length;
    /** The branch at `at`, in braces, and where it ends. */
    const branch = (at: number, stop?: string): [string, number] => {
        const end =
            text[at] === '{' ? expressionEnd(text, at + 1) + 1 : expressionEnd(text, at, stop);
        const body = braced(text.slice(at, end));
        return [text[at] === '{' ? body : `{ ${body} }`, end];
    };
    const [yes, yesEnd] = branch(start, ' else ');
    const head = `${text.slice(0, found.index)}if ${found[1]} ${yes}`;
    if (!text.startsWith(' else ', yesEnd)) return head + braced(text.slice(yesEnd));
    const elseStart = yesEnd + ' else '.length;
    // `else if` runs to the end of its own last branch, which may be lines below.
    if (text.startsWith('if ', elseStart)) return `${head} else ${braced(text.slice(elseStart))}`;
    const [no, noEnd] = branch(elseStart);
    return `${head} else ${no}${braced(text.slice(noEnd))}`;
}

/**
 * Sources from before the dual-mode spellings, written the way today's compiler
 * reads them. Every `~A` was writable, so it is `mut ~A`, and `mut ~A` was owned, so it is `own ~A`.
 */
export function fromOpeningSpelling(old: string): string {
    const text = currentSyntax(old);
    const edits: Edit[] = [];
    const change = (loc: number) => {
        // `A/B` is a lens without a `~`, and has the same spelling in both.
        if (text[loc] !== '~') return;
        const word = /mut(\s+)$/.exec(text.slice(0, loc));
        edits.push(
            word
                ? { pos: loc - word[0].length, delete: 3, insert: 'own' }
                : { pos: loc, delete: 0, insert: 'mut ' },
        );
    };
    const walk = (node: unknown): void => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) return node.forEach(walk);
        const n = node as Record<string, any>;
        if (n.type === 'lens' && 'left' in n) change(n.loc);
        if (n.type === 'fn' && Array.isArray(n.args))
            for (const a of n.args) if (a?.pat?.type === 'lens') change(a.pat.loc);
        Object.values(n).forEach(walk);
    };
    for (const item of parseSource(text).items) if (item.kind === 'valid') walk(item.value);
    return apply(text, edits);
}

/** Rewrites every `.lm` file under `root`. */
export function respell(root: string, spelling: (text: string) => string): void {
    const visit = (dir: string): void => {
        for (const name of readdirSync(dir)) {
            const path = join(dir, name);
            if (statSync(path).isDirectory()) visit(path);
            else if (name.endsWith('.lm')) {
                const text = readFileSync(path, 'utf8');
                const respelled = spelling(text);
                if (respelled !== text) writeFileSync(path, respelled);
            }
        }
    };
    visit(root);
}
