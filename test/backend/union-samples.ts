/** Structural unions, erased to nominal ones: docs/done/polymorphic-unions-plan.md, phase 3. */
const variant = (name: string, ...items: unknown[]) => ({ kind: 'variant', name, items });

export const unionSamples = [
    {
        name: 'closed match',
        source: `fn area(mut s) {
    match s {
        mut Circle(r) -> 3 * r
        mut Square(w) -> 4 * w
    }
}
(area(Circle(2)), area(Square(5)))`,
        expected: [6, 20],
    },
    {
        name: 'payload-free result',
        source: 'fn flip(mut b) {\n    match b {\n        true -> Yes\n        false -> No\n    }\n}\nflip(false)',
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
        source: `fn isB(mut x) {
    match x {
        mut B(n) -> n
        _ -> 0
    }
}
fn low(mut c) {
    match c {
        true -> A
        false -> B(1)
    }
}
fn high(mut c) {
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
        source: `fn show(mut x) {
    match x {
        mut Is(v) -> "\${v}"
    }
}
(show(Is(1)), show(Is(true)), show(Is("s")))`,
        expected: ['1', 'true', 's'],
    },
    {
        name: 'a match on only the catch-all case of an unconstrained row',
        source: `fn isA(mut x) {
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
        source: `fn name(mut v) {
    match v {
        mut User(r) -> r.name
        Anonymous -> "?"
    }
}
(name(User({name: "x", age: 1})), {z: Some(1), a: Tag("t")})`,
        expected: ['x', [variant('Tag', 't'), variant('Some', 1)]],
    },
    {
        name: 'cases in a list',
        source: `fn value(mut x) {
    match x {
        mut Num(n) -> n
        Zero -> 0
    }
}
fn total(mut l) {
    match l {
        [] -> 0
        mut [x, ...rest] -> value(x) + total(rest)
    }
}
total([Num(1), Zero, Num(2)])`,
        expected: 3,
    },
    {
        name: 'a list inside a case',
        source: `fn first(mut v) {
    match v {
        mut Many(l) -> match l {
            [] -> 0
            mut [x, ..._] -> x
        }
        mut Single(x) -> x
    }
}
(first(Many([7, 8])), first(Single(2)), Many([1]))`,
        expected: [7, 2, variant('Many', [1])],
    },
    {
        name: 'nested cases',
        source: `fn f(mut p) {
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
        source: 'fn f(mut x) {\n    match x {\n        mut Keep(s) -> s\n        _ -> "none"\n    }\n}\n(f(Keep("a" )), f(Drop("b")))',
        expected: ['a', 'none'],
    },
    {
        name: 'a declared union instantiated at a structural one',
        source: 'type Wrapped(a) := [Box(a)]\nfn open(mut b) {\n    match b {\n        mut Box(v) -> match v {\n            mut L(n) -> n\n            mut R(n) -> n + 1\n        }\n    }\n}\n(open(Box(L(1))), open(Box(R(1))), Box(L(2)))',
        expected: [1, 2, variant('Box', variant('L', 2))],
    },
    {
        name: 'a function inside a case',
        source: `fn apply(mut c) {
    match c {
        mut With(f) -> f(1)
        Without -> 0
    }
}
fn add(mut n) {
    n + 1
}
(apply(With(add)), apply(Without))`,
        expected: [2, 0],
    },
    {
        name: 'dual mode: reading and rebuilding strings in a case',
        source: `fn label(x) {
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
        source: `type Tree := [Tree([Leaf(Int), Node(Tree, Tree)])]
fn sum(mut t) {
    match t {
        mut Tree.Tree(v) -> match v {
            mut Leaf(n) -> n
            mut Node(l, r) -> sum(l) + sum(r)
        }
    }
}
fn leaf(mut n) {
    Tree.Tree(Leaf(n))
}
(sum(Tree.Tree(Node(leaf(1), Tree(Node(leaf(2), leaf(3)))))), leaf(4))`,
        expected: [6, variant('Tree', variant('Leaf', 4))],
    },
    {
        name: 'a signature closing a union wider than the body builds',
        source: `alias Light = [Red, Amber, Green]
start :: () => mut Light
fn start() {
    Red
}
fn advance(mut l) {
    match l {
        Red -> Green
        Amber -> Red
        Green -> Amber
    }
}
(start(), advance(advance(start())))`,
        expected: [variant('Red'), variant('Amber')],
    },
    {
        name: 'a borrowed match updates a payload in place',
        source: `fn bump(mut ~s) {
    match ~s {
        Count(n) -> {
            n := dup(~n) + 1
            ()
        }
        _ -> ()
    }
}
fn start(mut c) {
    match c {
        true -> Count(1)
        false -> Other("s")
    }
}
{
    let mut x = start(true)
    let mut y = start(false)
    bump(~x)
    bump(~x)
    bump(~y)
    (x, y)
}`,
        expected: [variant('Count', 3), variant('Other', 's')],
    },
    {
        name: 'a nested borrowed match, with a string payload',
        source: `{
    let mut x = Keep(User("a", 1))
    match ~x {
        Keep(User(name, age)) -> {
            name := "b"
            age := dup(~age) + 1
            ()
        }
    }
    x
}`,
        expected: variant('Keep', variant('User', 'b', 2)),
    },
    {
        name: 'destructuring a borrowed single case, in a binding and a parameter',
        source: `fn double(mut ~(Boxed(n))) {
    n := dup(~n) * 2
    ()
}
{
    let mut x = Boxed(2)
    double(~x)
    {
        let Boxed(m) = ~x
        m := dup(~m) + 1
        ()
    }
    x
}`,
        expected: variant('Boxed', 5),
    },
    {
        name: 'a lens-valued search into a list',
        source: `fn find(mut needle, mut ~l) ~{
    match ~l {
        [x, ...rest] -> {
            match (dup(~x) == dup(~needle)) {
                true -> {
                    Found(x)
                }
                false -> {
                    find(needle, ~rest)
                }
            }
        }
        [] -> {
            Missing
        }
    }
}
fn set(mut needle, mut value, mut ~l) {
    match ~find(needle, ~l) {
        Found(y) -> {
            y := value
            true
        }
        Missing -> false
    }
}
{
    let mut x = [1, 2, 3]
    let mut a = set(2, 20, ~x)
    let mut b = set(9, 90, ~x)
    (a, b, x)
}`,
        expected: [true, false, [1, 20, 3]],
    },
    {
        // `B` and `C` have other tags once `A` is gone.
        name: 'the rest of a union, handed on in a smaller one',
        source: `fn two(mut x) {
    match x {
        mut B(s) -> s
        mut C(a, b) -> "\${a}\${b}"
    }
}
fn one(mut x) {
    match x {
        mut A(n) -> "\${n}"
        ...r -> two(dup(r))
    }
}
fn make(mut n) {
    match n {
        0 -> A(1)
        1 -> B("b")
        _ -> C(2, true)
    }
}
(one(make(0)), one(make(1)), one(make(2)))`,
        expected: ['1', 'b', '2true'],
    },
    {
        name: 'rewriting one case and keeping the rest',
        source: `fn upgrade(mut x) {
    match x {
        mut Old(v) -> New(v)
        ...others -> dup(others)
    }
}
fn make(mut n) {
    match n {
        0 -> Old("a")
        1 -> New("b")
        _ -> Same(1)
    }
}
(upgrade(make(0)), upgrade(make(1)), upgrade(make(2)))`,
        expected: [variant('New', 'a'), variant('New', 'b'), variant('Same', 1)],
    },
    {
        name: 'a rest that no value reaches, with a closure in it',
        source: `fn apply(mut f, mut n) {
    f(n)
}
fn none(mut x) {
    match x {
        ...r -> 0
    }
}
fn f(mut x) {
    match x {
        A -> 1
        ...r -> {
            let mut held = dup(r)
            let mut g = fn (mut n) {
                n + none(held)
            }
            apply(g, 2)
        }
    }
}
f(A)`,
        expected: 1,
    },
    {
        name: 'a rest of one case from a recursive payload',
        source: `type Box(a) := [Box(a)]
fn amount(mut x) {
    match x {
        mut Items(l) -> match l {
            [] -> 0
            mut [y, ..._] -> y
        }
        ...r -> match dup(r) {
            mut Held(b) -> match b {
                mut Box(n) -> n
            }
        }
    }
}
(amount(Items([4])), amount(Held(Box(5))))`,
        expected: [4, 5],
    },
    {
        name: 'dual mode: the rest of a plain value',
        source: `fn name(x) {
    match x {
        Named(s) -> "\${s}"
        _ -> "?"
    }
}
fn show(x) {
    match x {
        Id(n) -> "\${n}"
        ...r -> name(r)
    }
}
fn make(b) {
    match b {
        true -> Id(1)
        false -> Named("n")
    }
}
(show(make(true)), show(make(false)))`,
        expected: ['1', 'n'],
    },
];
