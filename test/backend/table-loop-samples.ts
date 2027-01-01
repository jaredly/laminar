/**
 * Programs with `for` loops over a `Map` or a `Set` (docs/plans/map-set-iteration.md), shared by
 * the targets that run them.
 */

/** A map of `n` entries, `i` to `i * 10`, which grows several times on the way. */
const numbers = (n: number) => `fn numbers() {
    let mut m = Map.empty()
    for i in 0..${n} { let _ = Map.insert(~m, i, i * 10)
        () }
    m
}
`;

/** What going over `entries`, which are in the order of the slots, writes. */
const written = `fn written(entries: List((Int, Int))) {
    let mut out = ""
    for (k, v) in entries { out = "\${dup(~out)}\${k}=\${v};" }
    out
}
`;

/** Every header that a map takes, each checked against what `entries` gives. */
const everyHeader = (n: number) =>
    numbers(n) +
    written +
    `{
    let mut m = numbers()
    let before = written(Map.entries(~m))
    let mut values = ""
    let mut listed = ""
    let m2 = dup(~m)
    for v in m2 { values = "\${dup(~values)}\${v};" }
    for _, v in Map.entries(~m) { listed = "\${dup(~listed)}\${match v { (_, x) -> x }};" }

    let mut shared = ""
    let m3 = dup(~m)
    for k, v in m3 { shared = "\${dup(~shared)}\${k}=\${v};" }

    let mut read = ""
    for k, ~v in ~m { read = "\${dup(~read)}\${k}=\${dup(~v)};" }
    let mut readValues = ""
    for ~v in ~m { readValues = "\${dup(~readValues)}\${dup(~v)};" }

    let mut moved = ""
    for k, mut v in dup(~m) { moved = "\${dup(~moved)}\${k}=\${v};" }
    let mut movedValues = ""
    for mut v in dup(~m) { movedValues = "\${dup(~movedValues)}\${v};" }

    for mut ~v in ~m { v = dup(~v) + 1 }
    for k, mut ~v in ~m { v = dup(~v) + k }
    let mut wrong = 0
    for k, ~v in ~m { if dup(~v) == k * 11 + 1 { () } else { wrong = dup(~wrong) + 1 } }

    (shared == dup(~before), read == dup(~before), moved == before, values == dup(~listed),
        readValues == dup(~listed), movedValues == listed, wrong, Map.size(~m))
}`;

/** Every header that a set takes, each against `toList`. */
const everySetHeader = (n: number) => `fn written(items: List(Int)) {
    let mut out = ""
    for x in items { out = "\${dup(~out)}\${x};" }
    out
}
{
    let mut s = Set.empty()
    for i in 0..${n} { let _ = Set.insert(~s, i)
        () }
    let before = written(Set.toList(~s))
    let mut shared = ""
    for x in dup(~s) { shared = "\${dup(~shared)}\${x};" }
    let mut read = ""
    for ~x in ~s { read = "\${dup(~read)}\${dup(~x)};" }
    let mut moved = ""
    for mut x in dup(~s) { moved = "\${dup(~moved)}\${x};" }
    (shared == dup(~before), read == dup(~before), moved == before, Set.size(~s))
}`;

/** Keys whose hashes all pick one of two slots of eight, so that a run of them wraps around. */
const colliding = [22, 29, 37, 2, 4];

const inserted = (keys: readonly number[]) =>
    keys.map((k) => `    let _ = Map.insert(~m, ${k}, ${k * 10})\n`).join('');

