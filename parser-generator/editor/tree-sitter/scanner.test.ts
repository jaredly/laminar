import { beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Parser } from 'web-tree-sitter';
import { buildGrammar, loadParser } from './harness.ts';
import { mulberry32, source } from './scanner-gen.ts';
import { readerEvents, treeEvents } from './scanner-events.ts';
import { isDocLine } from '../../../src/frontend/doc-comments.ts';
import { scanSource } from '../../lexer.ts';

// Runs the real scanner.c, through a minimal grammar, against the strict reader.
// Needs `bun install` and the first wasm build downloads wasi-sdk; see harness.ts.
const here = import.meta.dir;
let parser: Parser;

// Gap tokens are zero width by default. `GAP_CONSUMES` makes them cover the gap; both must agree
// with the reader.
const modes = [
    { name: 'zero-width gap tokens', ops: 'ops.h' },
    { name: 'gap tokens that consume the gap', ops: 'ops-consuming.h' },
];

/** The offsets of the doc comments, or undefined if the tree has errors. */
const docComments = (text: string) => {
    const tree = parser.parse(text)!;
    const found = tree.rootNode.hasError
        ? undefined
        : tree.rootNode
              .descendantsOfType('doc_comment')
              .map((node) => [node!.startIndex, node!.endIndex]);
    tree.delete();
    return found;
};
const docLines = (text: string) =>
    scanSource(text)
        .filter((token) => isDocLine(text, token))
        .map((token) => [token.start, token.end]);

const compare = (text: string) => {
    let expected: string[];
    try {
        expected = readerEvents(text);
    } catch {
        return 'rejected' as const;
    }
    const tree = parser.parse(text)!;
    const actual = treeEvents(text, tree.rootNode);
    tree.delete();
    if (!actual) return { text, firstDifference: 'the tree has errors' };
    let at = 0;
    while (at < actual.length && actual[at] === expected[at]) at++;
    return at === expected.length && at === actual.length
        ? ('same' as const)
        : {
              text,
              firstDifference: {
                  at,
                  expected: expected.slice(at, at + 3),
                  actual: actual.slice(at, at + 3),
              },
          };
};

