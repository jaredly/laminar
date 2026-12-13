import { expect, test } from 'bun:test';
import {
    dsl,
    compact,
    decodeChar,
    defaultConfig,
    grammarConfig,
    LexError,
    read,
    readFile,
    readLine,
    readLines,
    readLinesTolerant,
    readSourceLayout,
    readSourceLayoutTolerant,
    scanSource,
    stringify,
    type Config,
    type Node,
} from './lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';

const shapes = (source: string) => readLines(source).nodes.map((node) => compact(node));

test('comments retain external and internal newline boundaries and separate atoms', () => {
    for (const source of ['a\n/*c*/b', 'a/*c*/\nb', 'a/*\n*/b', 'a //c\nb', 'a\n/*c*/ /*d*/b']) {
        expect(shapes(source)).toEqual(['a', 'b']);
        expect(readLinesTolerant(source).nodes.map((node) => compact(node))).toEqual(['a', 'b']);
    }
    for (const source of ['a/*c*/b', 'a /*c*/ b']) {
        expect(shapes(source)).toEqual([['seq', 'a', ' ', 'b']]);
        expect(shapes(stringify(readLines(source).nodes[0]))).toEqual(shapes(source));
    }
    // An explicit comma still continues a list across the newline.
    expect(compact(read('[a, //c\n b]'))).toEqual(['[,', 'a', 'b']);
    expect(compact(read('[a, /*\nc*/ b]'))).toEqual(['[,', 'a', 'b']);
});

test('comment markers terminate operators in both scanner and reader', () => {
    const source = 'a+/*c*/b';
    expect(shapes(source)).toEqual([['seq', 'a', '', '+', ' ', 'b']]);
    expect(
        scanSource(source).map((token) => [token.kind, source.slice(token.start, token.end)]),
    ).toEqual([
        ['identifier', 'a'],
        ['operator', '+'],
        ['comment', '/*c*/'],
        ['identifier', 'b'],
    ]);
    expect(() => readLines('a+/*unterminated')).toThrow('never closed');
    expect(scanSource('a+/*unterminated').at(-1)?.kind).toBe('comment');
});

test('comment callbacks receive exact source offsets without leading whitespace', () => {
    const source = 'a\n  /* c */\n // d\nb';
    const comments: [string, number, boolean][] = [];
    readLines(source, { ...defaultConfig, onComment: (...args) => comments.push(args) });
    expect(comments).toEqual([
        ['/* c */', 4, true],
        ['// d\n', 13, false],
    ]);
});

test('strict and tolerant readers agree on valid and mismatched wrapper pairs', () => {
    for (const source of ['[1:]', '(1:)', '{1:}', '[:1]', '(:1)', '{:1}']) {
        expect(() => readLines(source)).toThrow(LexError);
        expect(readLinesTolerant(source).errors.length).toBeGreaterThan(0);
    }
    for (const source of ['[1]', '(1)', '{1}', '[:1:]', '(:1:)', '{:1:}']) {
        const strict = readLines(source);
        const tolerant = readLinesTolerant(source);
        expect(tolerant.errors).toEqual([]);
        expect(tolerant.nodes).toEqual(strict.nodes);
    }
});

test('line API accepts EOF and trailing line comments but rejects another line', () => {
    for (const source of ['a', 'a\n', 'a ', 'a // c', 'a // c\n', 'a /*c*/'])
        expect(compact(readLine(source))).toBe('a');
    for (const source of ['a\nb', 'a //c\nb'])
        expect(() => readLine(source)).toThrow('after the end of the line');
    expect(compact(readLine('a b'))).toEqual(['seq', 'a', ' ', 'b']);
    expect(() => readLine('')).toThrow('nothing to lex');
});

