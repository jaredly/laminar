/** Vectors: literals, index lenses, `array`, `size`, copies and nesting. */
export const vectorSamples = [
    { name: 'literal', source: '[:1, 2, 3:]', expected: [1, 2, 3] },
    { name: 'empty literal', source: '[::]', expected: [] },
    { name: 'string elements', source: '[:"${1}", "x":]', expected: ['1', 'x'] },
    { name: 'element write', source: '{let mut v = [:1, 2:]\n v[1] := 5\n v}', expected: [1, 5] },
    {
        name: 'element swap returns the old element',
        source: '{let mut v = [:"a":]\n let mut old = v[0] := "b"\n (old, v)}',
        expected: ['a', ['b']],
    },
    {
        name: 'array and size',
        source: '{let mut v = Vector.array(3, "a")\n v[0] := "b"\n (Vector.size(~v), v)}',
        expected: [3, ['b', 'a', 'a']],
    },
    { name: 'empty array drops its element', source: 'Vector.array(0, [:"x":])', expected: [] },
    {
        name: 'array copies nested vectors',
        source: '{let mut v = Vector.array(2, [:"x", "y":])\n v[1][0] := "q"\n v}',
        expected: [
            ['x', 'y'],
            ['q', 'y'],
        ],
    },
    {
        name: 'nested index',
        source: '{let mut v = [:[:1:], [:2, 3:]:]\n v[1][0] := 9\n (dup(~v[1][1]), v)}',
        expected: [3, [[1], [9, 3]]],
    },
    {
        name: 'tuple elements',
        source: '{let mut v = [:(1, true), (2, false):]\n v[1] := (3, true)\n v}',
        expected: [
            [1, true],
            [3, true],
        ],
    },
    {
        name: 'fst of an element',
        source: '{let mut v = [:(1, 2):]\n fst(~v[0]) := 9\n v}',
        expected: [[9, 2]],
    },
    {
        name: 'element alias',
        source: '{let mut v = [:1:]\n let x = ~v[0]\n x := 3\n dup(~x)}',
        expected: 3,
    },
    {
        name: 'dup copies the buffer',
        source: '{let mut v = [:"a", "b", "c", "d", "e":]\n let mut w = dup(~v)\n w[0] := "z"\n (v, w)}',
        expected: [
            ['a', 'b', 'c', 'd', 'e'],
            ['z', 'b', 'c', 'd', 'e'],
        ],
    },
    {
        name: 'dup copies nested buffers',
        source: '{let mut v = [:[:1, 2:]:]\n let mut w = dup(~v)\n w[0][0] := 9\n (v, w)}',
        expected: [[[1, 2]], [[9, 2]]],
    },
    {
        name: 'dup copies buffers inside variants',
        source: '{let mut o = Some([:1:])\n let mut p = dup(~o)\n let mut q = match ~p { Some(v) -> v[0] := 2\n None -> 0 }\n (o, p)}',
        expected: [
            { kind: 'variant', name: 'Some', items: [[1]] },
            { kind: 'variant', name: 'Some', items: [[2]] },
        ],
    },
    // Boxed payloads have one owner: `dup` copies them, so updating one copy is
    // unobservable through the other.
    {
        name: 'dup copies list cells',
        source: 'fn bump(mut ~xs) {\n match ~xs {\n [] -> ()\n [h, ...t] -> {\n h := h + 1\n bump(~t)\n }\n }\n}\n{let mut a = [1, 2, 3]\n let mut b = dup(~a)\n bump(~b)\n (a, b)}',
        expected: [
            [1, 2, 3],
            [2, 3, 4],
        ],
    },
    {
        name: 'dup copies list cells updated in the original',
        source: 'fn bump(mut ~xs) {\n match ~xs {\n [] -> ()\n [h, ...t] -> {\n h := h + 1\n bump(~t)\n }\n }\n}\n{let mut a = [1, 2, 3]\n let mut b = dup(~a)\n bump(~a)\n bump(~a)\n (a, b)}',
        expected: [
            [3, 4, 5],
            [1, 2, 3],
        ],
    },
    {
        name: 'dup copies tree nodes',
        source: 'type Tree := [Leaf(Float), Node(Tree, Tree)]\nfn inc(mut ~t) {\n match ~t {\n Tree.Leaf(n) -> { n := n + 1 }\n Node(l, r) -> {\n inc(~l)\n }\n }\n}\n{let mut a = Tree.Node(Node(Leaf(1), Leaf(2)), Leaf(3))\n let mut b = dup(~a)\n inc(~b)\n (a, b)}',
        expected: [
            {
                kind: 'variant',
                name: 'Node',
                items: [
                    {
                        kind: 'variant',
                        name: 'Node',
                        items: [
                            { kind: 'variant', name: 'Leaf', items: [1] },
                            { kind: 'variant', name: 'Leaf', items: [2] },
                        ],
                    },
                    { kind: 'variant', name: 'Leaf', items: [3] },
                ],
            },
            {
                kind: 'variant',
                name: 'Node',
                items: [
                    {
                        kind: 'variant',
                        name: 'Node',
                        items: [
                            { kind: 'variant', name: 'Leaf', items: [2] },
                            { kind: 'variant', name: 'Leaf', items: [2] },
                        ],
                    },
                    { kind: 'variant', name: 'Leaf', items: [3] },
                ],
            },
        ],
    },
    {
        name: 'in-place list fields read back what they just wrote',
        source: 'fn f(mut ~xs) {\n match ~xs {\n [] -> 0\n [h, ...t] -> {\n h := h + 1\n h := h * 2\n dup(~h) + f(~t)\n }\n }\n}\n{let mut x = [1, 2]\n let mut r = f(~x)\n (r, x)}',
        expected: [10, [4, 6]],
    },
    {
        name: 'first-class dup copies the buffer',
        source: '{let mut d = dup\n let mut v = [:[:1:]:]\n let mut w = d(~v)\n w[0][0] := 2\n (v, w)}',
        expected: [[[1]], [[2]]],
    },
    {
        name: 'variant and list elements',
        source: '{let mut v = [:Some(1), None:]\n v[1] := Some(2)\n let mut w = [:[1, 2], []:]\n w[1] := [3]\n (v, w)}',
        expected: [
            [
                { kind: 'variant', name: 'Some', items: [1] },
                { kind: 'variant', name: 'Some', items: [2] },
            ],
            [[1, 2], [3]],
        ],
    },
    {
        name: 'lens parameter',
        source: 'fn set(mut ~v) { v[0] := "s" }\n{let mut v = [:"a":]\n let mut old = set(~v)\n (old, v)}',
        expected: ['a', ['s']],
    },
    {
        name: 'returned element lens',
        source: 'fn at(mut ~v) ~v[0]\n{let mut v = [:1, 2:]\n at(~v) := 7\n v}',
        expected: [7, 2],
    },
    {
        name: 'generic element read',
        source: 'fn first(mut ~v) dup(~v[0])\n{let mut a = [:1, 2:]\n let mut b = [:"s":]\n (first(~a), first(~b))}',
        expected: [1, 's'],
    },
    {
        name: 'first-class size',
        source: '{let mut f = Vector.size\n let mut v = [:1, 2:]\n f(~v)}',
        expected: 2,
    },
    {
        name: 'recursive sum',
        source: 'fn sum(mut i, mut ~v) {\n    match (dup(~i) >= Vector.size(~v)) {\n        true -> 0\n        false -> dup(~v[dup(~i)]) + sum(i + 1, ~v)\n    }\n}\n{let mut v = [:1, 2, 3:]\n sum(0, ~v)}',
        expected: 6,
    },
    {
        name: 'fill a range',
        source: 'fn fillRange(mut n, mut end, mut ~arr) {\n    match (dup(~n) >= dup(~end)) {\n        true -> ()\n        false -> {\n            arr[dup(~n)] := dup(~n)\n            fillRange(n + 1, end, ~arr)\n        }\n    }\n}\nfn range(mut n) {\n    let mut arr = Vector.array(dup(~n), 0)\n    fillRange(0, n, ~arr)\n    arr\n}\nrange(10)',
        expected: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    },
    {
        name: 'branch on a vector',
        source: '{let mut v = [:1:]\n match true { true -> v[0] := 2; false -> 0 }\n v}',
        expected: [2],
    },
    {
        name: 'vector of functions',
        source: '{let mut v = [:print:]\n let f = ~v[0]\n let mut g = f\n f := fn (_) print("replacement")\n g("hi")}',
        expected: null,
        output: 'hi\n',
    },
];

/** Runtime domain failures, caught by the named structural label on every backend. */
export const vectorFailures = [
    ['index past the end', '{let mut v = [:1:]\n v[1] := 2}', 'IndexOutOfBounds(_)'],
    ['negative index', '{let mut v = [:1:]\n dup(~v[0 - 1])}', 'IndexOutOfBounds(_)'],
    ['negative array length', 'Vector.array(0 - 1, 0)', 'InvalidArrayLength(_)'],
] as const;
