// The four headers of `for`. The checker refuses every loop until it can check one.
import { describe, expect, it } from 'bun:test';
import type { CompileError } from '../src/core/errors.ts';
import { formatSource } from '../src/format-source.ts';
import { free, type Linear } from '../src/frontend/ast.ts';
import { captureUses } from '../src/frontend/captures.ts';
import { rewritePure } from '../src/frontend/pure.ts';
import { highlightSource } from '../src/highlight.ts';
import { lexicalBindings } from '../src/language-service/lexical.ts';
import { parseSource } from '../src/parse.ts';
import { checkSource } from './backend/checked-source.ts';

const problems = (source: string) => parseSource(source).diagnostics.map((d) => d.message);
const parsed = (source: string) => {
    const { items, diagnostics } = parseSource(source);
    expect({ source, diagnostics }).toEqual({ source, diagnostics: [] });
    const [item] = items;
    if (items.length !== 1 || item?.kind !== 'valid') throw new Error(`Refused ${source}`);
    return item;
};
const loop = (source: string) => {
    const value = parsed(source).value as Linear;
    if (value.type !== 'for') throw new Error(`Not a loop: ${source}`);
    return value;
};
/** A tree without its positions. */
const shape = (value: unknown): unknown =>
    JSON.parse(
        JSON.stringify(value, (key, child) =>
            ['loc', 'end', 'sourceName'].includes(key) ? undefined : child,
        ),
    );
const failure = (source: string) => {
    try {
        checkSource(source);
    } catch (e) {
        return (e as CompileError).code;
    }
    return 'ok';
};

const id = (text: string) => ({ type: 'id', text });
const headers = [
    'for x in xs { f(x) }',
    'for mut x in xs { f(x) }',
    'for ~x in ~xs { f(~x) }',
    'for mut ~x in ~xs { x = 0 }',
    'for (key, value) in entries(m) { f(key, value) }',
    'for {x, y: z} in points { f(x, z) }',
    'for mut ~(position, velocity) in ~particles { position = dup(~velocity) }',
    'for ~Point.(x) in ~s.points[0].all { f(~x) }',
    'for _ in 0..n - 1 { f() }',
    'for i in 0.. -1 { f(i) }',
    'for i in !a.. !b { f(i) }',
    'for x in Box.{items: 1} { f(x) }',
    'for ~x in ~Vector.slice(0, count, ~xs) {\n    f(~x)\n    g(~x)\n}',
];

