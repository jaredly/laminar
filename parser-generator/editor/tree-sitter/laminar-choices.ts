// Ordered choice, measured. The strict matcher takes the first alternative of a rule that matches;
// tree-sitter resolves an ambiguity by dynamic precedence, which only approximates that. This builds
// a debug parser in which every alternative of the source grammar is a node named
// `alt_<Rule>_<rank>`, then compares, over a text, the alternative each tree took with the one the
// strict matcher took for the same rule and the same source range.
//
// What is compared: for each rule and range that the matcher read, the innermost alternative of
// that rule over exactly that range (a pass-through alternative such as `[" " one:Linear]` wraps
// the real one and is not counted). The debug parser needs its own conflict list, because each
// alternative is a rule of its own; it is found by `discoverConflicts` and cached.
//
// The debug parser is not the one that ships, and it has no labels and no flattened lists. So
// `compareNodes` checks the shipped parser too: each alternative with a label that the matcher took
// has to be a node with that name and range in the tree, and the tree may have no other labelled node.
// Alternatives that share a label are told apart by their bindings: the node may have no field that
// the alternative does not bind.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Node, Parser } from 'web-tree-sitter';
import { grammar as strict } from '../../../src/frontend/laminar-parser.ts';
import type { Choice, Pat } from '../../grammar-lexer.ts';
import { readSourceLayout, scanSource } from '../../lexer.ts';
import laminarEditor from '../../../src/frontend/laminar-editor.ts';
import { laminarCstPath, loadGenerated } from './laminar-build.ts';
import { discoverConflicts, emitCst, generatedFiles, syntaxFromCst } from './make.ts';

const root = join(import.meta.dir, '..', '..', '..');

/** A parser in which every source alternative is a visible node, ready to use. */
export async function loadDebugParser(): Promise<Parser> {
    const cst = readFileSync(laminarCstPath, 'utf8');
    const emit = { alternativeNodes: true };
    // The conflicts depend on the grammar text that would be generated with none declared.
    const key = createHash('sha256')
        .update(generatedFiles(cst, { ...laminarEditor, conflicts: [] }, emit)['grammar.js'])
        .digest('hex')
        .slice(0, 16);
    const cache = join(root, 'node_modules', '.cache', 'laminar-tree-sitter', `debug-${key}.json`);
    let conflicts: string[][];
    if (existsSync(cache)) conflicts = JSON.parse(readFileSync(cache, 'utf8'));
    else {
        const report = discoverConflicts(cst, laminarEditor, emit);
        if (report.error) throw new Error(report.error);
        conflicts = report.needed;
        mkdirSync(dirname(cache), { recursive: true });
        writeFileSync(cache, JSON.stringify(conflicts));
    }
    const { parser } = await loadGenerated({
        name: 'laminar-debug',
        meta: { ...laminarEditor, conflicts },
        emit,
    });
    return parser;
}

export type Pick = { rule: string; option: number; start: number; end: number };

/** The innermost choice for each rule and range in the matcher's tree. */
export function strictPicks(text: string): Pick[] | undefined {
    let choice: Choice | undefined;
    try {
        choice = strict.choicesSource('File', readSourceLayout(text).root);
    } catch {
        return undefined;
    }
    if (!choice) return undefined;
    const out = new Map<string, Pick>();
    const walk = (node: Choice) => {
        // Children are visited after the parent, so a nested choice over the same range replaces it.
        out.set(`${node.rule}:${node.loc}:${node.end}`, {
            rule: node.rule,
            option: node.option,
            start: node.loc,
            end: node.end,
        });
        node.children.forEach(walk);
    };
    walk(choice);
    return [...out.values()];
}

const ALT = /^alt_(.+)_(\d+)$/;

/** The innermost alternative node for each rule and range in tree-sitter's tree. */
export function treePicks(rootNode: Node): Pick[] {
    const out = new Map<string, Pick>();
    const walk = (node: Node) => {
        const m = ALT.exec(node.type);
        if (m)
            out.set(`${m[1]}:${node.startIndex}:${node.endIndex}`, {
                rule: m[1],
                option: Number(m[2]),
                start: node.startIndex,
                end: node.endIndex,
            });
        for (const child of node.children) if (child) walk(child);
    };
    walk(rootNode);
    return [...out.values()];
}

export type Disagreement = {
    rule: string;
    start: number;
    end: number;
    strictOption: number;
    treeOption: number;
};

export type Comparison = {
    /** Rule-and-range pairs the matcher read that the tree also has. */
    compared: number;
    agree: number;
    differ: Disagreement[];
    /** Matcher ranges of a rule with no node of that rule over the same range in the tree. */
    missing: Pick[];
};

