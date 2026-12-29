// The generated highlights.scm against the web highlighter (`highlightSource`), over every tracked
// file that the strict parser accepts. The roles in the editor are worked out the way Zed does it,
// which highlight-spans.ts describes: the innermost captured node wins, and for one node the last
// pattern.
import { beforeAll, describe, expect, test } from 'bun:test';
import type { Parser, Query } from 'web-tree-sitter';
import { highlightSource, type HighlightRole } from '../../../src/highlight.ts';
import {
    compareHighlights,
    editorRoles,
    measureHighlightRecovery,
    sameRoles,
    type SpanDifference,
} from './highlight-spans.ts';
import { loadHighlights } from './laminar-build.ts';
import { corpus } from './laminar-parity.ts';
import { snippets } from './laminar-snippets.ts';

let parser: Parser;
let query: Query;
beforeAll(async () => {
    ({ parser, query } = await loadHighlights());
}, 60_000);

/**
 * Where the two are meant to differ. A new difference fails the test, and so does another number of
 * an old one. Fix the generator before adding one here.
 */
const intentional: {
    reason: string;
    is: (difference: SpanDifference) => boolean;
    corpus: number;
    snippets: number;
}[] = [
    {
        reason: '`scanSource` calls a hexadecimal literal an identifier, and here it is a number',
        is: ({ text, web, editor }) =>
            /^0x[0-9a-fA-F]+$/.test(text) &&
            (web === 'identifier' || web === 'parameter-declaration') &&
            editor === 'number',
        corpus: 13,
        snippets: 3,
    },
];

const accepted = corpus().filter((file) => file.accepted);

const compareAll = (texts: readonly { path: string; text: string }[]) => {
    const counts = intentional.map(() => 0);
    const others: string[] = [];
    let spans = 0;
    for (const { path, text } of texts) {
        const tree = parser.parse(text)!;
        const result = compareHighlights(query, tree, text);
        tree.delete();
        spans += result.spans;
        for (const d of result.differences) {
            const known = intentional.findIndex(({ is }) => is(d));
            if (known >= 0) counts[known]++;
            else
                others.push(
                    `${path}: ${JSON.stringify(d.text)} at ${d.start} is ${d.web} on the web and ${d.editor} in the editor`,
                );
        }
    }
    return { spans, counts, others };
};

/** The words and marks of a text, each with its role in the editor. */
const roles = (text: string): [string, HighlightRole | undefined][] => {
    const tree = parser.parse(text)!;
    const found = editorRoles(query, tree, text.length);
    tree.delete();
    return highlightSource(text).spans.map(({ start, end }) => {
        const inside = new Set(found.slice(start, end));
        expect({ text: text.slice(start, end), roles: inside.size }).toEqual({
            text: text.slice(start, end),
            roles: 1,
        });
        return [text.slice(start, end), found[start]];
    });
};

describe('parity with the web highlighter', () => {
    test('every tracked file that the strict parser accepts', () => {
        const { spans, counts, others } = compareAll(accepted);
        console.log(
            `highlight parity: ${accepted.length} files, ${spans} spans, ${counts.join(' + ')} intentional differences, ${others.length} others`,
        );
        expect(others.slice(0, 20)).toEqual([]);
        expect(counts).toEqual(intentional.map((entry) => entry.corpus));
        expect(spans).toBeGreaterThan(80_000);
    });

    test('the snippets, which use the alternatives that no tracked file does', () => {
        const { counts, others } = compareAll(snippets.map((text) => ({ path: text, text })));
        expect(others).toEqual([]);
        expect(counts).toEqual(intentional.map((entry) => entry.snippets));
    });
});

