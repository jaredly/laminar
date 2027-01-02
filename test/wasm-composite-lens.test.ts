/**
 * A composite lens, such as `~(a, b)`, is one lens made of several. Direct Wasm has to build its
 * value in the layout of the tuple, whose scalar fields are inline, and a function that takes one
 * has to be given the lens itself.
 */
import { describe, it } from 'bun:test';
import { expectRun, selectedBackends } from './backend/backends.ts';

const samples: { name: string; source: string; expected: unknown }[] = [
    {
        name: 'a write through a lens passed on to a nested field',
        source: `fn bump(mut ~r) { r.count = r.count + 1 }
fn deep(mut ~r) { bump(~r.inner) }
{
    let mut t = {tag: "t", inner: {count: 2}}
    deep(~t)
    t.inner.count
}`,
        expected: 3,
    },
    {
        name: 'a lens of two fields',
        source: `fn both(mut ~r) ~(r.left, r.right)
{
    let mut o = {z: 0, right: 2, left: 1}
    both(~o) := (30, 40)
    (o.left, o.right, o.z)
}`,
        expected: [30, 40, 0],
    },
    {
        name: 'a lens of two locals passed to a function',
        source: `fn put(mut ~q) {
    let mut old = q := (30, 40)
    old
}
{
    let mut a = 1
    let mut b = 2
    let mut old = put(~(a, b))
    (old, a, b)
}`,
        expected: [[1, 2], 30, 40],
    },
    {
        name: 'parts of different sizes',
        source: `fn put(mut ~q) {
    let mut old = q := (5, false, "y", 2.5)
    old
}
{
    let mut a = 1
    let mut b = true
    let mut c = "x"
    let mut d = 1.5
    let mut old = put(~(a, b, c, d))
    (old, a, b, c, d)
}`,
        expected: [[1, true, 'x', 1.5], 5, false, 'y', 2.5],
    },
    {
        name: 'a lens of lenses',
        source: `fn put(mut ~q) {
    let mut old = q := ((10, 20), 30)
    old
}
{
    let mut a = 1
    let mut b = 2
    let mut c = 3
    let mut old = put(~((a, b), c))
    (old, a, b, c)
}`,
        expected: [[[1, 2], 3], 10, 20, 30],
    },
];

describe('composite lenses', () => {
    for (const { name, source, expected } of samples)
        it(
            name,
            async () => {
                // Direct Wasm needs no toolchain, so it always runs.
                for (const backend of new Set([...selectedBackends(), 'wasm' as const]))
                    await expectRun(backend, source, { expected });
            },
            180_000,
        );
});
