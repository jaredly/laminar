/** Programs with `for` loops (docs/done/for-loops-plan.md), shared by the targets that run them. */
const tree = `type Tree = [Tip, Node(Tree, Int, Tree)]
impl Tree {
    fn walkShared(t: Tree, mut ~env, ~view, visit) {
        match t {
            Tree.Tip -> ()
            Tree.Node(left, value, right) -> {
                walkShared(left, ~env, ~view, visit)
                visit(value, ~env, ~view)
                walkShared(right, ~env, ~view, visit)
            }
        }
    }
    fn walk(~t: ~Tree, mut ~env, ~view, visit) {
        match ~t {
            Tree.Tip -> ()
            Tree.Node(left, value, right) -> {
                walk(~left, ~env, ~view, visit)
                visit(~value, ~env, ~view)
                walk(~right, ~env, ~view, visit)
            }
        }
    }
    fn walkMut(mut ~t: mut ~Tree, mut ~env, ~view, visit) {
        match ~t {
            Tree.Tip -> ()
            Tree.Node(left, value, right) -> {
                walkMut(~left, ~env, ~view, visit)
                visit(~value, ~env, ~view)
                walkMut(~right, ~env, ~view, visit)
            }
        }
    }
}

fn t3() Tree.Node(
    Tree.Node(Tree.Tip, 1, Tree.Tip),
    2,
    Tree.Node(Tree.Tip, 3, Tree.Tip),
)
`;

/**
 * Walks of `n` elements by functions that call themselves last. Each has something that would be
 * left to drop after that call: what it was given, or what it made for the call. `n` is even.
 */
export const lastCallWalks = (n: number) => [
    {
        name: 'lenses on the elements of a vector in a record, by index',
        source: `type Bag = {items: Vector(Int)}
fn go(~b: ~Bag, i: Int, mut ~env, ~view, visit) { if i < Vector.size(~b.items) { visit(~b.items[i], ~env, ~view)
   go(~b, i + 1, ~env, ~view, visit) } else { () } }
fn goMut(mut ~b: mut ~Bag, i: Int, mut ~env, ~view, visit) { if i < Vector.size(~b.items) { visit(~b.items[i], ~env, ~view)
   goMut(~b, i + 1, ~env, ~view, visit) } else { () } }
impl Bag { fn walk(~b: ~Bag, mut ~env, ~view, visit) { go(~b, 0, ~env, ~view, visit) }
  fn walkMut(mut ~b: mut ~Bag, mut ~env, ~view, visit) { goMut(~b, 0, ~env, ~view, visit) } }
{ let mut b = Bag.{items: Vector.array(${n}, 1)}
  let mut n = 0
  let mut m = 1
  let r = try { for mut ~x in ~b { x = dup(~x) + 1
      if dup(~n) > 5000000 { throw Stop } else { n = dup(~n) + 1 } }
    for ~x in ~b { n = dup(~n) + dup(~x) * dup(~m) }
    "ok" } catch { Stop -> "stop"
      IndexOutOfBounds(_) -> "index" }
  (n, r) }`,
        expected: [3 * n, 'ok'],
    },
    {
        name: 'two lists that each call exchanges',
        source: `type P = {l: List(Int), n: Int}
fn go(a: List(Int), b: List(Int), n: Int, mut ~env, ~view, visit) { if n == 0 { visit(a, ~env, ~view) } else { visit(b, ~env, ~view)
    go(b, match a { [x, ...rest] -> [x + 1, ...rest]
      [] -> [0] }, n - 1, ~env, ~view, visit) } }
impl P { fn walkShared(p: P, mut ~env, ~view, visit) { go(p.l, [], p.n, ~env, ~view, visit) } }
{ let mut s = 0
  let l = [1, 2, 3]
  for xs in P.{l: l, n: ${n}} { match xs { [x, ..._] -> { s = x + 0 }
     [] -> () } }
  (s, l) }`,
        expected: [n / 2 + 1, [1, 2, 3]],
    },
    {
        name: 'a walker given a new value for each element, with text in it',
        source: `type Count = {from: Int, to: Int, name: String}
impl Count { fn walkShared(c: Count, mut ~env, ~view, visit) { if c.from < c.to { visit(c.name, ~env, ~view)
    walkShared(Count.{from: c.from + 1, to: c.to, name: c.name}, ~env, ~view, visit) } else { () } }
  fn walkOwned(mut c: Count, mut ~env, ~view, visit) { if dup(~c.from) < dup(~c.to) { let mut tag = "t\${dup(~c.from)}"
    visit(tag, ~env, ~view)
    walkOwned(Count.{from: dup(~c.from) + 1, to: dup(~c.to), name: "n"}, ~env, ~view, visit) } else { () } } }
{ let mut n = 0
  let k = "abc"
  for x in Count.{from: 0, to: ${n}, name: "xy\${k}"} { n = dup(~n) + String.byteCount(x) + String.byteCount(k) }
  for mut x in Count.{from: 0, to: ${n}, name: "xy\${k}"} { n = dup(~n) + String.byteCount(dup(~x)) }
  n }`,
        expected:
            8 * n + Array.from({ length: n }, (_, i) => `t${i}`.length).reduce((a, b) => a + b),
    },
    {
        name: 'a walker that matches what it is given and makes the next of its parts',
        source: `type Steps = [Done, Step(Int, String), Two(Steps, Steps)]
impl Steps { fn walkShared(s: Steps, mut ~env, ~view, visit) { match s { Steps.Done -> ()
   Steps.Step(n, t) -> { visit(t, ~env, ~view)
     let label = "l\${n}"
     let size = String.byteCount(label)
     let next = if n > size - size + 1 { Steps.Step(n - 1, t) } else { Steps.Done }
     walkShared(next, ~env, ~view, visit) }
   Steps.Two(a, b) -> { walkShared(a, ~env, ~view, visit)
     walkShared(b, ~env, ~view, visit) } } } }
{ let mut n = 0
  let held = Steps.Step(${n}, "hello")
  for x in Steps.Two(held, held) { n = dup(~n) + String.byteCount(x) }
  (n, match held { Steps.Step(a, b) -> b
    _ -> "" }) }`,
        expected: [10 * n, 'hello'],
    },
    {
        name: 'a walker that hands `visit` to a function with a list that grows',
        source: `type Up = {limit: Int}
fn go(u: Up, seen: List(Int), at: Int, mut ~env, ~view, visit) { if at < u.limit { visit(seen, ~env, ~view)
   go(u, if at % 7 == 0 { [] } else { [at, ...seen] }, at + 1, ~env, ~view, visit) } else { visit(seen, ~env, ~view) } }
impl Up { fn walkShared(u: Up, mut ~env, ~view, visit) { go(u, [], 0, ~env, ~view, visit) } }
{ let mut last = [0]
  let mut n = 0
  for xs in Up.{limit: ${n}} { last = dup(xs)
    n = dup(~n) + 1 }
  (n, last) }`,
        expected: [n + 1, Array.from({ length: (n - 1) % 7 }, (_, i) => n - 1 - i)],
    },
    {
        name: 'a throw part way through such a walk',
        source: `type Count = {from: Int, to: Int, name: String}
impl Count { fn walkShared(c: Count, mut ~env, ~view, visit) { if c.from < c.to { visit(c.name, ~env, ~view)
    walkShared(Count.{from: c.from + 1, to: c.to, name: "\${c.name}"}, ~env, ~view, visit) } else { () } } }
fn f(to: Int, stop: Int) { let mut n = 0
  let k = "abc"
  let r = try { for x in Count.{from: 0, to: to, name: "xy"} { n = dup(~n) + String.byteCount(x)
     if dup(~n) > stop { throw Stop("\${k}\${x}") } else { () } }
    "end" } catch { Stop(s) -> s }
  (n, r, k) }
(f(${n}, ${n}), f(${n}, ${3 * n}))`,
        expected: [
            [n + 2, 'abcxy', 'abc'],
            [2 * n, 'end', 'abc'],
        ],
    },
];

const book = `type Book = [Empty, Entry(String, Int, Book)]
impl Book {
    fn walkKeyedShared(b: Book, mut ~env, ~view, visit) {
        match b {
            Book.Empty -> ()
            Book.Entry(name, score, rest) -> {
                visit(name, score, ~env, ~view)
                walkKeyedShared(rest, ~env, ~view, visit)
            }
        }
    }
    fn walkKeyedOwned(mut b: Book, mut ~env, ~view, visit) {
        match b {
            mut Book.Empty -> ()
            mut Book.Entry(name, score, rest) -> {
                let kept = name
                visit(kept, score, ~env, ~view)
                walkKeyedOwned(rest, ~env, ~view, visit)
            }
        }
    }
    fn walkKeyed(~b: ~Book, mut ~env, ~view, visit) {
        match ~b {
            Book.Empty -> ()
            Book.Entry(name, score, rest) -> {
                visit(dup(~name), ~score, ~env, ~view)
                walkKeyed(~rest, ~env, ~view, visit)
            }
        }
    }
    fn walkKeyedMut(mut ~b: mut ~Book, mut ~env, ~view, visit) {
        match ~b {
            Book.Empty -> ()
            Book.Entry(name, score, rest) -> {
                visit(dup(~name), ~score, ~env, ~view)
                walkKeyedMut(~rest, ~env, ~view, visit)
            }
        }
    }
}
fn scores() Book.Entry("ann", 1, Book.Entry("bo", 2, Book.Empty))
`;

