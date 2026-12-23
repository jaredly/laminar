/**
 * The compiler of the commit that opened phase 6 is run against the sources of this checkout.
 * It predates the dual-mode lens spellings (`~A` read-only, `mut ~A` writable, `own ~A`
 * owned), and reads `~A` as writable and `mut ~A` as owned. This writes a copy of dual-mode
 * sources the way it reads them, so that it still sees the programs these tests mean.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSource } from '@/src/parse.ts';

type Edit = { pos: number; delete: number; insert: string };

const apply = (text: string, edits: Edit[]): string => {
    let out = text;
    for (const e of edits.sort((a, b) => b.pos - a.pos))
        out = out.slice(0, e.pos) + e.insert + out.slice(e.pos + e.delete);
    return out;
};

/** The old spelling of every lens in `text`: `mut ~A` loses its `mut`, and `own ~A` is `mut ~A`. */
export function inOpeningSpelling(text: string): string {
    const edits: Edit[] = [];
    const change = (loc: number, access: 'mut' | 'own' | undefined) => {
        if (access === undefined) return;
        const word = /(mut|own)(\s+)$/.exec(text.slice(0, loc));
        if (!word) throw Error(`No \`${access}\` before the lens at ${loc}`);
        const pos = loc - word[0].length;
        edits.push(
            access === 'mut'
                ? { pos, delete: word[0].length, insert: '' }
                : { pos, delete: 3, insert: 'mut' },
        );
    };
    const walk = (node: unknown): void => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) return node.forEach(walk);
        const n = node as Record<string, any>;
        if (n.type === 'lens' && 'left' in n) change(n.loc, n.access);
        if (n.type === 'fn' && Array.isArray(n.args))
            for (const a of n.args)
                if (a?.pat?.type === 'lens')
                    change(a.pat.loc, a.own ? 'own' : a.mut ? 'mut' : undefined);
        Object.values(n).forEach(walk);
    };
    for (const item of parseSource(text).items) if (item.kind === 'valid') walk(item.value);
    return apply(text, edits);
}

/**
 * The other way: sources from before the dual-mode spellings, written the way today's compiler
 * reads them. Every `~A` was writable, so it is `mut ~A`, and `mut ~A` was owned, so it is `own ~A`.
 */
export function fromOpeningSpelling(text: string): string {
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

const done = new Set<string>();

/** Rewrites every `.lm` file under `root`, once, to the spelling the opening commit reads. */
export function openingSpelling(root: string): void {
    if (done.has(root)) return;
    done.add(root);
    respell(root, inOpeningSpelling);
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
