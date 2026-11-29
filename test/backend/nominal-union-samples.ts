/**
 * `:=` types over unions: docs/plans/one-kind-of-union-plan.md. Types here share their tags,
 * with each other and with structural unions, since a case looked up by its tag alone would
 * pick the wrong type only then.
 */
const variant = (name: string, ...items: unknown[]) => ({ kind: 'variant', name, items });

export const nominalUnionSamples = [
    {
        name: 'a recursive type with no signature',
        source: `type Tree := [Leaf, Node(Tree, Int, Tree)]
fn total(t) {
    match t {
        Tree.Leaf -> 0
        Tree.Node(l, n, r) -> total(l) + n + total(r)
    }
}
total(Tree.Node(Tree.Node(Tree.Leaf, 1, Tree.Leaf), 2, Tree.Leaf))`,
        expected: 3,
    },
    {
        name: 'bare tags where the type is already known',
        source: `type Tree := [Leaf, Node(Tree, Int, Tree)]
type Side := [Left, Right]
mirror :: (Tree) => Tree
fn mirror(t) {
    match t {
        Leaf -> Leaf
        Node(l, n, r) -> Node(mirror(r), n, mirror(l))
    }
}
first :: (Tree, Side) => Int
fn first(t, side) {
    match t {
        Leaf -> 0
        Node(l, n, _) -> match side {
            Left -> match l {
                Leaf -> n
                Node(_, inner, _) -> inner
            }
            Right -> n
        }
    }
}
first(mirror(Tree.Node(Leaf, 1, Node(Leaf, 2, Leaf))), Left)`,
        expected: 2,
    },
    {
        // `Leaf` and `Node` are tagged in another order, and hold other things, in each type.
        name: 'two types and a structural union with the same tags',
        source: `type Tree := [Leaf, Node(Tree, Int)]
type Rope := [Node(String), Leaf(Rope, Rope)]
fn depth(t) {
    match t {
        Tree.Leaf -> 0
        Tree.Node(inner, _) -> 1 + depth(inner)
    }
}
fn width(r) {
    match r {
        Rope.Node(s) -> if s == "ab" then 2 else 3
        Rope.Leaf(a, b) -> width(a) + width(b)
    }
}
fn loose(x) {
    match x {
        Leaf(n) -> n
        Node -> 100
    }
}
(
    depth(Tree.Node(Tree.Node(Tree.Leaf, 1), 2)),
    width(Rope.Leaf(Rope.Node("ab"), Rope.Node("cde"))),
    (loose(Leaf(7)), loose(Node))
)`,
        expected: [2, 5, [7, 100]],
    },
    {
        name: 'values print by their tags',
        source: `type A := [One(Int), Two]
type B := [Two(Int), One]
(A.One(1), A.Two, B.Two(2), B.One, One(true))`,
        expected: [
            variant('One', 1),
            variant('Two'),
            variant('Two', 2),
            variant('One'),
            variant('One', true),
        ],
    },
    {
        name: 'a parameterized type at two instances',
        source: `type Stack(a) := [Empty, Push(a, Stack(a))]
fn height(s) {
    match s {
        Stack.Empty -> 0
        Stack.Push(_, rest) -> 1 + height(rest)
    }
}
(
    height(Stack.Push(1, Stack.Push(2, Stack.Empty))),
    height(Stack.Push("a", Stack.Empty))
)`,
        expected: [2, 1],
    },
    {
        name: 'a payload that is a closed union, through an alias',
        source: `type Mode = [Fast, Slow(Int)]
type Job := [Idle, Run(Mode, Vector(Mode))]
fn cost(m) {
    match m {
        Fast -> 1
        Slow(n) -> n
    }
}
fn total(j) {
    match j {
        Job.Idle -> 0
        Job.Run(m, _) -> cost(m)
    }
}
(total(Job.Run(Slow(9), [:Fast:])), total(Job.Run(Fast, [::])), total(Job.Idle))`,
        expected: [9, 1, 0],
    },
    {
        name: 'a borrowed match changes a recursive payload in place',
        source: `type Chain := [End, Link(Int, Chain)]
fn bump(~c) {
    match ~c {
        Chain.End -> ()
        Chain.Link(n, rest) -> {
            n := n + 1
            bump(~rest)
        }
    }
}
fn sum(c) {
    match c {
        Chain.End -> 0
        Chain.Link(n, rest) -> n + sum(rest)
    }
}
fn go(mut_) {
    let c = Chain.Link(1, Chain.Link(2, Chain.End))
    bump(~c)
    sum(c)
}
go(0)`,
        expected: 5,
    },
    {
        name: 'a payload type changes through a borrowed match',
        source: `type Cell(a) := [Full(a), Void(Int)]
type Pick := [Full(Bool)]
fn show(~c) {
    match ~c {
        Cell.Full(v) -> {
            v := "seen"
            ()
        }
        Cell.Void(_) -> ()
    }
}
fn go(n) {
    let c = Cell.Full(n)
    show(~c)
    match c {
        Cell.Full(s) -> s
        Cell.Void(_) -> "void"
    }
}
(go(1), Pick.Full(true))`,
        expected: ['seen', variant('Full', true)],
    },
    {
        name: 'a one-case type replaced through its constructor lens',
        source: `type Wrap := [Wrap(Int, Int)]
fn reset(~w) {
    w := Wrap.Wrap(0, 0)
}
fn go(n) {
    let a = n
    let b = 2
    reset(~Wrap.Wrap(a, b))
    (a, b)
}
go(5)`,
        expected: [0, 0],
    },
];