/** Loops over a type with keys of its own, which call its keyed walkers. */
export const keyedWalkerSamples = [
    {
        name: 'keyed loops in every mode over a type with keys of its own',
        source: `${book}{
    let mut out = ""
    for name, score in scores() { out = "\${dup(~out)}\${name}=\${score} " }
    for name, mut score in scores() { score = score + 10
        out = "\${dup(~out)}\${name}=\${score} " }
    let mut b = scores()
    for name, mut ~score in ~b { score = dup(~score) * 100 + String.byteCount(name) }
    for name, ~score in ~b { out = "\${dup(~out)}\${name}=\${dup(~score)} " }
    out
}`,
        expected: 'ann=1 bo=2 ann=11 bo=12 ann=103 bo=202 ',
    },
    {
        name: 'keyed loops in a function with no signature, over a type with keys of its own',
        source: `${book}fn show(c) { let mut out = ""
  for name, score in c { out = "\${dup(~out)}\${name}\${score}" }
  out }
fn again(c) { show(c) }
again(scores())`,
        expected: 'ann1bo2',
    },
    {
        name: 'a key that is a tuple, beside one that is ignored',
        source: `type Row = [Row(Int, Int)]
impl Row { fn walkKeyedShared(r: Row, mut ~env, ~view, visit) { match r {
    Row.Row(a, b) -> { visit((a, b), a + b, ~env, ~view)
      visit((b, a), a - b, ~env, ~view) } } } }
{ let mut n = 0
  for (i, j), x in Row.Row(2, 3) { n = dup(~n) * 1000 + i * 100 + j * 10 + x }
  for _, x in Row.Row(2, 3) { n = dup(~n) + x }
  n }`,
        expected: 235319 + 4,
    },
];

/** `for k, x` over the built-in sources that have an index, which is from 0. */
export const keyedLoopSamples = [
    {
        name: 'keyed shared loops over a vector and a list',
        source: `fn show(v: Vector(String), l: List(String)) { let mut out = ""
  for i, x in v { out = "\${dup(~out)}\${i}\${x} " }
  for i, x in l { out = "\${dup(~out)}\${i}\${x} " }
  for i, _ in l { out = "\${dup(~out)}\${i}" }
  for _, x in v { out = "\${dup(~out)}\${x}" }
  out }
show([:"a", "b":], ["c", "d"])`,
        expected: '0a 1b 0c 1d 01ab',
    },
    {
        name: 'keyed move loops, whose index is the one before the vector is reversed',
        source: `fn show(mut v: Vector(String), mut l: List(String)) { let mut out = ""
  for i, mut x in v { x = "\${dup(~x)}!"
    out = "\${dup(~out)}\${i}\${x} " }
  for i, mut x in l { out = "\${dup(~out)}\${i}\${x} " }
  out }
show([:"a", "b", "c":], ["d", "e"])`,
        expected: '0a! 1b! 2c! 0d 1e ',
    },
    {
        name: 'lens loops without a key over a slice, which write through to its vector',
        source: `{ let mut v = [:1, 2, 3, 4:]
  for mut ~x in ~Vector.slice(~v, 1, 3) { x = dup(~x) + 100 }
  let mut out = ""
  for ~x in ~Vector.slice(~v, 1, 4) { out = "\${dup(~out)}\${dup(~x)} " }
  (out, v) }`,
        expected: ['102 103 4 ', [1, 102, 103, 4]],
    },
    {
        name: 'keyed lens loops, which read and write a vector, a list and a slice',
        source: `{ let mut v = [:1, 2, 3, 4:]
  let mut l = [5, 6]
  for i, mut ~x in ~v { x = dup(~x) * 10 + i }
  for i, mut ~x in ~l { x = dup(~x) * 10 + i }
  for i, mut ~x in ~Vector.slice(~v, 1, 3) { x = dup(~x) + i * 100 }
  let mut out = ""
  for i, ~x in ~v { out = "\${dup(~out)}\${i}:\${dup(~x)} " }
  for i, ~x in ~l { out = "\${dup(~out)}\${i}:\${dup(~x)} " }
  for i, ~x in ~Vector.slice(~v, 2, 4) { out = "\${dup(~out)}\${i}:\${dup(~x)} " }
  out }`,
        expected: '0:10 1:21 2:132 3:43 0:50 1:61 0:132 1:43 ',
    },
    {
        name: 'keyed loops whose elements are taken apart, and whose index a pass keeps',
        source: `{ let mut v = [:(1, 2), (3, 4):]
  let mut l = [(5, 6)]
  let mut at = []
  for i, mut ~(a, b) in ~v { a = dup(~a) + i
    at := [i, ...dup(~at)] }
  for i, (a, b) in l { at := [i + a + b, ...dup(~at)] }
  let mut n = 0
  for i, ~(a, b) in ~v { n = dup(~n) * 100 + dup(~a) * 10 + dup(~b) + i }
  (n, at) }`,
        expected: [1245, [11, 1, 0]],
    },
    {
        name: 'a throw part way through a keyed list move loop, and an empty one',
        source: `fn f(mut l: List(String)) { for i, mut x in l { if i == 1 { throw Stop("\${i}\${x}") } else { () } }
  "none" }
fn g(l: List(String)) { try { f(dup(~l)) } catch { Stop(s) -> s } }
(g([]), g(["a", "b", "c"]))`,
        expected: ['none', '1b'],
    },
];

/**
 * Generic functions with keyed loops (docs/done/map-set-iteration.md, phase 3), given a vector, a
 * list and a user type. The functions have no signature, or a written clause for a keyed walker.
 */
export const keyedGenericSamples = [
    {
        name: 'an unsigned keyed function given a vector, a list and a user type with keys of its own',
        source: `fn show(c) { let mut out = ""
  for i, x in c { out = "\${dup(~out)}\${i}\${x} " }
  out }
fn again(c) { show(c) }
type Pair = [Pair(String, Int)]
impl Pair { fn walkKeyedShared(p: Pair, mut ~env, ~view, visit) { match p {
    Pair.Pair(k, v) -> visit(k, v, ~env, ~view) } } }
{ let a = again([:"a", "b":])
  let b = show(["z"])
  let c = show(Pair.Pair("k", 7))
  "\${a}|\${b}|\${c}" }`,
        expected: '0a 1b |0z |k7 ',
    },
    {
        name: 'a keyed write clause on a generic function, given a vector and a list',
        source: `bump :: (mut ~c) => () where [c.walkKeyedMut : (mut ~c, mut ~env, ~view, (Int, mut ~Int, mut ~env, ~view) => mut ()) => mut ()]
fn bump(mut ~c) { for i, mut ~x in ~c { x = dup(~x) + i } }
fn show(c) { let mut out = ""
  for i, x in c { out = "\${dup(~out)}\${i}:\${x} " }
  out }
{ let mut v = [:10, 20, 30:]
  let mut l = [1, 2]
  bump(~v)
  bump(~l)
  "\${show(v)}|\${show(l)}" }`,
        expected: '0:10 1:21 2:32 |0:1 1:3 ',
    },
];

/** A keyed walk of a vector of `n` elements by a function that is not given a signature. */
export const keyedLongWalks = (n: number) => [
    {
        name: 'a keyed walk of a vector of a million, by an unsigned function',
        source: `fn total(c) { let mut n = 0
  for i, x in c { n = dup(~n) + x + i }
  n }
fn bump(mut ~c) { for i, mut ~x in ~c { x = dup(~x) + 1 } }
{ let mut v = Vector.array(${n}, 2)
  bump(~v)
  total(v) }`,
        expected: 3 * n + (n * (n - 1)) / 2,
    },
];

