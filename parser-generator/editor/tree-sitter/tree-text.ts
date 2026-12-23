// Print a tree-sitter tree for a reader: the golden files (golden.ts) and messages use it.
import type { Node } from 'web-tree-sitter';

/**
 * A tree as an indented s-expression, one node per line. A leaf has its text. An anonymous node
 * (a keyword, a bracket or an operator that the grammar spells out) appears only if it has a field,
 * since the others say no more than the source does. The `punct` extras are left out as well.
 */
export function treeText(root: Node): string {
    const lines: string[] = [];
    const visit = (node: Node, field: string | null, depth: number) => {
        const prefix = '  '.repeat(depth) + (field ? `${field}: ` : '');
        if (!node.isNamed) {
            if (field) lines.push(`${prefix}${JSON.stringify(node.text)}`);
            return;
        }
        if (node.type === 'punct') return;
        const missing = node.isMissing ? 'MISSING ' : '';
        const leaf = node.namedChildCount === 0 && !hasFields(node);
        lines.push(
            `${prefix}(${missing}${node.type}${leaf ? ` ${JSON.stringify(node.text)})` : ''}`,
        );
        if (leaf) return;
        node.children.forEach(
            (child, i) => child && visit(child, node.fieldNameForChild(i), depth + 1),
        );
        lines[lines.length - 1] += ')';
    };
    visit(root, null, 0);
    return lines.join('\n');
}

const hasFields = (node: Node) => node.children.some((_, i) => node.fieldNameForChild(i) !== null);