/** Compare what the matcher chose with what tree-sitter chose, for one text. */
export function compareChoices(text: string, tree: Node): Comparison | undefined {
    const ours = strictPicks(text);
    if (!ours) return undefined;
    const theirs = new Map(treePicks(tree).map((p) => [`${p.rule}:${p.start}:${p.end}`, p]));
    const result: Comparison = { compared: 0, agree: 0, differ: [], missing: [] };
    for (const pick of ours) {
        const other = theirs.get(`${pick.rule}:${pick.start}:${pick.end}`);
        if (!other) {
            result.missing.push(pick);
            continue;
        }
        result.compared++;
        if (other.option === pick.option) result.agree++;
        else
            result.differ.push({
                rule: pick.rule,
                start: pick.start,
                end: pick.end,
                strictOption: pick.option,
                treeOption: other.option,
            });
    }
    return result;
}

/** The labels of the grammar, and what those of statement alternatives name in a flat list. */
function labelTable() {
    const cst = readFileSync(laminarCstPath, 'utf8');
    const { rules, labels } = syntaxFromCst(cst);
    const { statements, nodes } = emitCst(cst, laminarEditor);
    return {
        rules,
        labels: labels ?? {},
        names: new Set(nodes.map((node) => node.label)),
        statements: new Map(statements.map((s) => [`${s.rule}#${s.rank}`, s])),
    };
}
let table: ReturnType<typeof labelTable> | undefined;

/** The names that a pattern binds, in it and in the lists and wrappers inside it. */
function bindingNames(pat: Pat, out = new Set<string>()): Set<string> {
    if ('name' in pat) out.add(pat.name.text);
    if (pat.type === 'wrapper' && pat.child) bindingNames(pat.child, out);
    if (pat.type === 'list' || pat.type === 'many-items')
        pat.items.forEach((item) => bindingNames(item, out));
    return out;
}

/** A labelled node: its name and range, and the fields that it may have. */
type Expected = { key: string; fields: Set<string> };

/** The labelled nodes that the matcher's choices ask for. */
export function expectedNodes(text: string): Expected[] | undefined {
    let choice: Choice | undefined;
    try {
        choice = strict.choicesSource(laminarEditor.entry, readSourceLayout(text).root);
    } catch {
        return undefined;
    }
    if (!choice) return undefined;
    const { rules, labels, statements } = (table ??= labelTable());
    const tokens = scanSource(text).filter(
        (t) =>
            !['whitespace', 'comment', 'doc-comment'].includes(t.kind) &&
            !/^[,;:]$/.test(text.slice(t.start, t.end)),
    );
    const out: Expected[] = [];
    let fields = new Set<string>();
    const node = (label: string | null | undefined, start: number, end: number) => {
        if (label) out.push({ key: `${label}[${start},${end})`, fields });
    };
    const walk = (at: Choice) => {
        const label = labels[at.rule]?.[at.option];
        const pattern = rules[at.rule][at.option];
        fields = bindingNames(pattern);
        const statement = statements.get(`${at.rule}#${at.option}`);
        if (statement) {
            // The matcher's range is the statement and all that follows it. The last choice inside is
            // the rest of the list, so the statement ends with the one before that.
            node(statement.list, at.loc, at.end);
            const start =
                pattern.type === 'wrapper'
                    ? tokens.find((token) => token.start > at.loc)!.start
                    : at.loc;
            node(statement.statement, start, at.children.at(-2)!.end);
        } else if (at.rule === 'LinearInterp') {
            // Its node is the `${...}`, and the matcher's range starts inside it.
            const [value] = at.children;
            const open = tokens.findLast((token) => token.start < value.loc)!;
            const close = tokens.find((token) => token.start >= value.end)!;
            node(label, open.end - 2, close.start + 1);
        } else node(label, at.loc, at.end);
        at.children.forEach(walk);
    };
    walk(choice);
    return out;
}

/** What the labelled nodes of a tree of the shipped parser have too many or too few of. */
export function compareNodes(
    text: string,
    rootNode: Node,
): { compared: number; missing: string[]; extra: string[] } | undefined {
    const expected = expectedNodes(text);
    if (!expected) return undefined;
    const left = new Map<string, Expected[]>();
    for (const node of expected) left.set(node.key, [...(left.get(node.key) ?? []), node]);
    const extra: string[] = [];
    const walk = (node: Node) => {
        if (node.isNamed && table!.names.has(node.type)) {
            const key = `${node.type}[${node.startIndex},${node.endIndex})`;
            const names = node.children.flatMap((_, i) => node.fieldNameForChild(i) ?? []);
            // Two nodes with one name and range are rare, so try each.
            const same = left.get(key) ?? [];
            const at = same.findIndex(({ fields }) => names.every((name) => fields.has(name)));
            if (at >= 0) same.splice(at, 1);
            else extra.push(`${key} ${[...new Set(names)].join(' ')}`);
        }
        for (const child of node.children) if (child) walk(child);
    };
    walk(rootNode);
    const missing = [...left.values()]
        .flat()
        .map(({ key, fields }) => `${key} ${[...fields].join(' ')}`);
    return { compared: expected.length, missing, extra };
}