/** Loops over user types, which call a walker and need nothing of a target but functions. */
export const walkerSamples = [
    ...lastCallWalks(20),
    ...keyedWalkerSamples,
    {
        name: 'the order of the calls that a walker makes, as those written by hand',
        source: `${tree}{
    let mut byLoop = ""
    for x in t3() { byLoop = "\${dup(~byLoop)}\${x}," }
    let mut byHand = ""
    Tree.walkShared(t3(), ~byHand, ~(), fn (x, mut ~out, ~_) { out = "\${dup(~out)}\${x},"
        () })
    (byLoop, byHand)
}`,
        expected: ['1,2,3,', '1,2,3,'],
    },
    {
        name: 'shared values, some of which a closure around the loop captured',
        source: `${tree}fn f(t: Tree, v: Vector(Int), k: Int) {
  let g = fn (z: Int) { let mut s = 0
    for x in t { s = dup(~s) + x * k + z + Vector.size(~v) }
    s }
  g(10)
}
f(t3(), [:1,2:], 2)`,
        expected: 48,
    },
    {
        name: 'lenses made before the loop, on a field and on an element',
        source: `${tree}fn f(t: Tree) {
  let mut r = {n: 1, v: [:5, 6:]}
  { let a = ~r.n
    let b = ~r.v[1]
    for x in t { a = dup(~a) + x
      b = dup(~b) * 2 } }
  (dup(~r.n), dup(~r.v[0]), dup(~r.v[1]))
}
try { let r = f(t3())
 Ok(r) } catch { IndexOutOfBounds(_) -> Err(0) }`,
        expected: { kind: 'variant', name: 'Ok', items: [[7, 5, 48]] },
    },
    {
        name: 'lenses that the body makes of places outside it',
        source: `${tree}fn f(t: Tree) {
  let mut r = {n: 1, v: [:5, 6:]}
  for x in t { let a = ~r.n
    a = dup(~a) + x
    let b = ~r.v[0]
    b = dup(~b) + 1 }
  (dup(~r.n), dup(~r.v[0]))
}
try { let r = f(t3())
 Ok(r) } catch { IndexOutOfBounds(_) -> Err(0) }`,
        expected: { kind: 'variant', name: 'Ok', items: [[7, 8]] },
    },
    {
        name: 'lenses of shared values, and other names for them',
        source: `${tree}fn f(t: Tree, v: Vector(Int), r: {a: Int, w: Vector(Int)}) {
  let w = ~v
  let e = ~v[1]
  let mut s = 0
  for x in t { s = dup(~s) + x + dup(~v[0]) + dup(~w[1]) + dup(~e) + dup(~r.w[0]) }
  s
}
try { let r = f(t3(), [:10, 100:], {a: 1, w: [:1000:]})
 Ok(r) } catch { IndexOutOfBounds(_) -> Err(0) }`,
        expected: { kind: 'variant', name: 'Ok', items: [3636] },
    },
    {
        name: 'a field that is empty as each pass starts',
        source: `${tree}fn eat(mut s: String) { "\${s}." }
fn f(t: Tree) {
  let mut r = {a: "a", b: 1}
  let mut kept = r.a
  for x in t { r.a = "b\${x}"
     r.b = dup(~r.b) + x
     kept = eat(r.a) }
  r.a = "q"
  ("\${kept}\${r.a}", dup(~r.b))
}
f(t3())`,
        expected: ['b3.q', 7],
    },
    {
        name: 'loops in loops, which carry what the outer ones do',
        source: `${tree}fn f(t: Tree) {
  let mut u = t3()
  let mut log = ""
  let mut n = 0
  for x in t { for mut ~y in ~u { n = dup(~n) + 1
      y = dup(~y) + x
      for ~z in ~t3v() { log = "\${dup(~log)}\${dup(~z)}" 
         y = dup(~y) + dup(~z) } } }
  for ~y in ~u { log = "\${dup(~log)}|\${dup(~y)}" }
  (n, log)
}
fn t3v() ~{ lens held <- Tree.Node(Tree.Tip, 1, Tree.Tip)
  () }
f(t3())`,
        expected: [9, '111111111|10|11|12'],
    },
    {
        name: 'a throw part way, which keeps what passes before it did',
        source: `${tree}fn f(t: Tree) {
  let mut n = 0
  let mut s = "x"
  let c = try { for x in t { n = dup(~n) + x
     let mut keep = "k\${x}"
     if x == 2 { throw Stop(x, keep) } else { s = keep } }
     "none" } catch { Stop(a, b) -> "\${a}\${b}" }
  (c, n, s)
}
f(t3())`,
        expected: ['2k2', 3, 'k1'],
    },
    {
        name: 'a throw part way through writing a tree',
        source: `${tree}fn f(mut ~t: mut ~Tree) { for mut ~x in ~t { x = dup(~x) + 10
  if dup(~x) == 12 { throw Stop } else { () } } }
{ let mut t = t3()
  let c = try { f(~t)
    0 } catch { Stop -> 1 }
  let mut o = ""
  for ~x in ~t { o = "\${dup(~o)} \${dup(~x)}" }
  (c, o) }`,
        expected: [1, ' 11 12 3'],
    },
    {
        name: 'a `try` in a body, whose `catch` gets a value that was carried',
        source: `${tree}fn f(t: Tree) {
  let mut s = "x"
  for x in t { s = try { let old = s
      if x == 2 { throw Bad(old) } else { "\${old}\${x}" } } catch { Bad(o) -> "<\${o}>" } }
  s
}
f(t3())`,
        expected: '<x1>3',
    },
    {
        name: 'branches that take a carried value and put one back',
        source: `${tree}fn f(t: Tree) {
  let mut s = "x"
  let mut u = "u"
  for x in t { match x { 1 -> { let old = s
        s = "\${old}1" }
      2 -> { let old = u
        u = "\${old}2" }
      _ -> () } }
  (s, u)
}
f(t3())`,
        expected: ['x1', 'u2'],
    },
    {
        name: 'a generic function whose two loops carry different types',
        source: `${tree}fn both(c) { let mut n = 0
  for x in c { n = dup(~n) + x }
  let mut s = ""
  let mut m = 0
  for x in c { s = "\${dup(~s)}\${x}"
    m = m + 1 }
  (n, s, m) }
fn again(c) { both(c) }
again(t3())`,
        expected: [6, '123', 3],
    },
    {
        name: 'a generic function that writes through a lens',
        source: `${tree}fn grow(mut ~c, by) { for mut ~x in ~c { x = dup(~x) + by } }
{ let mut t = t3()
  grow(~t, 5)
  let mut o = 0
  for ~x in ~t { o = dup(~o) + dup(~x) }
  o }`,
        expected: 21,
    },
    {
        name: 'a dependency that the body reads',
        source: `${tree}fn f(t: Tree) { let mut n = 0
 for x in t { n = dup(~n) + #get() + x }
 n }
{ inject get = fn () { 5 }
 f(t3()) }`,
        expected: 21,
    },
    {
        name: 'places used whole, by field, and by a match that borrows them',
        source: `${tree}fn bump(mut ~r: mut ~{a: Int, b: String}) { r.a = dup(~r.a) + 1 }
type E = [A(Int, Int), B]
fn f(t: Tree) {
  let mut r = {a: 0, b: "b"}
  let mut e = E.A(1, 2)
  let mut o = Some(3)
  for x in t { bump(~r)
    r.b = "\${dup(~r.b)}\${x}"
    match ~e { E.A(p, q) -> { p = dup(~p) + dup(~q) + x }
       E.B -> () }
    match ~o { Some(p) -> { p = dup(~p) * x }
       None -> () }
    let mut old = r
 r = {a: 7 + x, b: old.b} }
  (dup(~r.a), r.b, match e { E.A(a, _) -> a
     E.B -> 0 }, o)
}
f(t3())`,
        expected: [10, 'b123', 13, { kind: 'variant', name: 'Some', items: [18] }],
    },
    {
        name: 'a lens with a cleanup that names carried places',
        source: `${tree}fn f(t: Tree) {
  let mut r = {n: 0, s: "", k: 0}
  let mut log = ""
  for x in t { let h = ~{ lens held <- x
          r.n = dup(~r.n) + held
          log = "\${dup(~log)}e" }
     h = dup(~h) + 1 }
  (dup(~r.n), log)
}
f(t3())`,
        expected: [9, 'eee'],
    },
    {
        name: 'a closure in the body',
        source: `${tree}fn ap(g, n) { g(n) }
fn f(t: Tree, k: Int, v: Vector(Int)) {
  let mut s = 0
  for x in t { let z = x + 1
     s = dup(~s) + ap(fn (q) { q * z + k + Vector.size(~v) }, x) }
  s
}
f(t3(), 100, [:1:])`,
        expected: 323,
    },
    {
        name: 'a function that is a shared value',
        source: `${tree}fn f(t: Tree, g) {
  let mut s = 0
  for x in t { s = dup(~s) + g(x) }
  s
}
f(t3(), fn (n) { n * 2 })`,
        expected: 12,
    },
    {
        name: 'a body that always throws',
        source: `${tree}fn f(t: Tree) { for x in t { throw Stop(x) } }
try { f(t3())
 0 } catch { Stop(n) -> n }`,
        expected: 1,
    },
    {
        name: 'a walker made of loops over what its type holds',
        source: `${tree}type R = {a: Tree, b: Tree}
impl R { fn walkShared(r: R, mut ~env, ~view, visit) {
   for x in r.a { visit(x, ~env, ~view) }
   for x in r.b { visit(x, ~env, ~view) } }
  fn walkMut(mut ~r: mut ~R, mut ~env, ~view, visit) {
   for mut ~x in ~r.a { visit(~x, ~env, ~view) }
   for mut ~x in ~r.b { visit(~x, ~env, ~view) } } }
fn f(mut r: R) { let mut n = 0
 for mut ~x in ~r { x = dup(~x) * 2
   n = dup(~n) + 1 }
 for x in r { n = dup(~n) * 10 + x }
 n }
f(R.{a: t3(), b: t3()})`,
        expected: 6246246,
    },
    {
        name: 'elements made of several places, taken apart in the header',
        source: `type P = [P(Int, String)]
type Two = [Nil, C(P, (Int, Int), Two)]
impl Two { fn walkMut(mut ~t: mut ~Two, mut ~env, ~view, visit) { match ~t { Two.Nil -> ()
     Two.C(p, q, r) -> { visit(~(p, q), ~env, ~view)
        walkMut(~r, ~env, ~view, visit) } } }
  fn walkOwned(mut t: Two, mut ~env, ~view, visit) { match t { mut Two.Nil -> ()
     mut Two.C(p, q, r) -> { visit((p, q), ~env, ~view)
        walkOwned(r, ~env, ~view, visit) } } } }
fn f(mut t: Two) { let mut o = ""
 for mut ~(P.P(n, s), (a, b)) in ~t { n = dup(~n) + dup(~a)
    s = "\${dup(~s)}!"
    b = 9 }
 for mut (P.P(n, s), (a, b)) in t { o = "\${dup(~o)}\${n}\${s}\${a}\${b};" }
 o }
f(Two.C(P.P(1, "one"), (2, 3), Two.C(P.P(4, "four"), (5, 6), Two.Nil)))`,
        expected: '3one!29;9four!59;',
    },
    {
        name: 'a lens on an element of a borrowed list',
        source: `${tree}fn f(mut ~l: mut ~List(Tree)) { match ~l { [a, ...rest] -> { for mut ~x in ~a { x = 0 } }
   [] -> () } }
{ let mut l = [t3(), t3()]
 f(~l)
 let mut n = 0
 match ~l { [a, ...r] -> { for ~x in ~a { n = dup(~n) + dup(~x) + 1 } }
   [] -> () }
 n }`,
        expected: 3,
    },
    {
        name: 'a `walkOwned` that shares its source',
        source: `type W = [W(Int)]
impl W { fn walkOwned(t: W, mut ~env, ~view, visit) { match t { W.W(n) -> { visit(dup(n), ~env, ~view) } } } }
fn f(mut w: W) { let mut n = 0
 for mut x in w { n = x }
 n }
f(W.W(3))`,
        expected: 3,
    },
    {
        name: 'a walker that calls the function that loops over it',
        source: `fn count(c) { let mut n = 0
 for x in c { n = dup(~n) + x }
 n }
type One = Int
impl One { fn walkShared(One.(n), mut ~env, ~view, visit) {
 if n > 0 { visit(count(One.(n - 1)) + 1, ~env, ~view) } else { () } } }
count(One.(4))`,
        expected: 4,
    },
    {
        name: 'linear elements, and a linear value that passes hand on',
        source: `type linear Ticket = Int
impl Ticket { fn redeem(mut Ticket.(n)) n }
type linear Tickets(a) = [End, More(a, Tickets(a))]
impl Tickets {
    fn walkOwned(mut t: Tickets(a), mut ~env, ~view, visit) {
        match t {
            mut Tickets.End -> ()
            mut Tickets.More(first, rest) -> {
                visit(first, ~env, ~view)
                walkOwned(rest, ~env, ~view, visit)
            }
        }
    }
}
first :: () => mut Option(Ticket)
fn first() Option.Some(Ticket.(50))
fn f(mut ts: Tickets(Ticket)) { let mut n = 0
  let mut keep = first()
  for mut t in ts { n = dup(~n) + Ticket.redeem(t)
     match keep { mut Option.Some(k) -> { n = dup(~n) + Ticket.redeem(k)
          keep = Option.None }
        mut Option.None -> { keep = Option.Some(Ticket.(7)) } } }
  match keep { mut Option.Some(k) -> Ticket.redeem(k) + n
     mut Option.None -> n } }
f(Tickets.More(Ticket.(1), Tickets.More(Ticket.(2), Tickets.More(Ticket.(3), Tickets.End))))`,
        expected: 63,
    },
    {
        name: 'a walker that throws between two elements',
        source: `type V = {items: Vector(Int)}
impl V { fn walkMut(mut ~v: mut ~V, mut ~env, ~view, visit) { visit(~v.items[0], ~env, ~view)
   visit(~v.items[9], ~env, ~view) } }
{ let mut v = V.{items: [:1:]}
  let mut n = 0
  let r = try { for mut ~x in ~v { x = 5
      n = dup(~n) + 1 }
    0 } catch { IndexOutOfBounds(_) -> 1 }
  (r, n) }`,
        expected: [1, 1],
    },
    {
        name: 'an owned lens that the body uses',
        source: `${tree}fn say(text) { try { print(text) } catch { IoError(_) -> () } }
fn opened() ~{ lens held <- 1
  say("end \${held}") }
fn g(own ~h, t: Tree) { for x in t { h = dup(~h) + x } }
{ g(~opened(), t3())
  2 }`,
        expected: 2,
        output: 'end 7\n',
    },
    {
        name: 'numbers from outside, read again in each pass and after the loop',
        source: `${tree}type R = {n: Int, name: String}
fn weigh(t: Tree, mut by: Int, ~scale: ~Int, ~r: ~R) {
    let mut sum = 0
    let mut last = 0
    for x in t {
        let first = by
        sum = sum + first * x * scale + by + r.n
        last := x
    }
    for ~x in ~t { sum = sum + x + x }
    (sum, by, last)
}
fn later(t: Tree, mut n, m) {
    let before = n
    for x in t { let a = n
      n = m
      let b = n
      () }
    n + before
}
{ let mut k = 3
  let r = R.{n: 1, name: "r"}
  let mut t = t3()
  for mut ~x in ~t { x = x * k }
  (weigh(t, k, ~k, ~r), later(t3(), 5, 6), later(t3(), 0.5, 1.0), k) }`,
        expected: [[210, 3, 9], 11, 1.5, 3],
    },
    {
        name: 'a closure in a pass that copies a number from outside, and an old number given back',
        source: `${tree}fn f(t: Tree) {
    let mut n = 1
    let mut log = ""
    for x in t {
        fn add(y: Int) { n + y }
        let old = (n := add(x))
        log = "\${dup(~log)}\${old}>\${n},"
    }
    (n, log)
}
f(t3())`,
        expected: [7, '1>2,2>4,4>7,'],
    },
    {
        name: 'loops in arms with several patterns, and such arms in a loop',
        source: `${tree}type V = [A(Tree, Int), B(Int, Tree), C(Int)]
fn sum(v: V, by: Int) { match v {
    V.A(t, n) | V.B(n, t) -> {
        let mut s = n
        for x in t { s = s + x * by }
        s
    }
    V.C(n) -> n
} }
fn grow(mut ~v: mut ~V, by: Int, name: String) {
    let mut log = ""
    match ~v {
        V.A(t, n) | V.B(n, t) -> {
            for mut ~x in ~t { x = x + by + n
              n = n + 1
              log = "\${dup(~log)}\${name}\${x}" }
        }
        V.C(_) -> ()
    }
    log
}
fn pick(t: Tree) {
    let mut log = ""
    for x in t {
        try { if x == 1 { throw One(x, "a") } else if x == 2 { throw Two("b", x) } else { () } } catch { One(n, s) | Two(s, n) -> { for y in t { log = "\${dup(~log)}\${s}\${n + y}" } } }
    }
    log
}
{ let mut a = V.A(t3(), 1)
  let mut b = V.B(2, t3())
  let logs = (grow(~a, 10, "x"), grow(~b, 20, "y"))
  (sum(a, 1), sum(b, 2), sum(V.C(9), 3), logs, pick(t3())) }`,
        expected: [46, 155, 9, ['x12x14x16', 'y23y25y27'], 'a2a3a4b3b4b5'],
    },
];

