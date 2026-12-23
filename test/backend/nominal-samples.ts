/** Phase 7 nominal data: derived union layouts, boxed recursive variants, drops and deep `dup`. */
const tree = 'type Tree(a) := [Leaf, Node(Tree(a), a, Tree(a))]\n';
const leaf = { kind: 'variant', name: 'Leaf', items: [] };
export const nominalSamples = [
    { name: 'list literal', source: '[1, 2, 3]', expected: [1, 2, 3] },
    { name: 'empty list entry', source: '[]', expected: [] },
    { name: 'option match', source: 'match Some(1) {mut Some(x) -> x; None -> 0}', expected: 1 },
    {
        name: 'option tuple payload',
        source: 'Some((1, true))',
        expected: { kind: 'variant', name: 'Some', items: [[1, true]] },
    },
    { name: 'none arm', source: 'match None {mut Some(x) -> x; None -> 0}', expected: 0 },
    {
        name: 'recursive tree sum',
        source: `${tree}fn sum(mut t) {match t {Tree.Leaf -> 0; mut Node(l, x, r) -> sum(l) + x + sum(r)}}\nsum(Node(Node(Leaf, 1, Leaf), 2, Node(Leaf, 3, Leaf)))`,
        expected: 6,
    },
    {
        name: 'tree value',
        source: `${tree}Tree.Node(Leaf, 1, Leaf)`,
        expected: { kind: 'variant', name: 'Node', items: [leaf, 1, leaf] },
    },
    {
        name: 'list length',
        source: 'fn len(mut l) {match l {[] -> 0; mut [x, ...rest] -> 1 + len(rest)}}\nlen([4, 5, 6])',
        expected: 3,
    },
    {
        name: 'recursively built list',
        source: 'fn range(mut n) {match n {0 -> []; mut k -> [dup(~k), ...range(k - 1)]}}\nrange(4)',
        expected: [4, 3, 2, 1],
    },
    { name: 'dropped list', source: '{let mut l = [1, 2, 3]\n 5}', expected: 5 },
    { name: 'wildcard drops list', source: 'match [1, 2] {_ -> 7}', expected: 7 },
    {
        name: 'payload-free enum',
        source: 'type Dir := [Up, Down]\nfn flip(mut d) {match d {Dir.Up -> Dir.Down; Down -> Up}}\nflip(Up)',
        expected: { kind: 'variant', name: 'Down', items: [] },
    },
    {
        name: 'dup deep copies a list',
        source: '{let mut l = [1, 2]\n (dup(~l), l)}',
        expected: [
            [1, 2],
            [1, 2],
        ],
    },
    {
        name: 'swap returns the old list',
        source: '{let mut l = [1]\n let mut old = (l := [2, 3])\n (old, l)}',
        expected: [[1], [2, 3]],
    },
    {
        name: 'closure in option',
        source: 'match Some(fn (mut x) (x + 1)) {mut Some(f) -> f(2); None -> 0}',
        expected: 3,
    },
    {
        name: 'nested option',
        source: 'Some(Some(3))',
        expected: {
            kind: 'variant',
            name: 'Some',
            items: [{ kind: 'variant', name: 'Some', items: [3] }],
        },
    },
    { name: 'lists in a tuple', source: '([1], [true, false])', expected: [[1], [true, false]] },
    {
        name: 'literal inside constructor pattern',
        source: 'fn f(mut o) {match o {Some(1) -> 10; mut Some(x) -> x; None -> 0}}\n(f(Some(1)), f(Some(5)), f(None))',
        expected: [10, 5, 0],
    },
    {
        name: 'destructuring a list of one length',
        source: 'match [1, 2] {mut [a, b] -> a + b; _ -> 0}',
        expected: 3,
    },
    {
        name: 'closure captures a list',
        source: '{let mut l = [1, 2]\n let mut f = fn () {match l {[] -> 0; mut [x, ...r] -> x}}\n f()}',
        expected: 1,
    },
    {
        name: 'unused closure owns a list',
        source: '{let mut l = [1, 2]\n let mut f = fn () l\n 3}',
        expected: 3,
    },
    {
        name: 'dropped list of closures',
        source: '{let mut l = [fn () 1, fn () 2]\n 4}',
        expected: 4,
    },
    {
        name: 'option of list',
        source: 'Some([1, 2])',
        expected: { kind: 'variant', name: 'Some', items: [[1, 2]] },
    },
    {
        name: 'nested constructor patterns',
        source: 'match [Some(1), None] {mut [Some(x), None] -> x; _ -> 0}',
        expected: 1,
    },
    {
        name: 'union inside a lens tuple',
        source: 'fn set(mut ~p) {p := (Some(2), 3)}\n{let mut p = (Some(1), 1)\n set(~p)\n p}',
        expected: [{ kind: 'variant', name: 'Some', items: [2] }, 3],
    },
    {
        name: 'fst replaces a union field',
        source: '{let mut p = (Some(1), 1)\n fst(~p) := None\n p}',
        expected: [{ kind: 'variant', name: 'None', items: [] }, 1],
    },
    {
        name: 'borrowed option field write',
        source: '{let mut o = Some(1)\n match ~o {Some(x) -> {x := 5\n ()}; None -> ()}\n o}',
        expected: { kind: 'variant', name: 'Some', items: [5] },
    },
    {
        name: 'borrowed tree field write',
        source: `${tree}{let mut t = Tree.Node(Leaf, 1, Leaf)\n match ~t {Leaf -> (); Node(l, x, r) -> {x := 9\n ()}}\n t}`,
        expected: { kind: 'variant', name: 'Node', items: [leaf, 9, leaf] },
    },
];