describe('what the editor shows', () => {
    test('names in a declaration, however deep', () => {
        const found = roles('fn f(~a, (b, {c: d})): Box<~x!e> { a.b(c) }');
        const of = (role: HighlightRole) => found.filter((r) => r[1] === role).map((r) => r[0]);
        expect(of('function-declaration')).toEqual(['f']);
        expect(of('parameter-declaration')).toEqual(['a', 'b', 'd']);
        expect(of('field')).toEqual(['c']);
        expect(of('type')).toEqual(['Box', 'x', 'e']);
        expect(of('identifier')).toEqual(['a', 'b', 'c']);
        expect(of('operator')).toEqual(['~', '~', '!', '.']);
    });

    test('the `|` between the patterns of an arm is an operator, and what is bound a name', () => {
        const found = roles('fn f(x) { match x { mut Some(a) | Other(a) | true -> a; b -> 0 } }');
        const of = (role: HighlightRole) => found.filter((r) => r[1] === role).map((r) => r[0]);
        expect(of('operator')).toEqual(['|', '|', '->', '->']);
        expect(of('keyword')).toEqual(['fn', 'match', 'mut', 'true']);
        expect(of('identifier')).toEqual(['x', 'Some', 'a', 'Other', 'a', 'a', 'b']);
    });

    test('booleans are keywords in every position', () => {
        for (const text of [
            'fn f(true, x) { 1 }',
            'fn f(mut true) { 1 }',
            'fn f(x) { match x { true -> 1; (true, y) -> 2 } }',
            'fn f(x) { true }',
        ]) {
            const words = [
                ...roles(text),
                ...highlightSource(text).spans.map(
                    (s) => [text.slice(s.start, s.end), s.role] as const,
                ),
            ].filter(([word]) => word === 'true');
            expect(words.length).toBeGreaterThan(1);
            expect({ text, roles: [...new Set(words.map(([, role]) => role))] }).toEqual({
                text,
                roles: ['keyword'],
            });
        }
    });

    test('enum match prefixes are types before the arm block is finished', () => {
        const header = 'match value Schema.Descriptor.';
        const prefixTypes: [string, HighlightRole][] = [
            ['Schema', 'type'],
            ['Descriptor', 'type'],
        ];
        const typeWords = (spans: readonly (readonly [string, HighlightRole | undefined])[]) =>
            spans.filter(([, role]) => role === 'type');
        for (const text of [header + '{BoolKind(_) -> 1; _ -> 0}', header + '{']) {
            const web = highlightSource(text).spans.map(
                ({ start, end, role }) => [text.slice(start, end), role] as const,
            );
            expect(typeWords(web)).toEqual(prefixTypes);
            expect(typeWords(roles(text))).toEqual(prefixTypes);
        }
        expect(typeWords(roles(header))).toEqual(prefixTypes);
    });

    test('strings, with escapes and interpolation', () => {
        expect(roles('"\\ta \\u{41}$ ${f("\\n")}\\q"')).toEqual([
            ['"', 'string'],
            ['\\t', 'escape'],
            ['a ', 'string'],
            ['\\u{41}', 'escape'],
            ['$ ', 'string'],
            ['${', 'punctuation'],
            ['f', 'identifier'],
            ['(', 'punctuation'],
            ['"', 'string'],
            ['\\n', 'escape'],
            ['"', 'string'],
            [')', 'punctuation'],
            ['}', 'punctuation'],
            ['\\q', 'escape'],
            ['"', 'string'],
        ]);
    });

    test('a doc comment has a line to itself', () => {
        const text =
            '/// a\nfn f() {\n    /// b\n    1 /// c\n    // d\n    //// e\n    /// f\n} /// g\n/// h';
        expect(
            roles(text)
                .filter(([word]) => word.startsWith('//'))
                .map(([word, role]) => [word.trim(), role]),
        ).toEqual([
            ['/// a', 'doc-comment'],
            ['/// b', 'doc-comment'],
            ['/// c', 'comment'],
            ['// d', 'comment'],
            ['//// e', 'comment'],
            ['/// f', 'doc-comment'],
            ['/// g', 'comment'],
            ['/// h', 'doc-comment'],
        ]);
    });

    test('an angle bracket is punctuation, and the end of `={...}>` an operator', () => {
        const found = roles('x :: (Box<a>) ={!E}> List<Box<b>>');
        expect(found.filter(([word]) => word === '>').map(([, role]) => role)).toEqual([
            'punctuation',
            'operator',
            'punctuation',
            'punctuation',
        ]);
    });
});