const texts = `fn text(n: Int) { "s\${n}" }
fn all(xs: List(String)) { match xs { [] -> ""
  [x, ...r] -> "\${x};\${all(r)}" } }
`;

/**
 * Values that hold memory of their own, which passes read, keep and share. A pass that takes one
 * from outside the loop, or a drop too few or too many, shows here under a sanitizer.
 */
export const ownedLoopSamples = [
    {
        name: 'text, lists and records from outside, read in each pass and after the loop',
        source: `${texts}type Card = {title: String}
{
    let word = text(1)
    let words = [text(2), text(3)]
    let card = Card.{title: text(4)}
    let loopOnly = text(5)
    let mut seen = ""
    for i in 0..3 {
        let local = "\${loopOnly}\${i}"
        let kept = [word, loopOnly, card.title, local]
        let _ = (words, card)
        let last = [local]
        seen = "\${dup(~seen)}\${all(kept)}\${all(last)}"
    }
    (word, words, card.title, seen)
}`,
        expected: ['s1', ['s2', 's3'], 's4', 's1;s5;s4;s50;s50;s1;s5;s4;s51;s51;s1;s5;s4;s52;s52;'],
    },
    {
        name: 'a parameter that passes keep, where there may be no pass',
        source: `${texts}fn f(s: String, n: Int) { let mut o = ""
  for i in 0..n { let k = [s, "x"]
    o = "\${dup(~o)}\${all(k)}" }
  o }
fn after(s: String, c: List(Int)) { for x in c { throw Stop([s]) }
  [s, s] }
fn only(s: String, c: List(Int)) { for x in c { throw Stop([s]) } }
fn g(s: String, c: List(Int)) { try { after(s, c) } catch { Stop(x) -> x } }
fn h(s: String, c: List(Int)) { try { only(s, c)
  let none = ["-"]
  none } catch { Stop(x) -> x } }
(f(text(1), 0), f(text(1), 2), g(text(4), []), g(text(5), [1]), h(text(6), []), h(text(7), [1]))`,
        expected: ['', 's1;x;s1;x;', ['s4', 's4'], ['s5'], ['-'], ['s7']],
    },
    {
        name: 'text bound in a pass, which the passes of an inner loop keep',
        source: `${texts}{ let mut o = ""
  for i in 0..2 { let m = text(i)
    for j in 0..2 { let k = text(j)
      let pair = [m, k]
      o = "\${dup(~o)}\${all(pair)}" }
    let one = [m]
    o = "\${dup(~o)}\${all(one)}" }
  o }`,
        expected: 's0;s0;s0;s1;s0;s1;s0;s1;s1;s1;',
    },
    {
        name: 'matches in a pass on values from outside, which keep their parts',
        source: `${texts}type R = {a: String, l: List(String)}
fn f(o: Option(String), r: R, n: Int) { let mut c = ""
  for i in 0..n { let k = match o { Some(s) -> [s, "o"]
      None -> [r.a] }
    c = "\${dup(~c)}\${all(k)}"
    match r.l { [x, ...rest] -> { let whole = [x, ...rest]
        c = "\${dup(~c)}\${all(whole)}"
        for y in rest { let w = [y, x]
          c = "\${dup(~c)}\${all(w)}" } }
      [] -> () } }
  (o, r.a, c) }
(f(Some(text(1)), R.{a: text(2), l: [text(3), text(4)]}, 2), f(None, R.{a: text(2), l: []}, 2))`,
        expected: [
            [
                { kind: 'variant', name: 'Some', items: ['s1'] },
                's2',
                's1;o;s3;s4;s4;s3;s1;o;s3;s4;s4;s3;',
            ],
            [{ kind: 'variant', name: 'None', items: [] }, 's2', 's2;s2;'],
        ],
    },
    {
        name: 'a `try` in a pass, which throws text from in and out of the loop',
        source: `${texts}fn f(s: String, n: Int) { let mut c = ""
  for i in 0..n { let own = text(i)
    let l = try { if i == 1 { throw Bad([own, s]) } else { [own] } } catch { Bad(l) -> [s, own, ...l] }
    c = "\${dup(~c)}\${all(l)}" }
  (s, c) }
f(text(9), 3)`,
        expected: ['s9', 's0;s9;s1;s1;s9;s2;'],
    },
    {
        name: 'closures made in a pass and list elements, which share text from outside',
        source: `${texts}{ let s = text(1)
  let mut c = ""
  for i in 0..2 { let g = fn () { [s, "g"] }
    c = "\${dup(~c)}\${all(g())}" }
  for x in [s, text(2)] { let z = [x, s]
    c = "\${dup(~c)}\${all(z)}" }
  let w = [s]
  (w, c) }`,
        expected: [['s1'], 's1;g;s1;g;s1;s1;s2;s1;'],
    },
    {
        name: 'a function that a pass replaces for the next one',
        source: `fn a(x: Int) { x + 1 }
fn b(x: Int) { x * 10 }
{ let mut f = a
  let mut n = 1
  for i in 0..3 { let g = f
    f = b
    n = g(dup(~n)) }
  n }`,
        expected: 200,
    },
];

