// Phase 0 spike: how does the lowered slice recover from damaged input?
//
//   bun spikes/tree-sitter/recovery.ts            (needs slice.ts to have run)
import type { Node } from 'web-tree-sitter';
import { mulberry32 } from '../../parser-generator/editor/tree-sitter/scanner-gen.ts';
import { loadSlice } from './slice-parser.ts';

// Every item here is in the slice, and the items are separated by blank lines.
export const base = `x :: Int

type Pair(a, b) = (a, b)

type Box<a> = {value: Box<a>, count: Int}

fn add(x: Int, y: Int) {
    let z = f(x)(y)
    z
}

fn describe(n) {
    let r = {x: n, y: 3}
    match n {
        Some(v) -> "one \${v} and \${n}!"
        None -> "none"
    }
}

const k = 1

fn bump(r) {
    r.count := r.count
    r
}

fn last(xs) { xs }
`;

const { parser } = await loadSlice();
const topItems = (root: Node) =>
    root.descendantsOfType('TopItem_nxmsct').concat(root.descendantsOfType('TopItem_nxmsct'));
const itemsOf = (root: Node): Node[] => {
    const file = root.child(0);
    if (!file) return [];
    return file.children.filter((c): c is Node => !!c && c.type.startsWith('TopItem'));
};
const clean = (n: Node) => !n.hasError && !n.isMissing;

const originalTree = parser.parse(base)!;
const original = itemsOf(originalTree.rootNode).map((n) => ({
    text: n.text,
    start: n.startIndex,
    end: n.endIndex,
}));
console.log(
    'undamaged parse:',
    originalTree.rootNode.hasError ? 'ERROR' : 'ok',
    original.length,
    'top-level items',
);
void topItems;

type Edit = { name: string; start: number; del: number; ins: string };
const rng = mulberry32(7);
const edits: Edit[] = [];
const closers = [...base].flatMap((c, i) => (')}]'.includes(c) ? [i] : []));
const tokens = [...base.matchAll(/[A-Za-z_][\w']*|[(){}\[\],:=.]|->|::|:=|"[^"]*"/g)].map((m) => ({
    at: m.index!,
    len: m[0].length,
}));
const lines = [...base.matchAll(/^.*$/gm)]
    .map((m) => ({ at: m.index!, len: m[0].length }))
    .filter((l) => l.len > 3);
const pick = <T>(xs: T[]) => xs[Math.floor(rng() * xs.length)];
for (let i = 0; i < 60; i++)
    edits.push({ name: 'delete closer', start: pick(closers), del: 1, ins: '' });
const openers = [...base].flatMap((c, i) => ('([{'.includes(c) ? [i] : []));
for (let i = 0; i < 30; i++)
    edits.push({ name: 'delete opener', start: pick(openers), del: 1, ins: '' });
const words = tokens.filter((t) => /^[A-Za-z_]/.test(base.slice(t.at, t.at + 1)));
const marks = tokens.filter(
    (t) =>
        !/^[A-Za-z_"]/.test(base.slice(t.at, t.at + 1)) &&
        !')}]'.includes(base[t.at]) &&
        !'([{'.includes(base[t.at]),
);
for (let i = 0; i < 80; i++) {
    const t = pick(words);
    edits.push({ name: 'delete word', start: t.at, del: t.len, ins: '' });
}
for (let i = 0; i < 50; i++) {
    const t = pick(marks);
    edits.push({ name: 'delete , : = . ->', start: t.at, del: t.len, ins: '' });
}
for (let i = 0; i < 60; i++) {
    const l = pick(lines);
    const cut = l.at + Math.floor(l.len * (0.3 + rng() * 0.6));
    edits.push({ name: 'half-typed line', start: cut, del: l.at + l.len - cut, ins: '' });
}
for (let i = 0; i < 60; i++)
    edits.push({
        name: 'insert stray token',
        start: pick(tokens).at,
        del: 0,
        ins: pick(['(', ')', '}', '{', ',', ' = ', '::', '"', '$']),
    });
for (let i = 0; i < 40; i++)
    edits.push({
        name: 'truncated prefix',
        start: Math.floor(rng() * base.length),
        del: base.length,
        ins: '',
    });

type Row = {
    n: number;
    hang: number;
    keptAfter: number;
    eligible: number;
    errorBytes: number;
    errorNodes: number;
    maxMs: number;
    withinItem: number;
    allClean: number;
};
const rows = new Map<string, Row>();
for (const edit of edits) {
    const text = base.slice(0, edit.start) + edit.ins + base.slice(edit.start + edit.del);
    const delta = edit.ins.length - edit.del;
    const began = performance.now();
    const tree = parser.parse(text)!;
    const ms = performance.now() - began;
    const row = rows.get(edit.name) ?? {
        n: 0,
        hang: 0,
        keptAfter: 0,
        eligible: 0,
        errorBytes: 0,
        errorNodes: 0,
        maxMs: 0,
        withinItem: 0,
        allClean: 0,
    };
    rows.set(edit.name, row);
    row.n++;
    row.maxMs = Math.max(row.maxMs, ms);
    // A truncated text is judged by the items that lie wholly before the cut.
    const truncated = edit.name === 'truncated prefix';
    const kept = (o: { start: number; end: number }) =>
        truncated ? o.end <= edit.start : o.start >= edit.start + edit.del;
    if (!tree.rootNode.hasError) {
        row.allClean++;
        row.withinItem++;
        row.keptAfter += original.filter(kept).length;
        row.eligible += original.filter(kept).length;
        continue;
    }
    // Error nodes: ERROR spans and MISSING tokens.
    const errors: Node[] = [];
    const walk = (n: Node) => {
        if (n.type === 'ERROR' || n.isMissing) errors.push(n);
        else if (n.hasError) for (const c of n.children) if (c) walk(c);
    };
    walk(tree.rootNode);
    row.errorNodes += errors.length;
    row.errorBytes += errors.reduce((n, e) => n + Math.max(1, e.endIndex - e.startIndex), 0);
    // Local: every error lies inside the item that held the edit (or the blank lines next to it).
    const hit = original.findIndex((o) => edit.start <= o.end && edit.start + edit.del >= o.start);
    const from = original[Math.max(0, hit)]?.start ?? 0;
    const to =
        (original[Math.min(original.length - 1, Math.max(hit, 0) + 1)]?.end ?? text.length) + delta;
    if (
        edit.name !== 'truncated prefix' &&
        errors.every((e) => e.startIndex >= from && e.endIndex <= to)
    )
        row.withinItem++;
    // Items after the edit that come back unchanged and without errors.
    const after = original.filter(kept);
    const now = new Set(
        itemsOf(tree.rootNode)
            .filter(clean)
            .map((n) => n.text),
    );
    row.eligible += after.length;
    row.keptAfter += after.filter((o) => now.has(o.text)).length;
}
for (const [name, r] of rows) {
    const truncated0 = name === 'truncated prefix';
    console.log(
        name.padEnd(20),
        `n=${r.n}`.padEnd(7),
        `parse clean ${r.allClean}`.padEnd(15),
        `errors inside damaged item(s) ${r.withinItem}/${r.n}`.padEnd(40),
        `${truncated0 ? 'earlier' : 'later'} items intact ${r.eligible ? Math.round((100 * r.keptAfter) / r.eligible) : '-'}%`.padEnd(
            24,
        ),
        `avg error bytes ${r.n - r.allClean ? Math.round(r.errorBytes / (r.n - r.allClean)) : 0}`.padEnd(
            22,
        ),
        `max parse ${r.maxMs.toFixed(0)}ms`,
    );
}
