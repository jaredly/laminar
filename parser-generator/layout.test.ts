import { expect, test } from 'bun:test';
import { dsl, readSourceLayout, type SourceSequence } from './lexer.ts';
import { Grammar, list, b, option } from './grammar-lexer.ts';
import { compileLayout, canonicalKind, type CompiledLayout } from './layout.ts';
import { sourceFromNode } from './legacy-input.ts';
import {
    LayoutSession,
    atomAt,
    atomCount,
    boundaryGap,
    isRange,
    rangeSpan,
    sequenceRange,
    type LayoutInput,
} from './layout-cursor.ts';
import { directShape, shapeCompact } from './layout-grouping.ts';

// The grouping decisions themselves are checked against the archived projection (5589c38) in
// layout-cursor.test.ts; these are the hand-written contracts of the direct cursors.
const statement = compileLayout(['\n', ' ', ':']);
const value = compileLayout(['\n', ':', ' ']);
const loose = compileLayout(['\n', ':', [' ', '']]);
const sequence = (text: string): SourceSequence => {
    const contents = readSourceLayout(text).root;
    if (contents.type !== 'sequence') throw new Error('expected sequence');
    return contents;
};
/** The logical grouping of an input under a layout, as `compact` prints a grouped node. */
const grouped = (input: LayoutInput, layout: CompiledLayout, session = new LayoutSession()) =>
    shapeCompact(directShape(session, layout, input));
const view = (text: string, layout = statement) => grouped(readSourceLayout(text).root, layout);
const childBounds = (input: LayoutInput, layout: CompiledLayout) => {
    const part = new LayoutSession().partition(
        isRange(input) ? input : sequenceRange(input as SourceSequence),
        layout,
    );
    return Array.from({ length: part.count }, (_, i) => [part.bounds[i], part.bounds[i + 1]]);
};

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

test('original subranges cross caller branches and remain usable by ordinary named rules', () => {
    const source = sequence('x: 2 + 3');
    const session = new LayoutSession();
    const caller = sequenceRange(source);
    expect(grouped(caller, statement, session)).toEqual([' ', [':', 'x', '2'], '+', '3']);
    expect(childBounds(caller, statement)).toEqual([
        [0, 2],
        [2, 3],
        [3, 4],
    ]);
    const original = sequenceRange(source, 1, 4);
    expect(grouped(original, value, session)).toEqual([' ', '2', '+', '3']);
    const grammar = new Grammar();
    grammar.add('Expr', [
        option(
            list(' ', b('left', 'id'), b('operator', 'op'), b('right', 'id')),
            ({ left, operator, right }: any) => [left.text, operator.text, right.text],
        ),
    ]);
    // A named callee reads the original range, here under the grammar's default layout.
    expect(grammar.parseInput('Expr', original)).toEqual({
        type: 'success',
        value: ['2', '+', '3'],
    });
    expect(boundaryGap(source, 1).text).toBe(': ');
    expect(rangeSpan(original)).toEqual({ loc: 3, end: 8 });
    expect(grouped(caller, value, session)).toEqual([':', 'x', [' ', '2', '+', '3']]);
    expect(grouped(caller, statement, session)).toEqual([' ', [':', 'x', '2'], '+', '3']);
});

test('alias flattening retains every original adjacency for strict reinterpretation', () => {
    for (const text of ['a.b', 'a . b', 'a. b', 'a .b']) {
        const source = sequence(text);
        const before = JSON.stringify(source);
        const session = new LayoutSession();
        expect(grouped(source, loose, session)).toEqual([' ', 'a', '.', 'b']);
        expect(childBounds(source, loose).length).toBe(3);
        expect(grouped(source, statement, session)).toEqual(view(text));
        expect(grouped(sequenceRange(source, 0, 2), statement, session)).toEqual([
            text[1] === ' ' ? ' ' : '',
            'a',
            '.',
        ]);
        expect(JSON.stringify(source)).toBe(before);
    }
    expect(view('a+-b', loose)).toEqual([' ', 'a', '+-', 'b']);
    const adjacencyCanonical = compileLayout(['\n', ':', ['', ' ']]);
    expect(view('a . b', adjacencyCanonical)).toEqual(['', 'a', '.', 'b']);
});

test('gaps share lexical comments, compound colons, continuation and trivia spans', () => {
    for (const gap of [':\n ', ' : /*\n*/ ', ': // comment\n']) {
        const source = sequence('x' + gap + 'y z');
        expect(source.tail[0].gap.kind).toBe(':');
        expect(grouped(source, value)).toEqual([':', 'x', [' ', 'y', 'z']]);
        expect(source.tail[0].gap.text).toBe(gap);
    }
    expect(view('a/*\n*/b')).toEqual(['\n', 'a', 'b']);
    expect(view('a/* comment */b')).toEqual([' ', 'a', 'b']);
    expect(view('a\rb')).toEqual(['', 'a', 'b']);
    const source = sequence(' /*lead*/ a.b //tail');
    expect(boundaryGap(source, 0).text).toBe(' /*lead*/ ');
    // An empty range has no operand and reports the trivia at its boundary.
    expect(grouped(sequenceRange(source, 3, 3), statement)).toEqual([]);
    expect(boundaryGap(source, 3).text).toBe(' //tail');
    expect(rangeSpan(sequenceRange(source, 0, 0))).toEqual({
        loc: boundaryGap(source, 0).loc,
        end: boundaryGap(source, 0).end,
    });
    expect(() => sequenceRange(source, -1, 2)).toThrow(RangeError);
    expect(() => sequenceRange(source, 1, 4)).toThrow(RangeError);
});

