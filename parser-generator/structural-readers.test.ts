// Stage 5 of docs/plans/direct-layout-matching-plan.md: the public structural readers return the
// unified node model. Lines are bounded shallow sequences over the file's own atoms, nothing is
// regrouped into colon/space/newline lists, and redundant punctuation is normalized.
import { expect, it } from 'bun:test';
import {
    compact,
    read,
    readFile,
    readLine,
    readLines,
    readLinesTolerant,
    readSourceLayout,
    stringify,
    type Node,
} from './lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { parseSource } from '../src/parse.ts';

/** Every list in the tree is a comma, semicolon or string list: layout kinds live in sequence gaps. */
const onlyFixedLists = (node: Node): boolean => {
    switch (node.type) {
        case 'list':
            return (
                (node.kind === ',' || node.kind === ';' || node.kind === '"') &&
                node.children.every(onlyFixedLists)
            );
        case 'wrapper':
            return !node.child || onlyFixedLists(node.child);
        case 'sequence':
            return onlyFixedLists(node.head) && node.tail.every(({ atom }) => onlyFixedLists(atom));
        default:
            return true;
    }
};

it('readFile returns the reader own root, with no regrouping of the file', () => {
    const text = 'a b\nc: d\n\ne';
    const { node, raw } = readFile(text);
    expect(raw).toBe(text);
    expect(node).toEqual(readSourceLayout(text).root);
    expect(node.type).toBe('sequence');
    expect(onlyFixedLists(node)).toBe(true);
    expect(compact(node)).toEqual(['seq', 'a', ' ', 'b', '\n', 'c', ':', 'd', '\n', 'e']);
});

it('readLines splits the file under the default layout into shallow slices of its atoms', () => {
    const text = 'a b\nc: d\n\ne';
    const { nodes } = readLines(text);
    expect(nodes.map((n) => compact(n))).toEqual([
        ['seq', 'a', ' ', 'b'],
        ['seq', 'c', ':', 'd'],
        'e',
    ]);
    const [first, second, third] = nodes;
    // A one-atom line is that atom; a longer one is a bounded sequence, not a regrouped list.
    expect(third).toMatchObject({ type: 'id', text: 'e' });
    if (first.type !== 'sequence' || second.type !== 'sequence') throw new Error('sequences');
    expect(first.tail.length).toBe(1);
    expect(second.tail.length).toBe(1);
    // Spans are those of the atoms.
    expect([first.loc, first.end, second.loc, second.end, third.loc, third.end]).toEqual([
        0, 3, 4, 8, 10, 11,
    ]);
});

it('readLine and read return atoms, wrappers and sequences as the reader made them', () => {
    expect(readLine('x\n')).toMatchObject({ type: 'id', text: 'x' });
    expect(compact(readLine('x: a + 1\n'))).toEqual(['seq', 'x', ':', 'a', ' ', '+', ' ', '1']);
    expect(() => readLine('a\nb')).toThrow('after the end of the line');
    const wrapper = read('{x: 1}');
    expect(wrapper).toMatchObject({ type: 'wrapper', kind: '{' });
    expect(wrapper.type === 'wrapper' && wrapper.child?.type).toBe('sequence');
    expect(onlyFixedLists(readFile('f(a: 1, [b, c]) = "s${x}"\n{ y }').node)).toBe(true);
});

it('redundant punctuation normalizes: [a,,b,] reads and prints as [a,b]', () => {
    expect(compact(read('[a,,b,]'))).toEqual(compact(read('[a,b]')));
    expect(compact(read('[a,,b,]'))).toEqual(['[,', 'a', 'b']);
    expect(stringify(read('[a,,b,]'))).toBe(stringify(read('[a,b]')));
    // A leading comma adds no empty entry.
    expect(compact(read('{,x}'))).toEqual(['{,', 'x']);
    // Nothing is kept to print the discarded punctuation back.
    expect(JSON.stringify(readFile('[a,,b,]').node)).not.toContain('separators');
});

it('grammar matching over the reader lines agrees with matching the whole source', () => {
    const text = [
        'fn f(x) { x + 1 }',
        'type T := Int',
        'const c = 2',
        'impl T { fn g(x) { x } }',
        'let y: Int = f(1, c)',
    ].join('\n');
    const report = parseSource(text);
    const lines = readLines(text).nodes;
    expect(lines.length).toBe(report.items.length);
    for (const [index, line] of lines.entries()) {
        const parsed = grammar.parse('TopItem', line);
        const item = report.items[index];
        expect(parsed.type).toBe(item.kind === 'valid' ? 'success' : 'failure');
        if (parsed.type === 'success' && item.kind === 'valid')
            expect(parsed.value).toEqual(item.value);
    }
});

it('the tolerant reader returns unified lines, with unterminated delimiters recovered', () => {
    const result = readLinesTolerant('a b\n(c d\ne f');
    expect(result.recoveries.length).toBeGreaterThan(0);
    expect(result.nodes.length).toBeGreaterThan(0);
    for (const node of result.nodes) expect(onlyFixedLists(node)).toBe(true);
    expect(readLinesTolerant('').nodes).toEqual([]);
});