/** More walks of `n` elements, by functions that call themselves last. Loops build what they go over. */
export const chainWalks = (n: number) => [
    {
        name: 'a list of the user, walked with each header',
        source: `type Chain(a) = [End, Link(a, Chain(a))]
impl Chain {
  fn walkShared(c: Chain(a), mut ~env, ~view, visit) { match c { Chain.End -> ()
    Chain.Link(x, rest) -> { visit(x, ~env, ~view)
      walkShared(rest, ~env, ~view, visit) } } }
  fn walkOwned(mut c: Chain(a), mut ~env, ~view, visit) { match c { mut Chain.End -> ()
    mut Chain.Link(x, rest) -> { visit(x, ~env, ~view)
      walkOwned(rest, ~env, ~view, visit) } } }
  fn walk(~c: ~Chain(a), mut ~env, ~view, visit) { match ~c { Chain.End -> ()
    Chain.Link(x, rest) -> { visit(~x, ~env, ~view)
      walk(~rest, ~env, ~view, visit) } } }
  fn walkMut(mut ~c: mut ~Chain(a), mut ~env, ~view, visit) { match ~c { Chain.End -> ()
    Chain.Link(x, rest) -> { visit(~x, ~env, ~view)
      walkMut(~rest, ~env, ~view, visit) } } }
}
fn build(n: Int) { let mut l = Chain.End
  for i in 0..n { let mut old = l
    l = Chain.Link("a", old) }
  let mut out = l
  out }
{ let c = build(${n})
 let mut n = 0
 let mut log = "b"
 let k = "zz"
 for x in c { n = dup(~n) + String.byteCount(x) }
 let mut d = build(${n})
 for mut ~x in ~d { x = "\${dup(~x)}\${k}" 
   n = dup(~n) + 1 }
 for ~x in ~d { n = dup(~n) + String.byteCount(dup(~x)) + String.byteCount(dup(~log)) }
 for mut x in d { n = dup(~n) + String.byteCount(x) }
 n }`,
        expected: 9 * n,
    },
    {
        name: 'a wrapper of a list, and a generic function given it',
        source: `type Chain(a) = [End, Link(a, Chain(a))]
impl Chain {
  fn walkShared(c: Chain(a), mut ~env, ~view, visit) { match c { Chain.End -> ()
    Chain.Link(x, rest) -> { visit(x, ~env, ~view)
      walkShared(rest, ~env, ~view, visit) } } }
  fn walkOwned(mut c: Chain(a), mut ~env, ~view, visit) { match c { mut Chain.End -> ()
    mut Chain.Link(x, rest) -> { visit(x, ~env, ~view)
      walkOwned(rest, ~env, ~view, visit) } } }
  fn walk(~c: ~Chain(a), mut ~env, ~view, visit) { match ~c { Chain.End -> ()
    Chain.Link(x, rest) -> { visit(~x, ~env, ~view)
      walk(~rest, ~env, ~view, visit) } } }
  fn walkMut(mut ~c: mut ~Chain(a), mut ~env, ~view, visit) { match ~c { Chain.End -> ()
    Chain.Link(x, rest) -> { visit(~x, ~env, ~view)
      walkMut(~rest, ~env, ~view, visit) } } }
}
fn build(n: Int) { let mut l = Chain.End
  for i in 0..n { let mut old = l
    l = Chain.Link("a", old) }
  let mut out = l
  out }
type W = {c: Chain(String), name: String}
impl W { fn walkShared(w: W, mut ~env, ~view, visit) { visit(w.name, ~env, ~view)
   Chain.walkShared(w.c, ~env, ~view, visit) } }
fn total(c, k: String) { let mut n = 0
  for x in c { n = dup(~n) + String.byteCount(x) + String.byteCount(k) }
  n }
{ let c = build(${n})
  (total(c, "xy"), total(W.{c: c, name: "abc"}, "q"), total(["a", "b"], "c")) }`,
        expected: [3 * n, 2 * n + 4, 4],
    },
];

