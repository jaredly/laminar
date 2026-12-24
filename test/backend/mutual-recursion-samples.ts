/**
 * Finite programs over mutually recursive types and functions, for every backend. A native
 * build also fails if one leaves anything it allocated unreleased.
 */
export const mutualRecursionSamples: {
    name: string;
    source: string;
    expected: unknown;
    /** The untyped legacy lowering has no mutual or forward references. */
    legacy: false;
}[] = (
    [
        [
            'mutual functions',
            `fn even(mut n) { if dup(~n) == 0 { true } else { odd(n - 1) } }
fn odd(mut n) { if dup(~n) == 0 { false } else { even(n - 1) } }
(even(10), odd(10))`,
            [true, false],
        ],
        [
            // Mutual tail calls are real calls, so how deep this goes is up to the stack.
            'a cycle of three',
            `fn a(mut n, mut total) { if dup(~n) == 0 { total } else { b(n - 1, total + 1) } }
fn b(mut n, mut total) { if dup(~n) == 0 { total } else { c(n - 1, total + 10) } }
fn c(mut n, mut total) { if dup(~n) == 0 { total } else { a(n - 1, total + 100) } }
a(300, 0)`,
            11100,
        ],
        [
            'alternating recursive records and unions',
            `type Node = {value: Int, next: Link}
type Link = [End, To(Node)]
fn chain(mut n) { if dup(~n) == 0 { Link.End } else { linked(n) } }
fn linked(mut n) { Link.To(Node.{value: dup(~n), next: chain(n - 1)}) }
fn sum(mut link) {
    match link {
        Link.End -> 0
        mut Link.To(node) -> node_sum(node)
    }
}
fn node_sum(mut node) {
    match node {
        mut Node.{value, next} -> value + sum(next)
    }
}
sum(chain(100))`,
            5050,
        ],
        [
            'a recursive family with shared tag names',
            `type Expr = [Leaf(Int), Node(List(Stmt))]
type Stmt = [Leaf(String), Node(Expr, Expr)]
fn expr(mut e) {
    match e {
        mut Expr.Leaf(n) -> n
        mut Expr.Node(items) -> stmts(items)
    }
}
fn stmts(mut items) {
    match items {
        [] -> 0
        mut [s, ...rest] -> stmt(s) + stmts(rest)
    }
}
fn stmt(mut s) {
    match s {
        Stmt.Leaf(_) -> 1000
        mut Stmt.Node(a, b) -> expr(a) + expr(b)
    }
}
expr(Expr.Node([
    Stmt.Leaf("a"),
    Stmt.Node(Expr.Leaf(2), Expr.Node([Stmt.Leaf("b"), Stmt.Node(Leaf(3), Leaf(4))])),
]))`,
            2009,
        ],
        [
            'generic members at two types',
            `type Tree(a) = [Branch(a, Forest(a))]
type Forest(a) = [Empty, More(Tree(a), Forest(a))]
fn count(mut tree) {
    match tree {
        mut Tree.Branch(_, forest) -> 1 + counts(forest)
    }
}
fn counts(mut forest) {
    match forest {
        Forest.Empty -> 0
        mut Forest.More(tree, rest) -> count(tree) + counts(rest)
    }
}
(
    count(Tree.Branch(1, More(Branch(2, Empty), More(Branch(3, Empty), Empty)))),
    count(Tree.Branch("a", More(Branch("b", More(Branch("c", Empty), Empty)), Empty))),
)`,
            [3, 3],
        ],
        [
            'generic functions that swap their arguments',
            `fn a(mut x, mut y, mut n) { if dup(~n) == 0 { (x, y) } else { b(y, x, n - 1) } }
fn b(mut p, mut q, mut n) { a(q, p, n - 1) }
(a(1, "s", 2), b(true, 'c', 3))`,
            [
                [1, 's'],
                ['c', true],
            ],
        ],
        [
            'a hidden type argument',
            `fn a(mut n) { if dup(~n) == 0 { 0 } else { b([], n - 1) } }
fn b(mut xs, mut n) {
    let _ = xs
    a(n)
}
(a(3), b([1], 2), b(["s"], 2))`,
            [0, 0, 0],
        ],
        [
            'a pair that returns lenses',
            `fn first(mut ~(x, y), mut go) ~{match go {true -> x; false -> again(~(x, y), true)}}
fn again(mut ~pair, mut go) ~{first(~pair, go)}
{
    let mut v = (1, 2)
    {
        let l = ~again(~v, false)
        l := 10
        ()
    }
    v
}`,
            [10, 2],
        ],
        [
            'a pair that returns closures',
            `fn adder(mut n) { if dup(~n) == 0 { same() } else { wrapped(n - 1) } }
fn same() { fn (mut x) { x } }
fn wrapped(mut n) {
    let mut inner = adder(n)
    fn (mut x) { inner(x + 1) }
}
{
    let mut f = adder(5)
    f(100)
}`,
            105,
        ],
        [
            'cleanup of a throw across the cycle',
            `type Node = {name: String, next: Link}
type Link = [End, To(Node)]
fn build(mut n) { if dup(~n) == 0 { throw Done([:"deep":]) } else { wrap(n) } }
fn wrap(mut n) {
    let mut held = Link.To(Node.{name: "kept", next: Link.End})
    let mut rest = build(n - 1)
    Link.To(Node.{name: "outer", next: pick(held, rest)})
}
fn pick(mut a, mut b) {
    let _ = b
    a
}
fn run() {
    try {
        let _ = build(20)
        0
    } catch {
        mut Done(why) -> Vector.size(~why)
    }
}
run()`,
            1,
        ],
        [
            'a lens restored when a member throws',
            `fn bump(mut ~v, mut n) {
    v := dup(~v) + 1
    check(dup(~n))
    again(~v, n - 1)
}
fn again(mut ~v, mut n) { if dup(~n) == 0 { () } else { bump(~v, n) } }
fn check(mut n) { if dup(~n) == 2 { throw Low([:"two":]) } else { () } }
{
    let mut count = 0
    let mut seen = try {
        bump(~count, 5)
        0
    } catch {
        mut Low(why) -> Vector.size(~why)
    }
    (seen, count)
}`,
            [1, 4],
        ],
        [
            'narrowing a recursive family and rebuilding it',
            `type Term = [Num(Int), Group(Terms), Named(String, Term)]
type Terms = [Nil, Cons(Term, Terms)]
fn strip(mut term) {
    match term {
        mut Term.Named(_, inner) -> strip(inner)
        mut Term.Group(terms) -> Term.Group(strip_all(terms))
        mut other -> other
    }
}
fn strip_all(mut terms) {
    match terms {
        Terms.Nil -> Terms.Nil
        mut Terms.Cons(term, rest) -> Terms.Cons(strip(term), strip_all(rest))
    }
}
fn total(mut term) {
    match term {
        mut Term.Num(n) -> n
        mut Term.Group(terms) -> total_all(terms)
        Term.Named(_, _) -> 1000
    }
}
fn total_all(mut terms) {
    match terms {
        Terms.Nil -> 0
        mut Terms.Cons(term, rest) -> total(term) + total_all(rest)
    }
}
total(strip(Term.Named("a", Term.Group(Cons(Num(1), Cons(Named("b", Num(2)), Nil))))))`,
            3,
        ],
        [
            'a `...rest` arm that takes a recursive type apart, and a throw',
            `type Term = [Num(Int), Pair(Term, Term), Bad(List(Term))]
fn value(mut term) {
    match term {
        mut Term.Num(n) -> n
        ...rest -> compound(dup(rest))
    }
}
fn compound(mut shape) {
    match shape {
        mut Pair(a, b) -> value(a) + value(b)
        mut Bad(items) -> throw Broken(first(items))
    }
}
fn first(mut items) {
    match items {
        [] -> 0
        mut [term, ..._] -> value(term)
    }
}
fn attempt(mut term) {
    try {
        value(term)
    } catch {
        mut Broken(n) -> 100 + n
    }
}
(
    attempt(Term.Pair(Num(1), Pair(Num(2), Num(3)))),
    attempt(Term.Pair(Num(1), Bad([Pair(Num(4), Num(5)), Num(6)]))),
)`,
            [6, 109],
        ],
        [
            'errors through a closure and a catch that throws another',
            `fn a(mut n) {
    if dup(~n) == 0 { 0 } else {
        let mut f = fn (mut x) {
            try { b(x) } catch { Bad -> throw Other([:"two", "errors":]) }
        }
        f(n - 1)
    }
}
fn b(mut n) { if dup(~n) == 0 { throw Bad } else { a(n - 1) } }
fn attempt(mut n) {
    try { a(n) } catch { mut Other(why) -> Vector.size(~why) }
}
(attempt(1), attempt(2), attempt(5))`,
            [2, 0, 2],
        ],
        [
            'a catch of what nothing in the cycle throws',
            `fn a(mut n) { if dup(~n) == 0 { 3 } else { try { b(n - 1) } catch { _ -> 0 } } }
fn b(mut n) { a(n) }
a(4)`,
            3,
        ],
    ] as const
).map(([name, source, expected]) => ({
    name: `mutual recursion: ${name}`,
    source,
    expected,
    legacy: false,
}));

/**
 * A program whose expression comes before what it uses. The corpus takes the last item as
 * the entry, so this one is not in it.
 */
export const entryFirstSample = {
    name: 'mutual recursion: an expression before the definitions it uses',
    source: `(even(10), odd(10))
fn even(mut n) { if dup(~n) == 0 { true } else { odd(n - 1) } }
fn odd(mut n) { if dup(~n) == 0 { false } else { even(n - 1) } }`,
    expected: [true, false],
};
