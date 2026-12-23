/** Runtime result ABI normalization retains each selected restoration operation. */
export const lensResultSamples = [
    ...(['true', 'false'] as const).flatMap((condition) =>
        (['~pair', '~(a, b)'] as const).map((arg) => ({
            name: `dynamic lens result ${condition} ${arg}`,
            source: `{let mut f = match ${condition} {true -> fn (mut ~p) ~{match true {true -> p; false -> p}}; false -> fn (mut ~(x, y)) ~(x, y)}
 let mut pair = (1, 2)
 let mut a = 1
 let mut b = 2
 f(${arg}) := (true, (3, 4))
 ${arg === '~pair' ? 'pair' : '(a, b)'}}`,
            expected: [true, [3, 4]],
        })),
    ),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `native dynamic lens result ${condition}`,
        source: `{let mut f = match ${condition} {true -> fn (mut ~(p, z)) ~{match true {true -> p; false -> p}}; false -> fst}
 let mut a = 1
 let mut b = 2
 let mut z = 3
 f(~((a, b), z)) := (true, (4, 5))
 (a, b, z)}`,
        expected: [true, [4, 5], 3],
    })),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `homogeneous dynamic lens result ${condition}`,
        source: `{let mut f = match ${condition} {true -> fn (mut ~p) ~p; false -> fn (mut ~(x, y)) ~(x, y)}
 let mut pair = (1, 2)
 let mut old = f(~pair) := (3, 4)
 (old, pair)}`,
        expected: [
            [1, 2],
            [3, 4],
        ],
    })),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `empty dynamic lens result ${condition}`,
        source: `{let mut f = match ${condition} {true -> fn (mut ~p) ~p; false -> fn (mut ~()) ~()}
 let mut x = ()
 f(~x) := ()
 x}`,
        expected: null,
    })),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `captured dynamic lens result ${condition}`,
        source: `fn choose(mut condition) {let mut offset = 3
 match condition {true -> fn (mut ~p) ~p; false -> fn (mut ~(x, y)) ~{x := x + offset
 (x, y)}}}
fn relay(mut f, mut ~p) ~f(~p)
{let mut f = choose(${condition})
 let mut pair = (1, 2)
 let mut old = relay(f, ~pair) := (true, (3, 4))
 (old, pair)}`,
        expected: [
            [condition === 'true' ? 1 : 4, 2],
            [true, [3, 4]],
        ],
    })),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `cleanup dynamic lens result ${condition}`,
        source: `{let mut f = match ${condition} {true -> fn (mut ~p) ~p; false -> fn (mut ~(x, y)) ~({lens finalFocus <- x\nx := finalFocus\n{x := x + 7}}, y)}
 let mut pair = (1, 2)
 f(~pair) := (3, 4)
 pair}`,
        expected: [condition === 'true' ? 3 : 10, 4],
    })),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `nested dynamic lens result ${condition}`,
        source: `fn choose(mut condition) {match condition {true -> fn (mut ~p) ~p; false -> fn (mut ~(x, y)) ~(x, y)}}
{let mut f = choose(${condition})
 let mut g = choose(${condition})
 let mut pair = ((1, 2), (3, 4))
 fst(~f(~g(~pair))) := true
 pair}`,
        expected: [true, [3, 4]],
    })),
    ...(['true', 'false'] as const).map((condition) => ({
        name: `alias release dynamic lens result ${condition}`,
        source: `{let mut f = match ${condition} {true -> fn (mut ~p) ~p; false -> fn (mut ~(x, y)) ~({lens finalFocus <- x\nx := finalFocus\n{x := x + 7}}, y)}
 let mut pair = (1, 2)
 {let focus = ~f(~pair)
 ()}
 pair}`,
        expected: [condition === 'true' ? 1 : 8, 2],
    })),
];
