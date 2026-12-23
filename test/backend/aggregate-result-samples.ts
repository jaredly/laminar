/** Dynamic calls keep original tuple result ABIs behind recursive transfer adapters. */
export const aggregateResultSamples = (['true', 'false'] as const).flatMap((condition) => [
    {
        name: `aggregate result nested ${condition}`,
        source: `{let mut x = 3
 let mut y = (4, 5)
 let mut make = match ${condition} {true -> fn () ((fn () x, 6), true); false -> fn () ((fn () {let mut (a, b) = y
 a + b}, 7), false)}
 let mut ((f, n), b) = make()
 (f(), n, b)}`,
        expected: condition === 'true' ? [3, 6, true] : [9, 7, false],
    },
    {
        name: `aggregate result partial disposal ${condition}`,
        source: `{let mut x = 3
 let mut y = 5
 let mut make = match ${condition} {true -> fn () (fn () x, fn () 6); false -> fn () (fn () y, fn () 7)}
 let mut (f, _) = make()
 f()}`,
        expected: condition === 'true' ? 3 : 5,
    },
    {
        name: `aggregate result unused ${condition}`,
        source: `{let mut x = 3
 let mut y = 5
 let mut make = match ${condition} {true -> fn () (fn () x, 6); false -> fn () (fn () y, 7)}
 let mut unused = make()
 8}`,
        expected: 8,
    },
    {
        name: `aggregate result captured parameter ${condition}`,
        source: `fn run(mut pair) {let mut (f, n) = pair
 f() + n}
{let mut x = 3
 let mut y = 5
 let mut make = match ${condition} {true -> fn () (fn () x, 6); false -> fn () (fn () y, 7)}
 let mut packed = make()
 let mut g = fn () run(packed)
 g()}`,
        expected: condition === 'true' ? 9 : 12,
    },
    {
        name: `aggregate result subset ${condition}`,
        source: `{let mut x = 3
 let mut y = 5
 let mut z = 7
 let mut make = match ${condition} {true -> fn () {match false {true -> (fn () x, 1); false -> (fn () y, 2)}}; false -> fn () (fn () z, 3)}
 let mut (f, n) = make()
 f() + n}`,
        expected: condition === 'true' ? 7 : 10,
    },
    {
        name: `aggregate result native lens ${condition}`,
        source: `{let mut offset = 3
 let mut make = match ${condition} {true -> fn () (dup, 1); false -> fn () (fn (mut ~x) {dup(~x) + offset}, 2)}
 let mut (f, n) = make()
 let mut x = 4
 (f(~x), x, n)}`,
        expected: condition === 'true' ? [4, 4, 1] : [7, 4, 2],
    },
    ...(['~pair', '~(a, b)'] as const).map((argument) => ({
        name: `aggregate result returned lens ${condition} ${argument}`,
        source: `{let mut offset = 3
 let mut make = match ${condition} {true -> fn () (fst, 1); false -> fn () (fn (mut ~(x, y)) ~{x := x + offset
 x}, 2)}
 let mut (f, n) = make()
 let mut pair = (1, 2)
 let mut a = 1
 let mut b = 2
 let mut old = f(${argument}) := true
 (old, ${argument === '~pair' ? 'pair' : '(a, b)'}, n)}`,
        expected: [condition === 'true' ? 1 : 4, [true, 2], condition === 'true' ? 1 : 2],
    })),
]);
