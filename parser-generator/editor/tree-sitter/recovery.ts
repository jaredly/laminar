// How well a parser recovers from damaged input, for a file of top-level items. Measurement code
// shared by `measure.ts` and the tests; see docs/plans/tree-sitter-generation-plan.md (Phase 0 and
// Phase 5 results) for what the numbers mean.
//
// One edit is made to the text at a time (delete a closer, an opener, a word, a mark, the end of a
// line, insert a stray token, or truncate), and the parse of the damaged text is judged by the
// top-level items that the edit did not touch: an item is kept if it is still a top-level node of
// its own, over the same text and with no error in it. An item that ends up inside the damaged one,
// or inside an ERROR, is lost. The same judgement applies to any parser whose top-level items are
// children of the root, which is what lets a JavaScript grammar serve as a control.
import type { Node, Parser } from 'web-tree-sitter';
import { mulberry32 } from './scanner-gen.ts';

export type Range = { start: number; end: number };

/** The top-level items of a tree: named children of the root that have parts and no error. */
const topItems = (root: Node): Range[] =>
    root.children
        .filter((node): node is Node => !!node && node.isNamed && node.childCount > 0)
        .filter((node) => node.type !== 'ERROR' && !node.hasError)
        .map((node) => ({ start: node.startIndex, end: node.endIndex }));

/**
 * Make the items of the entry rule nodes, in the text of a generated grammar.js. The rules are
 * hidden, so the root's children are otherwise the tokens. An alias does not change the parser.
 */
export function showItems(grammarJs: string, entry: string): string {
    const start = grammarJs.indexOf(`        _${entry}__all: `);
    const end = grammarJs.indexOf('\n        _', start + 1);
    if (start < 0 || end < 0) throw new Error(`no rule for ${entry}`);
    return (
        grammarJs.slice(0, start) +
        grammarJs
            .slice(start, end)
            .replace(/\$\._[A-Z]\w*/g, (ref) => `alias(${ref}, $.top_item)`) +
        grammarJs.slice(end)
    );
}

type Edit = { kind: string; start: number; del: number; ins: string };

