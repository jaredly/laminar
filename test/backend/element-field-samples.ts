import type { ExecutionSample } from './execution-samples.ts';

const types = `type Point = {x: Int, y: Int}
type Foe = {pos: Point, hp: Int, name: String, tags: Vector(Int)}
type Arena = {foes: Vector(Foe), tick: Int}
fn foe(x: Int, name) {
    Foe.{pos: Point.{x: x, y: 2}, hp: x * 10, name: dup(name), tags: [:x, 0:]}
}
`;
const world = `let mut w = Arena.{foes: [:foe(1, "a"), foe(2, "b"):], tick: 1}`;

const traced = `fn trace(label, mut value) {
    print(label)
    value
}
`;

/** A field of a vector's element as a place: `v[i].x`. */
export const elementFieldSamples: ExecutionSample[] = [
    {
        name: 'element field: read from an owned and a shared vector',
        source: `{
    let mut v = [:{x: 1, y: "a"}, {x: 3, y: "b"}:]
    let shared = [:{x: 5, y: "c"}:]
    (dup(~v[1].x), !v[0].y, dup(~shared[0].x), shared[0].y, v)
}
`,
        expected: [
            3,
            'a',
            5,
            'c',
            [
                [1, 'a'],
                [3, 'b'],
            ],
        ],
    },
    {
        name: 'element field: written at a longer path, `:=` giving the old value',
        source: `${types}{
    ${world}
    w.foes[1].pos.x = 9
    w.foes[0].hp = !w.foes[1].pos.x + w.tick
    w.foes[0].tags[1] = 5
    let name = w.foes[0].name := "z"
    let hp = w.foes[1].hp := 7
    (name, hp, !w.foes[0].name, !w.foes[0].hp, !w.foes[0].tags[1], !w.foes[1].hp, !w.foes[1].pos.x)
}
`,
        expected: ['a', 20, 'z', 10, 5, 7, 9],
    },
    {
        name: 'element field: lent to a function, and given by one',
        source: `${types}fn inc(mut ~n) { n = n + 1 }
fn add(mut ~n, ~by) { n = n + !by }
fn hurt(mut ~w: mut ~Arena, i) { w.foes[i].hp = !w.foes[i].hp - 1 }
fn hp(~w: ~Arena, i) { !w.foes[i].hp }
fn across(mut ~w: mut ~Arena, i) { ~w.foes[i].pos.x }
fn down(~w: ~Arena, i) { ~w.foes[i].pos.y }
fn setX(mut ~v, i, mut value) { v[i].x = value }
{
    ${world}
    let other = [:{by: 5}:]
    let mut texts = [:{x: "p", n: 1}:]
    inc(~w.foes[1].pos.x)
    add(~w.foes[0].hp, ~other[0].by)
    hurt(~w, 0)
    across(~w, 0) = 8
    setX(~texts, 0, "q")
    (!w.foes[1].pos.x, hp(~w, 0), !w.foes[0].pos.x, dup(~down(~w, 1)), !texts[0].x)
}
`,
        expected: [3, 14, 8, 2, 'q'],
    },
    {
        name: 'element field: viewed, taken apart, matched and looped over',
        source: `{
    let mut v = [:{at: {x: 1, y: 2}, some: Option.Some(3), items: [:1, 2:], list: [1, 2]}:]
    {
        let {x, y} = ~v[0].at
        x = !y + 5
    }
    {
        let y = ~v[0].at.y
        y = 9
    }
    match ~v[0].some {
        Some(n) -> { n = 4 }
        None -> ()
    }
    for mut ~item in ~v[0].items { item = item * 10 }
    for mut ~item in ~v[0].list { item = item + 1 }
    let mut sum = 0
    for ~item in ~v[0].items { sum = sum + !item }
    (sum, v)
}
`,
        expected: [
            30,
            [
                [
                    [7, 9],
                    [10, 20],
                    [2, 3],
                    { kind: 'variant', name: 'Some', items: [4] },
                ],
            ],
        ],
    },
    {
        name: 'element field: looped over with a walker of its own',
        source: `type Tree = [Tip, Node(Tree, Int, Tree)]
impl Tree {
    fn walkMut(mut ~tree: mut ~Tree, mut ~env, ~view, visit) {
        match ~tree {
            Tree.Tip -> ()
            Tree.Node(left, value, right) -> {
                walkMut(~left, ~env, ~view, visit)
                visit(~value, ~env, ~view)
                walkMut(~right, ~env, ~view, visit)
            }
        }
    }
}
{
    let mut v = [:{tree: Tree.Node(Tree.Node(Tree.Tip, 1, Tree.Tip), 2, Tree.Tip), n: 1}:]
    let mut sum = 0
    for mut ~value in ~v[0].tree {
        value = value * 10
        sum = sum + value
    }
    sum
}
`,
        expected: 30,
    },
    {
        name: 'element field: a loop over a field of a named view',
        source: `{
    let mut r = {a: {items: [:1, 2:], n: 0}}
    for mut ~item in ~{
        let a = ~r.a
        a.items
    } { item = item + 1 }
    r
}
`,
        expected: [[[2, 3], 0]],
    },
    {
        name: 'element field: one lens made of two',
        source: `fn swap(mut ~(a, b)) {
    let old = a := !b
    b = old + 1
}
{
    let mut v = [:{x: 1}:]
    let mut w = [:{x: 5}:]
    swap(~(v[0].x, w[0].x))
    (v, w)
}
`,
        expected: [[[5]], [[2]]],
    },
    {
        name: 'element field: indexes run first, then the value, then the bounds check',
        source: `${traced}{
    let mut v = [:[:{x: 1}:], [:{x: 2}:]:]
    v[trace("outer", 1)][trace("inner", 0)].x = trace("value", 7)
    let old = v[trace("again", 1)][0].x := trace("last", 8)
    let late = try {
        v[trace("past", 5)][0].x = trace("still", 1)
        0
    } catch { IndexOutOfBounds({index, length}) -> index * 10 + length }
    let read = try { !v[0 - 1][0].x } catch { IndexOutOfBounds({index, length}) -> index * 10 + length }
    (old, late, read, v)
}
`,
        expected: [7, 52, -8, [[[1]], [[8]]]],
        output: 'outer\ninner\nvalue\nagain\nlast\npast\nstill\n',
    },
    {
        name: 'element field: a value and an index that use the vector',
        source: `fn grow(mut ~v) {
    v[0].x = 50
    3
}
{
    let mut v = [:{x: 1, next: 1}, {x: 2, next: 0}:]
    v[1].x = grow(~v)
    v[!v[0].next].x = !v[!v[1].next].x + !v[1].x
    v
}
`,
        expected: [
            [1, 50],
            [0, 53],
        ],
    },
    {
        name: 'element field: a value that takes its type from the field',
        source: `type Mood = [Calm, Angry]
type Hue = [Calm, Red]
type Point = {x: Int, y: Int}
{
    let mut v = [:{mood: Mood.Angry, at: Point.{x: 1, y: 1}, some: Option.None}:]
    v[0].mood = Calm
    v[0].at = {x: 2, y: 3}
    let old = v[0].some := Some(4)
    (!v[0].mood == Mood.Calm, !v[0].at.y, !v[0].some == Some(4), old == None)
}
`,
        expected: [true, 3, true, true],
    },
    {
        name: 'element field: a value left over when the index is out of bounds',
        source: `{
    let mut v = [:{name: "a", f: fn (x) { x + 1 }}:]
    let k = 10
    v[0].f = fn (x) { x + k }
    let caught = try {
        v[3].name = String.join(["x", "y"], "")
        "no"
    } catch { IndexOutOfBounds(_) -> "caught" }
    (caught, !v[0].name)
}
`,
        expected: ['caught', 'a'],
    },
    {
        name: 'element field: many writes',
        source: `{
    let mut v = Vector.array(100, {x: 0, y: {z: 1}})
    for i in 0..100 {
        v[i].x = i
        v[i].y.z = !v[i].x + !v[i].y.z
    }
    let mut sum = 0
    for i in 0..100 { sum = sum + !v[i].y.z }
    sum
}
`,
        expected: 5050,
    },
];
