import { expect, it } from 'bun:test';
import {
    compact,
    defaultConfig,
    grammarConfig,
    readFile,
    readLines,
    readLinesTolerant,
    scanSource,
    stringify,
    type Node,
} from './lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { highlightSource } from '../src/highlight.ts';
import { formatSource } from '../web/format-source.ts';
import { typedProgram } from '../test/backend/typed-program.ts';

const tree = (source: string) => readFile(source).node;
/** The first line of the file, as the source nodes the reader makes. */
const one = (source: string): Node => readLines(source).nodes[0];
const parse = (rule: string, source: string) => {
    const result = grammar.parse(rule, rule === 'File' ? tree(source) : one(source));
    if (result.type === 'failure') throw Error(rule + ' failed for ' + source);
    return JSON.parse(
        JSON.stringify(result.value, (key, value) =>
            key === 'loc' || key === 'end' ? undefined : value,
        ),
    );
};

it('contains commas, whitespace and nested closing angles within type arguments', () => {
    expect(compact(one('Map<K, List<V>>'))).toEqual([
        'seq',
        'Map',
        '',
        ['<,', 'K', ['seq', 'List', '', ['<', 'V']]],
    ]);
    expect(compact(one('Box<a>=x'))).toEqual(['seq', 'Box', '', ['<', 'a'], '', '=', '', 'x']);
    const wrapper = one('Box<a>');
    expect(wrapper.end).toBe(6);
});

it('keeps unattached and compound angle operators available', () => {
    for (const op of ['<', '<=', '<<', '<~', '<=>', '>', '>=', '>>']) {
        expect(compact(one('a ' + op + ' b'))).toEqual(['seq', 'a', ' ', op, ' ', 'b']);
    }
    for (const op of ['<=', '<<', '<=>']) {
        expect(compact(one('a' + op + 'b'))).toEqual(['seq', 'a', '', op, '', 'b']);
    }
    expect(compact(one('1<2'))).toEqual(['seq', '1', '', '<', '', '2']);
    // Comments separate atoms (lexer-improvements), so this reads like `a <b`.
    expect(compact(one('a/* gap */<b'))).toEqual(compact(one('a <b')));
    expect(compact(one('a <b'))).toEqual(['seq', 'a', ' ', '<', '', 'b']);
    expect(compact(readFile('a<b', grammarConfig).node)).toEqual(['seq', 'a', '', '<', '', 'b']);
    expect(compact(readFile('a<b', { ...defaultConfig, attachedAngles: false }).node)).toEqual([
        'seq',
        'a',
        '',
        '<',
        '',
        'b',
    ]);
    expect(() => tree('a<b')).toThrow('never closed');
});

it('splits configured prefixes only after an adjacent name', () => {
    expect(compact(one('Box<~a>'))).toEqual(['seq', 'Box', '', ['<', ['seq', '~', '', 'a']]]);
    expect(parse('Type', 'Box<~a>')).toEqual(parse('Type', 'Box(~a)'));
    expect(parse('Type', 'Map<~a, Box<~b>>')).toEqual(parse('Type', 'Map(~a, Box(~b))'));
    for (const source of ['Box <~a', 'Box/*gap*/<~a', '1<~a']) {
        expect(
            scanSource(source)
                .filter((t) => t.kind === 'operator')
                .map((t) => source.slice(t.start, t.end)),
        ).toEqual(['<~']);
    }
    for (const config of [
        grammarConfig,
        { ...defaultConfig, attachedAngles: false },
        { ...defaultConfig, attachedAnglePrefixes: [] },
        { ...defaultConfig, attachedAnglePrefixes: [''] },
    ]) {
        const source = 'Box<~a>';
        expect(compact(readFile(source, config).node)).toEqual([
            'seq',
            'Box',
            '',
            '<~',
            '',
            'a',
            '',
            '>',
        ]);
        expect(
            scanSource(source, config)
                .filter((t) => t.kind === 'operator')
                .map((t) => source.slice(t.start, t.end)),
        ).toEqual(['<~', '>']);
    }
    const config = { ...defaultConfig, attachedAnglePrefixes: ['!!'] };
    expect(compact(readFile('Box<!!a>', config).node)).toEqual([
        'seq',
        'Box',
        '',
        ['<', ['seq', '!!', '', 'a']],
    ]);
    expect(compact(readFile('Box<!a>', config).node)).toEqual([
        'seq',
        'Box',
        '',
        '<!',
        '',
        'a',
        '',
        '>',
    ]);
    expect(() => tree('Box<~a')).toThrow('never closed');
});