describe('for syntax', () => {
    it('reads the mode of each header', () => {
        expect(shape(loop('for x in xs { x }'))).toEqual({
            type: 'for',
            pat: id('x'),
            source: id('xs'),
            body: id('x'),
        });
        expect(shape(loop('for mut x in xs { x }'))).toEqual({
            type: 'for',
            mut: true,
            pat: id('x'),
            source: id('xs'),
            body: id('x'),
        });
        const lenses = {
            type: 'for',
            pat: { type: 'lens', inner: id('x') },
            source: { type: 'lens', lens: id('xs') },
            body: id('x'),
        };
        expect(shape(loop('for ~x in ~xs { x }'))).toEqual(lenses);
        expect(shape(loop('for mut ~x in ~xs { x }'))).toEqual({ ...lenses, mut: true });
    });

    it('takes patterns, calls, field reads and operators', () => {
        expect(loop('for (a, b) in f(c).d { a }')).toMatchObject({
            pat: { type: 'tuple' },
            source: { type: 'field', name: 'd', target: { type: 'apply' } },
        });
        expect(loop('for mut ~(a, b) in ~Vector.slice(0, n, ~v) { a = b }')).toMatchObject({
            pat: { type: 'lens', inner: { type: 'tuple' } },
            source: { lens: { type: 'apply', fn: { name: 'slice' } } },
        });
        // The end of the range is all of `n - 1`.
        for (const range of ['0..n - 1', '0 .. n - 1'])
            expect(loop(`for i in ${range} { i }`).source).toMatchObject({
                name: 'Range',
                args: [{ fields: [{ name: 'start' }, { value: { fn: { text: '-' } } }] }],
            });
    });

    it('gives an empty body no value, and lets one end with an assignment', () => {
        expect(loop('for x in xs {}').body).toMatchObject({ type: 'tuple', items: [] });
        expect(loop('for x in xs { y = x }').body).toMatchObject({ type: 'let' });
        expect(problems('for x in y = xs { x }')).not.toEqual([]);
    });

    it('is one statement of a block', () => {
        expect(parsed('fn f(xs) {\n for x in xs { x }\n 1\n}').value).toMatchObject({
            body: { type: 'let', pat: { type: 'drop' }, value: { type: 'for' } },
        });
    });

    it('covers its source, and that of its binding', () => {
        const { value } = parsed('  for x in xs { x }');
        expect(value).toMatchObject({ loc: 2, end: 19, pat: { loc: 6 }, source: { loc: 11 } });
    });

    it('needs a `~` on both sides or on neither', () => {
        for (const source of ['for ~x in xs { x }', 'for mut ~x in f(a) + 1 { x }'])
            expect(problems(source)).toEqual([
                '`for` with a `~` binding borrows its source, which needs a `~` too',
            ]);
        for (const source of ['for x in ~xs { x }', 'for mut x in ~xs.y { x }'])
            expect(problems(source)).toEqual(['`for` over a `~` source needs a `~` binding']);
    });

    it('says what a header lacks', () => {
        const block = '`for` needs a `{...}` block after its source';
        for (const source of ['for x in xs', 'for ~x in ~xs', 'for x in xs { x } + 1'])
            expect([source, problems(source)]).toEqual([source, [block]]);
        expect(problems('for x in { x }')).toEqual([
            '`for` needs a source between `in` and its block',
        ]);
        expect(problems('for x in 0.. { x }')).toEqual([
            '`..` needs the end of the range after it',
        ]);
        for (const source of ['for', 'for x { x }', 'for x of xs { x }'])
            expect(problems(source)).toEqual(['a `for` names what it goes over after `in`']);
        // A mistake in the body is not one in the header.
        const [inBody] = parseSource('for x in xs { let y 1\n y }').diagnostics;
        expect(inBody?.message).toBe('expected `=` after the pattern of this `let`');
    });

    it('reserves `for` and not `in`', () => {
        for (const source of ['fn for(x) { x }', 'fn f(for) { 1 }', 'fn f() { let for = 1\n 2 }'])
            expect(problems(source).length).toBeGreaterThan(0);
        expect(failure('fn in(in) { in }\nin(1)')).toBe('ok');
        expect(loop('for in in in { in }')).toMatchObject({ pat: id('in'), source: id('in') });
    });

    it('keeps its meaning when formatted', () => {
        for (const source of headers) {
            const formatted = formatSource(source);
            expect(shape(loop(formatted))).toEqual(shape(loop(source)));
            expect(formatSource(formatted)).toBe(formatted);
        }
        expect(formatSource('fn f(xs) {\nfor  x  in xs {\nf(x)\ng(x)\n}\n1\n}')).toBe(
            'fn f(xs) {\n    for x in xs {\n        f(x)\n        g(x)\n    }\n    1\n}\n',
        );
    });

    it('highlights its words only where they are words', () => {
        const roles = (source: string) =>
            highlightSource(source).spans.map((s) => [source.slice(s.start, s.end), s.role]);
        const header = roles('for mut x in xs { x }');
        for (const word of ['for', 'mut', 'in']) expect(header).toContainEqual([word, 'keyword']);
        expect(roles('f(in)')).not.toContainEqual(['in', 'keyword']);
    });
});

describe('for in the passes before checking', () => {
    it('binds its pattern in its body alone', () => {
        const n = loop('for (x, y) in f(x) { g(y, z) }');
        expect(free(n)).toEqual(['f', 'x', 'g', 'z']);
        expect(captureUses(n, new Set()).values).toEqual(new Set(['f', 'x', 'g', 'z']));
        const { lenses, values } = captureUses(loop('for ~x in ~xs { f(~x, ~y) }'), new Set());
        expect(lenses).toEqual(new Set(['xs', 'y']));
        expect(values).toEqual(new Set(['f']));
        const source = 'for x in xs { x }';
        expect(
            lexicalBindings(n, { start: 0, end: 30 }).map(({ name, scope }) => [name, scope.start]),
        ).toEqual([
            ['x', 21],
            ['y', 21],
        ]);
        expect(lexicalBindings(loop(source), { start: 0, end: source.length })).toHaveLength(1);
    });

    it('takes a pure binding as a pure parameter, which is exclusive', () => {
        const pure = (source: string) => {
            const { ast, diagnostics } = rewritePure([parsed(source).value]);
            return { loop: ast[0], reasons: diagnostics.map((d) => d.message) };
        };
        for (const source of ['for x in xs { x }', 'for ~x in ~xs { x }'])
            expect(pure(source)).toMatchObject({ loop: { type: 'for', mut: true }, reasons: [] });
        expect(pure('for mut x in xs { x }').reasons).toHaveLength(1);
    });

    // The checker takes these, and Phase 7 of the plan has something run them.
    it('is refused where a program would run, wherever it is', () => {
        for (const [xs, source] of [
            ['xs: List(Int)', 'for x in xs { x }'],
            ['mut xs: List(Int)', 'for mut x in xs { x }'],
            ['~xs: ~List(Int)', 'for ~x in ~xs { () }'],
            ['mut ~xs: mut ~List(Int)', 'for mut ~x in ~xs { x = 0 }'],
            ['xs: Int', 'for i in 0..3 { i }'],
        ])
            expect([source, failure(`fn f(${xs}) {\n${source}\n}`)]).toEqual([
                source,
                'unsupported-for',
            ]);
        expect(failure('type T = Int\nimpl T { fn f(xs: List(Int)) { for x in xs { x } } }')).toBe(
            'unsupported-for',
        );
    });
});
