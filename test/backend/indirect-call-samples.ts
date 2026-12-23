/** Exact typed code-pointer calls with affine environments and lens backing. */
export const indirectCallSamples = [
    {
        name: 'returned closure invoked through parameter',
        source: 'fn make(mut x) {fn (mut y) (x + y)}\nfn apply(mut f, mut x) f(x)\napply(make(2), 3)',
        expected: 5,
    },
    ...(['~pair', '~(a, b)'] as const).map((argument) => ({
        name: `captured indirect lens call ${argument}`,
        source: `fn apply(mut f, mut ~p) f(~p)
{let mut offset = 3
 let mut f = fn (mut ~(x, y)) {x := x + offset}
 let mut pair = (1, 2)
 let mut a = 1
 let mut b = 2
 apply(f, ${argument})
 ${argument === '~pair' ? 'pair' : '(a, b)'}}`,
        expected: [4, 2],
    })),
    {
        name: 'indirect returned lens',
        source: 'fn apply(mut f, mut ~p) ~f(~p)\n{let mut f = fn (mut ~(x, y)) ~x\n let mut pair = (1, 2)\n apply(f, ~pair) := true\n pair}',
        expected: [true, 2],
    },
];
/** Closures whose parameter types no use constrains; specialization defaults them to unit. */
export const unconstrainedClosureSamples = [
    {
        name: 'unused closure argument with unconstrained parameter',
        source: 'fn apply(mut f, mut g, mut x) f(x)\napply(fn (mut y) y, fn (mut z) 1, 3)',
        expected: 3,
    },
    {
        name: 'unused local closure with unconstrained parameter',
        source: 'fn outer(mut x) {let mut f = fn (mut y) y\n x}\nouter(1)',
        expected: 1,
    },
    {
        name: 'unused lens closure with unconstrained component',
        source: 'fn apply(mut f, mut g, mut ~p) {f(~p)}\n{let mut pair = (1, 2)\n let mut f = fn (mut ~(x, y)) {x := 9}\n let mut g = fn (mut ~(x, y)) {y := 8}\n apply(f, g, ~pair)\n pair}',
        expected: [9, 2],
    },
    {
        name: 'dropped tuple closure with unconstrained parameter',
        source: 'fn first(mut p) {let mut (a, b) = p\n a}\nfirst((1, fn (mut z) z))',
        expected: 1,
    },
];
