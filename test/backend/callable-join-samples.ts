/** Runtime selected affine callees normalize code pointers, never capture storage. */
export const callableJoinSamples = [
    ...(['true', 'false'] as const).map((condition) => ({
        name: `returned joined closure ${condition}`,
        source: `fn choose(mut condition) {let mut left = 2
 let mut right = (3, 4)
 match condition {true -> fn (()) left; false -> fn (()) {let mut (x, y) = right
 x + y}}}
{let mut f = choose(${condition})
 f(())}`,
        expected: condition === 'true' ? 2 : 7,
    })),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `unused joined closure ${condition}`,
        source: `fn choose(mut condition) {let mut left = 2
 let mut inner = fn () 7
 match condition {true -> fn () left; false -> fn () inner()}}
{let mut unused = choose(${condition})
 4}`,
        expected: 4,
    })),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `joined closed and captured callee ${condition}`,
        source: `fn apply(mut f, mut x) f(x)
{let mut offset = 2
 let mut f = match ${condition} {true -> fn (mut x) (x + offset); false -> fn (mut x) (x + 3)}
 apply(f, 4)}`,
        expected: condition === 'true' ? 6 : 7,
    })),
    ...(['true', 'false'] as const).flatMap((condition) =>
        (['~pair', '~(a, b)'] as const).map((argument) => ({
            name: `joined lens callee ${condition} ${argument}`,
            source: `fn apply(mut f, mut ~p) f(~p)
{let mut offset = 3
 let mut f = match ${condition} {true -> fn (mut ~(x, y)) {x := x + offset}; false -> fn (mut ~(x, y)) {x := x + 7}}
 let mut pair = (1, 2)
 let mut a = 1
 let mut b = 2
 apply(f, ${argument})
 ${argument === '~pair' ? 'pair' : '(a, b)'}}`,
            expected: [condition === 'true' ? 4 : 8, 2],
        })),
    ),
    ...(['true', 'false'] as const).flatMap((condition) =>
        (['~pair', '~(a, b)'] as const).map((argument) => ({
            name: `joined returned lens ${condition} ${argument}`,
            source: `fn apply(mut f, mut ~p) ~f(~p)
{let mut offset = 3
 let mut f = match ${condition} {true -> fn (mut ~(x, y)) ~{x := x + offset
 x}; false -> fn (mut ~(x, y)) ~{x := x + 7
 x}}
 let mut pair = (1, 2)
 let mut a = 1
 let mut b = 2
 let mut old = (apply(f, ${argument}) := true)
 (old, ${argument === '~pair' ? 'pair' : '(a, b)'})}`,
            expected: [condition === 'true' ? 4 : 8, [true, 2]],
        })),
    ),
    ...(['true', 'false'] as const).flatMap((outer) =>
        (['true', 'false'] as const).map((inner) => ({
            name: `nested joined closure ${outer} ${inner}`,
            source: `fn choose(mut outer, mut inner) {let mut x = 2
 let mut y = 3
 let mut z = (4, 5)
 match outer {true -> match inner {true -> fn () x; false -> fn () y}; false -> fn () {let mut (a, b) = z
 a + b}}}
{let mut f = choose(${outer}, ${inner})
 let mut g = fn () f()
 g()}`,
            expected: outer === 'true' ? (inner === 'true' ? 2 : 3) : 9,
        })),
    ),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `joined capture and alias refill ${condition}`,
        source: `{let mut x = 1
 let mut f = {let y = ~x
 let mut f = match ${condition} {true -> fn () y; false -> fn () 9}
 y := 2
 f}
 (f(), x)}`,
        expected: [condition === 'true' ? 1 : 9, 2],
    })),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `joined deferred cleanup ${condition}`,
        source: `fn restore(mut f, mut ~x) ~{{lens finalFocus <- x\nx := finalFocus\n(f)()}}
{let mut resource = 2
 let mut f = match ${condition} {true -> fn () resource; false -> fn () 3}
 let mut x = 1
 restore(f, ~x) := true
 x}`,
        expected: true,
    })),
    {
        name: 'joined callable with both lens ABIs',
        source: `fn choose(mut condition) {let mut offset = 3
 match condition {true -> fn (mut ~(x, y)) {x := x + offset}; false -> fn (mut ~(x, y)) {x := x + 7}}}
{let mut pair = (1, 2)
 let mut a = 1
 let mut b = 2
 let mut f = choose(true)
 let mut g = choose(false)
 f(~pair)
 g(~(a, b))
 (pair, a, b)}`,
        expected: [[4, 2], 8, 2],
    },
];
