// The generated Laminar parser against the strict one: everything that the strict parser accepts
// parses with no ERROR or MISSING node, with the same tokens. The parser is built by the real CLI
// from src/frontend/laminar.cst and src/frontend/laminar-editor.ts (cached while they are the same).
import { beforeAll, describe, expect, test } from 'bun:test';
import type { Node, Parser, Tree } from 'web-tree-sitter';
import { parseSource } from '../../../src/parse.ts';
import { grammar as strict } from '../../../src/frontend/laminar-parser.ts';
import type { Choice } from '../../grammar-lexer.ts';
import { readSourceLayout } from '../../lexer.ts';
import { loadGenerated } from './laminar-build.ts';
import {
    corpus,
    describeError,
    firstError,
    leafMismatches,
    leaves,
    loweredLaminar,
    parseIncrementally,
    sampleFiles,
    shape,
} from './laminar-parity.ts';
import { snippets } from './laminar-snippets.ts';
import { seeded } from './form-interpreter.ts';
import { dropSubsumed } from './subsume.ts';

let parser: Parser;
beforeAll(async () => {
    ({ parser } = await loadGenerated());
}, 60_000);

const files = corpus();
const accepted = files.filter((file) => file.accepted);

/** Why the generated parser does not read a text as the strict one does, or null if it does. */
const problem = (name: string, text: string): string | null => {
    const tree = parser.parse(text)!;
    const error = firstError(tree.rootNode);
    return error ? describeError(name, text, error) : (leafMismatches(text, tree)[0] ?? null);
};

describe('accept parity', () => {
    test('every tracked file that the strict parser accepts', () => {
        // No file is excluded. If one ever has to be, list it here by name with the reason.
        expect(accepted.flatMap((file) => problem(file.path, file.text) ?? [])).toEqual([]);
        expect(accepted.length).toBeGreaterThan(files.length / 2);
    });

    test('snippets for the alternatives that no tracked file uses', () => {
        for (const text of snippets) {
            expect({ text, diagnostics: parseSource(text).diagnostics }).toEqual({
                text,
                diagnostics: [],
            });
            expect(problem(text, text)).toBeNull();
        }
    });

    test('`async` where a value belongs is refused by the strict parser, and makes no node', () => {
        // The strict parser reads these with the alternatives that `refused` in the metadata names,
        // only to say what to write instead.
        for (const text of [
            'fn f() { async g(1) }',
            'fn f() { g(async g(1)) }',
            'fn f() { let t = async g(1)\n1 }',
            'fn f() {\n    ~async g(1)\n    1\n}',
        ]) {
            const [first] = parseSource(text).diagnostics;
            expect({ text, message: first?.message }).toEqual({
                text,
                message: expect.stringMatching(/^`~?async` gives a lens on a task/),
            });
            expect(shape(parser.parse(text)!)).not.toContain('async_expression');
        }
    });

    test('random files drawn from the grammar', () => {
        const texts = sampleFiles(400, 11);
        expect(texts.length).toBeGreaterThan(1000);
        // Tree-sitter keeps few parallel readings, so an ambiguity can drop the right one. Texts
        // that mix alternatives freely are what would show it.
        expect(
            texts.flatMap((text) => {
                const error = firstError(parser.parse(text)!.rootNode);
                return error ? [describeError(JSON.stringify(text), text, error)] : [];
            }),
        ).toEqual([]);
    });

    test('binary expressions continue across line breaks', () => {
        for (const text of [
            'fn f(a, b) { a ||\n b }',
            'fn f(a, b) { a\n || b }',
            'fn f(a, b) { a +\n b * 2 }',
            'fn f(a, b) { let x = a &&\n not b\n x }',
            'fn f(a, b) { a || // comment\n b }',
            'fn f(a, b) { a ||\n\n b }',
            'fn f(a, b) { a\n +\n b }',
            'fn f(a, b) { a -\n b }',
        ]) {
            expect({ text, diagnostics: parseSource(text).diagnostics }).toEqual({
                text,
                diagnostics: [],
            });
            expect(problem(text, text)).toBeNull();
        }
    });

    test('the corpus and the snippets exercise every alternative that can be reached', () => {
        const used = new Set<string>();
        const visit = (choice: Choice) => {
            used.add(`${choice.rule}#${choice.option}`);
            choice.children.forEach(visit);
        };
        for (const text of [...accepted.map((file) => file.text), ...snippets]) {
            const choice = strict.choicesSource('File', readSourceLayout(text).root);
            if (choice) visit(choice);
        }
        const lowered = loweredLaminar();
        const ids = (rules: typeof lowered.rules) =>
            new Set(
                rules.flatMap((rule) => rule.alternatives.map((alt) => `${rule.rule}#${alt.rank}`)),
            );
        // An alternative in no specialized rule cannot match, and one that an earlier alternative
        // covers is never the one that the ordered choice takes.
        const reachable = ids(dropSubsumed(lowered, ['upper', 'lower']).grammar.rules);
        expect([...reachable].filter((id) => !used.has(id))).toEqual([]);
        // Nothing that the pass calls unreachable may be used after all.
        const strictUses = [...ids(lowered.rules)].filter(
            (id) => !reachable.has(id) && used.has(id),
        );
        expect(strictUses).toEqual([]);
    });
});