test('redundant fixed punctuation normalizes and leaves no separator metadata', () => {
    const node = read('[,1,,2,]');
    expect(node.type).toBe('wrapper');
    expect(compact(node)).toEqual(['[,', '1', '2']);
    expect(compact(node)).toEqual(compact(read('[1,2]')));
    expect(stringify(node)).toBe(stringify(read('[1,2]')));
    expect(JSON.stringify(node)).not.toContain('separators');
    const [line] = readLines('a,,b;').nodes;
    expect(compact(line)).toEqual(compact(readLines('a,b;').nodes[0]));
    expect(Object.keys(readLines('a,,b;')).sort()).toEqual(['nodes', 'pos']);
    const nested = read('[a,(b,)]');
    expect(JSON.stringify(nested)).not.toContain('separators');
    expect(compact(readLinesTolerant('a,,b;').nodes[0])).toEqual(compact(line));
    expect(readFile('a,').node.end).toBe(2);
});

test('strings round-trip decoded values, literal interpolation markers and all JSON controls', () => {
    const texts = ['${x}', '\x1b', '\b\f\n\r\t\v\0', '\\${x}', '"\\', '💥', '\ud800'];
    for (const text of texts) {
        const node: Node = {
            type: 'list',
            kind: '"',
            children: [{ type: 'id', text, loc: -1 }],
            loc: -1,
        };
        expect(compact(read(stringify(node)))).toEqual(['"', text]);
    }
    for (const source of ['"\\${x}"', '"\\e"', '"a${name}b"', '"${"nested"}"'])
        expect(compact(read(stringify(read(source))))).toEqual(compact(read(source)));
    expect(() => stringify({ type: 'list', kind: '"', children: [read('[]')], loc: -1 })).toThrow(
        'string text',
    );
});

test('escape decoding is shared by strings, characters and scanner spans', () => {
    expect(compact(read('"\\u0041\\x42\\u{1f4a5}"'))).toEqual(['"', 'AB💥']);
    for (const [raw, value] of [
        ["'\\u0041'", 'A'],
        ["'\\x42'", 'B'],
        ["'\\u{1f4a5}'", '💥'],
    ]) {
        expect(read(raw).type).toBe('id');
        expect(decodeChar(raw)).toBe(value);
    }
    const source = '"\\u0041\\x42\\u{1f4a5}"';
    expect(
        scanSource(source)
            .filter((token) => token.kind === 'escape')
            .map((token) => source.slice(token.start, token.end)),
    ).toEqual(['\\u0041', '\\x42', '\\u{1f4a5}']);
    for (const source of ['"\\q"', '"\\uZZZZ"', '"\\xQ1"', '"\\u{110000}"', "'\\q'", "'\\uD800'"])
        expect(() => read(source)).toThrow(LexError);
    expect(compact(read('"\\q"', grammarConfig))).toEqual(['"', 'q']);
});

test('configuration rejects nonsticky/empty matches and honors enabled quotes', () => {
    for (const key of ['id', 'op', 'aftercolon', 'lineComment', 'multiComment'] as const) {
        for (const pattern of [/[a-z]+/, /(?:)/y]) {
            const config: Config = { ...defaultConfig, [key]: pattern };
            expect(() => readLines('a', config)).toThrow(TypeError);
            expect(() => scanSource('a', config)).toThrow(TypeError);
        }
    }
    expect(() => readLines('a', { ...defaultConfig, id: /(?=a)/y })).toThrow(TypeError);
    const config = { ...defaultConfig, quotes: '' };
    expect(() => read('"x"', config)).toThrow();
    expect(scanSource('"x"', config)[0].kind).toBe('unknown');
    expect(() => read("'a'", config)).toThrow();
    const cloned = { ...defaultConfig, multiComment: new RegExp(defaultConfig.multiComment!) };
    expect(() => readLines('/* missing', cloned)).toThrow('never closed');
    expect(scanSource('/* missing', cloned).at(-1)?.kind).toBe('comment');
});

test('strict recursion fails with a lexical limit rather than overflowing the stack', () => {
    try {
        read('('.repeat(1000));
        throw new Error('expected a depth limit');
    } catch (error) {
        expect(error).toBeInstanceOf(LexError);
        expect((error as LexError).recovery).toBe('limit');
    }
});

