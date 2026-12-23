import { beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { Parser } from 'web-tree-sitter';
import { loadParser } from './harness.ts';
import { mulberry32, source } from './scanner-gen.ts';
import { readerEvents, treeEvents } from './scanner-events.ts';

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