describe('tokens', () => {
    test('a name that starts with a digit is one token', () => {
        for (const name of ['12abc', '0xfg', '0x', '1_000', "7'", '0X1'])
            for (const text of [
                `fn f() { ${name} }`,
                `fn f() { g(${name}, 1) }`,
                `fn f(${name}) { 1 }`,
            ])
                expect(problem(text, text)).toBeNull();
    });

    test('the patterns of an arm are its `pat` fields, separated by `|`', () => {
        const arms = (text: string) => {
            expect({ text, diagnostics: parseSource(text).diagnostics }).toEqual({
                text,
                diagnostics: [],
            });
            expect(problem(text, text)).toBeNull();
            const field = (arm: Node, name: string) =>
                arm.children.flatMap((child, i) =>
                    child && arm.fieldNameForChild(i) === name ? [child.text] : [],
                );
            return parser
                .parse(text)!
                .rootNode.descendantsOfType('match_arm')
                .map((arm) => ({
                    pat: field(arm!, 'pat'),
                    bars: arm!.children.filter((child) => child?.type === '|').length,
                    body: field(arm!, 'body'),
                }));
        };
        const block = 'A(x) | B.C(_, x) | x -> x';
        const several = { pat: ['A(x)', 'B.C(_, x)', 'x'], bars: 2, body: ['x'] };
        const one = { pat: ['_'], bars: 0, body: ['y'] };
        for (const head of ['match y ', 'match y T.', 'try f(y) catch ']) {
            const inline = `${head}{ ${block}; mut ${block}; _ -> y }`;
            const lines = `${head}{\n    ${block}\n    mut ${block}\n    _ -> y\n}`;
            for (const body of [inline, lines])
                expect(arms(`fn g(y) { ${body} }`)).toEqual([several, several, one]);
        }
        expect(arms(`fn g(y) { try f(y) catch { ${block} } }`)).toEqual([several]);
        expect(arms(`fn g(~y) ~{ match ~y { ${block}; _ -> y } }`)).toEqual([several, one]);
    });

    test('an arm with a broken list of patterns is an error until it is mended', () => {
        const around = (arm: string) =>
            `fn f(x) {\n    match x {\n        ${arm}\n        _ -> 2\n    }\n}\nfn g(y) { y }`;
        // `^` is where the text that mends the arm goes.
        for (const [arm, mend] of [
            ['A | ^-> 1', 'B '],
            ['^| A -> 1', 'B '],
            ['A | ^| B -> 1', 'C '],
        ]) {
            const at = around(arm).indexOf('^');
            const broken = around(arm.replace('^', ''));
            expect({ arm, strict: parseSource(broken).diagnostics.length > 0 }).toEqual({
                arm,
                strict: true,
            });
            expect({ arm, error: parser.parse(broken)!.rootNode.hasError }).toEqual({
                arm,
                error: true,
            });
            const { text, tree } = parseIncrementally(parser, broken, at, 0, mend);
            expect({ text, diagnostics: parseSource(text).diagnostics }).toEqual({
                text,
                diagnostics: [],
            });
            expect({ text, error: tree.rootNode.hasError }).toEqual({ text, error: false });
        }
        for (const arm of ['Some(A | B) -> 1', 'A | ...r -> 1', 'A | mut B -> 1'])
            expect({ arm, error: parser.parse(around(arm))!.rootNode.hasError }).toEqual({
                arm,
                error: true,
            });
    });

    test('numbers, comments and strings', () => {
        for (const text of [
            'fn f() { 12 + 0x1F + 1.5 }',
            '//// not a doc comment\nfn f() { 1 }',
            '/// doc\nfn f() { 1 }',
            '///\nfn f() { 1 }',
            'fn f() { "a, b: $y ${x + 1} // no comment" }',
            'fn f() { a - 1 }',
            'fn f() { a -1 }',
            'fn f() { a > b }',
        ])
            expect(problem(text, text)).toBeNull();
        const types = (text: string) =>
            parser.parse(text)!.rootNode.children.map((child) => child?.type);
        expect(types('//// no\nx :: Int')[0]).toBe('comment');
        expect(types('/// yes\nx :: Int')[0]).toBe('doc_comment');
        // Only a comment with a line to itself is a doc comment (scanner.test.ts has more cases).
        expect(types('x :: Int /// no\ny :: Int').filter((type) => /comment/.test(type!))).toEqual([
            'comment',
        ]);
    });

    test('known gap: a word that starts a construct, used as a name where that construct may start', () => {
        // The lexer decides between a keyword and a name by what is valid next, and prefers the
        // keyword. The strict parser backtracks. None of these occurs in the corpus. If one starts
        // to parse, move it to the snippets.
        const gaps = ['fn', 'match', 'try', 'throw'].map((word) => `fn f() { ${word}(1) }`);
        gaps.push(...['type', 'const', 'impl', 'test', 'derive'].map((word) => `${word}(1)`));
        gaps.push('type opaque = Int');
        for (const text of gaps) {
            expect({ text, strict: parseSource(text).diagnostics.length }).toEqual({
                text,
                strict: 0,
            });
            expect({ text, error: parser.parse(text)!.rootNode.hasError }).toEqual({
                text,
                error: true,
            });
        }
        // Elsewhere they are names.
        for (const word of ['type', 'test', 'const', 'impl', 'effect', 'app', 'as'])
            for (const text of [`fn f(${word}) { ${word}.x := 1 }`, `fn f() { ${word}(1) }`])
                expect(problem(text, text)).toBeNull();
    });
});