/** Loops over built-in sources, which are a `loop` in the IR. */
export const builtInLoopSamples = [
    ...ownedLoopSamples,
    ...chainWalks(20),
    ...keyedLoopSamples,
    {
        name: 'a walker that keeps `visit` in a list, so it is not copied for the loop',
        source: `type Odd = {v: Int}
impl Odd { fn walkShared(o: Odd, mut ~env, ~view, visit) { let fs = [visit, visit]
   for f in fs { f(o.v, ~env, ~view) } } }
{ let mut n = 0
  let k = "abc"
  for x in Odd.{v: 4} { n = dup(~n) + x + String.byteCount(k) }
  n }`,
        expected: 14,
    },
    {
        name: 'walkers that call `visit` twice and pass it on, from inner loops too',
        source: `type L = {l: List(Int)}
fn twice(x: Int, mut ~env, ~view, visit) { visit(x, ~env, ~view)
  visit(x * 10, ~env, ~view) }
impl L { fn walkShared(o: L, mut ~env, ~view, visit) { for x in o.l { twice(x, ~env, ~view, visit) } } }
type LL = {a: L, b: L}
impl LL { fn walkShared(o: LL, mut ~env, ~view, visit) { for x in o.a { visit(x, ~env, ~view) }
   L.walkShared(o.b, ~env, ~view, visit) } }
{ let mut n = ""
  let k = "abc"
  let j = [1, 2]
  for x in LL.{a: L.{l: [1, 2]}, b: L.{l: [3]}} { for y in j { n = "\${dup(~n)}\${x * y}\${k} " } }
  (n, j) }`,
        expected: ['1abc 2abc 10abc 20abc 2abc 4abc 20abc 40abc 3abc 6abc 30abc 60abc ', [1, 2]],
    },
    {
        name: 'two values from outside that each pass exchanges',
        source: `{ let mut a = "a"
 let mut b = "b"
 for i in 0..3 { let mut saved = a
  a := b
  b := saved }
 (a, b) }`,
        expected: ['b', 'a'],
    },
    {
        name: 'a caught throw, which sees what the pass did before it',
        source: `{ let mut text = ""
 let mut count = 0
 let caught = try { for i in 0..5 { text := "\${dup(~text)}\${i}"
   count := dup(~count) + i
   if i == 2 { throw Stop(i) } else { () } }
   0 } catch { Stop(i) -> i }
 (text, count, caught) }`,
        expected: ['012', 3, 2],
    },
    {
        name: 'a function that calls itself in a loop, and then last of all',
        source: `fn walk(n: Int, accum: Int) {
  if n == 0 { dup(accum) } else { let mut next = dup(accum)
   for i in 0..2 { next := walk(0, dup(~next) + i) }
   walk(n - 1, next) } }
walk(100, 0)`,
        expected: 100,
    },
    {
        name: 'a value with one case, in a box that a pass may replace',
        source: `type W = [W(String, List(W))]
fn f(mut w: W, n: Int) { let mut s = ""
 for i in 0..n { match ~w { W.W(t, kids) -> { t = "\${dup(~t)}\${i}"
    kids = [W.W("k", []), ...dup(~kids)] } }
  if i == 1 { w = W.W("new", []) } else { () } }
 match ~w { W.W(t, kids) -> { for ~k in ~kids { match ~k { W.W(u, _) -> { s = "\${dup(~s)}\${dup(~u)}" } } }
    s = "\${dup(~s)}\${dup(~t)}" } }
 s }
(f(W.W("a", []), 4), f(W.W("a", []), 1), f(W.W("a", []), 0))`,
        expected: ['kknew23', 'ka0', 'a'],
    },
    {
        name: 'a boxed record with a field that is empty as each pass starts',
        source: `type W = {s: String, l: List(W)}
fn eat(mut s: String) { "\${s}." }
fn f(mut w: W, n: Int) { let mut o = eat(w.s)
 for i in 0..n { w.s = "x\${i}"
   w.l = [W.{s: "k", l: []}, ...dup(~w.l)]
   o = "\${dup(~o)}\${eat(w.s)}" }
 w.s = "end"
 (o, w) }
{ let (o, w) = f(W.{s: "a", l: []}, 3)
  let mut c = 0
  for x in w.l { c = dup(~c) + 1 }
 (o, w.s, c) }`,
        expected: ['a.x0.x1.x2.', 'end', 3],
    },
    {
        name: 'an option that a pass matches through a lens and replaces',
        source: `fn f(mut ~o: mut ~Option(String), n: Int) { for i in 0..n { match ~o { Some(s) -> { s = "\${dup(~s)}\${i}" }
   None -> { () } }
   if i == 2 { o = Some("r") } else { () } } }
{ let mut o = Some("a")
 f(~o, 2)
 let mut p = Some("a")
 f(~p, 5)
 let mut q = None
 f(~q, 2)
 (o, p, q) }`,
        expected: [
            { kind: 'variant', name: 'Some', items: ['a01'] },
            { kind: 'variant', name: 'Some', items: ['r34'] },
            { kind: 'variant', name: 'None', items: [] },
        ],
    },
    {
        name: 'a returned lens, whose cleanup has loops over what is around it',
        source: `type R = {l: List(String), n: Int}
fn at(mut ~r: mut ~R, by) ~{ lens held <- dup(~r.n)
  for mut ~s in ~r.l { s = "\${dup(~s)}\${dup(~held)}" }
  for i in 0..by { r.n = dup(~r.n) + dup(~held) } }
{ let mut r = R.{l: ["a", "b"], n: 1}
  { let h = ~at(~r, 3)
    h = dup(~h) + 4 }
  (dup(~r.l), dup(~r.n)) }`,
        expected: [['a5', 'b5'], 16],
    },
    {
        name: 'a loop in a function that gives a lens',
        source: `fn pick(mut ~v: mut ~Vector(Int), n: Int) ~{ let k = { let mut k = 0
  for i in 0..n { k = i + 0 }
  dup(~k) + 0 }
  v[k] }
{ let mut v = [:1, 2, 3:]
  let r = try { pick(~v, 2) := 9 } catch { IndexOutOfBounds(_) -> 0 }
  (r, dup(~v[1])) }`,
        expected: [2, 9],
    },
    {
        name: 'records in fields of a lens, which passes exchange',
        source: `type P = {x: Int, name: String}
fn go(mut ~p: mut ~{a: P, b: P}, n: Int) { for i in 0..n { let mut t = p.a
   p.a = p.b
   t.x = dup(~t.x) + i
   p.b = t } }
{ let mut p = {a: P.{x: 1, name: "one"}, b: P.{x: 10, name: "ten"}}
  go(~p, 3)
  (dup(~p.a.x), dup(~p.a.name), dup(~p.b.x), dup(~p.b.name)) }`,
        expected: [11, 'ten', 3, 'one'],
    },
    {
        name: 'elements that are unit',
        source: `{ let mut n = 0
 for x in [(), ()] { n = dup(~n) + 1 }
 for mut x in [(), ()] { n = dup(~n) + 1 }
 for x in [:(), ():] { n = dup(~n) + 1 }
 for mut x in [:(), ():] { n = dup(~n) + 1 }
 let mut l = [(), ()]
 for mut ~x in ~l { x = ()
  n = dup(~n) + 1 }
 n }`,
        expected: 10,
    },
    {
        name: 'functions in a list, each replaced by one that keeps it',
        source: `{ let k = "k"
 let mut l = [fn (s: String) { "\${s}\${k}" }, fn (s: String) { "\${s}!" }]
 let mut o = ""
 for mut ~f in ~l { let g = dup(~f)
   o = g(o)
   f = fn (s: String) { "\${g(s)}2" } }
 for f in l { o = f(o) }
 o }`,
        expected: 'k!k2!2',
    },
    {
        name: 'a lens that inner loops pass on whole',
        source: `type P = {x: String, y: Option(String)}
fn put(mut ~p: mut ~P, i: Int) { p.x = "\${dup(~p.x)}\${i}"
  match ~p.y { Some(s) -> { s = "\${dup(~s)}-" }
   None -> { () } } }
fn go(mut ~p: mut ~P, n: Int) { for i in 0..n { for j in 0..2 { put(~p, i * 10 + j) }
   if i == 1 { p.y = Some("z") } else { () } } }
{ let mut p = P.{x: "", y: None}
  go(~p, 3)
  p2(~p) }
fn p2(~p: ~P) { (dup(~p.x), dup(~p.y)) }`,
        expected: ['0110112021', { kind: 'variant', name: 'Some', items: ['z--'] }],
    },
    {
        name: 'a `try` around a loop and one in it, with owned values in both',
        source: `fn f(mut l: List(String), mut ~log: mut ~String) { let mut held = "h"
  try { for mut s in l { let old = held
     if dup(~s) == "x" { throw Bad(old, s) } else { held = "\${old}\${dup(~s)}" }
     log = "\${dup(~log)}\${try { if dup(~s) == "b" { throw Oops("o") } else { "n" } } catch { Oops(o) -> o }}" }
   held } catch { Bad(a, b) -> "\${a}/\${b}" } }
{ let mut log = ""
  let a = f(["a", "b"], ~log)
  let b = f(["a", "x", "c"], ~log)
  (a, b, log) }`,
        expected: ['hab', 'ha/x', 'non'],
    },
    {
        name: 'range bounds run once in order, even for an empty range',
        source: `fn bound(mut ~order: mut ~Int, digit: Int, value: Int) {
    order := dup(~order) * 10 + digit
    value
}
fn digits(mut ~result: mut ~Int, i: Int, end: Int) {
    if i < end {
        result := dup(~result) * 10 + i
        digits(~result, i + 1, end)
    } else { () }
}
{
    let mut order = 0
    let mut value = 0
    for i in bound(~order, 1, 2)..bound(~order, 2, 5) {
        value := dup(~value) * 10 + i
    }
    for i in bound(~order, 3, 4)..bound(~order, 4, 2) {
        value := i + 0
    }
    let mut recursed = 0
    digits(~recursed, 2, 5)
    (value, recursed, order)
}`,
        expected: [234, 234, 1234],
    },
    {
        name: 'a nested loop in a match visits the elements of a slice',
        source: `{
    let mut values = [:10, 20, 30, 40:]
    for i in 0..3 {
        match i {
            1 -> for mut ~item in ~Vector.slice(~values, 1, 3) { item := dup(~item) + i }
            _ -> ()
        }
    }
    let mut sum = 0
    for ~item in ~values { sum := dup(~sum) + dup(~item) }
    (sum, dup(~values[0]), dup(~values[1]), dup(~values[2]), dup(~values[3]))
}`,
        expected: [102, 10, 21, 31, 40],
    },
    {
        name: 'a throw restores the element and vector loans before the catch',
        source: `fn visit(mut ~values: mut ~Vector(Int), i: Int, end: Int) {
    if i < end {
        let n = {
            let item = ~values[i]
            let n = dup(~item)
            item := n + 10
            n
        }
        if n == 2 { throw Stop(n) } else { visit(~values, i + 1, end) }
    } else { () }
}
{
    let mut values = [:1, 2, 3:]
    let caught = try {
        for mut ~item in ~values {
            let n = dup(~item)
            item := n + 10
            if n == 2 { throw Stop(n) } else { () }
        }
        0
    } catch { Stop(n) -> n }
    let mut recursed = [:1, 2, 3:]
    let caughtRecursed = try {
        visit(~recursed, 0, 3)
        0
    } catch {
        Stop(n) -> n
        IndexOutOfBounds(_) -> -1
    }
    let loopResult = (caught, dup(~values[0]), dup(~values[1]), dup(~values[2]))
    let recursiveResult = (caughtRecursed, dup(~recursed[0]), dup(~recursed[1]), dup(~recursed[2]))
    (loopResult, recursiveResult)
}`,
        expected: [
            [2, 11, 12, 3],
            [2, 11, 12, 3],
        ],
    },
    {
        name: 'an element loop reads a shared vector',
        source: `{
    let values = [:1, 2, 3:]
    let mut sum = 0
    for ~item in ~values { sum := dup(~sum) + dup(~item) }
    (sum, Vector.size(~values))
}`,
        expected: [6, 3],
    },
    {
        name: 'a range held in a variable and walked twice',
        source: `fn f(r: Range) { let mut n = 0
 for i in r { for mut j in dup(~r) { n = dup(~n) * 10 + i * j } }
 n }
f(1..3)`,
        expected: 1224,
    },
    {
        name: 'a walker beside a loop over a range',
        source: `${tree}type Bag = {items: Tree, name: String}
impl Bag { fn walkShared(b: Bag, mut ~env, ~view, visit) { Tree.walkShared(b.items, ~env, ~view, visit) }
  fn walk(~b: ~Bag, mut ~env, ~view, visit) { for x in 0..2 { () }
    Tree.walk(~b.items, ~env, ~view, visit) } }
fn f(b: Bag) { let mut n = 0
 for x in b { n = dup(~n) + x }
 for ~x in ~b { n = dup(~n) + dup(~x) }
 n }
f(Bag.{items: t3(), name: "x"})`,
        expected: 12,
    },
    {
        name: 'a slice, and a pattern over elements that are tuples',
        source: `fn f(mut ~v: mut ~Vector(String), n: Int) { for mut ~s in ~Vector.slice(~v, 0, n) { let old = s
   s = "\${old}\${n}" } }
{ let mut v = [:"a", "b", "c":]
  let r = try { f(~v, 2)
     1 } catch { InvalidSlice(_) -> 0 }
  let mut o = ""
  for ~s in ~v { o = "\${dup(~o)}\${dup(~s)}," }
  let w = [:(1, 2), (3, 4):]
  for ~(a, b) in ~w { o = "\${dup(~o)}\${dup(~a)}\${dup(~b)}" }
  (r, o) }`,
        expected: [1, 'a2,b2,c,1234'],
    },
    {
        name: 'a lens on a vector whose element type is inferred',
        source: `fn f(mut ~v) { for mut ~x in ~v { x = dup(~x) + 1 }
 Vector.size(~v) }
fn g(mut ~v) { let n = Vector.size(~v)
 for mut ~x in ~v { x = n + 0 }  }
{ let mut v = [:1, 2:]
 g(~v)
 let mut n = 0
 for ~x in ~v { n = dup(~n) * 10 + dup(~x) }
 n }`,
        expected: 22,
    },
    {
        name: 'a throw after an outer value was moved',
        source: `fn f(n: Int) { let mut a = "a"
  let r = try { for i in 0..n { let mut c = a
       if i == 2 { throw Stop("\${c}!") } else { a = "\${c}\${i}" } }
     "end" } catch { Stop(s) -> s }
  r }
(f(2), f(5))`,
        expected: ['end', 'a01!'],
    },
    {
        name: 'loops in the cleanup of a lens',
        source: `${tree}fn say(text) { try { print(text) } catch { IoError(_) -> () } }
fn opened(k: Int) ~{ lens held <- 1
  let mut o = ""
  for i in 0..3 { o = "\${dup(~o)}\${i * k}" }
  for x in t3() { o = "\${dup(~o)}\${x + k}" }
  say("\${o} \${held}") }
{ let h = ~opened(2)
  h = 5
  1 }`,
        expected: 1,
        output: '024345 5\n',
    },
    {
        name: 'a cleanup whose loops use what is around the lens',
        source: `${tree}fn f(t: Tree) { let mut log = ""
  let mut n = 0
  { let h = ~{ lens held <- 1
       for x in t { n = dup(~n) + x * dup(~held) }
       for i in 0..2 { log = "\${dup(~log)}\${i}" } }
    h = 10 }
  (n, log) }
f(t3())`,
        expected: [60, '01'],
    },
    {
        name: 'the lens on an element, under another name, in inner loops of both kinds',
        source: `${tree}fn f(mut ~t: mut ~Tree, u: Tree) { for mut ~x in ~t { let a = ~x
    for y in u { a = dup(~a) + y }
    for i in 0..2 { a = dup(~a) + i
       for y in u { x2(~a, y) } } } }
fn x2(mut ~a: mut ~Int, y: Int) { a = dup(~a) + y * 100 }
{ let mut t = t3()
  f(~t, t3())
  let mut o = 0
  for ~x in ~t { o = dup(~o) + dup(~x) }
  o }`,
        expected: 3627,
    },
    {
        name: 'an element that an inner loop takes and puts back',
        source: `${tree}fn f(mut ~v: mut ~Vector(String), t: Tree) { for mut ~s in ~v { for x in t { if x > 1 { let old = s
     s = "\${old}\${x}" } else { () } } } }
{ let mut v = [:"a", "b":]
  f(~v, t3())
  let mut o = ""
  for ~s in ~v { o = "\${dup(~o)}\${dup(~s)}" }
  o }`,
        expected: 'a23b23',
    },
    {
        name: 'an empty range, and a body whose value is dropped',
        source: `{ let mut n = 0
 for i in 3..1 { n = 9 }
 for _ in 0..3 { n = dup(~n) + 1 
   "dropped" }
 n }`,
        expected: 3,
    },
    {
        name: 'the elements of a vector, shared and taken',
        source: `{ let v = [:"a", "b", "c":]
 let mut o = ""
 for x in v { o = "\${dup(~o)}\${x}" }
 for x in v { o = "\${dup(~o)}\${x}" }
 for mut x in [:[1], [2, 3], []:] { x = [0, ...x]
   for y in x { o = "\${dup(~o)}\${y}" } }
 for x in dup(~v) { for mut y in [:dup(~x), dup(~x):] { o = "\${dup(~o)}\${y}" } }
 (o, Vector.size(~v)) }`,
        expected: ['abcabc010230aabbcc', 3],
    },
    {
        name: 'the elements of a list, with each header',
        source: `fn f(xs: List(String), mut ys: List(String)) { let mut o = ""
 for x in xs { o = "\${dup(~o)}\${x}" }
 for mut ~y in ~ys { let old = y
   y = "\${old}!" }
 for ~x in ~xs { o = "\${dup(~o)}\${dup(~x)}" }
 for ~y in ~ys { o = "\${dup(~o)}\${dup(~y)}" }
 for mut y in ys { y = "\${dup(~y)}?"
   o = "\${dup(~o)}\${y}" }
 (o, xs) }
f(["a", "b"], ["c", "d"])`,
        expected: ['ababc!d!c!?d!?', ['a', 'b']],
    },
    {
        name: 'sources with no elements',
        source: `fn f(v: Vector(Int), mut l: List(Int)) { let mut n = 0
 for x in v { n = x + 1 }
 for ~x in ~v { n = dup(~x) }
 for ~x in ~l { n = dup(~x) }
 for mut ~x in ~l { x = 3 }
 for x in dup(~l) { n = x + 1 }
 for mut x in dup(~v) { n = x }
 for mut x in l { n = x }
 n }
f([::], [])`,
        expected: 0,
    },
    {
        name: 'a pattern over the elements, and a list inside each',
        source: `{ let mut o = ""
 let mut l = [(1, ["a"]), (2, ["b", "c"])]
 for mut ~(n, names) in ~l { n = dup(~n) * 10
   for mut ~s in ~names { s = "\${dup(~s)}\${dup(~n)}" } }
 for (n, names) in dup(~l) { for s in names { o = "\${dup(~o)}\${n}\${s} " } }
 for mut (_, names) in l { for mut s in names { o = "\${dup(~o)}\${s}" } }
 let v = [:(1, "x"), (2, "y"):]
 for ~(_, b) in ~v { o = "\${dup(~o)}\${dup(~b)}" }
 o }`,
        expected: '10a10 20b20 20c20 a10b20c20xy',
    },
    {
        name: 'a throw part way through a list, keeping what was written',
        source: `fn f(mut ~l: mut ~List(String)) { for mut ~s in ~l { s = "\${dup(~s)}1"
   if dup(~s) == "b1" { throw Stop } else { () } } }
{ let mut l = ["a", "b", "c"]
  let c = try { f(~l)
    0 } catch { Stop -> 1 }
  (c, l) }`,
        expected: [1, ['a1', 'b1', 'c']],
    },
    {
        name: 'a throw part way that drops the elements not yet taken',
        source: `fn f(mut v: Vector(String), mut l: List(String)) { let mut o = ""
  let a = try { for mut s in v { if dup(~s) == "b" { throw Stop(s) } else { o = "\${dup(~o)}\${s}" } }
     "end" } catch { Stop(s) -> s }
  let b = try { for mut s in l { if dup(~s) == "d" { throw Stop(s) } else { o = "\${dup(~o)}\${s}" } }
     "end" } catch { Stop(s) -> s }
  let c = try { for s in [:"p", "q", "r":] { if s == "q" { throw Stop(s) } else { () } }
     "end" } catch { Stop(s) -> s }
  (a, b, c, o) }
f([:"a", "b", "c":], ["x", "d", "y"])`,
        expected: ['b', 'd', 'q', 'ax'],
    },
    {
        name: 'bodies that always throw, over sources with and without elements',
        source: `fn f(c: List(Int), mut v: List(Int)) { for x in c { throw Stop(x) }
 for ~x in ~v { throw Stop(dup(~x)) }
 for mut x in v { throw Stop(x) }
 for x in [:4:] { throw Stop(x) } }
fn g(c: List(Int), mut v: List(Int)) { try { f(c, v)
 0 } catch { Stop(n) -> n } }
(g([], []), g([1], []), g([], [2]))`,
        expected: [4, 1, 2],
    },
    {
        name: 'linear elements, taken out of a vector and a list',
        source: `type linear Ticket = Int
impl Ticket { fn redeem(mut Ticket.(n)) n }
{ let mut n = 0
 for mut t in [:Ticket.(1), Ticket.(2), Ticket.(3):] { n = dup(~n) * 10 + Ticket.redeem(t) }
 for mut t in [Ticket.(4), Ticket.(5)] { n = dup(~n) * 10 + Ticket.redeem(t) }
 n }`,
        expected: 12345,
    },
    {
        name: 'elements that are functions',
        source: `{ let k = 3
 let mut n = 0
 for f in [:fn (x: Int) { x + k }, fn (x: Int) { x * k }:] { n = dup(~n) + f(10) }
 for f in [fn (x: Int) { x - k }] { n = dup(~n) + f(10) }
 n }`,
        expected: 50,
    },
    {
        name: 'an element moved out of its list and put back, and a lens made of two lists',
        source: `{ let mut l = [["a"], ["b", "c"]]
 for mut ~x in ~l { let mut old = x
   x = ["z", ...old] }
 let mut a = ["p"]
 for mut ~x in ~[a, ...l] { let mut old = x
   x = ["y", ...old] }
 (a, l) }`,
        expected: [
            ['y', 'p'],
            [
                ['y', 'z', 'a'],
                ['y', 'z', 'b', 'c'],
            ],
        ],
    },
    {
        name: 'a generic function, given each built-in source and a type of the user',
        source: `${tree}fn total(c) { let mut n = 0
 for x in c { n = dup(~n) * 10 + x }
 n }
fn again(c) { total(c) }
fn joined(mut c) { let mut o = ""
 for mut x in c { o = "\${dup(~o)}\${x}," }
 o }
(again(1..4), again([:4, 5:]), again([6, 7]), again(t3()),
 joined(1..3), joined([:"a", "b":]), joined(["c"]))`,
        expected: [123, 45, 67, 123, '1,2,', 'a,b,', 'c,'],
    },
    {
        name: 'a generic function that borrows a vector and a list, twice over',
        source: `${tree}fn grow(mut ~c, by) { let mut log = ""
 for mut ~x in ~c { x = dup(~x) + by
   log = "\${dup(~log)}\${dup(~x)}." }
 let mut n = 0
 for ~x in ~c { n = dup(~n) * 100 + dup(~x) }
 (n, log) }
{ let mut v = [:1, 2:]
 let mut l = [3, 4]
 let mut t = t3()
 let a = grow(~v, 10)
 let b = grow(~l, 20)
 let c = grow(~t, 30)
 (a, b, c, v, l) }`,
        expected: [
            [1112, '11.12.'],
            [2324, '23.24.'],
            [313233, '31.32.33.'],
            [11, 12],
            [23, 24],
        ],
    },
    {
        name: 'a written clause, and a throw through it',
        source: `find :: (c, Int) ={[Found(Int), ...e]}> () where [c.walkShared : (c, mut ~env, ~view, (Int, mut ~env, ~view) ={[Found(Int), ...e]}> mut ()) ={[Found(Int), ...e]}> mut ()]
fn find(c, at) { for x in c { if x > at { throw Found(x) } else { () } } }
fn first(c, at) { try { find(c, at)
  0 } catch { Found(x) -> x } }
(first([:1, 5, 9:], 3), first([2, 8], 3), first(0..10, 3), first(0..2, 3))`,
        expected: [5, 8, 4, 0],
    },
    {
        name: 'walkers that hand on to those of a vector and a list',
        source: `type Bag(a) = {items: Vector(a), more: List(a)}
impl Bag {
 fn walkOwned(mut b: Bag(a), mut ~env, ~view, visit) { let mut Bag.{items, more} = b
   Vector.walkOwned(items, ~env, ~view, visit)
   List.walkOwned(more, ~env, ~view, visit) }
 fn walkMut(mut ~b: mut ~Bag(a), mut ~env, ~view, visit) {
   Vector.walkMut(~b.items, ~env, ~view, visit)
   for mut ~x in ~b.more { visit(~x, ~env, ~view) } } }
{ let mut b = Bag.{items: [:1, 2:], more: [3]}
 let mut o = ""
 for mut ~x in ~b { x = dup(~x) + 1 }
 for mut x in b { o = "\${dup(~o)}\${x}" }
 Range.walkShared(7..9, ~o, ~(), fn (x, mut ~o, ~_) { o = "\${dup(~o)}\${x}"
   () })
 o }`,
        expected: '23478',
    },
    {
        name: 'numbers that bounds and passes read, which their places keep',
        source: `type R = {n: Int, name: String}
fn f(mut n: Int, mut r: R) {
    let mut sum = 0
    for i in 0..n { sum = sum + i + n }
    for i in 0..r.n { for j in i..n { sum = sum + r.n } }
    (sum, n, r)
}
fn every(mut ~v: mut ~Vector(Int), mut ~l: mut ~List(Float)) {
    let mut n = 0
    for ~x in ~v { n = n + x * x }
    for mut ~x in ~v { x = x + n }
    for mut ~x in ~l { x = x + x }
    for mut x in dup(~v) { n = n + x + x }
    n
}
{ let mut v = [:1, 2:]
  let mut l = [0.5, 1.5]
  (f(4, R.{n: 2, name: "r"}), every(~v, ~l), v, l) }`,
        expected: [[36, 4, { kind: 'variant', name: 'R', items: [[2, 'r']] }], 31, [6, 7], [1, 3]],
    },
    {
        name: 'numbers whose type is learned after the loop, and values that stay generic',
        source: `fn number(mut n, l) { let mut log = ""
 let first = n
 for x in l { let a = n
   n = x
   log = "\${dup(~log)}\${a}," }
 (n + first, log) }
fn kept(mut n, m) { let a = n
 for x in 0..2 { n = dup(m)
   let b = n
   () }
 a }
fn both(mut n, c: Bool) { for i in 0..3 { if c { let a = n
   () } else { n = n + 1 } }
 n }
(number(1, [2, 3]), number(0.5, [1.5]), kept(1, 2), kept("s", "t"), both(5, true), both(5, false))`,
        expected: [[4, '1,2,'], [2, '0.5,'], 1, 's', 5, 8],
    },
    {
        name: 'closures and old numbers in the passes of a range and a list',
        source: `{ let mut n = 1
  let mut log = ""
  for i in 0..3 { fn add(y: Int) { n + y }
    let old = (n := add(i))
    log = "\${dup(~log)}\${old}," }
  for x in [10, 20] { fn twice() { n * 2 }
    n := twice() + x }
  (n, log) }`,
        expected: [56, '1,1,2,'],
    },
    {
        name: 'loops over built-in sources in arms with several patterns',
        source: `type V = [A(List(Int), String), B(String, List(Int)), C]
fn change(mut ~v: mut ~V, by: Int) {
    let mut log = ""
    match ~v {
        V.A(xs, s) | V.B(s, xs) -> {
            for mut ~x in ~xs { x = x + by
              for i in 0..2 { log = "\${dup(~log)}\${x + i}" } }
            for ~x in ~xs { s = "\${dup(~s)}\${x}" }
        }
        V.C -> ()
    }
    log
}
fn read(v: V) { match v {
    V.A(xs, s) | V.B(s, xs) -> { let mut o = dup(s)
      for x in xs { o = "\${dup(~o)}.\${x}" }
      o }
    V.C -> "c"
} }
fn count(e) {
    let mut n = 0
    for i in 0..4 {
        let part = try {
            if i == 1 { throw Low(i) } else if i == 2 { throw High(i, "h") } else { i }
        } catch {
            Low(k) | High(k, _) -> {
                let mut m = 0
                for j in 0..k { m = m + j + e }
                m
            }
        }
        n = n + part
    }
    n
}
{ let mut a = V.A([1, 2], "a")
  let mut b = V.B("b", [3])
  let logs = (change(~a, 1), change(~b, 2))
  (logs, read(a), read(b), read(V.C), count(10)) }`,
        expected: [['2334', '56'], 'a23.2.3', 'b5.5', 'c', 34],
    },
];

