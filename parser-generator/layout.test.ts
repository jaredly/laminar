import { expect, test } from 'bun:test';
import {
    compact,
    dsl,
    readSourceLayout,
    classifySourceGap,
    type SourceNonEmptySequence,
} from './lexer.ts';
import { Grammar, list, b, option } from './grammar-lexer.ts';
import {
    compileLayout,
    canonicalKind,
    projectFragment,
    sourceFragment,
    sequenceFragment,
    sourceFromNode,
} from './layout.ts';

const statement = compileLayout(['\n', ' ', ':']);
const value = compileLayout(['\n', ':', ' ']);
const loose = compileLayout(['\n', ':', [' ', '']]);
const sequence = (text: string): SourceNonEmptySequence => {
    const contents = readSourceLayout(text).root;
    if (contents.type !== 'sequence') throw new Error('expected sequence');
    return contents;
};
const view = (text: string, layout = statement) =>
    projectFragment(sourceFragment(readSourceLayout(text).root), layout);

test('compile ranks, aliases and implicit strongest adjacency without context names', () => {
    expect(statement.classes).toEqual([['\n'], [' '], [':'], ['']]);
    expect(loose.ranks['']).toBe(loose.ranks[' ']);
    expect(canonicalKind(loose, '')).toBe(' ');
    expect(canonicalKind(loose, ',')).toBe(',');
    for (const levels of [
        [],
        ['\n', ' '],
        ['\n', ' ', ':', ' '],
        ['\n', ' ', [':']],
        ['\n', ' ', ':', []],
        ['\n', ' ', ':', ','],
    ]) {
        expect(() => compileLayout(levels as any)).toThrow(TypeError);
    }
    expect(() => compileLayout(['\n', ':', [' ', ' ']])).toThrow(TypeError);
    expect(Object.isFrozen(loose.classes[2])).toBe(true);
});

test('original subfragments cross caller branches and remain usable by ordinary named rules', () => {
    const source = sequence('x: 2 + 3');
    const caller = projectFragment(sourceFragment(source), statement);
    expect(compact(caller.node!)).toEqual([' ', [':', 'x', '2'], '+', '3']);
    expect(caller.children.map((child) => child.fragment)).toEqual([
        sequenceFragment(source, 0, 2),
        sequenceFragment(source, 2, 3),
        sequenceFragment(source, 3, 4),
    ]);
    const original = sequenceFragment(source, 1, 4);
    const callee = projectFragment(original, value);
    expect(compact(callee.node!)).toEqual([' ', '2', '+', '3']);
    const grammar = new Grammar();
    grammar.add('Expr', [
        option(
            list(' ', b('left', 'id'), b('operator', 'op'), b('right', 'id')),
            ({ left, operator, right }: any) => [left.text, operator.text, right.text],
        ),
    ]);
    // The explicit Node adapter also accepts an already selected ordinary view.
    expect(grammar.parse('Expr', callee.node!)).toEqual({
        type: 'success',
        value: ['2', '+', '3'],
    });
    expect(callee.leading?.text).toBe(': ');
    expect(callee.node).toMatchObject({ loc: 3, end: 8 });
    expect(compact(projectFragment(caller.fragment, value).node!)).toEqual([
        ':',
        'x',
        [' ', '2', '+', '3'],
    ]);
    expect(compact(projectFragment(caller.fragment, statement).node!)).toEqual(
        compact(caller.node!),
    );
});

test('alias flattening retains every original adjacency for strict reinterpretation', () => {
    for (const text of ['a.b', 'a . b', 'a. b', 'a .b']) {
        const source = sequence(text);
        const before = JSON.stringify(source);
        const merged = projectFragment(sourceFragment(source), loose);
        expect(compact(merged.node!)).toEqual([' ', 'a', '.', 'b']);
        expect(merged.children.length).toBe(3);
        const strict = projectFragment(merged.fragment, statement);
        expect(compact(strict.node!)).toEqual(compact(view(text).node!));
        expect(compact(projectFragment(sequenceFragment(source, 0, 2), statement).node!)).toEqual([
            text[1] === ' ' ? ' ' : '',
            'a',
            '.',
        ]);
        expect(JSON.stringify(source)).toBe(before);
    }
    expect(compact(view('a+-b', loose).node!)).toEqual([' ', 'a', '+-', 'b']);
    const adjacencyCanonical = compileLayout(['\n', ':', ['', ' ']]);
    expect(compact(view('a . b', adjacencyCanonical).node!)).toEqual(['', 'a', '.', 'b']);
});

