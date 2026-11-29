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

/** `:=` types over anything but a union. */
export const wrapperSamples = [
    {
        name: 'a wrapper over a scalar',
        source: `type UserId := Int
fn raw(u) {
    match u {
        UserId.(n) -> n
    }
}
(UserId.(7), raw(UserId.(3)), UserId.(1) == UserId.(1))`,
        expected: [variant('UserId', 7), 3, true],
    },
    {
        name: 'wrappers over a tuple, a parameter and unit',
        source: `type Pair := (Int, String)
type Box(a) := a
type Marker := ()
fn first(p) {
    let Pair.(n, _) = p
    n
}
fn open(b) {
    match b {
        Box.(v) -> v
    }
}
(Pair.(1, "a"), first(Pair.(2, "b")), open(Box.(true)), open(Box.([1])), Marker.() == Marker.())`,
        expected: [variant('Pair', [1, 'a']), 2, true, [1], true],
    },
    {
        name: 'a wrapper over a record, built and matched with and without its name',
        source: `type Point := {x: Float, y: Float}
type Line := {from: Point, to: Point}
shift :: (Point) => Point
fn shift(p) {
    match p {
        {x, y} -> {x: (x + 1.0), y: y}
    }
}
fn sum(p) {
    match p {
        Point.{x, y} -> x + y
    }
}
fn length(l) {
    match l {
        Line.{from: {x, y: _}, to: {x: far, y: _}} -> far - x
    }
}
fn move(p) {
    match p {
        Point.{x, y} -> Point.{y: x, x: y}
    }
}
(
    sum(shift(Point.{x: 1.0, y: 2.0})),
    length(Line.{from: {x: 1.0, y: 0.0}, to: {x: 5.0, y: 0.0}}),
    sum(move(shift({x: 0.0, y: 5.0})))
)`,
        expected: [4, 4, 6],
    },
    {
        name: 'an update gives a record, which can be wrapped again',
        source: `type Point := {x: Float, y: Float}
fn raise(p) {
    match p {
        Point.(inner) -> Point.{...inner, y = 10.0}
    }
}
match raise(Point.{x: 1.0, y: 2.0}) {
    Point.{x, y} -> x + y
}`,
        expected: 11,
    },
    {
        name: 'a wrapper holding itself through a union',
        source: `type Chain := {value: Int, next: [End, More(Chain)]}
total :: (Chain) => Int
fn total(c) {
    match c {
        {value, next} -> {
            let after = match next {
                End -> 0
                More(rest) -> total(rest)
            }
            value + after
        }
    }
}
total(Chain.{value: 1, next: More({value: 2, next: End})})`,
        expected: 3,
    },
    {
        name: 'a lens through a wrapper is replaceable',
        source: `type Count := Int
fn reset(~c) {
    c := Count.(0)
}
fn go(n) {
    let a = n
    reset(~Count.(a))
    a
}
go(5)`,
        expected: 0,
    },
    {
        name: 'a borrowed match changes what a wrapper and a wrapped record hold',
        source: `type Id(a) := a
type Named(a) := {name: a, uses: Int}
fn stamp(~i) {
    match ~i {
        Id.(v) -> {
            v := "stamped"
            ()
        }
    }
}
fn rename(~n) {
    match ~n {
        Named.{name, uses} -> {
            name := "renamed"
            uses := uses + 1
            ()
        }
    }
}
fn go(k) {
    let i = Id.(k)
    stamp(~i)
    let n = Named.{name: 1, uses: 0}
    rename(~n)
    (i, n)
}
go(3)`,
        expected: [variant('Id', 'stamped'), variant('Named', ['renamed', 1])],
    },
];

export const linearWrapperSamples = [
    {
        name: 'a channel of jobs held in a wrapper',
        // The C backend has no channels.
        backends: ['reference', 'go'],
        source: `// laminar: dual
type Job := () => mut Int
fn work(jobs, out) {
    match chanRecv(jobs) {
        mut Job.(run) -> chanSend(out, run())
    }
}
{
    let jobs = chanNew()
    let out = chanNew()
    spawn(fn () { work(jobs, out) })
    chanSend(jobs, Job.(fn () { 42 }))
    chanRecv(out)
}`,
        expected: 42,
        output: '',
    },
    {
        name: 'an owned lens over a linear wrapper',
        source: `// laminar: dual
type linear Conn := Int
fn finish(mut c) {
    match c {
        mut Conn.(fd) -> print("shut \${fd}")
    }
}
fn open(n) ~{
    lens c <- Conn.(n + 0)
    finish(c)
}
fn read(~c) {
    match ~c {
        Conn.(fd) -> print("read \${dup(~fd)}")
    }
}
fn own(mut ~c) { read(~c) }
{
    let c = ~open(14)
    let mut task = fn () { own(~c) }
    task()
    print("after")
}`,
        expected: null,
        output: 'read 14\nshut 14\nafter\n',
    },
];

/** `...rest` on a `:=` type over a union binds a structural union of the cases left. */
export const nominalRestSamples = [
    {
        // The structural union is tagged in name order, not in the declared one.
        name: 'the rest of a nominal type is a structural union',
        source: `type Shape := [Square(Int), Empty, Circle(Int), Box(Int, Int)]
fn small(s) {
    match s {
        Square(w) -> w
        Empty -> 0
        Circle(r) -> 3 * r
    }
}
fn area(s) {
    match s {
        Shape.Box(w, h) -> w * h
        ...other -> small(other)
    }
}
(area(Shape.Box(2, 3)), area(Shape.Square(4)), area(Shape.Empty), area(Shape.Circle(2)))`,
        expected: [6, 4, 0, 6],
    },
    {
        name: 'a recursive type, only matched through its rest',
        source: `type Tree := [Leaf, One(Int), Two(Tree, Tree)]
fn total(t) {
    match t {
        Tree.Two(a, b) -> total(a) + total(b)
        ...r -> match r {
            One(n) -> n
            Leaf -> 0
        }
    }
}
total(Tree.Two(Tree.One(4), Tree.Two(Tree.Leaf, Tree.One(5))))`,
        expected: 9,
    },
    {
        name: 'a rest of everything, and of nothing',
        source: `type AB := [A(String), B]
all :: (AB) => String
fn all(x) {
    match x {
        ...r -> match r {
            A(s) -> s
            B -> "b"
        }
    }
}
fn none(x) {
    match x {
        AB.A(s) -> s
        AB.B -> "b"
        ...r -> "never"
    }
}
(all(AB.A("a")), none(AB.B))`,
        expected: ['a', 'b'],
    },
    {
        name: 'a parameterized type with a function, narrowed',
        source: `type Step(a) := [Done(a), More(Int), Run(() => Int)]
fn finish(s) {
    match s {
        Step.Run(f) -> f()
        ...r -> match r {
            Done(v) -> v
            More(n) -> n
        }
    }
}
(finish(Step.Done(1)), finish(Step.More(2)), finish(Step.Run(fn () 3)))`,
        expected: [1, 2, 3],
    },
];
