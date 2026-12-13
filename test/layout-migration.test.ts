import { expect, test } from 'bun:test';
import { Grammar } from '../parser-generator/grammar-lexer.ts';
import {
    readFile,
    readSourceLayout,
    readSourceLayoutTolerant,
    readLinesTolerant,
} from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { grammar as ir } from '../src/ir-parser.ts';
import { grammar as valueIR } from '../src/value-passing/ir-parser.ts';
import { parseSource } from '../src/parse.ts';
import { highlightSource } from '../src/highlight.ts';
import { formatSource } from '../web/format-source.ts';

const parse = (source: string) => grammar.parseSource<any>('File', readSourceLayout(source).root);
const semantic = (value: unknown) =>
    JSON.parse(
        JSON.stringify(value, (key, value) => (key === 'loc' || key === 'end' ? undefined : value)),
    );

test('production rule contexts retain fields, annotations, bodies, arms and nested singleton chunks', () => {
    for (const source of [
        'app {cli: platform "../cli"}\nrequires {run: (Int) => Int}\nfn main() {1}',
        'type R = {f: (Int) => Int, x: Int = 2 + 3}\nfn id(x: Int): Int {x}\n{id: id, value: id(2 + 3)}',
        'fn f(mut x: Int, g: (Int) => Int): Int {g(x)}\nf(1, fn (x) {x})',
        'fn f(x) {if x then throw Empty else g(h())}',
        'fn f(x) {match x {\n {a: p} -> {a: p + 1}\n _ -> {a: 0}\n}}',
        'fn f(x) {try {x()} catch {\n Empty -> 0\n Odd(n) -> n\n}}',
        'impl T {\n type Pair = (Int, Int)\n fn make() {let (a, b) = (1, 2)\n {a: a + b}}\n}',
        'fn f(x) {"nested ${g(h(x))}!"}',
    ]) {
        const next = parse(source);
        expect(next.type).toBe('success');
        expect(parseSource(source).diagnostics).toEqual([]);
        expect(
            parseSource(source).items.flatMap((item) =>
                item.kind === 'valid' ? [item.value] : [],
            ),
        ).toEqual(next.type === 'success' ? next.value : []);
        expect(semantic(parse(formatSource(source)))).toEqual(semantic(next));
    }
});

test('a multiline first parameter retains its function-type source range', () => {
    // The old reader made the first newline-started argument tight and the
    // comma-started arguments loose. Its special function-type action lost the
    // former annotation's range entirely. The value rule now uses Type uniformly.
    const source = 'fn use(\n    f: (Int) => String,\n    g: (Int) => String,\n) {f(1)}';
    const after = parse(source);
    expect(after.type).toBe('success');
    if (after.type !== 'success') return;
    for (const arg of after.value[0].args)
        expect(source.slice(arg.typ.loc, arg.typ.end)).toBe('(Int) => String');
    expect(semantic(parse(formatSource(source)))).toEqual(semantic(after));
    const annotated = highlightSource(source).spans.filter(
        (span) => source.slice(span.start, span.end) === 'String',
    );
    expect(annotated.map((span) => span.role)).toEqual(['type', 'type']);
});

test('migration keeps invalid syntax invalid and does not enable newline records', () => {
    for (const source of [
        '{x: 1\n y: 2}',
        'fn f(x) {let y =\n y}',
        'fn f(x) {if x then 1}',
        'fn f(x) {match x {_ => 2}}',
    ]) {
        expect(parse(source).type).toBe('failure');
        expect(parseSource(source).diagnostics.length).toBeGreaterThan(0);
    }
});

test('neutral tolerant reading shares strict contents and structural recovery evidence', () => {
    for (const source of [
        '{x: f(2 + 3), y: 4}\nfn f(x: Int): Int {x}',
        'a /*\n*/ b',
        '"x ${f(g())}"',
        '[:1, 2:]',
    ]) {
        expect(readSourceLayoutTolerant(source).root).toEqual(readSourceLayout(source).root);
        expect(readSourceLayoutTolerant(source).errors).toEqual([]);
    }
    for (const source of [
        'a\n)\nb',
        'f([x)\nnext',
        '{x',
        '"${}"\nnext',
        'a\n/* open',
        "a\n'xx'\nnext",
        'f("bad\\q")\nnext',
    ]) {
        const structural = readLinesTolerant(source),
            next = readSourceLayoutTolerant(source);
        expect(next.recoveries).toEqual(structural.recoveries);
        expect(next.errors.map((e) => [e.message, e.loc, e.end, e.related])).toEqual(
            structural.errors.map((e) => [e.message, e.loc, e.end, e.related]),
        );
        expect(next.complete).toBe(structural.complete);
    }
    const damaged = readSourceLayoutTolerant('('.repeat(300) + 'x');
    expect(damaged.complete).toBe(false);
    expect(damaged.recoveries.length).toBeLessThan(200);
});

test('IR source entry uses explicit layouts for both grammars', () => {
    for (const parser of [ir, valueIR]) {
        const ordinary = new Grammar();
        for (const [name, options] of Object.entries(parser.rules)) ordinary.add(name, options);
        for (const source of [
            'f(1, g(2))',
            '(x1)=>x1',
            'match x1 {true -> 1; false -> 2}',
            'block{}{42}{}',
        ]) {
            const node = readFile(source).node;
            if (node.type !== 'list') throw Error('expected structural file');
            const expected = ordinary.parse('Expr', node.children[0]);
            expect(expected.type).toBe('success');
            expect(parser.parseSource('Expr', readSourceLayout(source).root)).toEqual(expected);
        }
    }
});