export const cancelledBuiltInLoop = {
    source: `fn say(text) { try { print(text) } catch { IoError(_) -> () } }
fn openVector() ~{
    lens held <- [:1, 2:]
    let first = try { dup(~held[0]) } catch { IndexOutOfBounds(_) -> 0 }
    say("close vector \${first}")
}
fn openPass() ~{
    lens held <- "pass"
    say("close \${held}")
}
fn job(ready) {
    for mut ~item in ~openVector() {
        let pass = ~openPass()
        item := dup(~item) + 10
        chanSend(ready, 1)
        sleep(100000)
        say("not reached")
    }
}
{
    let ready = chanNew()
    let task = ~async job(ready)
    let _ = chanRecv(ready) + 1
    Task.cancel(~task)
    say("after")
    1
}`,
    expected: 1,
    output: 'close pass\nclose vector 11\nafter\n',
};

export const cancelledWalkerLoop = {
    source: `${tree}fn say(text) { try { print(text) } catch { IoError(_) -> () } }
fn openPass(x: Int) ~{ lens held <- "pass"
 say("close \${x} \${held}") }
fn job(ready, t: Tree) {
    let mut n = 0
    for x in t { let pass = ~openPass(x)
       n = x + 0
       chanSend(ready, 1)
       sleep(100000)
       say("not reached") }
}
{ let mk = t3()
 let ready = chanNew()
  let task = ~async job(ready, mk)
  let _ = chanRecv(ready) + 1
  Task.cancel(~task)
  say("after")
  1 }`,
    expected: 1,
    output: 'close 1 pass\nafter\n',
};