test('gaps share lexical comments, compound colons, continuation and trivia spans', () => {
    for (const gap of [':\n ', ' : /*\n*/ ', ': // comment\n']) {
        const source = sequence('x' + gap + 'y z');
        expect(classifySourceGap(source.tail[0].gap)).toBe(':');
        expect(compact(projectFragment(sourceFragment(source), value).node!)).toEqual([
            ':',
            'x',
            [' ', 'y', 'z'],
        ]);
        expect(source.tail[0].gap.text).toBe(gap);
    }
    expect(compact(view('a/*\n*/b').node!)).toEqual(['\n', 'a', 'b']);
    expect(compact(view('a/* comment */b').node!)).toEqual([' ', 'a', 'b']);
    expect(compact(view('a\rb').node!)).toEqual(['', 'a', 'b']);
    const source = sequence(' /*lead*/ a.b //tail');
    expect(projectFragment(sequenceFragment(source, 0, 1)).leading?.text).toBe(' /*lead*/ ');
    const empty = projectFragment(sequenceFragment(source, 3, 3));
    expect(empty.node).toBeUndefined();
    expect(projectFragment(sequenceFragment(source, 0, 0)).trailing?.text).toBe(' /*lead*/ ');
    expect(empty.trailing?.text).toBe(' //tail');
    expect(() => sequenceFragment(source, -1, 2)).toThrow(RangeError);
    expect(() => sequenceFragment(source, 1, 4)).toThrow(RangeError);
});

test('fixed punctuation, wrappers and string text retain direct owned contents', () => {
    const source = readSourceLayout('f("a ${x: 2 + 3} b", [a.b]); c,d');
    const projection = projectFragment(sourceFragment(source.root), loose);
    expect(compact(projection.node!)).toEqual([
        ';',
        [
            ' ',
            'f',
            ['(,', ['"', 'a ', [':', 'x', [' ', '2', '+', '3']], ' b'], ['[ ', 'a', '.', 'b']],
        ],
        [',', 'c', 'd'],
    ]);
    expect(source.root.type).toBe('list');
    const strict = projectFragment(projection.fragment, statement);
    expect(compact(strict.node!)).toEqual(
        compact(
            projectFragment(sourceFragment(JSON.parse(JSON.stringify(source)).root), statement)
                .node!,
        ),
    );
    const wrapper = view('(x: 2 + 3)', value);
    const child = wrapper.children[0];
    expect(compact(projectFragment(child.fragment, statement).node!)).toEqual([
        ' ',
        [':', 'x', '2'],
        '+',
        '3',
    ]);
    const island = view('a,b\nc');
    expect(island.children[0].owned).toMatchObject({ type: 'list', kind: ',' });
    expect(island.children[0].children[0].fragment.type).toBe('sequence-fragment');
});

test('synthetic dsl trees preserve logical boundaries without source offsets', () => {
    const input = dsl.list(':', ['x', dsl.list(' ', ['2', dsl.o('+'), '3'])]);
    const source = sourceFromNode(input);
    if (source.type !== 'sequence') throw new Error('expected synthetic sequence');
    expect([source.head, ...source.tail.map(({ atom }) => atom)].map((atom) => atom.loc)).toEqual([
        -1, -1, -1, -1,
    ]);
    expect(compact(projectFragment(sourceFragment(source), statement).node!)).toEqual([
        ' ',
        [':', 'x', '2'],
        '+',
        '3',
    ]);
    expect(compact(projectFragment(sequenceFragment(source, 1, 4), value).node!)).toEqual([
        ' ',
        '2',
        '+',
        '3',
    ]);
    const emptyIsland = projectFragment(
        sourceFragment(sourceFromNode(dsl.list(' ', [dsl.list(',', []), 'x']))),
    );
    expect(compact(emptyIsland.node!)).toBe('x');
    expect(emptyIsland.children[0].owned).toMatchObject({ type: 'list', kind: ',', children: [] });
    const nested = dsl.w(
        '(',
        dsl.list(',', [
            dsl.list('', ['a', dsl.o('.'), 'b']),
            dsl.list('"', ['literal text', dsl.list(' ', ['x', dsl.o('+'), 'y']), ' tail']),
        ]),
    );
    const fragment = sourceFragment(sourceFromNode(nested));
    expect(compact(projectFragment(fragment, statement).node!)).toEqual(compact(nested));
    expect(compact(projectFragment(fragment, loose).node!)).toEqual([
        '(,',
        [' ', 'a', '.', 'b'],
        ['"', 'literal text', [' ', 'x', '+', 'y'], ' tail'],
    ]);
    expect(
        projectFragment(sourceFragment(sourceFromNode(dsl.w('[', dsl.list(',', []))))).node,
    ).toMatchObject({ type: 'wrapper', child: undefined });
});

test('large alias lists remain n-ary and nested projections retain direct frames', () => {
    const source = sequence(
        Array.from({ length: 10_000 }, (_, i) => (i % 2 ? '.b' : 'a ')).join(''),
    );
    const projected = projectFragment(sourceFragment(source), loose);
    expect(projected.node?.type).toBe('list');
    expect(projected.children.length).toBe(source.tail.length + 1);
    expect(projected.children.every((child) => child.children.length === 0)).toBe(true);
    expect(projected.children.at(-1)?.fragment).toEqual(
        sequenceFragment(source, source.tail.length, source.tail.length + 1),
    );
    const nested = view('('.repeat(100) + 'x: a.b' + ')'.repeat(100), loose);
    let child = nested;
    for (let i = 0; i < 100; i++) {
        expect(child.node?.type).toBe('wrapper');
        child = child.children[0];
    }
    expect(compact(projectFragment(child.fragment, statement).node!)).toEqual([
        ':',
        'x',
        ['', 'a', '.', 'b'],
    ]);
});
