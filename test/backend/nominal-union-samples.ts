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
fn total(mut t) {
    match t {
        Tree.Leaf -> 0
        mut Tree.Node(l, n, r) -> total(l) + n + total(r)
    }
}
total(Tree.Node(Tree.Node(Tree.Leaf, 1, Tree.Leaf), 2, Tree.Leaf))`,
        expected: 3,
    },
    {
        name: 'bare tags where the type is already known',
        source: `type Tree := [Leaf, Node(Tree, Int, Tree)]
type Side := [Left, Right]
mirror :: (mut Tree) => mut Tree
fn mirror(mut t) {
    match t {
        Leaf -> Leaf
        mut Node(l, n, r) -> Node(mirror(r), n, mirror(l))
    }
}
first :: (mut Tree, mut Side) => mut Int
fn first(mut t, mut side) {
    match t {
        Leaf -> 0
        mut Node(l, n, _) -> match side {
            Left -> match l {
                Leaf -> n
                mut Node(_, inner, _) -> inner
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
fn depth(mut t) {
    match t {
        Tree.Leaf -> 0
        mut Tree.Node(inner, _) -> 1 + depth(inner)
    }
}
fn width(mut r) {
    match r {
        mut Rope.Node(s) -> if s == "ab" then 2 else 3
        mut Rope.Leaf(a, b) -> width(a) + width(b)
    }
}
fn loose(mut x) {
    match x {
        mut Leaf(n) -> n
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
fn height(mut s) {
    match s {
        Stack.Empty -> 0
        mut Stack.Push(_, rest) -> 1 + height(rest)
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
        source: `alias Mode = [Fast, Slow(Int)]
type Job := [Idle, Run(Mode, Vector(Mode))]
fn cost(mut m) {
    match m {
        Fast -> 1
        mut Slow(n) -> n
    }
}
fn total(mut j) {
    match j {
        Job.Idle -> 0
        mut Job.Run(m, _) -> cost(m)
    }
}
(total(Job.Run(Slow(9), [:Fast:])), total(Job.Run(Fast, [::])), total(Job.Idle))`,
        expected: [9, 1, 0],
    },
    {
        name: 'a borrowed match changes a recursive payload in place',
        source: `type Chain := [End, Link(Int, Chain)]
fn bump(mut ~c) {
    match ~c {
        Chain.End -> ()
        Chain.Link(n, rest) -> {
            n := n + 1
            bump(~rest)
        }
    }
}
fn sum(mut c) {
    match c {
        Chain.End -> 0
        mut Chain.Link(n, rest) -> n + sum(rest)
    }
}
fn go(mut mut_) {
    let mut c = Chain.Link(1, Chain.Link(2, Chain.End))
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
fn show(mut ~c) {
    match ~c {
        Cell.Full(v) -> {
            v := "seen"
            ()
        }
        Cell.Void(_) -> ()
    }
}
fn go(mut n) {
    let mut c = Cell.Full(n)
    show(~c)
    match c {
        mut Cell.Full(s) -> s
        Cell.Void(_) -> "void"
    }
}
(go(1), Pick.Full(true))`,
        expected: ['seen', variant('Full', true)],
    },
    {
        name: 'a one-case type replaced through its constructor lens',
        source: `type Wrap := [Wrap(Int, Int)]
fn reset(mut ~w) {
    w := Wrap.Wrap(0, 0)
}
fn go(mut n) {
    let mut a = n
    let mut b = 2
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
fn raw(mut u) {
    match u {
        mut UserId.(n) -> n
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
fn first(mut p) {
    let mut Pair.(n, _) = p
    n
}
fn open(mut b) {
    match b {
        mut Box.(v) -> v
    }
}
(Pair.(1, "a"), first(Pair.(2, "b")), open(Box.(true)), open(Box.([1])), Marker.() == Marker.())`,
        expected: [variant('Pair', [1, 'a']), 2, true, [1], true],
    },
    {
        name: 'a wrapper over a record, built and matched with and without its name',
        source: `type Point := {x: Float, y: Float}
type Line := {from: Point, to: Point}
shift :: (mut Point) => mut Point
fn shift(mut p) {
    match p {
        mut {x, y} -> {x: (x + 1.0), y: y}
    }
}
fn sum(mut p) {
    match p {
        mut Point.{x, y} -> x + y
    }
}
fn length(mut l) {
    match l {
        mut Line.{from: {x, y: _}, to: {x: far, y: _}} -> far - x
    }
}
fn move(mut p) {
    match p {
        mut Point.{x, y} -> Point.{y: x, x: y}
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
fn raise(mut p) {
    match p {
        mut Point.(inner) -> Point.{...inner, y = 10.0}
    }
}
match raise(Point.{x: 1.0, y: 2.0}) {
    mut Point.{x, y} -> x + y
}`,
        expected: 11,
    },
    {
        name: 'a wrapper holding itself through a union',
        source: `type Chain := {value: Int, next: [End, More(Chain)]}
total :: (mut Chain) => mut Int
fn total(mut c) {
    match c {
        mut {value, next} -> {
            let mut after = match next {
                End -> 0
                mut More(rest) -> total(rest)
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
fn reset(mut ~c) {
    c := Count.(0)
}
fn go(mut n) {
    let mut a = n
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
fn stamp(mut ~i) {
    match ~i {
        Id.(v) -> {
            v := "stamped"
            ()
        }
    }
}
fn rename(mut ~n) {
    match ~n {
        Named.{name, uses} -> {
            name := "renamed"
            uses := uses + 1
            ()
        }
    }
}
fn go(mut k) {
    let mut i = Id.(k)
    stamp(~i)
    let mut n = Named.{name: 1, uses: 0}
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
        source: `type Job := () ={![]}> mut Int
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
        source: `type linear Conn := Int
fn recordOutput(text) {try {print(text)} catch {IoError(_) -> ()}}
fn finish(mut c) {
    match c {
        mut Conn.(fd) -> recordOutput("shut \${fd}")
    }
}
fn open(n) ~{
    lens c <- Conn.(n + 0)
    finish(c)
}
fn read(mut ~c) {
    match ~c {
        Conn.(fd) -> print("read \${dup(~fd)}")
    }
}
fn own(own ~c) { read(~c) }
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
fn small(mut s) {
    match s {
        mut Square(w) -> w
        Empty -> 0
        mut Circle(r) -> 3 * r
    }
}
fn area(mut s) {
    match s {
        mut Shape.Box(w, h) -> w * h
        ...other -> small(dup(other))
    }
}
(area(Shape.Box(2, 3)), area(Shape.Square(4)), area(Shape.Empty), area(Shape.Circle(2)))`,
        expected: [6, 4, 0, 6],
    },
    {
        name: 'a recursive type, only matched through its rest',
        source: `type Tree := [Leaf, One(Int), Two(Tree, Tree)]
fn total(mut t) {
    match t {
        mut Tree.Two(a, b) -> total(a) + total(b)
        ...r -> match dup(r) {
            mut One(n) -> n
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
all :: (mut AB) => mut String
fn all(mut x) {
    match x {
        ...r -> match dup(r) {
            mut A(s) -> s
            B -> "b"
        }
    }
}
fn none(mut x) {
    match x {
        mut AB.A(s) -> s
        AB.B -> "b"
        ...r -> "never"
    }
}
(all(AB.A("a")), none(AB.B))`,
        expected: ['a', 'b'],
    },
    {
        name: 'a parameterized type with a function, narrowed',
        source: `type Step(a) := [Done(a), More(Int), Run(() ={![]}> mut Int)]
fn finish(mut s) {
    match s {
        mut Step.Run(f) -> f()
        ...r -> match dup(r) {
            mut Done(v) -> v
            mut More(n) -> n
        }
    }
}
(finish(Step.Done(1)), finish(Step.More(2)), finish(Step.Run(fn () 3)))`,
        expected: [1, 2, 3],
    },
];

const point = (x: number, y: number) => variant('Point', [x, y]);
const line = (a: number, b: number, c: number, d: number) =>
    variant('Line', [point(a, b), point(c, d)]);
/** Stored by value: neither backing type mentions a nominal type but `Line`'s. */
const points = `type Point := {x: Float, y: Float}
type Line := {from: Point, to: Point}
`;
const aLine = 'Line.{from: {x: 1.0, y: 2.0}, to: {x: 3.0, y: 4.0}}';
/** Boxed, recursive through `Option`, and holding what is on the heap. */
const chain = `type Node := {name: String, tags: Vector(String), next: Option(Node)}
`;
const aChain = `Node.{name: "a\${1}", tags: [:"x\${2}":], next: Some(Node.{name: "b\${3}", tags: [:"y\${4}":], next: None})}`;
/** A \`Node\`'s fields are stored in name order. */
const node = (name: string, next: unknown, tags: string[]) => variant('Node', [name, next, tags]);
const some = (v: unknown) => variant('Some', v);
const none = variant('None');
const tail = node('b3', none, ['y4']);

/** `.x` on a `:=` type over a record: a path into what the wrapper holds. */
export const recordFieldSamples = [
    {
        name: 'a borrowed match leaves the other fields of a record usable',
        source: `{
    let mut r = {a: Some("a"), b: "b", c: 0}
    match ~r.a {
        Some(x) -> {
            let before = dup(~r.b)
            r.b := "\${before}!"
            r.c := r.c + 1
            x := "\${x}?"
            ()
        }
        None -> ()
    }
    let a = match ~r.a {
        Some(x) -> dup(~x)
        None -> "none"
    }
    "\${a} \${r.b} \${r.c}"
}`,
        expected: 'a? b! 1',
    },
    {
        name: 'an alias of a field of a nominal record leaves its siblings usable',
        source: `type Inner := {c: Option(String), d: String}
type Outer := {a: Inner, b: String}
{
    let mut r = Outer.{a: Inner.{c: Some("c"), d: "d"}, b: "b"}
    {
        let c = ~r.a.c
        r.a.d := "D"
        r.b := "B"
        c := Some("C")
        ()
    }
    match ~r.a.c {
        Some(x) -> {
            let b = dup(~r.b)
            r.a.d := "\${r.a.d}\${b}"
            x := "\${x}!"
            ()
        }
        None -> ()
    }
    let c = match ~r.a.c {
        Some(x) -> dup(~x)
        None -> "none"
    }
    "\${c} \${r.a.d} \${r.b}"
}`,
        expected: 'C! DB B',
    },
    {
        name: 'fields are read through nested wrappers',
        source: `${points}f :: (mut Line) => mut Float
fn f(mut l) { l.from.x + l.to.y }
f(${aLine})`,
        expected: 5,
    },
    {
        name: 'a nested field is assigned',
        source: `${points}{
    let mut l = ${aLine}
    l.from.x := 10.0
    l
}`,
        expected: line(10, 2, 3, 4),
    },
    {
        name: 'a lens on a field, and on a whole wrapper that is a field',
        source: `${points}fn bump(mut ~v) { v := v + 1.0 }
zero :: (mut ~Point) => mut ()
fn zero(mut ~p) {
    p.x := 0.0
    ()
}
{
    let mut l = ${aLine}
    bump(~l.to.x)
    zero(~l.from)
    l
}`,
        expected: line(0, 2, 4, 4),
    },
    {
        name: "a lens parameter writes its caller's fields",
        source: `${points}step :: (mut ~Line) => mut ()
fn step(mut ~l) { l.from.x := l.from.x + dup(~l.to.y) }
{
    let mut l = ${aLine}
    step(~l)
    l
}`,
        expected: line(5, 2, 3, 4),
    },
    {
        name: 'a returned lens on a field keeps writes made on both sides of it',
        source: `${points}ex :: (mut ~Line) => mut ~Float
fn ex(mut ~l) ~{
 l.from.y := 8.0
 l.from.x}
{
    let mut l = ${aLine}
    l.to.x := 7.0
    ex(~l) := 9.0
    l
}`,
        expected: line(9, 8, 7, 4),
    },
    {
        name: 'a tuple of field lenses',
        source: `type P := {a: String, b: String}
{
    let mut p = P.{a: "a\${1}", b: "b\${2}"}
    (p.a, p.b) := (p.b, p.a)
    p
}`,
        expected: variant('P', ['b2', 'a1']),
    },
    {
        name: 'spreading gives a structural record, which can be wrapped again',
        source: `${points}make :: () => mut Point
fn make() { Point.{x: 1.0, y: 2.0} }
{
    let mut p = make()
    let mut q = Point.{...p, x = 5.0}
    ({...q, y = 6.0}, Point.{...make(), y = 7.0}, {...make(), -x, z: 1.0})
}`,
        expected: [[5, 6], point(1, 7), [2, 1]],
    },
    {
        name: 'a recursive record, walked through its fields',
        source: `${chain}count :: (mut Node) => mut Int
fn count(mut n) {
    match n.next {
        None -> 1
        mut Some(m) -> 1 + count(m)
    }
}
count(${aChain})`,
        expected: 2,
    },
    {
        name: 'a field is moved out and refilled in a boxed record',
        source: `${chain}{
    let mut n = ${aChain}
    let mut rest = n.next
    n.next := Some(Node.{name: "head\${9}", tags: [::], next: rest})
    let mut tags = n.tags
    let mut name = n.name
    n.tags := [:name:]
    n.name := "z\${5}"
    (n, tags)
}`,
        expected: [node('z5', some(node('head9', some(tail), [])), ['a1']), ['x2']],
    },
    {
        name: 'what is left of a record is dropped',
        source: `type Inner := {a: String, b: String}
type Outer := {i: Inner, c: Vector(String), more: List(Outer)}
{
    let mut o = Outer.{i: {a: "a\${1}", b: "b\${2}"}, c: [:"c\${3}":], more: []}
    let mut a = o.i.a
    let mut c = o.c
    (a, c)
}`,
        expected: ['a1', ['c3']],
    },
    {
        name: 'assigning over a record partly moved out of',
        source: `type P := {a: String, b: String}
type Q := {p: P, c: String}
{
    let mut q = Q.{p: {a: "a\${1}", b: "b\${2}"}, c: "c\${3}"}
    let mut a = q.p.a
    q.p := P.{a: a, b: "x\${4}"}
    let mut c = q.c
    let mut other = q.p.a
    q := Q.{p: P.{a: c, b: other}, c: "k\${6}"}
    let mut r = {q: q, n: "n\${7}"}
    let mut k = r.q.c
    r := {q: Q.{p: P.{a: k, b: "y\${8}"}, c: "j"}, n: "m"}
    r
}`,
        // \`{n, q}\`, with \`Q\` as \`{c, p}\`.
        expected: ['m', variant('Q', ['j', variant('P', ['k6', 'y8'])])],
    },
    {
        name: 'assigning over a record a spread consumed',
        source: `${chain}{
    let mut n = ${aChain}
    let mut r = {...n, name = "r\${7}"}
    n := Node.{...r, name = "again\${8}"}
    n
}`,
        expected: node('again8', some(tail), ['x2']),
    },
    {
        name: 'a spread replaces a field already moved out',
        source: `${chain}{
    let mut n = ${aChain}
    let mut name = n.name
    Node.{...n, name = "\${name}?"}
}`,
        expected: node('a1?', some(tail), ['x2']),
    },
    {
        name: 'branches that move different fields',
        source: `type P := {a: String, b: String}
f :: (mut Bool) => mut String
fn f(mut c) {
    let mut p = P.{a: "a\${1}", b: "b\${2}"}
    match c {
        true -> p.a
        false -> p.b
    }
}
g :: (mut Bool) => mut P
fn g(mut c) {
    let mut p = P.{a: "a\${1}", b: "b\${2}"}
    let mut x = if c then p.a else "other\${3}"
    p := P.{a: x, b: "z\${4}"}
    p
}
(f(true), f(false), (g(true), g(false)))`,
        expected: ['a1', 'b2', [variant('P', ['a1', 'z4']), variant('P', ['other3', 'z4'])]],
    },
    {
        name: 'a throw while a field is moved out, caught and refilled',
        source: `${chain}boom :: (mut String) ={[Bad(String)]}> mut String
fn boom(mut s) { throw Bad(s) }
go :: () => mut Node
fn go() {
    let mut n = ${aChain}
    try {
        let mut name = n.name
        n.name := boom(name)
    } catch {
        mut Bad(s) -> n.name := "caught \${s}"
    }
    n
}
go()`,
        expected: node('caught a1', some(tail), ['x2']),
    },
    {
        name: 'a throw that drops a record partly moved out of',
        source: `${chain}fn boom() { if true then throw Bad("boom\${1}") else "x" }
go :: () => mut String
fn go() {
    try {
        let mut n = ${aChain}
        let mut tags = n.tags
        n.name := boom()
        n.tags := tags
        n.name
    } catch {
        mut Bad(s) -> s
    }
}
go()`,
        expected: 'boom1',
    },
    {
        name: 'fields rewritten through a recursive lens parameter',
        source: `${chain}deepen :: (mut ~Node, mut Int) => mut ()
fn deepen(mut ~n, mut i) {
    if dup(~i) < 1 then () else {
        let mut name = n.name
        n.name := "\${name}+"
        deepen(~n, i - 1)
    }
}
{
    let mut n = ${aChain}
    deepen(~n, 3)
    n
}`,
        expected: node('a1+++', some(tail), ['x2']),
    },
    {
        name: 'a borrowed match and a vector item under a field',
        source: `type Bag := {items: Vector(String), counts: List(Int)}
fn bump(mut ~xs) {
    match ~xs {
        [] -> ()
        [h, ...rest] -> {
            h := h + 1
            bump(~rest)
        }
    }
}
{
    let mut b = Bag.{items: [:"a\${1}", "b\${2}":], counts: [1, 2]}
    b.items[1] := "c\${3}"
    bump(~b.counts)
    b
}`,
        // \`{counts, items}\`
        expected: variant('Bag', [
            [2, 3],
            ['a1', 'c3'],
        ]),
    },
    {
        name: 'a borrowed match of a union of records reaches their fields',
        source: `type P := {s: String, n: Int}
type Shape := [Dot(P), Pair(P, P)]
fn rename(mut ~s) {
    match ~s {
        Shape.Dot(p) -> p.s := "\${p.s}!"
        Shape.Pair(a, b) -> {
            let mut old = a.s
            a.s := b.s
            b.s := old
        }
    }
}
{
    let mut a = Shape.Dot(P.{s: "a\${1}", n: 1})
    let mut b = Shape.Pair(P.{s: "b\${1}", n: 1}, P.{s: "c\${1}", n: 2})
    rename(~a)
    rename(~b)
    (a, b)
}`,
        expected: [
            variant('Dot', variant('P', [1, 'a1!'])),
            variant('Pair', variant('P', [1, 'c1']), variant('P', [2, 'b1'])),
        ],
    },
    {
        name: 'a parameterized record at two instances, holding structural unions',
        source: `type Box(a) := {v: a, w: [Some(a), Nope]}
alias S = Box([Fast(String)])
alias V = Box(Vector(String))
turn :: (mut ~S) => mut ()
fn turn(mut ~b) {
    let mut v = b.v
    let mut w = b.w
    b.v := v
    b.w := w
}
turnV :: (mut ~V) => mut ()
fn turnV(mut ~b) {
    let mut v = b.v
    let mut w = b.w
    b.v := v
    b.w := w
}
{
    let mut b = Box.{v: Fast("x\${1}"), w: Nope}
    turn(~b)
    let mut c = Box.{v: [:"z\${2}":], w: Some([::])}
    turnV(~c)
    (b, c)
}`,
        expected: [
            variant('Box', [variant('Fast', 'x1'), variant('Nope')]),
            variant('Box', [['z2'], variant('Some', [])]),
        ],
    },
    {
        name: 'a field holding a function is moved out and refilled',
        source: `type H := {act: (mut Int) ={![]}> mut Int, name: String}
add :: (mut Int) => mut Int
fn add(mut x) { x + 5 }
times :: (mut Int) => mut Int
fn times(mut x) { x * 5 }
{
    let mut h = H.{act: add, name: "h\${1}"}
    let mut name = h.name
    let mut f = h.act
    h.act := times
    let mut g = h.act
    (f(1), g(2), name)
}`,
        expected: [6, 10, 'h1'],
    },
    {
        // The spread value is a shared read, so its box is not the spread's to empty.
        name: 'a plain record is spread while it is still in use',
        source: `${chain}go :: (Node) => String
fn go(n) {
    let m = Node.{...n, name: "copy \${n.name}"}
    "\${m.name} \${n.name}"
}
run :: (Int) => String
fn run(i) { go(${aChain}) }
run(1)`.replace('name: "copy', 'name = "copy'),
        expected: 'copy a1 a1',
    },
    {
        name: 'linear fields are moved out, refilled and spread',
        source: `type linear Conn := Int
close :: (mut Conn) => mut String
fn close(mut c) {
    match c {
        mut Conn.(fd) -> "shut \${fd}"
    }
}
type linear Session := {conn: Conn, name: String}
type linear Pool := {first: Session, rest: Vector(String)}
go :: (Int) => mut String
fn go(i) {
    let mut p = Pool.{first: Session.{conn: Conn.(i + 0), name: "n\${i}"}, rest: [:"r\${i}":]}
    let mut old = p.first.conn
    p.first.conn := Conn.(i + 10)
    let mut Pool.{first, rest} = p
    let mut {conn, name} = {...first, name = "renamed\${i}"}
    "\${close(old)} \${close(conn)} \${name}"
}
go(3)`,
        expected: 'shut 3 shut 13 renamed3',
    },
];