/** Built-in loops of `n` passes, for a length that no recursion on the stack would reach. */
export const longLoops = (n: number) => [
    {
        // The three shapes that kept a recursive pass from being a loop in C.
        name: 'a lens on a nominal record, a written `mut ~Int`, and a record copied out',
        source: `type Rock = {x: Int, y: Int}
fn shift(mut ~rock: mut ~Rock, mut ~sum: mut ~Int, ~rocks: ~Vector(Rock)) {
    for i in 0..Vector.size(~rocks) {
        let mut copy = dup(~rocks[i])
        rock.x := dup(~rock.x) + dup(~copy.x)
        sum := dup(~sum) + dup(~copy.y)
    }
    for ~r in ~rocks { sum := dup(~sum) + dup(~r.x) }
}
{
    let rocks = Vector.array(${n}, Rock.{x: 2, y: 3})
    let mut rock = Rock.{x: 1, y: 0}
    let mut sum = 0
    shift(~rock, ~sum, ~rocks)
    (dup(~rock.x), sum)
}`,
        expected: [2 * n + 1, 5 * n],
    },
    {
        name: 'a function that ends by calling itself, after a loop that calls it too',
        source: `fn walk(n: Int, accum: Int) {
    if n == 0 { dup(accum) } else {
        let mut next = dup(accum)
        for i in 0..2 { next := walk(0, dup(~next) + i) }
        walk(n - 1, next)
    }
}
walk(${n}, 0)`,
        expected: n,
    },
];
