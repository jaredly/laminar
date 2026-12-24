/**
 * Programs over `impl` blocks and constants, for every backend. A native build also fails
 * if one leaves anything it allocated unreleased, which most of these allocate in order to
 * show: each use of a constant builds its value again.
 */
export const implSamples: {
    name: string;
    source: string;
    expected: unknown;
    /** The untyped legacy lowering knows nothing of `impl`. */
    legacy: false;
}[] = (
    [
        [
            'members and nested members',
            `type Point := {x: Int, y: Int}
impl Point {
    add :: (mut Point, mut Point) => mut Point
    fn add(mut a, mut b) {
        let mut Point.{x, y} = a
        let mut Point.{x: x2, y: y2} = b
        Point.{x: (x + x2), y: (y + y2)}
    }
    fn shifted(mut p) { add(p, Point.{x: 1, y: 1}) }
    type Bounds := {low: Point, high: Point}
    impl Bounds {
        fn at(mut p: Point) { Bounds.{low: shifted(dup(~p)), high: add(dup(~p), p)} }
        fn width(mut b) {
            let mut Bounds.{low: Point.{x, y: _}, high: Point.{x: x2, y: _}} = b
            x2 - x
        }
    }
}
{
    let mut Point.{x: _, y} = Point.shifted(Point.{x: 3, y: 4})
    (Point.Bounds.width(Point.Bounds.at(Point.{x: 10, y: 2})), y)
}`,
            [9, 5],
        ],
        [
            // The result holds the constructors of nested wrappers, whose tags have dots.
            'values of nested types as the result',
            `type G := Int
impl G {
    type R := {name: String, tail: G.U}
    type U := [Stop, More(G.R)]
    type Id := String
    impl R {
        type Deep := (String, G.Id)
        fn deep(mut s) { Deep.((s, Id.("in"))) }
    }
    fn make(mut name) { R.{name: name, tail: U.More(R.{name: "second", tail: U.Stop})} }
}
(G.make("first"), G.R.deep("d"), [G.Id.("a"), G.Id.("b")], G.U.Stop)`,
            [
                {
                    kind: 'variant',
                    name: 'G.R',
                    items: [
                        [
                            'first',
                            {
                                kind: 'variant',
                                name: 'More',
                                items: [
                                    {
                                        kind: 'variant',
                                        name: 'G.R',
                                        items: [
                                            [
                                                'second',
                                                { kind: 'variant', name: 'Stop', items: [] },
                                            ],
                                        ],
                                    },
                                ],
                            },
                        ],
                    ],
                },
                {
                    kind: 'variant',
                    name: 'G.R.Deep',
                    items: [['d', { kind: 'variant', name: 'G.Id', items: ['in'] }]],
                },
                [
                    { kind: 'variant', name: 'G.Id', items: ['a'] },
                    { kind: 'variant', name: 'G.Id', items: ['b'] },
                ],
                { kind: 'variant', name: 'Stop', items: [] },
            ],
        ],
        [
            'recursion across the edge of the block',
            `type Walk := Int
fn odd(mut n, mut seen) { if dup(~n) == 0 then (false, seen) else Walk.even(n - 1, ["odd", ...seen]) }
impl Walk {
    fn even(mut n, mut seen) { if dup(~n) == 0 then (true, seen) else odd(n - 1, ["even", ...seen]) }
    fn count(mut n) {
        let mut (found, seen) = even(n, [])
        (found, length(seen))
    }
}
fn length(mut items) {
    match items {
        [] -> 0
        mut [_, ...rest] -> 1 + length(rest)
    }
}
(Walk.count(100), Walk.count(7))`,
            [
                [true, 100],
                [false, 7],
            ],
        ],
        [
            'members as closure values',
            `type Math := Int
impl Math {
    fn unit() { "!" }
    fn shout(mut s) { "\${s}\${unit()}" }
    fn both(mut f, mut g, mut v) { g(f(v)) }
    fn table() { [shout, fn (mut s) { shout(shout(s)) }, Math.shout] }
    fn each(mut fs, mut v) {
        match fs {
            [] -> v
            mut [f, ...rest] -> each(rest, f(v))
        }
    }
    fn captured(mut prefix) {
        let mut f = shout
        fn (mut s) { f("\${prefix}\${s}") }
    }
}
{
    let mut f = Math.shout
    let mut g = Math.captured("held ")
    let mut unused = Math.captured("never called ")
    (f("a"), Math.both(Math.shout, Math.shout, "b"), Math.each(Math.table(), "c"), g("d"))
}`,
            ['a!', 'b!!', 'c!!!!', 'held d!'],
        ],
        [
            'a member that returns a lens',
            `type Cell := {name: String, count: Int}
impl Cell {
    fn first(mut ~(a, b)) ~a
    fn pick(mut ~(a, b), mut left) ~{match left {true -> a; false -> b}}
    fn again(mut ~pair, mut left) ~pick(~pair, left)
    fn rename(mut ~c) { c := "renamed \${!c}" }
}
{
    let mut pair = ("one", "two")
    Cell.rename(~Cell.first(~pair))
    Cell.rename(~Cell.again(~pair, false))
    Cell.again(~pair, true) := "kept"
    pair
}`,
            ['kept', 'renamed two'],
        ],
        [
            'nested recursive types and functions',
            `type Ast := Int
impl Ast {
    type Expr := [Num(Int), Block(List(Ast.Stmt)), Named(Ast.Name, Ast.Expr)]
    type Stmt := [Bind(String, Ast.Expr), Run(Ast.Expr)]
    type Name := String
    fn expr(mut e) {
        match e {
            mut Expr.Num(n) -> n
            mut Expr.Block(items) -> stmts(items)
            mut Expr.Named(_, inner) -> expr(inner)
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
            mut Stmt.Bind(_, e) -> expr(e)
            mut Stmt.Run(e) -> expr(e)
        }
    }
    fn strip(mut e) {
        match e {
            mut Expr.Named(_, inner) -> strip(inner)
            mut other -> other
        }
    }
    type Tree(a) := [Leaf, Node(Tree.Branch(a))]
    impl Tree {
        type Branch(a) := {left: Ast.Tree(a), value: a, right: Ast.Tree(a)}
        fn one(mut v) { Ast.Tree.Node(Branch.{left: Leaf, value: v, right: Leaf}) }
        fn size(mut t) {
            match t {
                Ast.Tree.Leaf -> 0
                mut Ast.Tree.Node(Branch.{left, value: _, right}) -> size(left) + 1 + size(right)
            }
        }
    }
}
(
    Ast.expr(Ast.strip(Ast.Expr.Named(Ast.Name.("all"), Ast.Expr.Block([
        Ast.Stmt.Bind("x", Ast.Expr.Num(1)),
        Ast.Stmt.Run(Ast.Expr.Block([Ast.Stmt.Run(Ast.Expr.Named(Ast.Name.("two"), Ast.Expr.Num(2)))])),
    ])))),
    Ast.Tree.size(Ast.Tree.one("leaf")),
    Ast.Tree.size(Ast.Tree.one([1, 2])),
)`,
            [3, 1, 1],
        ],
        [
            'constants of each kind that allocates',
            `type Entry := {key: String, tags: List(String)}
type Shape := [Dot, Pair(Shape, Shape), Label(String)]
type Id := String
const word = "word"
const empty = ""
const vector = [:"a", "b":]
const grid = [:[:1, 2:], [:3:]:]
const list = ["x", "y"]
const none = []
const bare = [::]
const record = {name: word, parts: vector}
const pair = (word, [:dup(word):])
const entry = Entry.{key: "k", tags: list}
const shape = Shape.Pair(Shape.Label(word), Shape.Pair(Dot, Shape.Label("deep")))
const id = Id.("an id")
const maybe = Some(record)
const everything = (entry, shape, [shape, shape], id, maybe)
(word, empty, vector, grid, list, none, bare, record, pair, entry, shape, id, maybe, everything)`,
            (() => {
                const variant = (name: string, ...items: unknown[]) => ({
                    kind: 'variant',
                    name,
                    items,
                });
                // A record is in the order of its field names.
                const record = ['word', ['a', 'b']];
                const entry = variant('Entry', ['k', ['x', 'y']]);
                const shape = variant(
                    'Pair',
                    variant('Label', 'word'),
                    variant('Pair', variant('Dot'), variant('Label', 'deep')),
                );
                const id = variant('Id', 'an id');
                const maybe = variant('Some', record);
                return [
                    'word',
                    '',
                    ['a', 'b'],
                    [[1, 2], [3]],
                    ['x', 'y'],
                    [],
                    [],
                    record,
                    ['word', ['word']],
                    entry,
                    shape,
                    id,
                    maybe,
                    [entry, shape, [shape, shape], id, maybe],
                ];
            })(),
        ],
        [
            // Nothing keeps these, so each has to be released where it is dropped.
            'constants that are used and dropped',
            `type N := Int
impl N {
    const names = [:"one", "two", "three":]
    const chain = ["a", "b"]
    const label = "label"
    fn ignore(_) { 1 }
    fn spin(n, total) {
        if n == 0 then total else {
            let _ = names
            let mut counted = dup(names)
            let kept = chain
            let more = [label, ...chain]
            spin(n - 1, total + ignore(kept) + ignore(more) + Vector.size(~counted))
        }
    }
}
N.spin(50, 0)`,
            250,
        ],
        [
            'constants held by closures, and passed to a throw',
            `const message = "boom \\"quoted\\""
const items = [:"held":]
fn fail(n) {
    let kept = items
    if n == 0 then throw Failed(message) else {
        let r = fail(n - 1)
        let _ = kept
        r
    }
}
fn holder() {
    let held = items
    fn () {
        let mut copy = dup(items)
        let _ = held
        Vector.size(~copy)
    }
}
fn attempt() {
    try { fail(3) } catch { Failed(why) -> why }
}
{
    let f = holder()
    let unused = holder()
    (attempt(), f(), holder()())
}`,
            ['boom "quoted"', 1, 1],
        ],
        [
            'constants in dual mode, shared by each use and copied to change',
            `type Box := Vector(Int)
impl Box {
    start :: Vector(Int)
    const start = [:1, 2:]
    const word = "shared"
    const wrapped = Box.([:5:])
    fn bump(mut ~v) {
        v[0] := 9
        ()
    }
}
{
    let mut a = dup(Box.start)
    try { Box.bump(~a) } catch { _ -> () }
    let mut b = dup(Box.start)
    let w = Box.wrapped
    (a, b, Box.word, w, Box.wrapped)
}`,
            [
                [9, 2],
                [1, 2],
                'shared',
                { kind: 'variant', name: 'Box', items: [[5]] },
                { kind: 'variant', name: 'Box', items: [[5]] },
            ],
        ],
        [
            'copies of constants dropped, matched and thrown in dual mode',
            `type Shape := [Dot, Pair(Shape, Shape), Label(String)]
type Store := Int
impl Store {
    const shape = Shape.Pair(Shape.Label("a"), Shape.Pair(Dot, Shape.Label("bb")))
    const names = [:"x", "y":]
    const list = ["l", "m"]
    const all = {shape: shape, names: names, list: list}
    type linear Ticket := Vector(Int)
    fn punch(mut t) {
        match t {
            mut Store.Ticket.(stubs) -> Vector.size(~stubs)
        }
    }
    fn depth(s) {
        match s {
            Shape.Dot -> 1
            Shape.Label(_) -> 1
            Shape.Pair(a, b) -> depth(a) + depth(b)
        }
    }
    fn spin(n) {
        if n == 0 then { 0 } else {
            let _ = all
            let mut kept = dup(names)
            kept[0] := "changed"
            let mut gone = dup(list)
            spin(n - 1) + depth(shape) + punch(Ticket.([:1:]))
        }
    }
    fn fail(n) {
        let mut held = dup(all)
        if n == 0 then { throw Failed(names) } else { fail(n - 1) }
    }
}
{
    let mut caught = try {
        Store.fail(3)
        0
    } catch {
        Failed(why) -> {
            let mut held = dup(why)
            Vector.size(~held)
        }
    }
    (try { Store.spin(20) } catch { _ -> 0 }, caught, Store.names)
}`,
            [80, 2, ['x', 'y']],
        ],
        [
            // Evaluated once when compiling: no target runs these initializers.
            'computed constants are the values their initializers made, shared by each use',
            `fn fib(n: Int) { if n < 2 then n else fib(n - 1) + fib(n - 2) }
fn build(n: Int, acc) { if n == 0 then acc else build(n - 1, [fib(n), ...acc]) }
fn total(xs) { match xs { [] -> 0; [x, ...rest] -> x + total(rest) } }
type Cell := {name: String, score: Int}
const size = fib(15)
const half = try { size / 2 } catch { _ -> 0 }
const big = size * 1000003
const ratio = 1.5 * 3.0
const letter = 'q'
const flag = size > 100
const label = "size is \${size}"
const table = build(6, [])
const cells = [:Cell.{name: "a", score: dup(size)}, Cell.{name: "b", score: dup(half)}:]
const maybe = Some((dup(table), dup(flag)))
const nothing = []
const summed = total(table)
fn rename(mut ~v) {
    v[0] := Cell.{name: "changed", score: 0}
    ()
}
{
    let mut copy = dup(cells)
    try { rename(~copy) } catch { _ -> () }
    (size, half, big, ratio, letter, flag, label, table, summed, maybe, copy, cells, nothing)
}`,
            ((
                cell = (name: string, score: number) => ({
                    kind: 'variant',
                    name: 'Cell',
                    items: [[name, score]],
                }),
            ) => [
                610,
                305,
                610001830,
                4.5,
                'q',
                true,
                'size is 610',
                [1, 1, 2, 3, 5, 8],
                20,
                { kind: 'variant', name: 'Some', items: [[[1, 1, 2, 3, 5, 8], true]] },
                [cell('changed', 0), cell('b', 305)],
                [cell('a', 610), cell('b', 305)],
                [],
            ])(),
        ],
        [
            // One object for the whole program: a copy changes without it, however often and
            // however deep, and what is read after is the value that was built.
            'a copy of a constant is its own, however deep, and the constant stays as it was',
            `type Cell := {name: String, tags: Vector(String)}
const grid = [:[:1, 2:], [:3:]:]
const rec = {name: "n", cells: [:[:5, 6:]:]}
const cells = [:Cell.{name: "a", tags: [:"x":]}, Cell.{name: "b", tags: [:"y", "z":]}:]
const word = "word"
fn size(v) {
    let mut c = dup(v)
    Vector.size(~c)
}
fn scribble(n) {
    if n == 0 then 0 else {
        let mut a = dup(grid)
        a[0][1] := dup(n)
        a[1] := [:dup(n), dup(n):]
        let mut r = dup(rec)
        r.cells[0][0] := dup(n)
        let mut c = dup(cells)
        c[1] := Cell.{name: "changed", tags: [:"q":]}
        let mut w = dup(word)
        size(a) + size(grid) + size(c) + scribble(n - 1)
    }
}
{
    let before = (grid, rec, cells, word)
    let mut a = dup(grid)
    try { a[0][1] := 9
        () } catch { _ -> () }
    let mut r = dup(rec)
    try { r.cells[0][0] := 0
        () } catch { _ -> () }
    let mut c = dup(cells)
    try { c[0] := Cell.{name: "gone", tags: [::]}
        () } catch { _ -> () }
    (try { scribble(25) } catch { _ -> 0 }, a, r, c, before, grid, rec, cells, word)
}`,
            (() => {
                // A record is in the order of its field names.
                const cell = (name: string, tags: string[]) => ({
                    kind: 'variant',
                    name: 'Cell',
                    items: [[name, tags]],
                });
                const grid = [[1, 2], [3]];
                const rec = [[[5, 6]], 'n'];
                const cells = [cell('a', ['x']), cell('b', ['y', 'z'])];
                return [
                    150,
                    [[1, 9], [3]],
                    [[[0, 6]], 'n'],
                    [cell('gone', []), cell('b', ['y', 'z'])],
                    [grid, rec, cells, 'word'],
                    grid,
                    rec,
                    cells,
                    'word',
                ];
            })(),
        ],
        [
            // Each way a value is taken apart: by a pattern, through a closure, and by a throw
            // that carries one, leaving the constant the same for the read after.
            'a constant taken apart by patterns, closures and throws is whole for the next read',
            `type Shape := [Dot, Pair(Shape, Shape), Label(String)]
const shape = Shape.Pair(Shape.Label("l"), Shape.Pair(Dot, Shape.Label("r")))
const pairs = [(1, "one"), (2, "two")]
const fields = {first: [:"a", "b":], second: 7}
fn labels(s) {
    match s {
        Shape.Dot -> 0
        Shape.Label(_) -> 1
        Shape.Pair(a, b) -> labels(a) + labels(b)
    }
}
fn pick(n) {
    match pairs {
        [(a, _), ..._] -> a + n
        _ -> n
    }
}
fn open() {
    let {first, second} = fields
    let mut copy = dup(first)
    Vector.size(~copy) + second
}
fn raise(n) {
    if n == 0 then throw Held(pairs) else raise(n - 1)
}
fn later() {
    let kept = shape
    fn () { labels(kept) }
}
fn spin(n, total) {
    if n == 0 then total else spin(n - 1, total + labels(shape) + pick(n) + open())
}
{
    let f = later()
    let caught = try { raise(3) } catch { Held(items) -> items }
    (spin(30, 0), f(), f(), caught, pairs, fields, shape)
}`,
            (() => {
                const variant = (name: string, ...items: unknown[]) => ({
                    kind: 'variant',
                    name,
                    items,
                });
                const pairs = [
                    [1, 'one'],
                    [2, 'two'],
                ];
                return [
                    825,
                    2,
                    2,
                    pairs,
                    pairs,
                    [['a', 'b'], 7],
                    variant(
                        'Pair',
                        variant('Label', 'l'),
                        variant('Pair', variant('Dot'), variant('Label', 'r')),
                    ),
                ];
            })(),
        ],
        [
            'cases and fields spliced from nested types',
            `type G := Int
impl G {
    alias Colors = [Red, Named(String)]
    alias Fields = {name: String}
}
type More := [Blue, ...G.Colors]
type Wide := {size: Int, ...G.Fields}
fn show(mut c) {
    match c {
        More.Blue -> "blue"
        More.Red -> "red"
        mut More.Named(name) -> name
    }
}
({
    let mut Wide.{name, size: _} = Wide.{name: "wide", size: 1}
    name
}, show(More.Named("green")), [More.Blue, More.Named("kept")])`,
            [
                'wide',
                'green',
                [
                    { kind: 'variant', name: 'Blue', items: [] },
                    { kind: 'variant', name: 'Named', items: ['kept'] },
                ],
            ],
        ],
    ] as const
).map(([name, source, expected]) => ({
    name: `impl: ${name}`,
    source,
    expected,
    legacy: false,
}));
