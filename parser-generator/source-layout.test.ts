import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { compact, grammarConfig, LexError, readFile, readSourceLayout } from './lexer.ts';
import {
    LayoutInterpreter,
    sourceContents,
    sourceSeparators,
    type LayoutContext,
} from './source-layout.ts';
import { Grammar, list, wrapper, rest, option, colon, b, many } from './grammar-lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { grammar as irGrammar } from '../src/ir-parser.ts';
import { grammar as valueGrammar } from '../src/value-passing/ir-parser.ts';

const interpret = (text: string, braces: LayoutContext = 'record') => {
    const source = readSourceLayout(text);
    const interpreter = new LayoutInterpreter(source, (node) =>
        node.kind === '{' ? braces : 'value',
    );
    return { source, interpreter, node: interpreter.project()! };
};
const parse = (text: string, braces: LayoutContext = 'record') => {
    return grammar.parse('Linear', interpret(text, braces).node);
};

test('one neutral sequence supports distinct explicit syntax contexts', () => {
    const source = readSourceLayout('x: 2 + 3');
    const interpreter = new LayoutInterpreter(source, () => 'value');
    if (source.root.type !== 'sequence') throw new Error('expected nonempty sequence');
    expect(
        [source.root.head, ...source.root.tail.map(({ atom }) => atom)].map((node) =>
            node.type === 'id' || node.type === 'op' ? node.text : '?',
        ),
    ).toEqual(['x', '2', '+', '3']);
    expect(compact(interpreter.project(source.root, 'statement')!)).toEqual([
        ' ',
        [':', 'x', '2'],
        '+',
        '3',
    ]);
    expect(compact(interpreter.project(source.root, 'value')!)).toEqual([
        ':',
        'x',
        [' ', '2', '+', '3'],
    ]);
});

test('record policy keeps every newline-separated field value loose', () => {
    const text = '{x: 2 + 3\n y: 4 + 5}';
    const legacy = readFile(text).node;
    expect(legacy.type).toBe('list');
    if (legacy.type !== 'list') throw new Error('expected file list');
    expect(grammar.parse('Linear', legacy.children[0]).type).toBe('failure');
    const projected = interpret(text).node;
    expect(compact(projected)).toEqual([
        '{,',
        [':', 'x', [' ', '2', '+', '3']],
        [':', 'y', [' ', '4', '+', '5']],
    ]);
    const semantic = (value: unknown) =>
        JSON.parse(
            JSON.stringify(value, (key, value) =>
                key === 'loc' || key === 'end' ? undefined : value,
            ),
        );
    expect(semantic(parse(text))).toEqual(semantic(parse('{x: 2 + 3,\n y: 4 + 5}')));
    expect(parse(text).type).toBe('success');
});

test('annotated statements and existing record spellings retain frontend ASTs', () => {
    for (const text of [
        'fn (x: T): T x',
        '{x: 2 + 3}',
        '{x: 2 + 3, y: 4 + 5}',
        'f(2 + 3, 4)',
        '{ let x = y\n x }',
    ]) {
        const braces = text.startsWith('{ let') ? 'statement' : 'record';
        const legacy = readFile(text).node;
        const expected = grammar.parse(
            'Linear',
            legacy.type === 'list' && legacy.kind === '\n' ? legacy.children[0] : legacy,
        );
        expect(expected.type).toBe('success');
        expect(parse(text, braces)).toEqual(expected);
    }
});

test('record mode survives comments, blank lines and explicit continuation', () => {
    for (const gap of ['\n', '\n\n', '/*\n*/', '// comment\n', ',\n', ', /* comment */\n']) {
        expect(compact(interpret('{x: 2 + 3' + gap + 'y: 4 + 5}').node)).toEqual([
            '{,',
            [':', 'x', [' ', '2', '+', '3']],
            [':', 'y', [' ', '4', '+', '5']],
        ]);
    }
    expect(compact(interpret('{x:\n 2 + 3\n y: 4}').node)).toEqual([
        '{,',
        [':', 'x', [' ', '2', '+', '3']],
        [':', 'y', '4'],
    ]);
});

