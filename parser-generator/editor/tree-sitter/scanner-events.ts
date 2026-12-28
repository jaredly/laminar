import type { Node as TsNode } from 'web-tree-sitter';
import { type Node, readSourceLayout } from '../../lexer.ts';
import { gapContinues } from '../../line-continuation.ts';

/**
 * A flat view of the source that both the reader (`readSourceLayout`) and the tree-sitter scanner
 * can be reduced to: atoms with their offsets, wrapper delimiters, and the class of each gap
 * between two atoms, at the offset where the gap starts.
 */
export type Event = string;

const gapName = {
    '': 'tight',
    ' ': 'sp',
    ':': 'colon',
    '\n': 'newline',
    ',': 'comma',
    ';': 'semi',
};
const closeText = { '(': ')', '[': ']', '{': '}', '<': '>' } as const;

/** Throws what the strict reader throws when it rejects the text. */
export function readerEvents(text: string): Event[] {
    const events: Event[] = [];
    let last = 0;
    const emit = (event: string, end: number) => {
        events.push(event);
        last = end;
    };
    const gap = (kind: keyof typeof gapName) => events.push(`g:${gapName[kind]}@${last}`);
    const walk = (node: Node) => {
        switch (node.type) {
            case 'id':
            case 'op':
                return emit(`a:${node.text}@${node.loc}-${node.end}`, node.end!);
            case 'empty':
                return;
            case 'wrapper': {
                const close = closeText[node.kind as keyof typeof closeText];
                emit(`${node.kind}@${node.loc}`, node.loc + node.kind.length);
                if (node.child) walk(node.child);
                // The reader's closer for these wrappers is a single character.
                emit(`${close}@${node.end! - 1}`, node.end!);
                return;
            }
            case 'sequence': {
                let previous: Node = node.head;
                walk(node.head);
                for (const { gap: g, atom } of node.tail) {
                    // A newline directly before `else`, or next to a binary operator, is layout
                    // space (see layout-cursor gapRank).
                    const newlineElse =
                        g.kind === '\n' && atom.type === 'id' && atom.text === 'else';
                    const continuation = gapContinues(previous, atom, g);
                    gap(newlineElse || continuation ? ' ' : g.kind);
                    walk(atom);
                    previous = atom;
                }
                return;
            }
            case 'list':
                if (node.kind === '"') {
                    emit(`"@${node.loc}`, node.loc + 1);
                    node.children.forEach((child, i) => {
                        if (i % 2 === 0) return;
                        events.push('${');
                        walk(child);
                        events.push('}');
                    });
                    emit(`"@${node.end! - 1}`, node.end!);
                    return;
                }
                node.children.forEach((child, i) => {
                    if (i) gap(node.kind as keyof typeof gapName);
                    walk(child);
                });
                return;
        }
    };
    walk(readSourceLayout(text).root);
    return events;
}

const gapTokens = new Set(['tight', 'colon', 'sp', 'comma', 'semi', 'newline']);
const atomTokens = new Set(['identifier', 'number', 'char', 'op', '=', ':=', '~', '.']);

/**
 * The same events from a tree of the test grammar. `undefined` if the tree has errors.
 *
 * A gap that starts with doc comments has its token after them, since the scanner returns those
 * first (see scanner.c). The event has the offset where the gap starts, as the reader's has.
 */
export function treeEvents(text: string, root: TsNode): Event[] | undefined {
    if (root.hasError) return undefined;
    const events: Event[] = [];
    // The end of the last leaf that is not a doc comment, and of the doc comments after it.
    let atomEnd = 0;
    let docEnd = -1;
    const visit = (node: TsNode) => {
        if (node.childCount) {
            for (const child of node.children) visit(child!);
            return;
        }
        const type = node.type;
        if (type === 'doc_comment') {
            docEnd = node.endIndex;
            return;
        }
        const start = node.startIndex === docEnd ? atomEnd : node.startIndex;
        if (!gapTokens.has(type)) atomEnd = node.endIndex;
        docEnd = -1;
        if (gapTokens.has(type)) events.push(`g:${type}@${start}`);
        else if (atomTokens.has(type))
            events.push(
                `a:${text.slice(node.startIndex, node.endIndex)}@${node.startIndex}-${node.endIndex}`,
            );
        else if (type === 'lt_open') events.push(`<@${node.startIndex}`);
        else if (type === 'gt_close') events.push(`>@${node.endIndex - 1}`);
        else if (type === '"') events.push(`"@${node.startIndex}`);
        else if (type === '${') events.push('${');
        else if (type === '}' && node.parent?.type === 'interpolation') events.push('}');
        else if ('([{)]}'.includes(type)) events.push(`${type}@${node.startIndex}`);
    };
    visit(root);
    return events;
}