describe('damaged files', () => {
    // Definitions of every kind, so that a damaged one has others before and after it.
    const items = [
        'import a/b as C',
        '/// A pair.\ntype Pair<a> = {first: a, second: Box<a>}',
        'const limit = 0x10 + 2',
        'fn add(x: Int, ~y: Pair<Int>): Int {\n    let z = f(x)(y.first)\n    z + 1\n}',
        'impl Pair {\n    /// Adds.\n    fn sum(self) { "sum ${self.first}\\n" }\n}',
        'fn pick(n) {\n    match n {\n        Some(v) -> if v { 1 } else { 2 }\n        None -> 3\n    }\n}',
        'test "adds" {\n    add(1, true)\n}',
    ];
    const source = items.join('\n\n');
    const rolesOf = (text: string) => {
        const tree = parser.parse(text)!;
        const found = editorRoles(query, tree, text.length);
        const hasError = tree.rootNode.hasError;
        tree.delete();
        return { found, hasError };
    };

    test.each([
        ['a missing colon', 'x: Int', 'x Int'],
        ['a half-typed parameter', 'fn add(x: Int, ~y: Pair<Int>)', 'fn add(x: Int, ~)'],
        ['an unfinished `let`', 'let z = f(x)(y.first)', 'let z ='],
        ['a missing arrow', 'None -> 3', 'None 3'],
        ['an arm with no body', 'Some(v) -> if v { 1 } else { 2 }', 'Some(v) ->'],
        ['an unfinished type', 'second: Box<a>', 'second: '],
        ['a stray closer', 'z + 1', 'z + 1)'],
        ['a stray mark at the top', 'const limit', '= const limit'],
        // What follows completes these two, so the next definition loses some of its roles.
        ['an unfinished constant', '0x10 + 2', '', 1],
        ['an unfinished import', 'as C', 'as', 1],
        // A string can hold newlines, so it takes the rest of the file.
        ['an unfinished string', '\\n"', '\\n', 2],
    ] as [string, string, string, number?][])(
        '%s leaves the other definitions as they were',
        (_, find, replace, reaches = 0) => {
            const at = source.indexOf(find);
            expect(at).toBeGreaterThanOrEqual(0);
            const damaged = source.slice(0, at) + replace + source.slice(at + find.length);
            const before = rolesOf(source);
            const after = rolesOf(damaged);
            expect([before.hasError, after.hasError]).toEqual([false, true]);
            let start = 0;
            const changed: number[] = [];
            const damagedItem = items.findIndex((item) => item.includes(find));
            items.forEach((item, index) => {
                const end = start + item.length;
                const shift = start > at ? replace.length - find.length : 0;
                if (
                    (at < start || at >= end) &&
                    !sameRoles(source, before.found, after.found, start, end, shift)
                )
                    changed.push(index);
                start = end + 2;
            });
            expect(changed).toEqual(Array.from({ length: reaches }, (_, i) => damagedItem + 1 + i));
        },
    );

    test('most definitions away from a random edit look the same', () => {
        const bases = accepted
            .filter(({ text }) => text.length > 1500 && text.length < 6000)
            .filter((_, index) => index % 20 === 0)
            .map(({ text }) => text);
        expect(bases.length).toBeGreaterThan(2);
        const rows = measureHighlightRecovery(parser, query, bases);
        // A lost closer or an unfinished line can reach the items after it (see the recovery table in
        // the plan). The others stay local.
        const least: Record<string, number> = { 'delete closer': 0.85, 'half-typed line': 0.85 };
        for (const { kind, items: n, same } of rows) {
            expect(n).toBeGreaterThan(100);
            expect({ kind, enough: same / n > (least[kind] ?? 0.95), share: same / n }).toEqual({
                kind,
                enough: true,
                share: same / n,
            });
        }
    }, 60_000);
});
