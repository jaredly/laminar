/** Structural unions, erased to nominal ones: docs/polymorphic-unions-plan.md, phase 3. */
const variant = (name: string, ...items: unknown[]) => ({ kind: 'variant', name, items });

export const unionSamples = [
    {
        name: 'closed match',
        source: `fn area(s) {
    match s {
        Circle(r) -> 3 * r
        Square(w) -> 4 * w
    }
}
(area(Circle(2)), area(Square(5)))`,
        expected: [6, 20],
    },
    {
        name: 'payload-free result',
        source: 'fn flip(b) {\n    match b {\n        true -> Yes\n        false -> No\n    }\n}\nflip(false)',
        expected: variant('No'),
    },
    {
        name: 'several arguments and a tuple argument',
        source: '(Pair(1, true), One((2, 3)), Wrap(Pair(4, false)))',
        expected: [
            variant('Pair', 1, true),
            variant('One', [2, 3]),
            variant('Wrap', variant('Pair', 4, false)),
        ],
    },
    {
        // `B` is the second case of one shape and the first of the other.
        name: 'one definition at two shapes with different tags',
        source: `fn isB(x) {
    match x {
        B(n) -> n
        _ -> 0
    }
}
fn low(c) {
    match c {
        true -> A
        false -> B(1)
    }
}
fn high(c) {
    match c {
        true -> B(2)
        false -> C
    }
}
(isB(low(false)), isB(low(true)), isB(high(true)), isB(high(false)))`,
        expected: [1, 0, 2, 0],
    },
    {
        name: 'one label at two payload types',
        source: `fn show(x) {
    match x {
        Is(v) -> "\${v}"
    }
}
(show(Is(1)), show(Is(true)), show(Is("s")))`,
        expected: ['1', 'true', 's'],
    },
    {
        name: 'a match on only the catch-all case of an unconstrained row',
        source: `fn isA(x) {
    match x {
        A -> true
        _ -> false
    }
}
isA(A)`,
        expected: true,
    },
    {
        name: 'records inside cases and cases inside records',
        source: `fn name(v) {
    match v {
        User(r) -> r.name
        Anonymous -> "?"
    }
}
(name(User({name: "x", age: 1})), {z: Some(1), a: Tag("t")})`,
        expected: ['x', [variant('Tag', 't'), variant('Some', 1)]],
    },
    {
        name: 'cases in a list',
        source: `fn value(x) {
    match x {
        Num(n) -> n
        Zero -> 0
    }
}
fn total(l) {
    match l {
        [] -> 0
        [x, ...rest] -> value(x) + total(rest)
    }
}
total([Num(1), Zero, Num(2)])`,
        expected: 3,
    },
    {
        name: 'a list inside a case',
        source: `fn first(v) {
    match v {
        Many(l) -> match l {
            [] -> 0
            [x, ..._] -> x
        }
        Single(x) -> x
    }
}
(first(Many([7, 8])), first(Single(2)), Many([1]))`,
        expected: [7, 2, variant('Many', [1])],
    },
    {
        name: 'nested cases',
        source: `fn f(p) {
    match p {
        Pair(A, B) -> 1
        Pair(A, _) -> 2
        Pair(_, _) -> 3
    }
}
(f(Pair(A, B)), f(Pair(A, C)), f(Pair(C, B)))`,
        expected: [1, 2, 3],
    },
    {
        name: 'a dropped union holding a string',
        source: 'fn f(x) {\n    match x {\n        Keep(s) -> s\n        _ -> "none"\n    }\n}\n(f(Keep("a" )), f(Drop("b")))',
        expected: ['a', 'none'],
    },
    {
        name: 'a declared union instantiated at a structural one',
        source: 'type box(a) {\n    Box(a)\n}\nfn open(b) {\n    match b {\n        Box(v) -> match v {\n            L(n) -> n\n            R(n) -> n + 1\n        }\n    }\n}\n(open(Box(L(1))), open(Box(R(1))), Box(L(2)))',
        expected: [1, 2, variant('Box', variant('L', 2))],
    },
    {
        name: 'a function inside a case',
        source: `fn apply(c) {
    match c {
        With(f) -> f(1)
        Without -> 0
    }
}
fn add(n) {
    n + 1
}
(apply(With(add)), apply(Without))`,
        expected: [2, 0],
    },
    {
        name: 'dual mode: reading and rebuilding strings in a case',
        source: `// laminar: dual
fn label(x) {
    match x {
        Name(s) -> "\${s}!"
        Id(n) -> "\${n}"
    }
}
fn both(x) {
    (label(x), label(x))
}
(both(Name("a")), both(Id(2)))`,
        expected: [
            ['a!', 'a!'],
            ['2', '2'],
        ],
    },
    {
        // Recursion has to pass through a declared union.
        name: 'a declared union recursing through a structural one',
        source: `type Tree {
    Tree([Leaf(Number), Node(Tree, Tree)])
}
fn sum(t) {
    match t {
        Tree(v) -> match v {
            Leaf(n) -> n
            Node(l, r) -> sum(l) + sum(r)
        }
    }
}
fn leaf(n) {
    Tree(Leaf(n))
}
(sum(Tree(Node(leaf(1), Tree(Node(leaf(2), leaf(3)))))), leaf(4))`,
        expected: [6, variant('Tree', variant('Leaf', 4))],
    },
    {
        name: 'a signature closing a union wider than the body builds',
        source: `type Light = [Red, Amber, Green]
start :: () => Light
fn start() {
    Red
}
fn advance(l) {
    match l {
        Red -> Green
        Amber -> Red
        Green -> Amber
    }
}
(start(), advance(advance(start())))`,
        expected: [variant('Red'), variant('Amber')],
    },
];