it('uses the same prefix split for tolerant reading, scanning and highlighting', () => {
    const source = 'f :: Box<~List<~a>>';
    const result = readLinesTolerant(source);
    expect(result.errors).toEqual([]);
    expect(result.nodes.map((n) => compact(n))).toEqual([compact(one(source))]);
    const tokens = scanSource(source);
    expect(tokens.map((t) => source.slice(t.start, t.end)).join('')).toBe(source);
    expect(
        tokens.filter((t) => t.kind === 'operator').map((t) => source.slice(t.start, t.end)),
    ).toEqual(['::', '~', '~']);
    expect(
        tokens.filter((t) => t.kind === 'punctuation').map((t) => source.slice(t.start, t.end)),
    ).toEqual(['<', '<', '>', '>']);
    expect(highlightSource(source).grammarComplete).toBe(true);
});

it('prints attached allowed prefixes and retains gaps for disallowed ones', () => {
    const node = tree('Box< ~a>');
    expect(stringify(node)).toBe('Box<~a>');
    expect(formatSource('Box< ~a>')).toBe('Box<~a>\n');
    for (const config of [defaultConfig, { ...defaultConfig, attachedAnglePrefixes: [] }]) {
        const printed = stringify(node, config);
        expect(compact(readFile(printed, config).node)).toEqual(compact(node));
    }
    const config = { ...defaultConfig, attachedAnglePrefixes: ['!!'] };
    const custom = readFile('Map<Box<!!a>, Box< ~b>>', config).node;
    const printed = stringify(custom, config);
    expect(printed).toBe('Map<Box<!!a>, Box< ~b>>');
    expect(compact(readFile(printed, config).node)).toEqual(compact(custom));
    expect(stringify(tree('Box< =a>'))).toBe('Box< =a>');
});

it('retains operator tokens inside angle arguments and nested ordinary wrappers', () => {
    expect(parse('Type', 'Box<(a) => b>')).toEqual(parse('Type', 'Box((a) => b)'));
    expect(compact(one('Box<(a > b)>'))).toEqual([
        'seq',
        'Box',
        '',
        ['<', ['(', ['seq', 'a', ' ', '>', ' ', 'b']]],
    ]);
});

it('builds the existing type AST for all application paths', () => {
    for (const [angle, round] of [
        ['Map<k, List<v>>', 'Map(k, List(v))'],
        ['G.Map<a>', 'G.Map(a)'],
        ['G.R.S<b>', 'G.R.S(b)'],
        ['~Box<a>', '~Box(a)'],
        ['=Box<a>', '=Box(a)'],
        ['Box<a>/Other<b>', 'Box(a)/Other(b)'],
        ['Box<a>/=Other<b>', 'Box(a)/=Other(b)'],
        ['Box< ~a>', 'Box(~a)'],
        ['Box<((a) ={x: X}> b)>', 'Box(((a) ={x: X}> b))'],
        ['~Box<a>!e', '~Box(a)!e'],
        ['Box<\n a,\n b,\n>', 'Box(a, b)'],
    ])
        expect(parse('Type', angle)).toEqual(parse('Type', round));
});

