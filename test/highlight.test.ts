import { b, list, lit } from '../parser-generator/grammar-lexer.ts';
import { expect, test } from 'bun:test';
import { scanSource } from '../parser-generator/lexer.ts';
import { highlightSource } from '../src/highlight.ts';
import { indexDocComments } from '../src/frontend/doc-comments.ts';
import { parseSource } from '../src/parse.ts';
import { captureSyntax } from '../parser-generator/highlight.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { syntax } from '../src/frontend/laminar-syntax.ts';
import { readLines } from '../parser-generator/lexer.ts';

const roles = (source: string) =>
    highlightSource(source).spans.map((s) => [source.slice(s.start, s.end), s.role]);
function bounded(source: string) {
    const tokens = scanSource(source);
    expect(tokens.map((t) => source.slice(t.start, t.end)).join('')).toBe(source);
    let at = 0;
    for (const token of tokens) {
        expect(token.start).toBe(at);
        at = token.end;
    }
    expect(at).toBe(source.length);
    at = 0;
    for (const span of highlightSource(source).spans) {
        expect(span.start).toBeGreaterThanOrEqual(at);
        expect(span.end).toBeGreaterThan(span.start);
        expect(span.end).toBeLessThanOrEqual(source.length);
        at = span.end;
    }
}

test('incomplete named function labels keyword, name, punctuation and parameter', () => {
    expect(roles('fn greet(na')).toEqual([
        ['fn', 'keyword'],
        ['greet', 'function-declaration'],
        ['(', 'punctuation'],
        ['na', 'parameter-declaration'],
    ]);
});

test('all prefixes and middle edits preserve bounded lossless raw source', () => {
    const programs = [
        'fn greet(name: String) { "hello \\n ${name}!" }\n// end',
        "fn f(a, b) { match a {\nA -> '💥'\nB -> 12.34\n} }",
        'type Box(a) = { value: a }\nfn f(x) { /* comment */ x.value }',
    ];
    for (const program of programs) {
        for (let i = 0; i <= program.length; i++) bounded(program.slice(0, i));
        for (let i = 0; i < program.length; i++)
            bounded(program.slice(0, i) + '`💥' + program.slice(i + 1));
    }
});

test('comments, escapes, characters and interpolation keep their raw spans', () => {
    const source = '"hi \\n ${name} ${"nested"}" /* c */ // EOF';
    expect(roles(source)).toContainEqual(['\\n', 'escape']);
    expect(roles(source)).toContainEqual(['name', 'identifier']);
    expect(roles(source)).toContainEqual(['/* c */', 'comment']);
    expect(roles(source)).toContainEqual(['// EOF', 'comment']);
    expect(roles("'💥'")).toEqual([["'💥'", 'string']]);
    expect(roles('/* unterminated\nfn f() {}')).toEqual([
        ['/* unterminated\nfn f() {}', 'comment'],
    ]);
    expect(roles('"unterminated\nfn f() {}').every(([, role]) => role === 'string')).toBe(true);
});

test('doc comments get a distinct role, ordinary comments do not', () => {
    const source = '/// docs\n// plain\n//// four\nfn f() { 1 } /// trailing\n';
    const spans = roles(source);
    expect(spans).toContainEqual(['/// docs\n', 'doc-comment']);
    expect(spans).toContainEqual(['// plain\n', 'comment']);
    expect(spans).toContainEqual(['//// four\n', 'comment']);
    expect(spans).toContainEqual(['/// trailing\n', 'comment']);
    // The doc index and the highlighter agree on what counts as a doc line.
    const doc = indexDocComments(source, parseSource(source));
    expect(doc.blocks).toHaveLength(1);
    expect(doc.blocks[0].text).toBe('docs');
});

test('grammar budget exhaustion retains lexical labels throughout the buffer', () => {
    const source = 'fn f(x) { "text" }\n// comment\n123';
    const result = highlightSource(source, { grammarBudget: 0 });
    expect(result.grammarComplete).toBe(false);
    expect(result.spans.every((s) => s.basis === 'lexical')).toBe(true);
    expect(result.spans.at(-1)).toMatchObject({ role: 'number', end: source.length });
});

test('context roles do not color an arbitrary identifier as a declaration', () => {
    expect(roles('greet(name)')).toContainEqual(['greet', 'identifier']);
    expect(roles('fn f(x: Int) { x }')).toContainEqual(['Int', 'type']);
    expect(roles('fn f(x: Int) { x }')).toContainEqual(['x', 'parameter-declaration']);
    expect(roles('type Box = { value: Int }')).toContainEqual(['value', 'field']);
});