test('existing source syntax and grammar bootstrap conventions stay intact', () => {
    expect(grammar.parse('Linear', readLines('1 + 2').nodes[0]).type).toBe('success');
    expect(grammar.parse('Linear', readLines('1+2').nodes[0]).type).toBe('failure');
    expect(compact(read('{x: 2 + 3}'))).toEqual(['{', ['seq', 'x', ':', '2', ' ', '+', ' ', '3']]);
    expect(compact(readLine('let x: T = y'))).toEqual([
        'seq',
        'let',
        ' ',
        'x',
        ':',
        'T',
        ' ',
        '=',
        ' ',
        'y',
    ]);
    expect(compact(readLine('name:Rule', grammarConfig))).toEqual(['seq', 'name', ':', 'Rule']);
});

test('explicit DSL builders distinguish colon wrappers from colon lists', () => {
    const colonList = dsl.l('[:', ['a', 'b']);
    const colonWrapper = dsl.w('[:', dsl.list(',', ['a', 'b']));
    expect(colonList.type === 'wrapper' && colonList.kind).toBe('[');
    expect(colonWrapper.kind).toBe('[:');
    expect(dsl.l('[:,', ['a', 'b'])).toEqual(colonWrapper);
    expect(stringify(colonWrapper)).toBe('[:a, b:]');
    expect(() => dsl.l('bogus', [])).toThrow(TypeError);
});

test('structural APIs preserve atom and line contracts with one context-free layout', () => {
    expect(compact(read(':'))).toBe(':');
    expect(compact(read('<'))).toBe('<');
    for (const text of ['a b', 'a,b', ' a', 'a ', 'a\n'])
        expect(() => read(text)).toThrow(LexError);
    for (const text of ['{x: 2 + 3}', '{\nx: 2 + 3}', '[x: 2 + 3]', '(x: 2 + 3)']) {
        const node = read(text);
        expect(node.type === 'wrapper' && node.child && compact(node.child)).toEqual([
            'seq',
            'x',
            ':',
            '2',
            ' ',
            '+',
            ' ',
            '3',
        ]);
        expect(readLine(text + '\n')).toEqual(node);
        expect(readLines(text).nodes).toEqual([node]);
        expect(readLinesTolerant(text).nodes).toEqual([node]);
    }
});

test('shared source reading preserves valid contents and scanner coverage across delimiter edits', () => {
    let seed = 1729;
    const alphabet = [
        'a',
        ' ',
        '\n',
        ':',
        ',',
        ';',
        '(',
        ')',
        '[',
        ']',
        '{',
        '}',
        '/*c*/',
        '//c\n',
        '\"x\"',
        '\"${a}\"',
        '\"\\q\"',
    ];
    let accepted = 0;
    for (let sample = 0; sample < 500; sample++) {
        let text = '';
        for (let i = 0; i < 12; i++) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            text += alphabet[seed % alphabet.length];
        }
        const tolerant = readSourceLayoutTolerant(text);
        const { pos, ...evidence } = tolerant;
        const { pos: repeatedPos, ...repeated } = readSourceLayoutTolerant(text);
        expect(evidence).toEqual(repeated);
        expect(pos(text.length)).toEqual(repeatedPos(text.length));
        expect(tolerant.recoveries.length).toBeLessThan(200);
        const events = scanSource(text);
        expect(events.map((event) => text.slice(event.start, event.end)).join('')).toBe(text);
        for (let i = 0; i < events.length; i++) {
            expect(events[i].start).toBe(i ? events[i - 1].end : 0);
            expect(events[i].end).toBeGreaterThan(events[i].start);
        }
        let strict;
        try {
            strict = readSourceLayout(text);
        } catch (error) {
            expect(error).toBeInstanceOf(LexError);
            continue;
        }
        accepted++;
        expect(tolerant.root).toEqual(strict.root);
        expect(tolerant.errors).toEqual([]);
        expect(tolerant.complete).toBe(true);
    }
    expect(accepted).toBeGreaterThan(0);
});
