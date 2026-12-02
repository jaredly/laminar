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
            `fn even(n) { if dup(~n) == 0 then true else odd(n - 1) }
fn odd(n) { if dup(~n) == 0 then false else even(n - 1) }
(even(10), odd(10))`,
            [true, false],
        ],
        [
            // Mutual tail calls are real calls, so how deep this goes is up to the stack.
            'a cycle of three',
            `fn a(n, total) { if dup(~n) == 0 then total else b(n - 1, total + 1) }
fn b(n, total) { if dup(~n) == 0 then total else c(n - 1, total + 10) }
fn c(n, total) { if dup(~n) == 0 then total else a(n - 1, total + 100) }
a(300, 0)`,
            11100,
        ],
        [
            'alternating recursive records and unions',
            `type Node := {value: Int, next: Link}
type Link := [End, To(Node)]
fn chain(n) { if dup(~n) == 0 then Link.End else linked(n) }
fn linked(n) { Link.To(Node.{value: dup(~n), next: chain(n - 1)}) }
fn sum(link) {
    match link {
        Link.End -> 0
        Link.To(node) -> node_sum(node)
    }
}
fn node_sum(node) {
    match node {
        Node.{value, next} -> value + sum(next)
    }
}
sum(chain(100))`,
            5050,
        ],
        [
            'a recursive family with shared tag names',
            `type Expr := [Leaf(Int), Node(List(Stmt))]
type Stmt := [Leaf(String), Node(Expr, Expr)]
fn expr(e) {
    match e {
        Expr.Leaf(n) -> n
        Expr.Node(items) -> stmts(items)
    }
}
fn stmts(items) {
    match items {
        [] -> 0
        [s, ...rest] -> stmt(s) + stmts(rest)
    }
}
fn stmt(s) {
    match s {
        Stmt.Leaf(_) -> 1000
        Stmt.Node(a, b) -> expr(a) + expr(b)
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
            `type Tree(a) := [Branch(a, Forest(a))]
type Forest(a) := [Empty, More(Tree(a), Forest(a))]
fn count(tree) {
    match tree {
        Tree.Branch(_, forest) -> 1 + counts(forest)
    }
}
fn counts(forest) {
    match forest {
        Forest.Empty -> 0
        Forest.More(tree, rest) -> count(tree) + counts(rest)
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
            `fn a(x, y, n) { if dup(~n) == 0 then (x, y) else b(y, x, n - 1) }
fn b(p, q, n) { a(q, p, n - 1) }
(a(1, "s", 2), b(true, 'c', 3))`,
            [
                [1, 's'],
                ['c', true],
            ],
        ],
        [
            'a hidden type argument',
            `fn a(n) { if dup(~n) == 0 then 0 else b([], n - 1) }
fn b(xs, n) {
    let _ = xs
    a(n)
}
(a(3), b([1], 2), b(["s"], 2))`,
            [0, 0, 0],
        ],
        [
            'a pair that returns lenses',
            `fn first(~(x, y), go) ~{match go {true -> x; false -> again(~(x, y), true)}}
fn again(~pair, go) ~{first(~pair, go)}
{
    let v = (1, 2)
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
            `fn adder(n) { if dup(~n) == 0 then same() else wrapped(n - 1) }
fn same() { fn (x) { x } }
fn wrapped(n) {
    let inner = adder(n)
    fn (x) { inner(x + 1) }
}
{
    let f = adder(5)
    f(100)
}`,
            105,
        ],
        [
            'cleanup of a throw across the cycle',
            `type Node := {name: String, next: Link}
type Link := [End, To(Node)]
fn build(n) { if dup(~n) == 0 then throw Done([:"deep":]) else wrap(n) }
fn wrap(n) {
    let held = Link.To(Node.{name: "kept", next: Link.End})
    let rest = build(n - 1)
    Link.To(Node.{name: "outer", next: pick(held, rest)})
}
fn pick(a, b) {
    let _ = b
    a
}
fn run() {
    try {
        let _ = build(20)
        0
    } catch {
        Done(why) -> Vector.size(~why)
    }
}
run()`,
            1,
        ],
        [
            'a lens restored when a member throws',
            `fn bump(~v, n) {
    v := dup(~v) + 1
    check(dup(~n))
    again(~v, n - 1)
}
fn again(~v, n) { if dup(~n) == 0 then () else bump(~v, n) }
fn check(n) { if dup(~n) == 2 then throw Low([:"two":]) else () }
{
    let count = 0
    let seen = try {
        bump(~count, 5)
        0
    } catch {
        Low(why) -> Vector.size(~why)
    }
    (seen, count)
}`,
            [1, 4],
        ],
        [
            'narrowing a recursive family and rebuilding it',
            `type Term := [Num(Int), Group(Terms), Named(String, Term)]
type Terms := [Nil, Cons(Term, Terms)]
fn strip(term) {
    match term {
        Term.Named(_, inner) -> strip(inner)
        Term.Group(terms) -> Term.Group(strip_all(terms))
        other -> other
    }
}
fn strip_all(terms) {
    match terms {
        Terms.Nil -> Terms.Nil
        Terms.Cons(term, rest) -> Terms.Cons(strip(term), strip_all(rest))
    }
}
fn total(term) {
    match term {
        Term.Num(n) -> n
        Term.Group(terms) -> total_all(terms)
        Term.Named(_, _) -> 1000
    }
}
fn total_all(terms) {
    match terms {
        Terms.Nil -> 0
        Terms.Cons(term, rest) -> total(term) + total_all(rest)
    }
}
total(strip(Term.Named("a", Term.Group(Cons(Num(1), Cons(Named("b", Num(2)), Nil))))))`,
            3,
        ],
        [
            'a `...rest` arm that takes a recursive type apart, and a throw',
            `type Term := [Num(Int), Pair(Term, Term), Bad(List(Term))]
fn value(term) {
    match term {
        Term.Num(n) -> n
        ...rest -> compound(rest)
    }
}
fn compound(shape) {
    match shape {
        Pair(a, b) -> value(a) + value(b)
        Bad(items) -> throw Broken(first(items))
    }
}
fn first(items) {
    match items {
        [] -> 0
        [term, ..._] -> value(term)
    }
}
fn attempt(term) {
    try {
        value(term)
    } catch {
        Broken(n) -> 100 + n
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
            `fn a(n) {
    if dup(~n) == 0 then 0 else {
        let f = fn (x) {
            try { b(x) } catch { Bad -> throw Other([:"two", "errors":]) }
        }
        f(n - 1)
    }
}
fn b(n) { if dup(~n) == 0 then throw Bad else a(n - 1) }
fn attempt(n) {
    try { a(n) } catch { Other(why) -> Vector.size(~why) }
}
(attempt(1), attempt(2), attempt(5))`,
            [2, 0, 2],
        ],
        [
            'a catch of what nothing in the cycle throws',
            `fn a(n) { if dup(~n) == 0 then 3 else { try { b(n - 1) } catch { _ -> 0 } } }
fn b(n) { a(n) }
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
fn even(n) { if dup(~n) == 0 then true else odd(n - 1) }
fn odd(n) { if dup(~n) == 0 then false else even(n - 1) }`,
    expected: [true, false],
};
