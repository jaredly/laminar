/** Each selected body returns its own closure representation before ABI adaptation. */
export const callableResultSamples = [
    ...(['true', 'false'] as const).map((condition) => ({
        name: `dynamic callable result ${condition}`,
        source: `{let mut left = 2
 let mut right = (3, 4)
 let mut f = match ${condition} {true -> fn () {fn () left}; false -> fn () {fn () {let mut (a, b) = right
 a + b}}}
 let mut g = f()
 g()}`,
        expected: condition === 'true' ? 2 : 7,
    })),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `unused dynamic callable result ${condition}`,
        source: `{let mut left = 2
 let mut right = 3
 let mut f = match ${condition} {true -> fn () {fn () left}; false -> fn () {let mut inner = fn () right
 fn () inner()}}
 let mut unused = f()
 4}`,
        expected: 4,
    })),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `nested dynamic callable result ${condition}`,
        source: `{let mut left = 2
 let mut right = (3, 4)
 let mut f = match ${condition} {true -> fn () {fn () {fn () left}}; false -> fn () {fn () {fn () {let mut (a, b) = right
 a + b}}}}
 let mut g = f()
 let mut h = g()
 h()}`,
        expected: condition === 'true' ? 2 : 7,
    })),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `native dynamic callable result ${condition}`,
        source: `{let mut f = match ${condition} {true -> fn () dup; false -> fn () {fn (mut ~x) (dup(~x) + 3)}}
 let mut g = f()
 let mut x = 2
 (g(~x), x)}`,
        expected: [condition === 'true' ? 2 : 5, 2],
    })),
    ...(['true', 'false'] as const).flatMap((condition) =>
        (['~pair', '~(a, b)'] as const).map((arg) => ({
            name: `lens dynamic callable result ${condition} ${arg}`,
            source: `{let mut offset = 3
 let mut f = match ${condition} {true -> fn () {fn (mut ~(x, y)) ~{x := x + offset
 x}}; false -> fn () fst}
 let mut g = f()
 let mut pair = (1, 2)
 let mut a = 1
 let mut b = 2
 let mut old = g(${arg}) := (true, (3, 4))
 (old, ${arg === '~pair' ? 'pair' : '(a, b)'})}`,
            expected: [condition === 'true' ? 4 : 1, [[true, [3, 4]], 2]],
        })),
    ),
    ...(['true', 'false'] as const).flatMap((outer) =>
        (['true', 'false'] as const).map((inner) => ({
            name: `subset dynamic callable result ${outer} ${inner}`,
            source: `{let mut x = 2
 let mut y = 3
 let mut f = match ${outer} {true -> fn () {match ${inner} {true -> fn () x; false -> fn () y}}; false -> fn () {fn () 7}}
 let mut g = f()
 g()}`,
            expected: outer === 'true' ? (inner === 'true' ? 2 : 3) : 7,
        })),
    ),
    {
        name: 'dynamic callable result with both lens ABIs',
        source: `fn make(mut condition) {match condition {true -> fn () {fn (mut ~(x, y)) ~x}; false -> fn () fst}}
{let mut f = make(true)
 let mut g = make(false)
 let mut left = f()
 let mut right = g()
 let mut pair = (1, 2)
 let mut a = 1
 let mut b = 2
 left(~pair) := true
 right(~(a, b)) := true
 (pair, a, b)}`,
        expected: [[true, 2], true, 2],
    },
    ...(['true', 'false'] as const).map((condition) => ({
        name: `alias dynamic callable result ${condition}`,
        source: `{let mut x = 1
 let mut f = {let y = ~x
 let mut f = match ${condition} {true -> fn () {fn () y}; false -> fn () {fn () 9}}
 y := 2
 f}
 let mut g = f()
 (g(), x)}`,
        expected: [condition === 'true' ? 1 : 9, 2],
    })),
];
