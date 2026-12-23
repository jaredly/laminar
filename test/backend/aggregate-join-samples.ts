/** Each selected tuple member transfers its own ABI and affine environment. */
export const aggregateJoinSamples = (['true', 'false'] as const).flatMap((condition) => [
    {
        name: `aggregate join nested ${condition}`,
        source: `{let mut x = 3
 let mut y = (4, 5)
 let mut packed = match ${condition} {true -> ((fn () x, 6), true); false -> ((fn () {let mut (a, b) = y
 a + b}, 7), false)}
 let mut ((f, n), b) = packed
 (f(), n, b)}`,
        expected: condition === 'true' ? [3, 6, true] : [9, 7, false],
    },
    {
        name: `aggregate join partial disposal ${condition}`,
        source: `{let mut x = 3
 let mut y = 5
 let mut packed = match ${condition} {true -> (fn () x, fn () 6); false -> (fn () y, fn () 7)}
 let mut (f, _) = packed
 f()}`,
        expected: condition === 'true' ? 3 : 5,
    },
    {
        name: `aggregate join captured parameter ${condition}`,
        source: `fn run(mut pair) {let mut (f, n) = pair
 f() + n}
{let mut x = 3
 let mut y = 5
 let mut packed = match ${condition} {true -> (fn () x, 6); false -> (fn () y, 7)}
 let mut g = fn () run(packed)
 g()}`,
        expected: condition === 'true' ? 9 : 12,
    },
    {
        name: `aggregate join unused ${condition}`,
        source: `{let mut x = 3
 let mut y = 5
 let mut packed = match ${condition} {true -> (fn () x, 6); false -> (fn () y, 7)}
 8}`,
        expected: 8,
    },
    {
        name: `aggregate join nested choices ${condition}`,
        source: `{let mut x = 3
 let mut y = 5
 let mut z = 7
 let mut packed = match ${condition} {true -> match false {true -> (fn () x, 1); false -> (fn () y, 2)}; false -> (fn () z, 3)}
 let mut (f, n) = packed
 f() + n}`,
        expected: condition === 'true' ? 7 : 10,
    },
    {
        name: `aggregate join native lens member ${condition}`,
        source: `{let mut offset = 3
 let mut packed = match ${condition} {true -> (dup, 1); false -> (fn (mut ~x) {dup(~x) + offset}, 2)}
 let mut (f, n) = packed
 let mut x = 4
 (f(~x), x, n)}`,
        expected: condition === 'true' ? [4, 4, 1] : [7, 4, 2],
    },
    {
        name: `aggregate join returned ${condition}`,
        source: `fn make(mut flag, mut x, mut y) {match flag {true -> (fn () x, 1); false -> (fn () y, 2)}}
{let mut (f, n) = make(${condition}, 3, 5)
 f() + n}`,
        expected: condition === 'true' ? 4 : 7,
    },
]);
