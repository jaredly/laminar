/** `start..end` and the built-in record type `Range` that it makes. */
import type { ExecutionSample } from './execution-samples.ts';

/** Results give the fields of a record in the order of their names. */
const range = (start: number, end: number) => ({
    kind: 'variant',
    name: 'Range',
    items: [[end, start]],
});

export const rangeSamples: ExecutionSample[] = [
    {
        name: 'range: literal bounds, a negative end and the whole value',
        source: '(0..5, 3.. -1, -4..2)',
        expected: [range(0, 5), range(3, -1), range(-4, 2)],
    },
    {
        name: 'range: operators beside the bounds bind more tightly',
        source: `fn ends(r: Range) { (r.start, r.end) }
{
    let mut n = 6
    (ends(0..dup(~n) - 1), ends(dup(~n) * 2..dup(~n) + 10), ends(!n.. !n / 2))
}`,
        expected: [
            [0, 5],
            [12, 16],
            [6, 3],
        ],
    },
    {
        name: 'range: bound, passed, returned and used twice',
        source: `fn width(r: Range): Int { r.end - r.start }
fn shift(r: Range, by: Int): Range { r.start + by..r.end + by }
{
    let r = 2..9
    (width(r), width(shift(r, 10)), r.start, shift(r, 10))
}`,
        expected: [7, 7, 2, range(12, 19)],
    },
    {
        name: 'range: stored in records, lists and options',
        source: `type Window = {name: String, rows: Range}
fn total(ranges: List(Range)): Int {
    match ranges {
        [] -> 0
        [r, ...rest] -> r.end - r.start + total(rest)
    }
}
{
    let w = Window.{name: "w", rows: 3..8}
    let found = match Some(4..6) { Some(r) -> r.end; None -> 0 }
    (w.rows.start, w.rows.end, w.name, total([0..2, 5..9, w.rows]), found)
}`,
        expected: [3, 8, 'w', 11, 6],
    },
    {
        name: 'range: each bound is evaluated once, start first',
        source: `fn next(mut ~n: mut ~Int): Int {
    n = dup(~n) + 1
    dup(~n)
}
{
    let mut n = 0
    let r = next(~n)..next(~n) * 10
    (r.start, r.end, n)
}`,
        expected: [1, 20, 2],
    },
    {
        name: 'range: assigned, borrowed, matched and compared',
        source: `fn grow(mut ~r: mut ~Range) { r.end = dup(~r.end) + 1 }
fn sum(r: Range): Int {
    match r {
        Range.{start: a, end: b} -> if a < b { a + sum(a + 1..b) } else { 0 }
    }
}
{
    let mut r = 1..3
    grow(~r)
    let same = r == (1..4)
    (same, (0..1) == (0..2), sum(0..5), Range.{start: 1, end: 2} == (1..2))
}`,
        expected: [true, false, 10, true],
    },
];