// The other mode has no doc comments (DOC_PREFIX is not defined for it).
describe.each(modes)('scanner against the reader: $name', ({ ops }) => {
    beforeAll(async () => {
        ({ parser } = await loadParser({
            name: `scanner-test-${ops}`,
            grammar: join(here, 'test-grammar', 'grammar.js'),
            sources: [
                join(here, 'scanner.c'),
                { from: join(here, 'test-grammar', ops), as: 'ops.h' },
            ],
        }));
    }, 600_000);

    test('gap classes from the plan', () => {
        const classes = (text: string) =>
            readerEvents(text)
                .filter((e) => e.startsWith('g:'))
                .map((e) => e.slice(2).split('@')[0]);
        const cases: [string, string[]][] = [
            ['a(b)', ['tight']],
            ['a (b)', ['sp']],
            ['a \nb', ['newline']],
            ['a // c\nb', ['newline']],
            ['a/* c */b', ['sp']],
            ['a: b c', ['colon', 'sp']],
            ['a : b c', ['colon', 'sp']],
            ['a\n: b', ['colon']],
            ['a :: b', ['sp', 'sp']],
            ['a,\nb', ['comma']],
            ['a\n,b', ['comma']],
            ['a\nb, c', ['newline', 'comma']],
            ['a\nelse', ['sp']],
            ['a\nelsewhere', ['newline']],
            ['a\nelsewhere b', ['newline', 'sp']],
            ["a\nelse'", ['newline']],
            ['a, b; c', ['comma', 'semi']],
            ['[a,,b,]', ['comma']],
            ['a:-1', ['colon', 'tight']],
        ];
        for (const [text, expected] of cases) {
            expect(classes(text)).toEqual(expected);
            expect(compare(text)).toBe('same');
        }
    });

    test('operators, angle brackets and strings', () => {
        const cases = [
            'a<=b',
            'a<b>',
            'a < b',
            'Box<Box<a>>',
            'Box<~a>',
            'Box<~>',
            'a<-b',
            'a<<b',
            'a<b>>c',
            '1<2',
            'x<// c\n>',
            'x< a, b >',
            'a +// c\n b',
            'a +/* c */- b',
            'a / b',
            'a /= b',
            'a/b',
            'a:=b',
            'a := b',
            'a:-1',
            'a :- 1',
            'a +: b',
            'a ||\n b',
            'a\n || b',
            'a -\n b',
            'a\n - b',
            'a\n not b',
            'a &&\n not b',
            'a + // comment\n b',
            'a +\n\n b',
            'a\n +\n b',
            '"a ${ b, c } d"',
            '"${a}${b}"',
            '"${ "${ x }" }"',
            '"a // b /* c */ , ; :"',
            "a'b' 'c'",
            '(a:)',
            'a\r\nb',
            'a\rb',
        ];
        for (const text of cases) {
            const result = compare(text);
            if (result !== 'same' && result !== 'rejected')
                throw new Error(JSON.stringify(result, null, 1));
        }
    });

    test.if(ops === 'ops.h')('a doc comment has a line to itself, as `isDocLine` says', () => {
        const cases: [string, number][] = [
            ['/// a', 1],
            ['/// a\nb', 1],
            ['  /// a\n\t/// b\nc', 2],
            ['///\nb', 1],
            ['a /// b\nc', 0],
            ['a, /// b\nc', 0],
            ['a\n, /// b\nc', 0],
            ['a\n/// b\n, c', 1],
            ['a // b\n/// c\nd', 1],
            ['a /* b\n */ /// c\nd', 0],
            ['(a\n  /// b\n)', 1],
            ['(\n  /// b\na /// c\n)', 1],
            ['f<a\n/// b\n>', 1],
            ['//// a\nb', 0],
            ['a\n//// b\n/// c\nd', 1],
            ['a\n// /// b\nc', 0],
            ['"\n/// a\n"', 0],
            ['"a${\n/// b\nc}\n/// d\n"', 1],
            ['a\r\n/// b\r\nc', 1],
        ];
        for (const [text, count] of cases) {
            expect({ text, found: docLines(text).length }).toEqual({ text, found: count });
            expect({ text, found: docComments(text) }).toEqual({ text, found: docLines(text) });
            expect(compare(text)).toBe('same');
        }
        let seen = 0;
        for (let seed = 1; seed <= 2000; seed++) {
            const text = source(mulberry32(seed));
            const found = docComments(text);
            if (!found) continue;
            expect({ text, found }).toEqual({ text, found: docLines(text) });
            seen += found.length;
        }
        expect(seen).toBeGreaterThan(300);
    });

    test('seeded random sources agree with the reader', () => {
        let same = 0;
        let rejected = 0;
        const failures: { seed: number; text: string }[] = [];
        for (let seed = 1; seed <= 4000; seed++) {
            const text = source(mulberry32(seed));
            const result = compare(text);
            if (result === 'same') same++;
            else if (result === 'rejected') rejected++;
            else failures.push({ seed, ...result });
        }
        // Most generated text must be readable, or the comparison proves little.
        expect(same).toBeGreaterThan(2000);
        console.log(
            `scanner differential: ${same} agree, ${rejected} rejected by the reader, ${failures.length} differ`,
        );
        // The shortest failures are the easiest to read.
        failures.sort((a, b) => a.text.length - b.text.length);
        expect(failures.slice(0, 3)).toEqual([]);
    });
});

// Zed compiles a grammar with WASI clang and loads it into its own runtime, which provides only the
// C library functions below (the set that tree-sitter's wasm runtime exports). A scanner that calls
// anything else still builds here, but fails to load in Zed. This build is made the same way, so it
// reports the imports that would fail. The list is the runtime's: add to it only after checking that
// the runtime provides the function.
const runtimeProvided = [
    'calloc',
    'free',
    'malloc',
    'realloc',
    'memchr',
    'memcmp',
    'memcpy',
    'memmove',
    'memset',
    'strcmp',
    'strlen',
    'strncat',
    'strncmp',
    'strncpy',
    'towlower',
    'towupper',
    'iswalnum',
    'iswalpha',
    'iswblank',
    'iswdigit',
    'iswlower',
    'iswpunct',
    'iswspace',
    'iswupper',
    'iswxdigit',
];

test('the scanner imports only C library functions that the tree-sitter wasm runtime provides', () => {
    const report = buildGrammar({
        name: 'scanner-test-imports',
        grammar: join(here, 'test-grammar', 'grammar.js'),
        sources: [
            join(here, 'scanner.c'),
            { from: join(here, 'test-grammar', 'ops.h'), as: 'ops.h' },
        ],
    });
    const module = new WebAssembly.Module(readFileSync(report.wasm));
    const imported = WebAssembly.Module.imports(module)
        .filter((entry) => entry.kind === 'function')
        .map((entry) => entry.name);
    const provided = new Set(runtimeProvided);
    expect(imported.filter((name) => !provided.has(name))).toEqual([]);
}, 600_000);
