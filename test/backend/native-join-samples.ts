/** Native intrinsics and user environments share exact typed invocation slots. */
export const nativeJoinSamples = [
    ...(['true', 'false'] as const).map((condition) => ({
        name: `native joined dup ${condition}`,
        source: `fn choose(mut condition) {let mut offset = 3
 match condition {true -> fn (mut ~x) (dup(~x) + offset); false -> dup}}
{let mut x = 2
 let mut f = choose(${condition})
 (f(~x), x)}`,
        expected: [condition === 'true' ? 5 : 2, 2],
    })),
    ...(['true', 'false'] as const).flatMap((condition) =>
        (['~pair', '~(a, b)'] as const).map((argument) => ({
            name: `native joined fst ${condition} ${argument}`,
            source: `fn first(mut ~(x, y)) ~x
fn choose(mut condition) {match condition {true -> first; false -> fst}}
{let mut pair = (1, (2, 3))
 let mut a = 1
 let mut b = (2, 3)
 let mut f = choose(${condition})
 f(${argument}) := (true, (4, 5))
 ${argument === '~pair' ? 'pair' : '(a, b)'}}`,
            expected: [
                [true, [4, 5]],
                [2, 3],
            ],
        })),
    ),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `native joined captured callee ${condition}`,
        source: `{let mut resource = 3
 let mut f = match ${condition} {true -> fn (mut ~x) (dup(~x) + resource); false -> dup}
 let mut g = fn (mut ~p) f(~p)
 let mut x = 2
 (g(~x), x)}`,
        expected: [condition === 'true' ? 5 : 2, 2],
    })),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `native joined unused callee ${condition}`,
        source: `{let mut resource = 3
 let mut f = match ${condition} {true -> fn (mut ~x) (dup(~x) + resource); false -> dup}
 let mut x = 2
 let mut unused = fn () {let mut x = x
 f(~x)}
 4}`,
        expected: 4,
    })),
    {
        name: 'native joined both lens ABIs',
        source: `fn first(mut ~(x, y)) ~x
fn choose(mut condition) {match condition {true -> first; false -> fst}}
{let mut f = choose(false)
 let mut g = choose(false)
 let mut pair = (1, 2)
 let mut a = 1
 let mut b = 2
 f(~pair) := (true, (3, 4))
 g(~(a, b)) := (true, (3, 4))
 (pair, a, b)}`,
        expected: [[[true, [3, 4]], 2], [true, [3, 4]], 2],
    },
    ...(['true', 'false'] as const).map((condition) => ({
        name: `native joined nested subsets ${condition}`,
        source: `fn choose(mut outer, mut inner) {let mut offset = 3
 match outer {true -> match inner {true -> dup; false -> fn (mut ~x) (dup(~x) + offset)}; false -> fn (mut ~x) (dup(~x) + 7)}}
{let mut f = choose(true, ${condition})
 let mut x = 2
 (f(~x), x)}`,
        expected: [condition === 'true' ? 2 : 5, 2],
    })),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `native joined scattered dup ${condition}`,
        source: `fn copy(mut ~(x, y)) (dup(~x), dup(~y))
{let mut f = match ${condition} {true -> copy; false -> dup}
 let mut x = 1
 let mut y = (2, 3)
 (f(~(x, y)), x, y)}`,
        expected: [[1, [2, 3]], 1, [2, 3]],
    })),
    {
        name: 'native joined nested returned focus',
        source: `fn first(mut ~(x, y)) ~x
fn choose(mut condition) {match condition {true -> first; false -> fst}}
{let mut f = choose(false)
 let mut g = choose(false)
 let mut pair = ((1, (2, 3)), (4, 5))
 f(~g(~pair)) := (true, (6, 7))
 pair}`,
        expected: [
            [
                [true, [6, 7]],
                [2, 3],
            ],
            [4, 5],
        ],
    },
    ...(['true', 'false'] as const).map((condition) => ({
        name: `native joined empty dup ${condition}`,
        source: `fn copy(mut ~x) dup(~x)
{let mut f = match ${condition} {true -> copy; false -> dup}
 let mut x = ()
 (f(~x), x)}`,
        expected: [null, null],
    })),
    {
        name: 'native nested direct projection',
        source: `{let mut pair = ((1, 2), 3)
 fst(~fst(~pair)) := true
 pair}`,
        expected: [[true, 2], 3],
    },
];