/** The edits of the phase 0 spike, from one seed, so that the numbers stay comparable. */
export function makeEdits(base: string, seed = 7): Edit[] {
    const rng = mulberry32(seed);
    const pick = <T>(xs: T[]) => xs[Math.floor(rng() * xs.length)];
    const closers = [...base].flatMap((c, i) => (')}]'.includes(c) ? [i] : []));
    const openers = [...base].flatMap((c, i) => ('([{'.includes(c) ? [i] : []));
    const tokens = [...base.matchAll(/[A-Za-z_][\w']*|[(){}\[\],:=.]|->|::|:=|"[^"]*"/g)].map(
        (m) => ({ at: m.index!, len: m[0].length }),
    );
    const lines = [...base.matchAll(/^.*$/gm)]
        .map((m) => ({ at: m.index!, len: m[0].length }))
        .filter((l) => l.len > 3);
    const words = tokens.filter((t) => /^[A-Za-z_]/.test(base[t.at]));
    const marks = tokens.filter(
        (t) =>
            !/^[A-Za-z_"]/.test(base[t.at]) &&
            !')}]'.includes(base[t.at]) &&
            !'([{'.includes(base[t.at]),
    );
    const edits: Edit[] = [];
    for (let i = 0; i < 60; i++)
        edits.push({ kind: 'delete closer', start: pick(closers), del: 1, ins: '' });
    for (let i = 0; i < 30; i++)
        edits.push({ kind: 'delete opener', start: pick(openers), del: 1, ins: '' });
    for (let i = 0; i < 80; i++) {
        const t = pick(words);
        edits.push({ kind: 'delete word', start: t.at, del: t.len, ins: '' });
    }
    for (let i = 0; i < 50; i++) {
        const t = pick(marks);
        edits.push({ kind: 'delete , : = . ->', start: t.at, del: t.len, ins: '' });
    }
    for (let i = 0; i < 60; i++) {
        const l = pick(lines);
        const cut = l.at + Math.floor(l.len * (0.3 + rng() * 0.6));
        edits.push({ kind: 'half-typed line', start: cut, del: l.at + l.len - cut, ins: '' });
    }
    for (let i = 0; i < 60; i++)
        edits.push({
            kind: 'insert stray token',
            start: pick(tokens).at,
            del: 0,
            ins: pick(['(', ')', '}', '{', ',', ' = ', '::', '"', '$']),
        });
    for (let i = 0; i < 40; i++)
        edits.push({
            kind: 'truncated prefix',
            start: Math.floor(rng() * base.length),
            del: base.length,
            ins: '',
        });
    return edits;
}

/** Every ERROR or MISSING node of a tree, as a source range. */
function errorRanges(node: Node, out: Range[] = []): Range[] {
    if (node.type === 'ERROR' || node.isMissing)
        out.push({ start: node.startIndex, end: Math.max(node.endIndex, node.startIndex + 1) });
    else if (node.hasError) for (const child of node.children) if (child) errorRanges(child, out);
    return out;
}

export type RecoveryRow = {
    kind: string;
    edits: number;
    /** Parses with no error at all (the edit made another valid file, or none). */
    clean: number;
    /** Items that the edit did not touch, and how many of them are still top-level items. */
    eligible: number;
    kept: number;
    /** Parses whose errors all lie in the damaged item or the one after it. */
    local: number;
    maxMs: number;
};

/** Add up the rows of several files. */
export function addRows(all: RecoveryRow[][]): RecoveryRow[] {
    const sums = new Map<string, RecoveryRow>();
    for (const row of all.flat()) {
        const sum = sums.get(row.kind);
        if (!sum) {
            sums.set(row.kind, { ...row });
            continue;
        }
        for (const key of ['edits', 'clean', 'eligible', 'kept', 'local'] as const)
            sum[key] += row[key];
        sum.maxMs = Math.max(sum.maxMs, row.maxMs);
    }
    return [...sums.values()];
}

export function measureRecovery(parser: Parser, base: string): RecoveryRow[] {
    const items = topItems(parser.parse(base)!.rootNode);
    const rows = new Map<string, RecoveryRow>();
    for (const edit of makeEdits(base)) {
        const text = base.slice(0, edit.start) + edit.ins + base.slice(edit.start + edit.del);
        const delta = edit.ins.length - edit.del;
        const row = rows.get(edit.kind) ?? {
            kind: edit.kind,
            edits: 0,
            clean: 0,
            eligible: 0,
            kept: 0,
            local: 0,
            maxMs: 0,
        };
        rows.set(edit.kind, row);
        row.edits++;
        const began = performance.now();
        const tree = parser.parse(text)!;
        row.maxMs = Math.max(row.maxMs, performance.now() - began);
        const truncated = edit.kind === 'truncated prefix';
        // Untouched items: after the edit, or (for a truncation) wholly before the cut.
        const untouched = items
            .filter((item) =>
                truncated ? item.end <= edit.start : item.start >= edit.start + edit.del,
            )
            .map((item) =>
                truncated ? item : { start: item.start + delta, end: item.end + delta },
            );
        row.eligible += untouched.length;
        if (!tree.rootNode.hasError) {
            row.clean++;
            row.local++;
            row.kept += untouched.length;
            tree.delete();
            continue;
        }
        const errors = errorRanges(tree.rootNode);
        const now = new Set(topItems(tree.rootNode).map((item) => `${item.start}:${item.end}`));
        row.kept += untouched.filter((item) => now.has(`${item.start}:${item.end}`)).length;
        const hit = items.findIndex((o) => edit.start <= o.end && edit.start + edit.del >= o.start);
        const from = items[Math.max(0, hit)]?.start ?? 0;
        const to =
            (items[Math.min(items.length - 1, Math.max(hit, 0) + 1)]?.end ?? text.length) + delta;
        if (!truncated && errors.every((e) => e.start >= from && e.end <= to)) row.local++;
        // The trees live in the memory of the wasm module, which many files would fill.
        tree.delete();
    }
    return [...rows.values()];
}

export const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '-');
