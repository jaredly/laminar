// `start..end` makes a `Range`, the built-in record `{start: Int, end: Int}`.
import { describe, expect, it } from 'bun:test';
import type { CompileError } from '../src/core/errors.ts';
import { formatSource } from '../src/format-source.ts';
import type { Linear, Term } from '../src/frontend/ast.ts';
import { parseSource } from '../src/parse.ts';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import { checkSource } from './backend/checked-source.ts';
import { rangeSamples } from './backend/range-samples.ts';

const failure = (source: string) => {
    try {
        checkSource(source);
    } catch (e) {
        const { code, message } = e as CompileError;
        return { code, message };
    }
    return { code: 'ok', message: '' };
};
const problems = (source: string) => parseSource(source).diagnostics.map((d) => d.message);

/** An expression with every grouping written out. */
function shape(n: Term): string {
    switch (n.type) {
        case 'number':
            return n.int ?? String(n.value);
        case 'id':
            return n.text;
        case 'lens':
            return `~${shape(n.lens as Linear)}`;
        case 'field':
            return `${shape(n.target)}.${n.name}`;
        case 'index':
            return `${shape(n.target)}[${shape(n.index)}]`;
        case 'tuple':
            return `(${n.items.map(shape).join(', ')})`;
        case 'apply': {
            if (n.fn.type === 'op')
                return `(${shape(n.args[0]!)} ${n.fn.text} ${shape(n.args[1]!)})`;
            return `${shape(n.fn)}(${n.args.map(shape).join(', ')})`;
        }
        case 'constructor': {
            const [bounds] = n.args;
            if (!n.args.length) return n.name;
            if (n.name !== 'Range' || bounds?.type !== 'record') break;
            return `{${bounds.fields.map((f) => shape(f.value)).join(' .. ')}}`;
        }
    }
    throw new Error(`Unexpected ${n.type}`);
}
function parsed(source: string): string {
    const { items, diagnostics } = parseSource(source);
    expect(diagnostics).toEqual([]);
    const item = items[0];
    if (items.length !== 1 || item?.kind !== 'valid') throw new Error(`Refused ${source}`);
    return shape(item.value as Linear);
}

describe('range syntax', () => {
    const cases: [source: string, shape: string][] = [
        ['0..5', '{0 .. 5}'],
        ['0 .. 5', '{0 .. 5}'],
        ['0..\n    5', '{0 .. 5}'],
        // Everything else binds more tightly, with gaps around it or not.
        ['0..n - 1', '{0 .. (n - 1)}'],
        ['a + 1..n * 2', '{(a + 1) .. (n * 2)}'],
        ['a * b + 1 .. c - d - 1', '{((a * b) + 1) .. ((c - d) - 1)}'],
        ['a == 0..b', '{(a == 0) .. b}'],
        ['not a..b', '{Bool.not(a) .. b}'],
        // Unless something is around the range.
        ['(0..n) - 1', '(({0 .. n}) - 1)'],
        ['{0..n} - 1', '({0 .. n} - 1)'],
        ['0..(n - 1)', '{0 .. ((n - 1))}'],
        // Suffixes belong to the bound they follow.
        ['a.b..c.d', '{a.b .. c.d}'],
        ['f(1)..g(2)[3].h', '{f(1) .. g(2)[3].h}'],
        ['dup(~a)..Vector.size(~v)', '{dup(~a) .. Vector.size(~v)}'],
        // A prefix belongs to the start alone, and before the end it needs a gap.
        ['-1..5', '{-1 .. 5}'],
        ['-a.b..5', '{~-(a.b) .. 5}'],
        ['0.. -1', '{0 .. -1}'],
        ['-2.. -1 + n', '{-2 .. (-1 + n)}'],
        ['!n..size(~v)', '{dup(~n) .. size(~v)}'],
        ['!v[0].x.. !n', '{dup(~v[0].x) .. dup(~n)}'],
        ['f(0.. -1)', 'f({0 .. -1})'],
        ['1.5..2.5', '{1.5 .. 2.5}'],
    ];
    for (const [source, expected] of cases)
        it(`reads \`${source.replace(/\s+/g, ' ')}\``, () => expect(parsed(source)).toBe(expected));

    it('covers the source of both bounds', () => {
        const [item] = parseSource('  a + 1..n * 2').items;
        if (item?.kind !== 'valid') throw new Error('Refused');
        expect(item.value).toMatchObject({ loc: 2, end: 14 });
    });

    it('is refused without its end, or with two', () => {
        const unfinished = '`..` needs the end of the range after it';
        for (const source of ['0..', 'f(0..)', '{ 0.. }'])
            expect([source, problems(source)]).toEqual([source, [unfinished]]);
        for (const source of ['0..1..2', '0..1 .. 2', 'a..b + 1..c'])
            expect([source, problems(source)]).toEqual([
                source,
                ['`..` cannot follow another `..`: a range has one start and one end'],
            ]);
        for (const source of ['0 ..', '..5', '.. 5'])
            expect(problems(source).length).toBeGreaterThan(0);
    });

    it('says that a prefix after `..` needs a gap', () => {
        const [diagnostic] = parseSource('0..-1').diagnostics;
        expect(diagnostic).toMatchObject({
            message: '`..-` reads as one operator',
            help: ['put a space after `..`, as in `0.. -n`'],
        });
        expect(problems('fn f(n) { 0..!n }')).toEqual(['`..!` reads as one operator']);
    });

    it('keeps its meaning when formatted', () => {
        for (const [source, expected] of cases) {
            const formatted = formatSource(source);
            expect(parsed(formatted)).toBe(expected);
            expect(formatSource(formatted)).toBe(formatted);
        }
    });
});

describe('range checking', () => {
    it('holds an `Int` at each end', () => {
        expect(failure('"a"..3')).toEqual({
            code: 'type-mismatch',
            message: 'the start of `..` must be `Int`, but it is `String`',
        });
        expect(failure('0..2.5')).toEqual({
            code: 'type-mismatch',
            message: 'the end of `..` must be `Int`, but it is `Float`',
        });
    });
    it('is a type of its own', () => {
        expect(
            failure('fn f(r: Range) { r.end }\n{ let r = {start: 1, end: 2}\n f(r) }').code,
        ).toBe('type-mismatch');
        expect(failure('type Range = {low: Int}\n1').code).toBe('duplicate-type');
        expect(failure('impl Range { fn f(r: Range) { 1 } }\n1').code).toBe('impl-without-type');
        // A case of a union may still be called `Range`.
        expect(failure('type E = [Range(Int)]\n{ let E.Range(n) = E.Range(1)\n n }').code).toBe(
            'ok',
        );
    });
});

for (const backend of selectedBackends())
    describe.skipIf(!backendAvailable(backend))(`ranges on ${backend}`, () => {
        for (const sample of rangeSamples)
            it(sample.name, () => expectRun(backend, sample.source, sample), 120_000);
    });
