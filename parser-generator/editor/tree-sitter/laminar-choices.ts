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
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Node, Parser } from 'web-tree-sitter';
import { grammar as strict } from '../../../src/frontend/laminar-parser.ts';
import type { Choice } from '../../grammar-lexer.ts';
import { readSourceLayout } from '../../lexer.ts';
import laminarEditor from '../../../src/frontend/laminar-editor.ts';
import { laminarCstPath, loadGenerated } from './laminar-build.ts';
import { discoverConflicts, generatedFiles } from './make.ts';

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
