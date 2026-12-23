// Test and measurement support: the roles that an editor gives to a text by `highlights.scm`, a
// comparison of them with the web highlighter's, and how much of them survives damage to the text.
import type { Parser, Query, Tree } from 'web-tree-sitter';
import { highlightSource } from '../../../src/highlight.ts';
import type { HighlightRole } from '../../highlight-metadata.ts';
import { editorNames } from '../roles.ts';
import { makeEdits } from './recovery.ts';

const roleOfCapture = new Map(
    Object.entries(editorNames).map(([role, names]) => [names.capture, role as HighlightRole]),
);

/** Zed's limit on the matches in progress. A query that needs more loses captures there. */
const MATCH_LIMIT = 64;

/**
 * The role of each UTF-16 unit of the text, or undefined where no capture holds it.
 *
 * This follows Zed (`BufferChunks::next` in crates/language/src/buffer.rs, read 2026-12-23): it takes
 * the captures in the order that tree-sitter's cursor gives them, and keeps a stack. The last capture on the stack colors the text, and captures leave the stack from the top
 * when they end. `query.captures` runs the same C function as Zed's cursor, so the order is the real
 * one. An editor that lets the first pattern win would show something else.
 */
export function editorRoles(
    query: Query,
    tree: Tree,
    length: number,
): (HighlightRole | undefined)[] {
    const captures = query.captures(tree.rootNode, { matchLimit: MATCH_LIMIT });
    if (query.didExceedMatchLimit()) throw new Error('the query exceeds the match limit of Zed');
    const roles = new Array<HighlightRole | undefined>(length).fill(undefined);
    const stack: { end: number; role: HighlightRole }[] = [];
    let next = 0;
    for (let at = 0; at < length; at++) {
        while (stack.length && stack.at(-1)!.end <= at) stack.pop();
        for (; next < captures.length && captures[next].node.startIndex <= at; next++) {
            const { name, node } = captures[next];
            const role = roleOfCapture.get(name);
            if (!role) throw new Error(`the capture @${name} is not in the role table`);
            stack.push({ end: node.endIndex, role });
        }
        // An empty node, such as a missing one, has nothing to color.
        while (stack.length && stack.at(-1)!.end <= at) stack.pop();
        roles[at] = stack.at(-1)?.role;
    }
    return roles;
}

export type SpanDifference = {
    start: number;
    end: number;
    text: string;
    web: HighlightRole;
    /** The role in the editor, or `mixed` where it is not one role over all of the span. */
    editor: HighlightRole | 'mixed' | 'none';
};

/** Compare every span of the web highlighter with the roles of an editor. */
export function compareHighlights(
    query: Query,
    tree: Tree,
    text: string,
): { spans: number; differences: SpanDifference[] } {
    const { spans, grammarComplete } = highlightSource(text);
    if (!grammarComplete) throw new Error('the web highlighter ran out of its budget');
    const roles = editorRoles(query, tree, text.length);
    const differences: SpanDifference[] = [];
    for (const { start, end, role } of spans) {
        const seen = new Set(roles.slice(start, end));
        if (seen.size === 1 && seen.has(role)) continue;
        const [only] = seen;
        const editor = seen.size > 1 ? 'mixed' : (only ?? 'none');
        differences.push({ start, end, text: text.slice(start, end), web: role, editor });
    }
    return { spans: spans.length, differences };
}

/** For one kind of damage, the top-level items that it did not touch, and how many look the same. */
export type HighlightRecoveryRow = { kind: string; items: number; same: number };

/**
 * Damage a file with the edits of recovery.ts, one at a time, and count the top-level items away from
 * the edit whose highlighting is still exactly what it was. (After a truncation, those before it.)
 * This is more forgiving than the count of items that recovery.ts makes, since most tokens keep their
 * role wherever they are.
 */
export function measureHighlightRecovery(
    parser: Parser,
    query: Query,
    bases: readonly string[],
): HighlightRecoveryRow[] {
    const rows = new Map<string, HighlightRecoveryRow>();
    for (const base of bases) {
        const intact = parser.parse(base)!;
        const before = editorRoles(query, intact, base.length);
        const items = intact.rootNode.children
            .filter((node) => node?.isNamed && node.childCount > 0)
            .map((node) => ({ start: node!.startIndex, end: node!.endIndex }));
        intact.delete();
        for (const edit of makeEdits(base)) {
            const editEnd = edit.start + edit.del;
            const text = base.slice(0, edit.start) + edit.ins + base.slice(editEnd);
            const tree = parser.parse(text)!;
            const after = editorRoles(query, tree, text.length);
            tree.delete();
            const row = rows.get(edit.kind) ?? { kind: edit.kind, items: 0, same: 0 };
            rows.set(edit.kind, row);
            for (const { start, end } of items) {
                if (end >= edit.start && start <= editEnd) continue;
                const shift = start > editEnd ? edit.ins.length - edit.del : 0;
                row.items++;
                if (sameRoles(base, before, after, start, end, shift)) row.same++;
            }
        }
    }
    return [...rows.values()];
}

/** Whether a range has the same roles as before, apart from its whitespace, when moved by `shift`. */
export function sameRoles(
    text: string,
    before: readonly (HighlightRole | undefined)[],
    after: readonly (HighlightRole | undefined)[],
    start: number,
    end: number,
    shift: number,
): boolean {
    for (let at = start; at < end; at++)
        if (/\S/.test(text[at]) && before[at] !== after[at + shift]) return false;
    return true;
}
