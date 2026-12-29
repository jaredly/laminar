import type { ExecutionSample } from './execution-samples.ts';

/** Reading a scalar copies it, whenever its type is known: docs/done/scalar-copy-plan.md. */
export const scalarCopySamples: ExecutionSample[] = [
    {
        name: 'scalar copies: a number read twice, and `:=` giving the old one',
        source: `fn step(mut ~state) {
    let tick = state.ticks
    state.ticks = tick + 1
}
fn inc(mut ~x) { x := x + 1 }
{
    let mut state = {ticks: 1}
    step(~state)
    step(~state)
    let mut k = 1
    let old = inc(~k)
    let mut total = 0
    let before = total
    total = before + 5
    (dup(~state.ticks), old, k, total, total, before)
}
`,
        expected: [3, 1, 2, 5, 5, 0],
    },
    {
        name: 'scalar copies: a type learned after the read',
        source: `fn twice(mut n) {
    let a = n
    let b = n
    a + b
}
fn swapped(mut n) {
    let a = n
    let old = (n := 5)
    (old + 1, a, n)
}
fn branches(mut n, flag) {
    if flag {
        let a = n
        a + 0
    } else {
        0
    }
    n + 1
}
(twice(3), swapped(7), branches(1, true), branches(2, false))
`,
        expected: [6, [8, 7, 5], 2, 3],
    },
    {
        name: 'scalar copies: a numeric generic at two types',
        source: `fn square(mut n) {
    let a = n
    let b = n
    a * b
}
(square(3), square(2.5))
`,
        expected: [9, 6.25],
    },
    {
        name: 'scalar copies: a closure captures a copy',
        source: `{
    let mut counter = 10
    let get = fn () { counter }
    counter = 11
    (get(), counter)
}
`,
        expected: [10, 11],
    },
    {
        name: 'scalar copies: `dup` of a `mut` number',
        source: `{
    let mut d = 7
    (dup(d), d, dup(~d))
}
`,
        expected: [7, 7, 7],
    },
    {
        name: 'scalar copies: a shared number goes into `mut` storage without `dup`',
        source: `fn start(score: Int) {
    let mut state = {score: score, best: (score, 0)}
    state.score = state.score + 1
    state.score
}
fn pair(n: Int) {
    let mut both = (n, n)
    both
}
(start(4), pair(2))
`,
        expected: [5, [2, 2]],
    },
];
