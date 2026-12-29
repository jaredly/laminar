// `place = value` assigns and drops what was there, giving `()`; `place := value` returns it.
import { describe, expect, it } from 'bun:test';
import type { CompileError } from '../src/core/errors.ts';
import { parseSource } from '../src/parse.ts';
import { expectRun, executionEnabled } from './backend/backends.ts';
import { checkedEntry, successfulValue } from './backend/checked-entry.ts';
import { checkSource } from './backend/checked-source.ts';
import { referenceRun } from './backend/reference-run.ts';

const execution = (name: 'native' | 'go') => (executionEnabled(name) ? it : it.skip);
const refusal = (source: string) => {
    try {
        checkSource(source);
    } catch (e) {
        const { code, message } = e as CompileError;
        return { code, message };
    }
    return { code: 'ok', message: '' };
};

const program = `fn twice(mut ~x) { x = dup(~x) * 2 }
{
    let mut n = 1
    n = 2
    n = dup(~n) + 40
    let mut pair = (1, "a")
    fst(~pair) = 5
    let mut record = {name: "old", count: 1}
    record.name = "new"
    let mut items = [:1, 2, 3:]
    twice(~n)
    if true { n = dup(~n) + 1 }
    match 0 {
        0 -> fst(~pair) = 6
        _ -> ()
    }
    let unit = { record.count = 2
        n = dup(~n) + 1 }
    (n, pair, dup(~record.name), dup(~record.count), items, unit)
}`;
const expected = [86, [6, 'a'], 'new', 2, [1, 2, 3], null];

describe('dropping assignment', () => {
    it('runs in the reference evaluator', () => {
        const run = referenceRun(checkSource(checkedEntry(program)));
        expect(successfulValue(run.result)).toEqual(expected as never);
    });
    for (const name of ['native', 'go'] as const)
        execution(name)(`runs on ${name}`, () => expectRun(name, program, { expected }), 120000);

    it('gives `()` where `:=` would give the old value', () => {
        const run = referenceRun(
            checkSource(
                checkedEntry(`{
    let mut x = 1
    let dropped = if true { x = 2 }
    let returned = if true { x := 3 } else { 0 }
    (dropped, returned, x)
}`),
            ),
        );
        expect(successfulValue(run.result)).toEqual([null, 2, 3] as never);
    });

    it('is refused where a value goes', () => {
        for (const statement of [
            'let y = x = 1',
            'x = x = 1',
            'x := x = 1',
            'f(x = 1)',
            'f({x = 1})',
            'let y = (x = 1, 2)',
            'let y = [x = 1]',
            'let y = Some(x = 1)',
            'let y = {a: x = 1}',
            'throw x = 1',
            'let y = 1 + (x = 1)',
        ]) {
            const report = parseSource(`{
    let mut x = 0
    ${statement}
    x
}`);
            expect([statement, report.diagnostics.map((d) => d.message)]).toEqual([
                statement,
                [
                    '`=` cannot be used as a value: put it on its own line, or write `:=` to get the old value',
                ],
            ]);
        }
    });

    it('says which assignment an error is about', () => {
        const context = (source: string) => refusal(source).message.split(': ')[0];
        // A comparison written with one `=` as what a function returns.
        expect(context('fn same(a, b) { a = b }\n0')).toBe('when assigning `b` to `a`');
        expect(context('fn same(mut a, b) { a = b }\n0')).toBe('when assigning `b` to `a`');
        expect(context('{\n    y = 2\n    1\n}')).toBe('when assigning `2` to `y`');
        expect(context('fn f(~x) { x = "no" }\n0')).toBe('when assigning `"no"` to `x`');
        expect(refusal('{\n    let x = 1\n    x := 2\n    x\n}').message).toStartWith(
            'x is not mut',
        );
    });

    it('keeps `=` in a condition a comparison mistake', () => {
        const report = parseSource('{\n    let mut x = 0\n    if x = 1 { 2 } else { 3 }\n}');
        expect(report.diagnostics.map((d) => d.message)).toEqual(['`=` is not an operator']);
    });
});

const token = `type linear Token = Int
fn finish(mut token) {
    match token { mut Token.(number) -> number }
}`;

describe('dropping assignment and linear values', () => {
    it('refuses to drop a linear value', () => {
        expect(
            refusal(`${token}
{
    let mut t = Token.(1)
    t = Token.(2)
    finish(t)
}`),
        ).toEqual({
            code: 'linear-unconsumed',
            message:
                'when assigning to `t`: `=` drops the old value, so it cannot be linear; use `:=` and consume what it returns',
        });
    });

    it('allows a new value that was made from the old one', () => {
        expect(
            refusal(`${token}
fn step(mut t) { Token.(finish(t) + 1) }
{
    let mut t = Token.(1)
    t = step(t)
    finish(t)
}`).code,
        ).toBe('ok');
    });

    it('asks a generic function for a droppable value', () => {
        expect(
            refusal(`${token}
fn replace(mut ~x, mut value) { x = value }
{
    let mut t = Token.(1)
    replace(~t, Token.(2))
    finish(t)
}`).code,
        ).toBe('linear-unconsumed');
    });

    it('refuses to drop a linear value held by a type that is only known later', () => {
        expect(
            refusal(`${token}
{
    let mut held = None
    held = Some(Token.(1))
    held = Some(Token.(2))
    match held {
        mut Some(t) -> finish(t)
        None -> 0
    }
}`).code,
        ).toBe('linear-unconsumed');
    });
});
