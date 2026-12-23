/** Owned tuples transfer each callable member with its exact physical ABI. */
export const callableStorageSamples = [
    {
        name: 'callable storage projection',
        source: '{let mut x = 3\n let mut pair = (fn () x, 4)\n let mut (f, y) = pair\n f() + y}',
        expected: 7,
    },
    {
        name: 'callable storage nested capture',
        source: '{let mut x = 3\n let mut pair = ((fn () x, 4), 5)\n let mut g = fn () {let mut ((f, y), z) = pair\n f() + y + z}\n g()}',
        expected: 12,
    },
    {
        name: 'callable storage parameter',
        source: 'fn run(mut pair) {let mut (f, x) = pair\n f() + x}\n{let mut y = 3\n run((fn () y, 4))}',
        expected: 7,
    },
    {
        name: 'callable storage result',
        source: 'fn make(mut x) (fn () x, 4)\n{let mut (f, y) = make(3)\n f() + y}',
        expected: 7,
    },
    {
        name: 'callable storage unused affine member',
        source: '{let mut x = 3\n let mut pair = (fn () x, 4)\n let mut (_, y) = pair\n y}',
        expected: 4,
    },
    {
        name: 'callable storage joined member',
        source: '{let mut x = 3\n let mut y = 5\n let mut f = match false {true -> fn () x; false -> fn () y}\n let mut (g, z) = (f, 4)\n g() + z}',
        expected: 9,
    },

    {
        name: 'callable storage unused whole tuple',
        source: '{let mut x = 3\n let mut inner = fn () x\n let mut unused = ((fn () inner(), 4), 5)\n 7}',
        expected: 7,
    },
    {
        name: 'callable storage unused capturing closure',
        source: '{let mut x = 3\n let mut pair = ((fn () x, 4), 5)\n let mut unused = fn () {let mut ((f, y), z) = pair\n f() + y + z}\n 7}',
        expected: 7,
    },
    {
        name: 'callable storage partial projection',
        source: '{let mut x = 3\n let mut y = 5\n let mut pair = (fn () x, fn () y)\n let mut (f, _) = pair\n f()}',
        expected: 3,
    },

    ...(['~pair', '~(a, b)'] as const).map((arg) => ({
        name: `callable storage lens callee ${arg}`,
        source: `{let mut offset = 3
 let mut packed = (fn (mut ~(x, y)) ~{x := x + offset
 x}, 4)
 let mut (f, n) = packed
 let mut pair = (1, 2)
 let mut a = 1
 let mut b = 2
 let mut old = f(${arg}) := true
 (old, ${arg === '~pair' ? 'pair' : '(a, b)'}, n)}`,
        expected: [4, [true, 2], 4],
    })),
    {
        name: 'callable storage native member',
        source: '{let mut packed = (dup, 4)\n let mut (f, n) = packed\n let mut x = 3\n (f(~x) + n, x)}',
        expected: [7, 3],
    },
];