test('gaps retain leading, repeated, trailing punctuation and exact source coverage', () => {
    const text = ' /*lead*/ {,x: 2,, y: 3,} //tail\n';
    const source = readSourceLayout(text);
    for (const sequence of sourceContents(source.root)) {
        const rebuilt =
            sequence.type === 'list'
                ? sequence.raw
                : sequence.type === 'empty'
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
    expect(child.type).toBe('list');
    expect(sourceSeparators(child).map((sep) => sep.kind)).toEqual([',', ':', ',', ',', ':', ',']);
});

test('nested wrappers, colon wrappers, angles and interpolations project recursively', () => {
    for (const text of ['f(Box<T>, [:1, 2:])', '"a ${f(x: 2 + 3)} b"', "'\\u{1f600}'"]) {
        const projected = interpret(text).node;
        const legacy = readFile(text).node;
        expect(compact(projected)).toEqual(
            compact(legacy.type === 'list' ? legacy.children[0] : legacy),
        );
    }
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

test('grammar DSL uses a fixed tight policy without source-language inference', () => {
    for (const file of ['parser-generator/self.cst', 'src/frontend/laminar.cst', 'src/ir.cst']) {
        const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
        const source = readSourceLayout(text, grammarConfig);
        const projected = new LayoutInterpreter(source, () => 'statement').project()!;
        const legacy = readFile(text, grammarConfig).node;
        expect(compact(projected)).toEqual(compact(legacy));
    }
});

test('matcher coercion uses the grammar-selected wrapper context', () => {
    const { node } = interpret('(x: 2 + 3)');
    if (node.type !== 'wrapper') throw new Error('expected wrapper');
    const pat = wrapper('(', list(' ', rest('items', 'any')));
    const legacyMatcher = new Grammar();
    const { listPrecedence, ...legacyNode } = node;
    expect(legacyMatcher.parsePat(pat, legacyNode).type).toBe('success');
    const matcher = new Grammar();
    expect(matcher.parsePat(pat, node).type).toBe('failure');
    expect(matcher.parsePat(wrapper('(', list(',', rest('items', 'any'))), node).type).toBe(
        'success',
    );
});

test('fixed value/statement contexts retain representative IR expression ASTs', () => {
    for (const text of ['42', 'f(1, 2)', '[1, 2]', 'block{}{42}{}']) {
        const legacy = readFile(text).node;
        if (legacy.type !== 'list') throw new Error('expected file list');
        for (const grammar of [irGrammar, valueGrammar]) {
            const expected = grammar.parse('Expr', legacy.children[0]);
            expect(expected.type).toBe('success');
            expect(grammar.parse('Expr', interpret(text, 'statement').node)).toEqual(expected);
        }
    }
});

test('one grammar record pattern handles empty, singleton and multiline records', () => {
    const grammar = new Grammar();
    grammar.add('Field', [
        option(colon(b('name', 'id'), b('value', 'any')), ({ name, value }: any) => ({
            name: name.text,
            value: compact(value),
        })),
    ]);
    grammar.add('Record', [
        option(wrapper('{', list(',', many('fields', 'Field'))), ({ fields }: any) => fields),
    ]);
    for (const [text, fields] of [
        ['{}', []],
        ['{x: 1}', [{ name: 'x', value: '1' }]],
        [
            '{x: 1, y: 2 + 3}',
            [
                { name: 'x', value: '1' },
                { name: 'y', value: [' ', '2', '+', '3'] },
            ],
        ],
        [
            '{x: 1\n y: 2 + 3}',
            [
                { name: 'x', value: '1' },
                { name: 'y', value: [' ', '2', '+', '3'] },
            ],
        ],
    ] as const) {
        const { node } = interpret(text);
        expect(grammar.parse('Record', node)).toEqual({ type: 'success', value: fields });
    }
});

test('head/tail trees own nested contents and survive serialization', () => {
    const source = readSourceLayout(' /*lead*/ f("a ${x: 2 + 3} b", []) //tail');
    expect(Object.keys(source)).toEqual(['root']);
    if (source.root.type !== 'sequence') throw new Error('expected nonempty sequence');
    expect(source.root.leading.text).toBe(' /*lead*/ ');
    expect(source.root.trailing.text).toBe(' //tail');
    expect(source.root.tail[0].gap.text).toBe(''); // f(...) adjacency
    const roundtrip = JSON.parse(JSON.stringify(source));
    const project = (tree: typeof source) => new LayoutInterpreter(tree, () => 'value').project();
    expect(project(roundtrip)).toEqual(project(source));
    const call = source.root.tail[0].atom;
    if (call.type !== 'wrapper' || call.child.type !== 'list') throw new Error('expected call');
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
            expect(contents.separators.every((sep) => sep.kind === ',' || sep.kind === ';')).toBe(
                true,
            );
            continue;
        }
        const gaps =
            contents.type === 'empty'
                ? [contents.gap]
                : [contents.leading, ...contents.tail.map(({ gap }) => gap), contents.trailing];
        expect(gaps.every((gap) => gap.separators.every((sep) => sep.kind === ':'))).toBe(true);
    }
    expect(new LayoutInterpreter(source, () => 'value').project()).toMatchObject({
        type: 'list',
        kind: ';',
    });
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
        const projected = new LayoutInterpreter(source, () => 'value').project();
        const legacy = readFile(text).node;
        const unwrapped =
            legacy.type === 'list' && legacy.kind === '\n' && legacy.children.length === 1
                ? legacy.children[0]
                : legacy;
        expect(compact(projected!)).toEqual(compact(unwrapped));
    }
});
