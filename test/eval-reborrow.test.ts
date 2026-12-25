import { expect, test } from 'bun:test';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { checkSource } from './backend/checked-source.ts';

// Each pass lends on the lens it was lent. If each lens forwarded to the one before, a read would
// go through as many as there were passes: quadratic time, and then a stack overflow.
const passes = 20_000;
const run = (source: string) => executeTypedProgram(checkSource(source));

test('a lens lent on by every pass of a loop reads and writes its owner directly', () => {
    expect(
        run(`fn count(mut ~xs, n) {
    if n == 0 { () } else {
        xs[1] := dup(~xs[1]) + 1
        count(~xs, n - 1)
    }
}
{
    let mut xs = [:0, 0, 7:]
    try { count(~xs, ${passes}) } catch { IndexOutOfBounds(_) -> () }
    xs
}`),
    ).toEqual([0, passes, 7]);
});

test('a read-only lens lent on by every pass reads its owner directly', () => {
    expect(
        run(`fn total(~xs, n, sum) {
    if n == 0 { sum } else { total(~xs, n - 1, sum + dup(~xs[0])) }
}
{
    let mut xs = [:3, 4:]
    try { total(~xs, ${passes}, 0) } catch { IndexOutOfBounds(_) -> 0 }
}`),
    ).toBe(3 * passes);
});
