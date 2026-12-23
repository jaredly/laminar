/** Borrowed and `aslens` constructor-pattern programs over nominal data. */
/**
 * A type with one case, so that a pattern naming it takes every value, as a `let` or a lens
 * needs. It holds what a list's first cell would, and its parameters let both parts change.
 */
export const rowType = 'type Row(a, b) := [Row(a, b)]\n';
const row = (head: unknown, rest: unknown) => ({
    kind: 'variant',
    name: 'Row',
    items: [head, rest],
});
export const borrowedNominalSamples = [
    [
        'constructor aliases',
        rowType +
            '{let mut xs = Row.Row(1, [2])\n {let Row(h, rest) = ~xs\n h := 3\n rest := []}\n xs}',
        row(3, []),
    ],
    [
        'owned replacement after aliases end',
        rowType +
            '{let mut xs = Row.Row(1, [2])\n {let Row(h, rest) = ~xs\n h := 3}\n xs := Row.Row(0, [])\n xs}',
        row(0, []),
    ],
    [
        'borrowed match',
        '{let mut xs = [1, 2]\n match ~xs {[h, ...rest] -> {h := 3\n ()}; [] -> ()}\n xs}',
        [3, 2],
    ],
    [
        'empty borrowed match',
        '{let mut xs = []\n match ~xs {[h, ...rest] -> {h := 3\n ()}; [] -> ()}\n xs}',
        [],
    ],
    [
        'borrowed match result',
        '{let mut xs = [1, 2]\n let mut result = match ~xs {[h, ...rest] -> dup(~h); [] -> 0}\n (result, xs)}',
        [1, [1, 2]],
    ],
    [
        'type-changing fields',
        rowType +
            '{let mut xs = Row.Row(1, [2])\n {let Row(h, rest) = ~xs\n h := true\n rest := []}\n xs}',
        row(true, []),
    ],
    [
        'borrowed tuple match',
        '{let mut xs = (1, 2)\n match ~xs {(h, rest) -> {h := 3}}\n xs}',
        [3, 2],
    ],
    [
        'nested constructor patterns',
        rowType + '{let mut xs = Row.Row(1, 2)\n {let Row(a, b) = ~xs\n a := 3\n b := 4}\n xs}',
        row(3, 4),
    ],
    [
        // The case is stored by value, so a copy of its owner would not share the write.
        'returned borrowed match',
        rowType +
            'fn first(mut ~xs) ~{match ~xs {Row.Row(h, rest) -> h}}\n{let mut xs = Row.Row(1, [2])\n first(~xs) := 3\n xs}',
        row(3, [2]),
    ],
    [
        // Holding a list, the case is boxed, as a list's cell is.
        'returned borrowed match of a boxed case',
        'type Held := [Held(Int, List(Int))]\nfn first(mut ~xs) ~{match ~xs {Held.Held(h, rest) -> h}}\n {let mut xs = Held.Held(1, [2])\n first(~xs) := 3\n xs}',
        { kind: 'variant', name: 'Held', items: [3, [2]] },
    ],
    ...(['true', 'false'] as const).map(
        (condition) =>
            [
                `branch over reconstructed field ${condition}`,
                `${rowType}{let mut xs = Row.Row(1, [2])
 {let Row(h, rest) = ~xs
 {let selected = ~{match ${condition} {true -> h; false -> h}}
 selected := 4}}
 xs}`,
                row(4, [2]),
            ] as const,
    ),
    [
        'reconstructed field captured and refilled',
        rowType +
            '{let mut xs = Row.Row(1, [2])\n {let Row(h, rest) = ~xs\n let mut f = fn () h\n h := 4\n f()}\n xs}',
        row(4, [2]),
    ],
    [
        'temporary cleanup updates reconstructed sibling',
        rowType +
            '{let mut xs = Row.Row(1, [2])\n {let Row(h, rest) = ~xs\n {let f = ~{{lens finalFocus <- h\nh := finalFocus\n{rest := []}}}\n f := 4}}\n xs}',
        row(4, []),
    ],
    [
        'temporary cleanup refills reconstructed field',
        rowType +
            '{let mut xs = Row.Row(1, [2])\n {let Row(h, rest) = ~xs\n {let f = ~{lens v <- h\n h := v}\n f := 4}}\n xs}',
        row(4, [2]),
    ],
] as const;
export const aslensNominalSamples = [
    [
        'constructor final type',
        rowType +
            '{let mut seen = 0\n {let f = ~{lens Row.Row(h, t) <- 1\n seen := (h, t)}\n f := Row.Row(3, [4])}\n seen}',
        [3, [4]],
    ],
    [
        'nested cleanup fields',
        rowType +
            '{let mut seen = 0\n {let f = ~{lens Row.Row(_, v) <- ()\n seen := v}\n f := Row.Row(1, 3)}\n seen}',
        3,
    ],
    ['string cleanup', '{let f = ~{lens _ <- 1\n ()}\n f := "done"}', 1],
    [
        'owned fields need no refill',
        rowType + '{let f = ~{lens Row.Row(h, t) <- 1\n (h, t)}\n f := Row.Row(3, [4])}',
        1,
    ],
] as const;