it('accepts angle parameters on aliases and nominal declarations', () => {
    for (const modifiers of ['', 'linear ', 'opaque ', 'linear opaque ']) {
        expect(parse('File', 'type ' + modifiers + 'Box<a> = List<a>')).toEqual(
            parse('File', 'type ' + modifiers + 'Box(a) = List(a)'),
        );
    }
    expect(parse('File', 'alias Box<a> = List<a>')).toEqual(
        parse('File', 'alias Box(a) = List(a)'),
    );
    expect(parse('File', 'f :: (Map<k, v>) => List<v>')).toEqual(
        parse('File', 'f :: (Map(k, v)) => List(v)'),
    );
});

it('checks a program with angle declarations and annotations', () => {
    expect(() =>
        typedProgram(
            [
                'alias Pair<a, b> = (a, b)',
                'fn first(x: Pair<U64, Bool>): U64 {\n let (a, _) = x\n a\n}',
                'first((42, true))',
            ].join('\n'),
        ),
    ).not.toThrow();
});

it('reports missing angles and recovers at enclosing delimiters', () => {
    expect(() => tree('Box<a')).toThrow('never closed');
    const result = readLinesTolerant('(Box<a)\nx');
    expect(result.recoveries).toContainEqual({
        kind: 'missing',
        expected: '>',
        at: 6,
        opener: 4,
        diagnosticId: 0,
    });
    expect(result.nodes.map((n) => compact(n))).toEqual([
        ['(', ['seq', 'Box', '', ['<', 'a']]],
        'x',
    ]);
});

it('scans angle punctuation without splitting arrows or comparisons', () => {
    const source = 'Map<K, Box<(a) => b>>>=x';
    const tokens = scanSource(source);
    expect(tokens.map((t) => source.slice(t.start, t.end)).join('')).toBe(source);
    expect(
        tokens.filter((t) => t.kind === 'operator').map((t) => source.slice(t.start, t.end)),
    ).toEqual(['=>', '>=']);
    expect(
        tokens.filter((t) => t.kind === 'punctuation').map((t) => source.slice(t.start, t.end)),
    ).toEqual(['<', ',', '<', '(', ')', '>', '>']);
    const nested = 'Box<(a > b)>';
    expect(
        scanSource(nested)
            .filter((t) => t.kind === 'operator')
            .map((t) => nested.slice(t.start, t.end)),
    ).toEqual(['>']);
    const interpolated = '"${Box<a>}"';
    expect(scanSource(interpolated).filter((t) => t.kind === 'operator')).toEqual([]);
});

it('highlights angle type arguments and reads them identically in tolerant mode', () => {
    const source = 'f :: (Map<k, List<v>>) => List<v>';
    const result = readLinesTolerant(source);
    expect(result.errors).toEqual([]);
    expect(result.nodes.map((n) => compact(n))).toEqual([compact(one(source))]);
    const highlighted = highlightSource(source);
    expect(highlighted.grammarComplete).toBe(true);
    expect(
        highlighted.spans.filter((s) => s.role === 'type').map((s) => source.slice(s.start, s.end)),
    ).toEqual(['Map', 'k', 'List', 'v', 'List', 'v']);
});

it('keeps scanner recovery aligned with missing angle recovery', () => {
    const source = '(Box<a)\nx > y';
    const tokens = scanSource(source);
    expect(
        tokens.filter((t) => t.kind === 'operator').map((t) => source.slice(t.start, t.end)),
    ).toEqual(['>']);
    expect(readLinesTolerant(source).errors).toHaveLength(1);
});

it('round trips angle wrappers including operator-leading arguments', () => {
    for (const source of ['Box<~a>', 'Box< ~a>', 'Map<a, List<~b>>', 'Box<(a) => b>', 'Box< >']) {
        expect(compact(tree(stringify(tree(source))))).toEqual(compact(tree(source)));
        expect(compact(tree(formatSource(source)))).toEqual(compact(tree(source)));
    }
});