test('fixed punctuation, wrappers and string text retain direct owned contents', () => {
    const source = readSourceLayout('f("a ${x: 2 + 3} b", [a.b]); c,d');
    expect(grouped(source.root, loose)).toEqual([
        ';',
        [
            ' ',
            'f',
            ['(,', ['"', 'a ', [':', 'x', [' ', '2', '+', '3']], ' b'], ['[ ', 'a', '.', 'b']],
        ],
        [',', 'c', 'd'],
    ]);
    expect(source.root.type).toBe('list');
    // The same tree after serialization groups the same way, strict as well as loose.
    const copy = JSON.parse(JSON.stringify(source)).root;
    expect(grouped(copy, statement)).toEqual(grouped(source.root, statement));
    const wrapper = sequence('(x: 2 + 3)');
    expect(grouped(wrapper, value)).toEqual(['(:', 'x', [' ', '2', '+', '3']]);
    const inner = (wrapper.head as { child: SourceSequence }).child;
    expect(grouped(inner, statement)).toEqual([' ', [':', 'x', '2'], '+', '3']);
    // A fixed list among atoms is one atom of its sequence: it owns its entries.
    const island = sequence('a,b\nc');
    expect(island.head).toMatchObject({ type: 'list', kind: ',' });
    expect(childBounds(island, statement)).toEqual([
        [0, 1],
        [1, 2],
    ]);
    expect(atomCount(island)).toBe(2);
});

test('synthetic dsl trees preserve logical boundaries without source offsets', () => {
    const input = dsl.list(':', ['x', dsl.list(' ', ['2', dsl.o('+'), '3'])]);
    const source = sourceFromNode(input);
    if (source.type !== 'sequence') throw new Error('expected synthetic sequence');
    expect([source.head, ...source.tail.map(({ atom }) => atom)].map((atom) => atom.loc)).toEqual([
        -1, -1, -1, -1,
    ]);
    expect(grouped(source, statement)).toEqual([' ', [':', 'x', '2'], '+', '3']);
    expect(grouped(sequenceRange(source, 1, 4), value)).toEqual([' ', '2', '+', '3']);
    const emptyIsland = sourceFromNode(dsl.list(' ', [dsl.list(',', []), 'x']));
    if (emptyIsland.type !== 'sequence') throw new Error('expected a sequence');
    // The empty fixed list stays an (operand-less) atom of the sequence: nothing is dropped.
    expect(grouped(emptyIsland, statement)).toEqual([' ', [], 'x']);
    expect(atomAt(emptyIsland, 0)).toMatchObject({ type: 'list', kind: ',', children: [] });
    const nested = dsl.w(
        '(',
        dsl.list(',', [
            dsl.list('', ['a', dsl.o('.'), 'b']),
            dsl.list('"', ['literal text', dsl.list(' ', ['x', dsl.o('+'), 'y']), ' tail']),
        ]),
    );
    const adapted = sourceFromNode(nested);
    expect(grouped(adapted, statement)).toEqual([
        '(,',
        ['', 'a', '.', 'b'],
        ['"', 'literal text', [' ', 'x', '+', 'y'], ' tail'],
    ]);
    expect(grouped(adapted, loose)).toEqual([
        '(,',
        [' ', 'a', '.', 'b'],
        ['"', 'literal text', [' ', 'x', '+', 'y'], ' tail'],
    ]);
    expect(grouped(sourceFromNode(dsl.w('[', dsl.list(',', []))), statement)).toEqual(['[']);
});

test('large alias lists remain n-ary and nested wrappers are entered only when asked', () => {
    const source = sequence(
        Array.from({ length: 10_000 }, (_, i) => (i % 2 ? '.b' : 'a ')).join(''),
    );
    const session = new LayoutSession();
    const part = session.partition(sequenceRange(source), loose);
    expect(part.kind).toBe(' ');
    expect(part.count).toBe(source.tail.length + 1);
    // Every child is a single atom: nothing below is grouped.
    for (let i = 0; i < part.count; i += 997) {
        const child = part.child(i);
        expect(child.end - child.start).toBe(1);
    }
    const nested = sequence('('.repeat(100) + 'x: a.b' + ')'.repeat(100));
    let child: SourceSequence = nested;
    for (let i = 0; i < 100; i++) {
        expect(session.outerKind(child, loose)).toBeUndefined();
        const head = child.head;
        if (head.type !== 'wrapper') throw new Error('expected a wrapper');
        child = head.child as SourceSequence;
    }
    expect(grouped(child, statement)).toEqual([':', 'x', ['', 'a', '.', 'b']]);
});
