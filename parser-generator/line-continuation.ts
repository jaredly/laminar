// Layout continuation across a line break next to a binary operator. The strict matcher ranks
// such a newline as a space gap (see `gapRank` in layout-cursor.ts); the tree-sitter scanner and
// its event parity harness mirror the same rule. Blank lines and comments between the operator
// and its operand do not end the expression: the operator itself requests a continuation.
import type { Node, SourceGap } from './lexer.ts';

/** Binary operators that may end a line and continue the expression on the next one. */
export const trailingBinaryOperators: ReadonlySet<string> = new Set([
    '..',
    '||',
    '&&',
    '==',
    '!=',
    '<',
    '>',
    '<=',
    '>=',
    '%',
    '+',
    '-',
    '*',
    '/',
]);

/**
 * Binary operators that may start a line and continue the expression above. `-` is left out
 * because a line-leading `-b` is unary negation; `not` is not an operator token and likewise
 * starts its own statement.
 */
export const leadingBinaryOperators: ReadonlySet<string> = new Set(
    [...trailingBinaryOperators].filter((op) => op !== '-'),
);

/**
 * The first or last atom of a node, looking through fixed lists and sequences. The scanner sees
 * a flat token stream, so an operator wrapped in a comma list is still the adjacent atom.
 */
function edgeAtom(node: Node | undefined, side: 'first' | 'last'): Node | undefined {
    if (!node) return undefined;
    if (node.type === 'sequence') {
        if (side === 'first') return edgeAtom(node.head, side);
        return edgeAtom(node.tail.length ? node.tail[node.tail.length - 1]!.atom : node.head, side);
    }
    if (node.type === 'list') {
        const children = node.children.filter((child) => child.type !== 'empty');
        if (!children.length) return undefined;
        return edgeAtom(side === 'first' ? children[0] : children[children.length - 1], side);
    }
    if (node.type === 'empty') return undefined;
    return node;
}

/** Whether a newline gap between `previous` and `next` continues the expression. */
export function gapContinues(
    previous: Node | undefined,
    next: Node | undefined,
    gap: SourceGap,
): boolean {
    if (gap.kind !== '\n') return false;
    const before = edgeAtom(previous, 'last');
    const after = edgeAtom(next, 'first');
    const trailing = before?.type === 'op' && trailingBinaryOperators.has(before.text);
    const leading = after?.type === 'op' && leadingBinaryOperators.has(after.text);
    return trailing || leading;
}
