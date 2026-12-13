import { expect, test } from 'bun:test';
import { compact, LexError, readFile, readLines, readSourceLayout } from './lexer.ts';
import { compileLayout } from './layout.ts';
import { LayoutSession, sequenceRange } from './layout-cursor.ts';
import type { Node, SourceSequence } from './lexer.ts';
const value = compileLayout(['\n', ':', ' ']);

/** Walk lists, sequences, wrappers and interpolations directly through the tree. */
function* sourceContents(contents: Node): Generator<Node> {
    yield contents;
    if (contents.type === 'empty') return;
    if (contents.type === 'list') {
        for (const child of contents.children) yield* sourceContents(child);
        return;
    }
    if (contents.type !== 'sequence') return;
    for (const atom of [contents.head, ...contents.tail.map(({ atom }) => atom)]) {
        if (atom.type === 'wrapper') {
            if (atom.child) yield* sourceContents(atom.child);
        } else if (atom.type === 'list' && atom.kind !== '"') yield* sourceContents(atom);
        else if (atom.type === 'list') {
            for (const child of atom.children) {
                if (child.type !== 'id') yield* sourceContents(child);
            }
        }
    }
}

test('gaps keep exact source coverage and normalize leading, repeated, trailing punctuation', () => {
    const text = ' /*lead*/ {,x: 2,, y: 3,} //tail\n';
    const source = readSourceLayout(text);
    for (const sequence of sourceContents(source.root)) {
        if (sequence.type !== 'sequence' && sequence.type !== 'empty') continue;
        const rebuilt =
            sequence.type === 'empty'
                ? sequence.gap.text
                : sequence.leading.text +
                  text.slice(sequence.head.loc, sequence.head.end) +
                  sequence.tail
                      .map(({ gap, atom }) => gap.text + text.slice(atom.loc, atom.end))
                      .join('') +
                  sequence.trailing.text;
        expect(rebuilt).toBe(text.slice(sequence.loc, sequence.end));
    }
    if (source.root.type !== 'sequence' || source.root.head.type !== 'wrapper')
        throw new Error('expected wrapper');
    const child = source.root.head.child;
    expect(child?.type).toBe('list');
    // Redundant punctuation is normalized away: two real entries, no punctuation ledger.
    expect(child).toMatchObject({ type: 'list', kind: ',', children: [{}, {}] });
    expect(JSON.stringify(source)).not.toContain('separators');
    expect(
        sourceContents(source.root)
            .toArray()
            .some((node) => node.type === 'list' && 'separators' in node),
    ).toBe(false);
});

test('neutral reading validates lexical structure and nesting', () => {
    for (const text of ['[x:]', '"${}"', '/* unclosed', '"\\q"', '(]'])
        expect(() => readSourceLayout(text)).toThrow(LexError);
    expect(() => readSourceLayout('('.repeat(131) + 'x' + ')'.repeat(131))).toThrow(LexError);
    expect(readSourceLayout(' /* empty */ ').root).toMatchObject({
        type: 'empty',
        gap: { text: ' /* empty */ ' },
    });
});

test('head/tail trees own nested contents and survive serialization', () => {
    const source = readSourceLayout(' /*lead*/ f("a ${x: 2 + 3} b", []) //tail');
    expect(Object.keys(source)).toEqual(['root']);
    if (source.root.type !== 'sequence') throw new Error('expected nonempty sequence');
    expect(source.root.leading.text).toBe(' /*lead*/ ');
    expect(source.root.trailing.text).toBe(' //tail');
    expect(source.root.tail[0].gap.text).toBe(''); // f(...) adjacency
    const roundtrip = JSON.parse(JSON.stringify(source));
    expect(roundtrip).toEqual(source);
    const outer = (tree: typeof source) =>
        new LayoutSession().outerKind(sequenceRange(tree.root as SourceSequence), value);
    expect(outer(roundtrip)).toBe(outer(source));
    const call = source.root.tail[0].atom;
    if (call.type !== 'wrapper' || call.child?.type !== 'list') throw new Error('expected call');
    const first = call.child.children[0];
    if (first.type !== 'sequence') throw new Error('expected argument sequence');
    const string = first.head;
    if (string.type !== 'list' || string.kind !== '"') throw new Error('expected string list');
    expect(string.kind).toBe('"');
    expect(string.children.map((child) => child.type)).toEqual(['id', 'sequence', 'id']);
    expect(string.children[0]).toMatchObject({ type: 'id', text: 'a ' });
    expect(string.children[2]).toMatchObject({ type: 'id', text: ' b' });
    const second = call.child.children[1];
    if (second.type !== 'sequence') throw new Error('expected second argument sequence');
    expect(second.head).toMatchObject({
        type: 'wrapper',
        kind: '[',
        child: { type: 'empty' },
    });
});