test('highlighting remains independent of AST actions, including action-rejected syntax', () => {
    const original = grammar.parse;
    grammar.parse = () => {
        throw new Error('AST parser invoked');
    };
    try {
        expect(roles('fn f(x) { if x { 1 } else 2 }')).toContainEqual([
            'f',
            'function-declaration',
        ]);
        expect(roles('fn incomplete(x')).toContainEqual(['x', 'parameter-declaration']);
    } finally {
        grammar.parse = original;
    }
    expect(
        Object.values(syntax.rules)
            .flat()
            .every((p) => !('res' in p)),
    ).toBe(true); // Patterns and metadata only.
});

test('complete evaluator alternatives agree with strict pattern order on valid examples', () => {
    for (const source of ['fn f(x) { x }', 'type T = Int', 'fn f(x) { x + 1 }']) {
        const result = captureSyntax(syntax, readLines(source).nodes);
        expect(result.complete).toBe(true);
        expect(result.captures.length).toBeGreaterThan(0);
    }
});

test('equal partial interpretations discard incompatible roles and keep selected captures local', () => {
    const syntax = {
        rules: {
            TopItem: [list(' ', b('field', 'id'), lit('=')), list(' ', b('type', 'id'), lit(':='))],
        },
        reserved: [],
        keywords: [],
        captures: [
            { rule: 'TopItem', bindings: { field: 'field' as const, type: 'type' as const } },
        ],
    };
    expect(captureSyntax(syntax, readLines('x y').nodes).captures).toEqual([]);
    // The first option's prefix may not hide the later complete alternative.
    expect(captureSyntax(syntax, readLines('x :=').nodes).captures).toEqual([
        { start: 0, end: 1, role: 'type' },
    ]);
});

test('recognized boolean spellings get grammar labels without coloring names containing them', () => {
    expect(roles('true')).toEqual([['true', 'keyword']]);
    expect(roles('falsehood')).toEqual([['falsehood', 'identifier']]);
    // Also where the whole of a parameter or a pattern is one, which has a role of its own.
    expect(
        roles('fn f(true, mut false, x) { 1 }').filter(([, role]) => role === 'keyword'),
    ).toEqual(['fn', 'true', 'mut', 'false'].map((word) => [word, 'keyword']));
    expect(roles('fn f(true, x) { 1 }')).toContainEqual(['x', 'parameter-declaration']);
    expect(roles('fn f(x) { match x { true -> 1; (false, y) -> 2 } }')).toContainEqual([
        'false',
        'keyword',
    ]);
    const source = 'fn f(x) { if not x { 1 } else if x { 2 } else { 3 } }';
    expect(roles(source)).toContainEqual(['if', 'keyword']);
    expect(roles(source)).toContainEqual(['not', 'keyword']);
    expect(roles(source)).toContainEqual(['else', 'keyword']);
    // `then` is an ordinary name now, not a keyword.
    expect(roles('fn f() { then }')).toContainEqual(['then', 'identifier']);
});

test('`impl` and `const` are keywords where they start an item, and nowhere else', () => {
    const source =
        'type N = Int\nimpl N {\n    const one = 1\n    type R = {n: N.R}\n    impl R {}\n}\nconst two = 2';
    const found = roles(source);
    expect(highlightSource(source).grammarComplete).toBe(true);
    expect(found.filter(([text]) => text === 'impl')).toEqual([
        ['impl', 'keyword'],
        ['impl', 'keyword'],
    ]);
    expect(found.filter(([text]) => text === 'const')).toEqual([
        ['const', 'keyword'],
        ['const', 'keyword'],
    ]);
    // What an `impl` names is a type.
    expect(found[found.findIndex(([text]) => text === 'impl') + 1]).toEqual(['N', 'type']);
    expect(found).toContainEqual(['one', 'identifier']);
    for (const names of ['fn impl(const) { impl(const) }', 'impl(1) + const'])
        expect(
            roles(names).filter(([text, role]) => /impl|const/.test(text!) && role === 'keyword'),
        ).toEqual([]);
});

test('an unfinished `impl` or constant keeps its keywords', () => {
    expect(roles('impl N {\n    const b =')).toContainEqual(['const', 'keyword']);
    expect(roles('impl N {\n    fn a(x) { x +')).toContainEqual(['impl', 'keyword']);
    expect(roles('const a =')[0]).toEqual(['const', 'keyword']);
    bounded('impl N {\n    const a = [:"x":]\n    fn f(~p) { ~N.first(~p) }\n}');
});