/** Unsigned functions with loops, which are given vectors, maps and sets. */
const generic = `fn show(c) { let mut out = ""
  for x in c { out = "\${dup(~out)}\${x} " }
  out }
fn keyed(c) { let mut out = ""
  for k, x in c { out = "\${dup(~out)}\${k}=\${x} " }
  out }
fn again(c) { keyed(c) }
fn read(~c) { let mut out = ""
  for ~x in ~c { out = "\${dup(~out)}\${dup(~x)} " }
  out }
fn readKeyed(~c) { let mut out = ""
  for k, ~x in ~c { out = "\${dup(~out)}\${k}=\${dup(~x)} " }
  out }
fn bump(mut ~c) { for mut ~x in ~c { x = dup(~x) + 1 } }
fn bumpKeyed(mut ~c) { for _, mut ~x in ~c { x = dup(~x) + 100 } }
fn take(mut c) { let mut n = 0
  for mut x in c { n = dup(~n) + x }
  n }
fn takeKeyed(mut c) { let mut out = ""
  for k, mut x in c { out = "\${dup(~out)}\${k}=\${x} " }
  out }
fn one(mut k) { let mut m = Map.empty()
  let _ = Map.insert(~m, k, 1)
  m }
`;

export const tableLoopSamples = [
    {
        name: 'every header over a map that has grown several times',
        source: everyHeader(100),
        expected: [true, true, true, true, true, true, 0, 100],
    },
    {
        name: 'every header over a set that has grown several times',
        source: everySetHeader(100),
        expected: [true, true, true, 100],
    },
    {
        name: 'maps and sets that never held anything, and ones that were emptied',
        source: `{
    let mut m = Map.empty()
    let mut s = Set.empty()
    let mut n = 0
    for k, v in dup(~m) { n = dup(~n) + k + v }
    for k, ~v in ~m { n = dup(~n) + k + dup(~v) }
    for k, mut ~v in ~m { v = dup(~v) + k }
    for k, mut v in dup(~m) { n = dup(~n) + k + v }
    for x in dup(~s) { n = dup(~n) + x }
    for ~x in ~s { n = dup(~n) + dup(~x) }
    for mut x in dup(~s) { n = dup(~n) + x }
    let _ = Map.insert(~m, 1, 2)
    let _ = Set.insert(~s, 3)
    let _ = Map.remove(~m, 1)
    let _ = Set.remove(~s, 3)
    for k, mut ~v in ~m { v = dup(~v) + k }
    for ~x in ~s { n = dup(~n) + dup(~x) }
    for mut v in m { n = dup(~n) + v }
    for x in s { n = dup(~n) + x }
    n
}`,
        expected: 0,
    },
    {
        name: 'colliding keys, in a run that wraps around the end',
        source: `${written}fn at(found: Option(Int)) { match found { Option.Some(v) -> v
    Option.None -> -1 } }
{
    let mut m = Map.empty()
${inserted(colliding)}    let before = written(Map.entries(~m))
    let mut read = ""
    for k, ~v in ~m { read = "\${dup(~read)}\${k}=\${dup(~v)};" }
    let mut moved = ""
    for k, mut v in dup(~m) { moved = "\${dup(~moved)}\${k}=\${v};" }
    for mut ~v in ~m { v = dup(~v) + 1 }
    let found = (${colliding.map((k) => `at(Map.get(~m, ${k}))`).join(', ')})
    let mut total = 0
    for k, mut v in m { total = dup(~total) + k + v }
    (read == before, moved == before, found, total)
}`,
        expected: [
            true,
            true,
            colliding.map((k) => k * 10 + 1),
            colliding.reduce((sum, k) => sum + k * 11 + 1, 0),
        ],
    },
    {
        name: 'record keys, tuple patterns and fields written through an element',
        source: `type Point = {x: Int, y: Int}
type Score = {name: String, n: Int}
{
    let mut m = Map.empty()
    let _ = Map.insert(~m, Point.{x: 1, y: 2}, Score.{name: "a", n: 10})
    let _ = Map.insert(~m, Point.{x: 3, y: 4}, Score.{name: "b", n: 20})
    for {x, y}, mut ~s in ~m { s.n = dup(~s.n) + x * y }
    let mut total = 0
    let mut keys = 0
    let mut names = 0
    for p, ~s in ~m {
        keys = dup(~keys) + p.x + p.y
        total = dup(~total) + dup(~s.n)
        names = dup(~names) + String.byteCount(dup(~s.name))
    }
    let mut pairs = Map.empty()
    let _ = Map.insert(~pairs, "one", (1, 2))
    let _ = Map.insert(~pairs, "two", (3, 4))
    let mut sum = 0
    for (a, b) in dup(~pairs) { sum = dup(~sum) + a * b }
    for mut ~(a, b) in ~pairs { a = dup(~a) + dup(~b) }
    for mut (a, b) in pairs { sum = dup(~sum) + a }
    (total, keys, names, sum)
}`,
        expected: [44, 10, 2, 24],
    },
    {
        name: 'a move loop that keeps its keys and values',
        source: `{
    let mut m = Map.empty()
    let _ = Map.insert(~m, "a", [1])
    let _ = Map.insert(~m, "b", [2, 3])
    let mut kept = Map.empty()
    let mut keys = Set.empty()
    for k, mut v in m {
        let _ = Set.insert(~keys, dup(~k))
        let _ = Map.insert(~kept, dup(~k), v)
        ()
    }
    let mut total = 0
    for k, mut v in kept { for x in v { total = dup(~total) * 10 + x * String.byteCount(k) } }
    (total, Set.size(~keys))
}`,
        expected: [231, 2],
    },
    {
        name: 'linear values, moved out of a map and into another',
        source: `type linear Ticket = Int
fn spend(mut t: Ticket) { match t { mut Ticket.(n) -> n } }
{
    let mut m = Map.empty()
    for i in 0..10 { match Map.insert(~m, i, Ticket.(i)) {
        mut Option.Some(t) -> { let _ = spend(t)
            () }
        Option.None -> () } }
    let mut total = 0
    for mut t in m { total = dup(~total) + spend(t) }
    total
}`,
        expected: 45,
    },
    {
        name: 'a throw part way through each mode',
        source:
            numbers(5) +
            `{
    let mut seen = 0
    let shared = try { for v in numbers() { seen = dup(~seen) + 1
        if dup(~seen) == 2 { throw Stop } else { () } }
        0 } catch { Stop -> 1 }
    let mut m = numbers()
    let read = try { for k, ~v in ~m { seen = dup(~seen) + 1
        if dup(~seen) == 4 { throw Stop } else { () } }
        0 } catch { Stop -> 1 }
    let write = try { for mut ~v in ~m { v = dup(~v) + 1
        seen = dup(~seen) + 1
        if dup(~seen) == 7 { throw Stop } else { () } }
        0 } catch { Stop -> 1 }
    let mut sum = 0
    for ~v in ~m { sum = dup(~sum) + dup(~v) }
    let move = try { for k, mut v in m { seen = dup(~seen) + 1
        if dup(~seen) == 9 { throw Stop } else { () } }
        0 } catch { Stop -> 1 }
    let mut s = Set.empty()
    for i in 0..5 { let _ = Set.insert(~s, "\${i}")
        () }
    let read2 = try { for ~x in ~s { throw Stop }
        0 } catch { Stop -> 1 }
    let _ = Set.insert(~s, "more")
    let move2 = try { for mut x in s { throw Stop }
        0 } catch { Stop -> 1 }
    (shared, read, write, sum, move, read2, move2, seen)
}`,
        // The write loop changed three values before it threw.
        expected: [1, 1, 1, 103, 1, 1, 1, 9],
    },
    {
        name: 'loops over two maps, one inside the other',
        source: `{
    let mut a = Map.empty()
    let mut b = Map.empty()
    for i in 0..4 { let _ = Map.insert(~a, i, i)
        let _ = Map.insert(~b, i, i * 100)
        () }
    let mut n = 0
    for i, mut ~x in ~a {
        for j, mut ~y in ~b {
            y = dup(~y) + i
            x = dup(~x) + j
        }
    }
    for ~x in ~a { for ~y in ~b { n = dup(~n) + dup(~x) + dup(~y) } }
    n
}`,
        // Each `x` gains 6 and each `y` 6.
        expected: 4 * (6 + 24) + 4 * (600 + 24),
    },
    {
        name: 'unsigned functions given a vector and a map, keyed and not',
        source: `${generic}{
    let mut m = one("a")
    let mut v = [:1:]
    let mut e = Map.empty()
    let _ = Map.remove(~e, 0)
    bump(~m)
    bump(~v)
    bumpKeyed(~m)
    bumpKeyed(~v)
    (show(dup(~m)), show(dup(~v)), keyed(dup(~m)), again(dup(~v)), again(one(7)),
        read(~m), read(~v), readKeyed(~m), readKeyed(~v),
        take(dup(~m)), take(dup(~v)), takeKeyed(m), takeKeyed(v), keyed(e))
}`,
        expected: [
            '102 ',
            '102 ',
            'a=102 ',
            '0=102 ',
            '7=1 ',
            '102 ',
            '102 ',
            'a=102 ',
            '0=102 ',
            102,
            102,
            'a=102 ',
            '0=102 ',
            '',
        ],
    },
    {
        name: 'unsigned functions given sets',
        source: `${generic}{
    let mut s = Set.empty()
    let _ = Set.insert(~s, 5)
    let mut words = Set.empty()
    let _ = Set.insert(~words, "w")
    (show(dup(~s)), read(~s), read(~words), take(s), show(words))
}`,
        expected: ['5 ', '5 ', 'w ', 5, 'w '],
    },
    {
        name: 'a written keyed clause, given a map',
        source: `bump :: (mut ~c) => () where [c.walkKeyedMut : (mut ~c, mut ~env, ~view, (String, mut ~Int, mut ~env, ~view) => mut ()) => mut ()]
fn bump(mut ~c) { for k, mut ~x in ~c { x = dup(~x) + String.byteCount(dup(~k)) } }
{
    let mut m = Map.empty()
    let _ = Map.insert(~m, "abc", 1)
    bump(~m)
    Map.get(~m, "abc")
}`,
        expected: { kind: 'variant', name: 'Some', items: [4] },
    },
    {
        name: 'a user type that wraps a map and a set, and calls their walkers',
        source: `type Bag = [Bag(Map(String, Int), Set(Int))]
impl Bag {
    fn walkKeyedMut(mut ~b: mut ~Bag, mut ~env, ~view, visit) {
        match ~b { Bag.Bag(m, _) -> Map.walkKeyedMut(~m, ~env, ~view, visit) }
    }
    fn walkShared(b: Bag, mut ~env, ~view, visit) {
        match b { Bag.Bag(_, s) -> Set.walkShared(s, ~env, ~view, visit) }
    }
}
{
    let mut m = Map.empty()
    let _ = Map.insert(~m, "ab", 1)
    let mut s = Set.empty()
    let _ = Set.insert(~s, 9)
    let mut bag = Bag.Bag(m, s)
    let mut total = 0
    for k, mut ~v in ~bag { v = dup(~v) + String.byteCount(dup(~k))
        total = dup(~total) + dup(~v) }
    for x in bag { total = dup(~total) * 10 + x }
    total
}`,
        expected: 39,
    },
    {
        name: 'a throw out of a generic loop over a map',
        source: `fn fail(mut ~c) { for mut ~x in ~c { x = dup(~x) + 1
    throw Stop } }
{
    let mut m = Map.empty()
    let _ = Map.insert(~m, 1, 2)
    let caught = try { fail(~m)
        0 } catch { Stop -> 1 }
    (caught, Map.get(~m, 1))
}`,
        expected: [1, { kind: 'variant', name: 'Some', items: [3] }],
    },
    // What follows is for the targets that free memory by hand: every key and value owns some.
    {
        name: 'keys and values that own memory, read, written, copied and moved',
        source: `fn measure(mut ~m: mut ~Map(String, Vector(String))) { let mut n = 0
  for k, ~v in ~m { n = dup(~n) + String.byteCount(dup(~k)) * 100 + Vector.size(~v) }
  n }
{
    let mut m = Map.empty()
    for i in 0..20 { let _ = Map.insert(~m, "k\${i}", [:"v\${i}":])
        () }
    let mut copy = dup(~m)
    for k, mut ~v in ~copy { v = [:dup(~v[0]), dup(~k):] }
    for mut ~v in ~copy { v[0] = "w\${dup(~v[0])}" }
    let before = measure(~m)
    let after = measure(~copy)
    let mut unread = 0
    for _, _ in m { unread = dup(~unread) + 1 }
    let mut kept = Map.empty()
    for k, mut v in copy {
        v = [:dup(~v[0]), dup(~v[1]), "end":]
        let _ = Map.insert(~kept, dup(~k), v)
        ()
    }
    let mut strings = 0
    for mut v in kept { for s in v { strings = dup(~strings) + String.byteCount(s) } }
    let mut names = Set.empty()
    for i in 0..20 { let _ = Set.insert(~names, "n\${i}")
        () }
    for ~x in ~names { strings = dup(~strings) + String.byteCount(dup(~x)) }
    for x in dup(~names) { strings = dup(~strings) + String.byteCount(x) }
    for mut _ in dup(~names) { () }
    for mut x in names { strings = dup(~strings) + String.byteCount(x) }
    (before, after, unread, strings)
}`,
        expected: [5020, 5040, 20, 70 + 50 + 60 + 150],
    },
    {
        name: 'a throw out of a move loop whose keys and values own memory',
        source: `fn spend(mut k, n: Int) {
    let mut m = Map.empty()
    let mut s = Set.empty()
    for i in 0..12 { let _ = Map.insert(~m, "\${dup(~k)}\${i}", [:"\${i}":])
        let _ = Set.insert(~s, "\${i}")
        () }
    let mut seen = 0
    let mut kept = []
    let first = try { for key, mut v in m {
            if dup(~seen) == n { throw Stop(key) } else { () }
            kept = [v, ...kept]
            seen = dup(~seen) + 1
        }
        "" } catch { Stop(at) -> at }
    let second = try { for mut x in s {
            if dup(~seen) == n + n { throw Stop(x) } else { () }
            seen = dup(~seen) + 1
        }
        "" } catch { Stop(at) -> at }
    let mut held = 0
    for _ in kept { held = dup(~held) + 1 }
    (dup(~seen), held, String.byteCount(first) > 0, String.byteCount(second) > 0)
}
{ (spend("a", 1), spend("b", 5), spend("c", 11), spend("d", 40)) }`,
        expected: [
            [2, 1, true, true],
            [10, 5, true, true],
            [22, 11, true, true],
            [24, 12, false, false],
        ],
    },
    {
        name: 'values that are replaced with another case, and maps inside a map',
        source: `{
    let mut m = Map.empty()
    for i in 0..10 { let _ = Map.insert(~m, i, Option.Some("s\${i}"))
        () }
    for k, mut ~v in ~m { if k / 2 * 2 == k { v = Option.None } else { v = Option.Some("odd") } }
    let mut count = 0
    for ~v in ~m { match dup(~v) { Option.Some(s) -> { count = dup(~count) + String.byteCount(s) }
        Option.None -> { count = dup(~count) + 100 } } }
    let mut outer = Map.empty()
    for i in 0..4 { let mut inner = Map.empty()
        let _ = Map.insert(~inner, "x", [:i:])
        let _ = Map.insert(~outer, "o\${i}", inner)
        () }
    for mut ~inner in ~outer {
        for mut ~v in ~inner { v = [:dup(~v[0]), 1:] }
        let _ = Map.insert(~inner, "y", [:2:])
        ()
    }
    let mut total = 0
    for mut inner in outer { for k, mut v in inner { for x in v {
        total = dup(~total) + x * String.byteCount(k) } } }
    (count, total)
}`,
        expected: [515, 18],
    },
    {
        name: 'maps that are a field or an element of a vector, and records as values',
        source: `type Item = {name: String, tags: Vector(String), n: Int}
{
    let mut held = {maps: [:Map.empty(), Map.empty():], seen: Set.empty()}
    for i in 0..10 {
        let _ = Map.insert(~held.maps[1], i, Item.{name: "i\${i}", tags: [::], n: i})
        let _ = Set.insert(~held.seen, "\${i}")
        () }
    for k, mut ~item in ~held.maps[1] {
        item.tags = [:dup(~item.name):]
        item.n = dup(~item.n) + k
        item.name = "done"
    }
    let mut total = 0
    for ~item in ~held.maps[1] {
        total = dup(~total) + dup(~item.n) + String.byteCount(dup(~item.name))
        for t in dup(~item.tags) { total = dup(~total) + String.byteCount(t) }
    }
    for mut ~v in ~held.maps[0] { () }
    for x in dup(~held.seen) { total = dup(~total) + String.byteCount(x) }
    for ~x in ~held.seen { total = dup(~total) + String.byteCount(dup(~x)) }
    total
}`,
        expected: 90 + 40 + 20 + 10 + 10,
    },
    {
        name: 'functions as values, moved out of a map and called',
        source: `fn adder(n: Int) { let text = "\${n}"
    fn (x: Int) { x + n + String.byteCount(text) } }
{
    let mut m = Map.empty()
    for i in 0..8 { let _ = Map.insert(~m, i, adder(i))
        () }
    let mut total = 0
    for mut f in dup(~m) { total = f(total) }
    let stopped = try { for mut f in m { total = f(total)
            throw Stop }
        0 } catch { Stop -> 1 }
    (total > 36, stopped)
}`,
        expected: [true, 1],
    },
    {
        name: 'a move loop inside other loops, with a `try` and branches in its body',
        source: `fn fresh(n: Int) { let mut m = Map.empty()
    for i in 0..n { let _ = Map.insert(~m, "\${i}", [:i:])
        () }
    m }
{
    let mut total = 0
    for round in 0..4 {
        for mut v in fresh(round * 5) {
            let n = dup(~v[0])
            let caught = try { if n / 2 * 2 == n { throw Even([:dup(~v[0]), n:]) } else { () }
                0 } catch { Even(w) -> Vector.size(~w) }
            total = dup(~total) + caught + n
        }
    }
    let mut kept = fresh(3)
    for k, mut v in fresh(6) {
        for j, mut w in fresh(2) {
            let _ = Map.insert(~kept, "\${dup(~k)}.\${j}", [:dup(~v[0]), dup(~w[0]):])
            ()
        }
    }
    for ~v in ~kept { for x in dup(~v) { total = dup(~total) + x } }
    (total, Map.size(~kept))
}`,
        expected: [231, 15],
    },
    {
        name: 'a lens into a table through a function that gives one, and values of no size',
        source: `fn inside(mut ~h) { ~h.table }
{
    let mut held = {table: Map.empty()}
    let _ = Map.insert(~held.table, 1, [:"a":])
    let _ = Map.insert(~held.table, 2, [:"b":])
    for k, mut ~v in ~inside(~held) { v = [:dup(~v[0]), "\${k}":] }
    let mut text = 0
    for ~v in ~inside(~held) { for s in dup(~v) { text = dup(~text) + String.byteCount(s) } }
    let mut units = Map.empty()
    let _ = Map.insert(~units, "x", ())
    let _ = Map.insert(~units, "yz", ())
    for k, ~u in ~units { text = dup(~text) + String.byteCount(dup(~k)) }
    for k, mut ~u in ~units { u = () }
    for k, mut u in units { text = dup(~text) + String.byteCount(k) }
    text
}`,
        expected: 10,
    },
];