test('commas and semicolons are list nodes, never sequence gaps', () => {
    const source = readSourceLayout('a,:\nb; c,d');
    expect(source.root).toMatchObject({
        type: 'list',
        kind: ';',
        children: [
            {
                type: 'list',
                kind: ',',
                children: [
                    { type: 'sequence', head: { type: 'id', text: 'a' }, tail: [] },
                    {
                        type: 'sequence',
                        leading: { text: ':\n' },
                        head: { type: 'id', text: 'b' },
                        tail: [],
                    },
                ],
            },
            {
                type: 'list',
                kind: ',',
                children: [
                    { type: 'sequence', head: { type: 'id', text: 'c' }, tail: [] },
                    { type: 'sequence', head: { type: 'id', text: 'd' }, tail: [] },
                ],
            },
        ],
    });
    for (const contents of sourceContents(source.root)) {
        if (contents.type === 'list') {
            expect(contents.kind === ',' || contents.kind === ';').toBe(true);
            continue;
        }
        const gaps =
            contents.type === 'empty'
                ? [contents.gap]
                : contents.type === 'sequence'
                  ? [contents.leading, ...contents.tail.map(({ gap }) => gap), contents.trailing]
                  : [];
        // Gaps carry a class decided once; commas and semicolons never become gaps.
        expect(gaps.every((gap) => [' ', '\n', ':', ''].includes(gap.kind))).toBe(true);
    }
    const colon = readSourceLayout('a,:\nb').root;
    if (colon.type !== 'list') throw new Error('expected a list');
    expect(colon.children[1]).toMatchObject({ type: 'sequence', leading: { kind: ':' } });
    expect(new LayoutSession().outerKind(source.root, value)).toBe(';');
});

test('fixed lists keep newline scope and explicit continuation', () => {
    expect(readSourceLayout('a,b\nc').root).toMatchObject({
        type: 'sequence',
        head: { type: 'list', kind: ',' },
        tail: [{ gap: { text: '\n' }, atom: { type: 'id', text: 'c' } }],
    });
    expect(readSourceLayout('a\nb,c').root).toMatchObject({
        type: 'sequence',
        head: { type: 'id', text: 'a' },
        tail: [{ gap: { text: '\n' }, atom: { type: 'list', kind: ',' } }],
    });
    for (const text of ['a,b\nc', 'a\nb,c', 'a,\nb', 'a;\nb,c', '[,a,,b,]', '[,]']) {
        const source = readSourceLayout(text);
        // The structural reader returns the reader's own nodes: no regrouping of the file.
        expect(readFile(text).node).toEqual(source.root);
        const lines = readLines(text).nodes;
        expect(lines.length).toBe(
            source.root.type === 'sequence'
                ? 1 + source.root.tail.filter(({ gap }) => gap.kind === '\n').length
                : 1,
        );
    }
});

test('redundant fixed punctuation normalizes to real children and keeps no ledger', () => {
    const entries = (text: string) => {
        const root = readSourceLayout(text).root;
        if (root.type !== 'sequence' || root.head.type !== 'wrapper')
            throw Error('expected wrapper');
        const contents = root.head.child;
        expect(JSON.stringify(root)).not.toContain('separators');
        return contents?.type === 'list' ? contents.children.length : contents?.type;
    };
    expect(entries('[,a,,b,]')).toBe(entries('[a,b]'));
    expect(entries('[a,,b,]')).toBe(2);
    expect(entries('{a,:,, b;:, c}')).toBe(2);
    expect(entries('{,:;,}')).toBe(0);
    expect(entries('{a, : , b}')).toBe(2);
    expect(entries('{a: b, c: d; e: f}')).toBe(2);
});