describe('incomplete input', () => {
    const small = accepted.filter((file) => file.text.length > 600 && file.text.length < 6000);

    test('every prefix of some files parses quickly', () => {
        const picked = [...small]
            .sort((a, b) => b.text.length - a.text.length)
            .filter((_, i) => i % 20 === 0);
        expect(picked.length).toBeGreaterThan(2);
        for (const { text } of picked.slice(0, 4)) {
            for (let end = 0; end <= text.length; end++) {
                const began = performance.now();
                const tree = parser.parse(text.slice(0, end));
                expect(tree).not.toBeNull();
                tree!.delete();
                // Typically under 2 ms. The limit only has to tell slow from stuck.
                expect(performance.now() - began).toBeLessThan(1000);
            }
        }
    }, 60_000);

    /** What an edited tree and a fresh one must always agree on: the tokens, and whether any is wrong. */
    const tokens = (tree: Tree) => ({ error: tree.rootNode.hasError, leaves: leaves(tree) });

    test('a parse after an edit takes the same reading of an ambiguous type', () => {
        // `H.R/` starts a `dotted_type`, which the strict parser takes, and the parts of an
        // `effectful_type`, which needs a `!` later. After an edit, the reading that tree-sitter
        // works on first can reuse all that follows in one step, while the other parses it again,
        // so the reading that ends as a `dotted_type` must not be dropped before they meet.
        const source = 'd :: t)H.Re\nfn () {{} {)}}';
        const { text, tree } = parseIncrementally(parser, source, 10, 1, '/');
        const fresh = parser.parse(text)!;
        expect(shape(fresh)).toContain('dotted_type[7,11)');
        expect(shape(tree)).toBe(shape(fresh));
    });

    test('a parse after an edit equals a fresh parse', () => {
        const differing: string[] = [];
        const random = seeded(5);
        const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
        const inserts = [
            '',
            ' ',
            'x',
            '\n',
            '(',
            ')',
            '{',
            '}',
            '"',
            ',',
            ' + 1',
            ':',
            '.',
            'let ',
            '/',
            '/// ',
        ];
        for (let i = 0; i < 1500; i++) {
            const file = pick(small);
            const start = Math.floor(random() * file.text.length);
            const del = Math.floor(random() * 4);
            const ins = pick(inserts);
            const { text, tree } = parseIncrementally(parser, file.text, start, del, ins);
            const fresh = parser.parse(text)!;
            const edit = `${file.path}: deleting ${del} at ${start} and inserting ${JSON.stringify(ins)}`;
            if (shape(tree) !== shape(fresh)) {
                expect({ edit, ...tokens(tree) }).toEqual({ edit, ...tokens(fresh) });
                differing.push(edit);
            }
            tree.delete();
            fresh.delete();
        }
        // Over 45,000 edits (30 seeds), no edit changed the reading.
        expect(differing.length, differing.join('\n')).toBe(0);
    }, 60_000);
});
