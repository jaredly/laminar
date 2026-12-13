// The legacy-input adapter: the one documented place where a grouped list (a `dsl.list` with a
// layout kind `' '`, `':'`, `''` or `'\n'`) becomes sequence boundaries. The reader never makes
// such a list and no production path calls this: it exists for external callers and tests that
// build grouped trees by hand and want them matched like source. It adapts once, at the entry of
// a match; nothing here is a projection, a grouping tree or a lazy view of one.
import type { Node, SourceGap } from './lexer.ts';
import type { LayoutKind } from './layout.ts';
import { inputOf, itemsRange, type MatchInput, type SequenceRange } from './layout-cursor.ts';

/**
 * Adapter from grouped (ordinary) nodes to source contents. Nodes that are already source
 * sequences pass through unchanged. Logical list boundaries need no source offsets.
 */
export function sourceFromNode(node: Node, work?: (depth: number) => void, depth = 0): Node {
    work?.(depth);
    if (depth > 512) throw new RangeError('ordinary node adaptation recursed too deeply');
    if (node.type === 'sequence' || node.type === 'empty') return node;
    const end = node.end ?? node.loc;
    const gap = (kind: LayoutKind, loc: number): SourceGap => ({ loc, end: loc, text: kind, kind });
    if (node.type === 'list' && (node.kind === ',' || node.kind === ';'))
        return {
            ...node,
            end,
            children: node.children.map((child) => sourceFromNode(child, work, depth + 1)),
        };
    if (node.type === 'list' && node.kind !== '"') {
        const parts = node.children.map((child) => sourceFromNode(child, work, depth + 1));
        const atoms: Node[] = [];
        const gaps: SourceGap[] = [];
        for (const part of parts) {
            if (part.type === 'empty') continue;
            if (atoms.length) gaps.push(gap(node.kind as LayoutKind, part.loc));
            if (part.type === 'sequence') {
                atoms.push(part.head, ...part.tail.map(({ atom }) => atom));
                gaps.push(...part.tail.map(({ gap }) => gap));
            } else atoms.push(part);
        }
        if (!atoms.length) return { type: 'empty', loc: node.loc, end, gap: gap('', node.loc) };
        return {
            type: 'sequence',
            loc: node.loc,
            end,
            leading: gap('', node.loc),
            head: atoms[0],
            tail: atoms.slice(1).map((atom, i) => ({ atom, gap: gaps[i] })),
            trailing: gap('', end),
        };
    }
    let atom: Node;
    if (node.type === 'wrapper')
        atom = {
            ...node,
            end,
            child: node.child
                ? sourceFromNode(node.child, work, depth + 1)
                : { type: 'empty', loc: node.loc, end, gap: gap('', node.loc) },
        };
    else if (node.type === 'list')
        atom = {
            ...node,
            kind: '"',
            end,
            children: node.children.map((child, i) => {
                if (i % 2 === 0) {
                    if (child.type !== 'id') throw new TypeError('string text must be an id');
                    return child;
                }
                const contents = sourceFromNode(child, work, depth + 1);
                if (contents.type === 'empty') throw new TypeError('empty string interpolation');
                return contents;
            }),
        };
    else atom = node;
    return {
        type: 'sequence',
        loc: node.loc,
        end,
        leading: gap('', node.loc),
        head: atom,
        tail: [],
        trailing: gap('', end),
    };
}

/**
 * An ordinary grouped node (or a source node) as the matcher reads it. An explicit grouping with
 * no boundary of its own to keep (nothing, or one entry) is a synthetic singleton boundary: it
 * stays a list of that kind, as the caller built it. An explicitly empty list stays empty.
 */
export const adaptInput = (node: Node, work?: (depth: number) => void): MatchInput => {
    if (node.type === 'list' && node.kind !== '"' && node.kind !== ',' && node.kind !== ';') {
        if (node.children.length === 0) return itemsRange(node.kind, [], 0, 0, node.loc, node.end);
        if (node.children.length === 1)
            return itemsRange(
                node.kind,
                [inputOf(sourceFromNode(node.children[0], work)) as Node | SequenceRange],
                0,
                1,
                node.loc,
                node.end,
            );
    }
    if (node.type === 'list' && !node.children.length)
        return itemsRange(node.kind, [], 0, 0, node.loc, node.end);
    return inputOf(sourceFromNode(node, work));
};
