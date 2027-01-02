/**
 * Read-only lenses (`~A` in dual mode) of shared values: a plain `let` or parameter, a pattern
 * name, a part of one, or a constant. Such a lens borrows nothing, so any number of them may be
 * open at once and the value can still be read by name. Nothing is ever written through one,
 * not even what it read, since other holders of the value could see it.
 */
import { describe, expect, it } from 'bun:test';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { runWasm } from '../src/backends/wasm/run.ts';
import { cTestTarget } from './backend/test-target.ts';
import { goTarget } from '../src/backend/target.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { nestedBlocks, type Instruction, type IRBlock } from '../src/typed-ir/typed-ir.ts';
import type { SemanticType } from '../src/core/semantic.ts';
import { checkedEntry } from './backend/checked-entry.ts';
import {
    checkSource,
    compileSource,
    compileTs,
    compileWasmSource,
} from './backend/checked-source.ts';
import { checkProgram, MemoryModuleHost } from './module-check.ts';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import { referenceRun } from './backend/reference-run.ts';

const dual = (body: string) => `${body}\n`;

/** The first diagnostic a program gets, or `ok`. */
function outcome(source: string, mode: 'dual' | 'pure' = 'dual') {
    try {
        checkSource(source, { pure: mode === 'pure' });
        return { code: 'ok', message: '' };
    } catch (error) {
        const found = (error as { diagnostics?: { code: string; message: string }[] }).diagnostics;
        if (!found?.length) throw error;
        return { code: found[0]!.code, message: found[0]!.message };
    }
}

const state = `type Load = [Full(Vector(Int)), Empty]
alias State = {n: Int, v: Vector(Int), load: Load, name: String}
fn draw(~s: ~State): Int { dup(~s.n) + Vector.size(~s.v) + dup(~s.v[0]) }
fn held(~s: ~State): Int { match ~s.load { Load.Full(v) -> dup(~v[0])
  Empty -> 0 } }
fn both(~a: ~State, ~b: ~State): Int { 10 * draw(~a) + draw(~b) }
fn step(mut ~s: mut ~State) { s.n = dup(~s.n) + 1
  s.v[0] := 7 }
`;
const made = `{n: 1, v: [:1, 2:], load: Load.Full([:3, 4:]), name: "hi"}`;

/** Programs that check and run, with what they give. */
const accepted: { name: string; source: string; expected: unknown }[] = [
    {
        name: 'one reader of shared and mutable state',
        source: `${state}{ let shared = ${made}
  let mut state = dup(shared)
  let before = (draw(~shared), draw(~state))
  step(~state)
  (before, draw(~shared), draw(~state), held(~shared), held(~state)) }`,
        expected: [[4, 4], 4, 11, 3, 3],
    },
    {
        name: 'many views of one value at once',
        source: `${state}{ let s = ${made}
  let view = ~s
  let part = ~s.v
  let item = ~part[1]
  let {v, name} = ~view
  (both(~s, ~s), both(~view, ~s), dup(~item) + dup(~s.v[1]), Vector.size(~v), dup(~name),
    dup(~item), s.name) }`,
        expected: [44, 44, 4, 2, 'hi', 2, 'hi'],
    },
    {
        name: 'reads of the value and of an alias of it during and after a borrow',
        source: `${state}fn look(~s: ~State, whole: State, n: Int): Int { draw(~s) + draw(~whole) + n }
{ let s = ${made}
  let other = s
  let during = look(~s, s, other.n)
  let inside = match ~s.load {
    Load.Full(v) -> Vector.size(~v) + draw(~s) + draw(~other) + s.n + (match other.load {
      Full(w) -> w[1]
      Empty -> 0
    })
    Empty -> 0
  }
  (during, inside, s, other.v[1], held(~other)) }`,
        expected: [
            9,
            15,
            [{ kind: 'variant', name: 'Full', items: [[3, 4]] }, 1, 'hi', [1, 2]],
            2,
            3,
        ],
    },
    {
        name: 'plain parameters, pattern names and parts of them',
        source: `${state}fn size(~v: ~Vector(Int)): Int { Vector.size(~v) }
fn param(s: State): Int { let {v, load} = s
  match load {
    Full(w) -> size(~w) + size(~v) + size(~s.v)
    Empty -> 0
  } }
fn pair((a, b): (Vector(Int), Int)): Int { size(~a) + dup(~b) }
{ let s = ${made}
  (param(s), pair(([:1, 2, 3:], 4)), param(s)) }`,
        expected: [6, 7, 6],
    },
    {
        name: 'strings, numbers and generic readers',
        source: `fn text(~s: ~String): String { "<\${dup(~s)}>" }
fn copy(~x: ~a) { dup(~x) }
{ let s = "abc"
  let n = 3
  let mut c = copy(~s)
  c := "changed"
  (text(~s), copy(~n), copy(~s), c, s) }`,
        expected: ['<abc>', 3, 'abc', 'changed', 'abc'],
    },
    {
        name: 'a list and a tree, matched as they are borrowed',
        source: `type Tree = [Leaf(Int), Node(Tree, Tree)]
fn sum(~t: ~Tree): Int { match ~t {
  Tree.Leaf(n) -> dup(~n)
  Node(l, r) -> sum(~l) + sum(~r)
} }
fn total(~xs: ~List(Int)): Int { match ~xs {
  [] -> 0
  [x, ...rest] -> dup(~x) + total(~rest)
} }
fn mirror(t: Tree): Tree { match t {
  Tree.Leaf(n) -> Tree.Leaf(n)
  Node(l, r) -> Tree.Node(mirror(r), mirror(l))
} }
{ let t = Tree.Node(Tree.Node(Tree.Leaf(1), Tree.Leaf(2)), Tree.Leaf(3))
  let xs = [1, 2, 3]
  let m = mirror(t)
  (sum(~t), sum(~m), sum(~t), total(~xs), total(~xs), xs) }`,
        expected: [6, 6, 6, 6, 6, [1, 2, 3]],
    },
    {
        name: 'nested borrowed matches that read what they match',
        source: `type In = [In(Vector(Int)), No]
type Out = [Out(In, Int), None]
fn look(~o: ~Out): Int { match ~o {
  Out.Out(i, n) -> match ~i {
    In.In(v) -> Vector.size(~v) + dup(~n)
    No -> dup(~n)
  }
  None -> 0
} }
{ let o = Out.Out(In.In([:1, 2, 3:]), 5)
  let direct = match ~o {
    Out.Out(i, n) -> match ~i {
      In.In(v) -> 100 * dup(~v[2]) + look(~o) + dup(~n)
      No -> 0
    }
    None -> 0
  }
  (look(~o), direct, look(~o)) }`,
        expected: [8, 313, 8],
    },
    {
        name: 'a reader used as a writer, beside calls of it on shared values',
        source: `${state}fn write(h: (mut ~State) => Int, mut ~s: mut ~State): Int { h(~s) }
fn read(h: (~State) => Int, ~s: ~State): Int { h(~s) }
fn any(h, s: State): Int { h(~s) }
fn each(hs: List((~State) => Int), ~s: ~State): Int { match hs {
  [] -> 0
  [h, ...rest] -> h(~s) + each(rest, ~s)
} }
{ let shared = ${made}
  let mut state = dup(shared)
  let a = write(draw, ~state)
  step(~state)
  (a, write(draw, ~state), read(draw, ~shared), read(draw, ~state), any(held, shared),
    each([draw, held], ~shared), each([draw, held], ~state), draw(~shared)) }`,
        expected: [4, 11, 4, 11, 3, 7, 14, 4],
    },
    {
        name: 'functions that give a read-only lens of what they take',
        source: `${state}fn items(~s: ~State): ~Vector(Int) { ~s.v }
fn first(~s: ~State): ~Int { ~s.v[0] }
fn whole(~s: ~State): ~State { ~s }
{ let s = ${made}
  let v = ~items(~s)
  let w = ~items(~whole(~s))
  let x = ~first(~s)
  (Vector.size(~v) + Vector.size(~w), dup(~x), dup(~first(~s)), draw(~whole(~s)), dup(~v[1]), s.v) }`,
        expected: [4, 1, 1, 4, 2, [1, 2]],
    },
    {
        name: 'a lens chosen between shared values, or a shared and a mutable one',
        source: `${state}fn size(~v: ~Vector(Int)): Int { Vector.size(~v) }
fn choose(c: Bool, a: Vector(Int), mut ~b: mut ~Vector(Int)): Int {
  let l = ~{match c {true -> a; false -> b}}
  size(~l) + dup(~l[0])
}
{ let a = [:1, 2:]
  let c = [:5:]
  let mut b = [:9, 9, 9:]
  let one = ~{match true {true -> a; false -> c}}
  let two = ~{match false {true -> a; false -> c}}
  let seen = (size(~one), size(~two), size(~one), dup(~two[0]))
  (seen, choose(true, a, ~b), choose(false, a, ~b), a, b, c) }`,
        expected: [[2, 1, 2, 5], 3, 12, [1, 2], [9, 9, 9], [5]],
    },
    {
        // A lens of a union can be held as a tag and a pointer to each part, which a backend
        // turns into another form where the two can meet.
        name: 'lenses of a union built from parts of a shared value',
        source: `type Item = [A(String), B(String, Int), C]
alias Pair = (Item, (String, Int))
fn text(~x: ~Item): String { match ~x {
  Item.A(s) -> dup(~s)
  B(s, n) -> "\${dup(~s)}\${dup(~n)}"
  C -> "c"
} }
fn built(~(_, (s, n)): ~Pair): ~Item { ~Item.B(s, n) }
fn reads(~(p, _): ~Pair): ~Item { ~p }
fn whole(mut ~(p, _): mut ~Pair) { ~p }
fn either(c: Bool, ~(p, (s, n)): ~Pair): ~Item { ~{match c {true -> p; false -> Item.B(s, n)}} }
fn use(f: (~Pair) => ~Item, ~x: ~Pair): String { text(~f(~x)) }
fn uses(f: (mut ~Pair) => ~Item, mut ~x: mut ~Pair): String { text(~f(~x)) }
{ let x = (Item.B("q", 1), ("w", 2))
  let mut y = dup(x)
  let (_, (s, n)) = ~x
  let shared = "\${use(built, ~x)} \${use(reads, ~x)} \${text(~either(true, ~x))} \${text(~either(false, ~x))}"
  let changes = "\${uses(built, ~y)} \${uses(reads, ~y)} \${uses(whole, ~y)}"
  let (_, (word, _)) = x
  let (_, (_, number)) = y
  let chosen = ~either(false, ~x)
  let matched = match ~chosen { Item.B(_, k) -> dup(~k) + dup(~n)
    A(_) -> 0
    C -> 0 }
  (shared, changes, text(~Item.B(s, n)), word, number, matched, text(~chosen)) }`,
        expected: ['w2 q1 q1 w2', 'w2 q1 q1', 'w2', 'w', 2, 4, 'w2'],
    },
    {
        name: 'an error thrown while shared lenses are open',
        source: `${state}fn at(~v: ~Vector(Int), i: Int): Int { dup(~v[i]) }
fn safely(s: State, i: Int): Int {
  let view = ~s
  let item = ~view.v[0]
  try {
    match ~s.load {
      Load.Full(v) -> at(~v, i) + at(~s.v, i) + dup(~item)
      Empty -> 0
    }
  } catch { IndexOutOfBounds(_) -> 100 + draw(~s) + dup(~item) + at(~view.v, 1) }
}
{ let s = ${made}
  (safely(s, 1), safely(s, 9), safely(s, 0), draw(~s), s.v) }`,
        expected: [7, 107, 5, 4, [1, 2]],
    },
    {
        name: 'a closure that lends its own copy of a shared value',
        source: `${state}fn reader(s: State) { fn (n: Int) { draw(~s) + n } }
{ let s = ${made}
  let f = reader(s)
  let g = fn () { let view = ~s
    held(~view) + s.n }
  (f(1), f(2), g(), draw(~s), s.name) }`,
        expected: [5, 6, 4, 4, 'hi'],
    },
    {
        name: 'constants, and parts of them',
        source: `${state}const start = ${made}
const table = [:4, 5, 6:]
type Zoo = Int
impl Zoo { const names = ["a", "b"] }
fn count(~l: ~List(String)): Int { match ~l { [] -> 0
  [_, ...rest] -> 1 + count(~rest) } }
fn at(~v: ~Vector(Int), i: Int): Int { dup(~v[i]) }
{ let mut mine = dup(~table)
  mine[0] := 9
  let view = ~start
  let item = ~table[1]
  (draw(~start), both(~start, ~view), held(~start), at(~table, 2), dup(~item), dup(~start.v[1]),
    count(~Zoo.names), at(~mine, 0), at(~table, 0), Vector.size(~table)) }`,
        expected: [4, 44, 3, 6, 5, 2, 2, 9, 4, 3],
    },
    {
        name: 'a loop that hands on a lens of a shared local',
        source: `fn loop(~v: ~Vector(Int), n: Int): Int {
  if n == 0 { dup(~v[0]) } else {
    let next = [: dup(~v[0]) + n :]
    loop(~next, n - 1)
  }
}
{ let start = [:0:]
  (loop(~start, 5), start) }`,
        expected: [15, [0]],
    },
    {
        name: 'unions held by value and in boxes, nested patterns, callbacks and caught errors',
        source: `type Small = [P(Int, Int), Q(Float), R]
type Wrap = {s: Small, tag: String}
type Expr = [Num(Int), Add(Expr, Expr), Neg(Expr), Let(String, Expr)]
type Box(a) = [Box(a)]
fn weigh(~s: ~Small): Int { match ~s { Small.P(a, b) -> dup(~a) * dup(~b)
  Q(_) -> 1
  R -> 0 } }
fn eval(~e: ~Expr): Int { match ~e { Expr.Num(n) -> dup(~n)
  Add(l, r) -> eval(~l) + eval(~r)
  Neg(Num(n)) -> 0 - dup(~n)
  Neg(x) -> 0 - eval(~x)
  Let(name, body) -> eval(~body) + (if dup(~name) == "x" { 100 } else { 0 }) } }
fn depth(~e: ~Expr): Int { match ~e { Expr.Add(l, r) -> { let a = odd(~l)
    let b = odd(~r)
    if a > b { a + 1 } else { b + 1 } }
  _ -> 1 } }
fn odd(~e: ~Expr): Int { depth(~e) }
fn unbox(~b: ~Box(Vector(String))): String { match ~b { Box.Box(v) -> dup(~v[0]) } }
fn run(r: {f: (~Small) => Int, k: Int}, ~s: ~Small): Int { (r.f)(~s) + r.k }
fn arms(c: Bool, w: Wrap): Int {
  let x = if c { weigh(~w.s) } else { let q = ~w.s
    weigh(~q) + weigh(~w.s) }
  let y = match w.s { P(a, b) -> dup(~a) + weigh(~w.s) + { let u = (a, b)
      let (m, n) = ~u
      dup(~m) - dup(~n) }
    _ -> 7 }
  x * 100 + y + weigh(~w.s)
}
fn caught(v: Vector(Int)): Int { try { let a = ~v[0]
    let b = ~v[5]
    dup(~a) + dup(~b) } catch { IndexOutOfBounds(e) -> { let i = ~e.index
      dup(~i) * 10 + dup(~e.length) + dup(~v[1]) } } }
{ let w = Wrap.{s: Small.P(2, 3), tag: "t"}
  let e = Expr.Add(Expr.Neg(Expr.Num(4)), Expr.Let("x", Expr.Neg(Expr.Add(Expr.Num(1), Expr.Num(2)))))
  let b = Box.Box([: "zero", "one" :])
  let peek = fn (~s: ~Small) { weigh(~s) + 1 }
  let fs = [weigh, peek]
  let all = match fs { [f, g] -> f(~w.s) * 10 + g(~w.s)
    _ -> 0 }
  let q = Small.Q(1.5)
  let r = Small.R
  let names = [: "a", "b" :]
  let second = ~names[1]
  (weigh(~w.s), weigh(~q), weigh(~r), eval(~e), depth(~e), unbox(~b), run({f: weigh, k: 5}, ~w.s), arms(true, w), arms(false, w),
    caught([:3, 4:]), all, dup(~second), dup(~names[0]), w.tag, eval(~e), b)
}`,
        expected: [
            6,
            1,
            0,
            93,
            2,
            'zero',
            11,
            613,
            1213,
            56,
            67,
            'b',
            'a',
            't',
            93,
            { kind: 'variant', name: 'Box', items: [['zero', 'one']] },
        ],
    },
    {
        name: 'self tail calls given lenses of locals of the call that makes them',
        source: `fn loop(~v: ~Int, n: Int): Int { if n == 0 { dup(~v) } else { let next = dup(~v) + n
  loop(~next, n - 1) } }
fn loopm(~v: ~Int, n: Int): Int { if n == 0 { dup(~v) } else { let mut next = dup(~v) + n
  loopm(~next, n - 1) } }
fn swap2(~a: ~Int, ~b: ~Int, n: Int): Int { if n == 0 { 10 * dup(~a) + dup(~b) } else { let x = dup(~b) + 1
  let y = dup(~a) + 2
  swap2(~x, ~y, n - 1) } }
fn pr(~p: ~(Int, Int), n: Int): Int { if n == 0 { let (a, b) = ~p
  10 * dup(~a) + dup(~b) } else { let (a, b) = ~p
  let q = (dup(~b) + 1, dup(~a) + 2)
  pr(~q, n - 1) } }
fn fwd(~v: ~Vector(Int), i: Int, acc: Int): Int { if i == Vector.size(~v) { acc } else { fwd(~v, i + 1, acc + 1) } }
{ let s = 0
  let t = 5
  let pp = (1, 2)
  let v = [:1, 2, 3:]
  (loop(~s, 5), loopm(~s, 5), swap2(~s, ~t, 3), swap2(~t, ~t, 3), pr(~pp, 3), fwd(~v, 0, 0), s, t) }`,
        expected: [15, 15, 95, 100, 66, 3, 0, 5],
    },
    {
        name: 'a computed lens whose cleanup reads a shared value',
        source: `{ let v = [:1, 2:]
  let mut log = 0
  let view = ~v
  { let l = ~{lens x <- Vector.size(~v)
      log := x + Vector.size(~v) }
    l := 10 }
  (log, Vector.size(~view), v) }`,
        expected: [12, 2, [1, 2]],
    },
    {
        name: 'method calls on shared receivers, as before',
        source: `type Point = {x: Int, y: Int}
impl Point {
  fn sum(p: Point): Int { p.x + p.y }
  fn near(p: Point, ~q: ~Point): Int { p.x + dup(~q.x) }
}
{ let p = Point.{x: 1, y: 2}
  let q = ~p
  (p.sum(), p.near(~p), p.near(~q), Point.sum(p), dup(~q.y)) }`,
        expected: [3, 2, 2, 3, 2],
    },
];

describe('what a lens of a shared value may do', () => {
    const backends = [...new Set([...selectedBackends(), 'reference' as const, 'ts' as const])];
    for (const { name, source, expected } of accepted) {
        for (const backend of backends)
            it.skipIf(!backendAvailable(backend))(
                `${backend} runs ${name}`,
                () => expectRun(backend, dual(source), { expected }),
                120_000,
            );
        it(`direct Wasm runs ${name}`, () => {
            const entry = checkedEntry(dual(source));
            const { bytes } = compileWasmSource(entry, {});
            expect(runWasm(bytes).results).toEqual([referenceRun(checkSource(entry)).result]);
        });
    }
});

describe('tasks that read one shared value', () => {
    const source =
        dual(`fn sum(~v: ~Vector(Int), i: Int): Int { if i == Vector.size(~v) { 0 } else {
  (try { dup(~v[i]) } catch { _ -> 0 }) + sum(~v, i + 1)
} }
const table = [:4, 5, 6:]
{ let ch = chanNew()
  let s = {v: [:1, 2, 3:], name: "s"}
  Task.detach(~async (fn () { chanSend(ch, sum(~s.v, 0) + 0) })())
  Task.detach(~async (fn () { chanSend(ch, sum(~table, 0) + 0) })())
  let here = sum(~s.v, 0) + sum(~table, 0)
  let a = chanRecv(ch)
  let b = chanRecv(ch)
  (here, a + b, sum(~s.v, 0)) }`);
    // C and direct Wasm have no tasks.
    for (const backend of ['reference', 'ts', 'go'] as const)
        it.skipIf(!backendAvailable(backend) || (backend === 'go' && !selected('go')))(
            `${backend} runs them`,
            () => expectRun(backend, source, { expected: [21, 21, 6] }),
            120_000,
        );
});

function selected(name: 'go' | 'native') {
    return selectedBackends().includes(name);
}

describe('what a lens of a shared value may not do', () => {
    const own = 'fn keep(own ~s: own ~State) { () }\n';
    const rejected: [string, string, string][] = [
        ['go to a writer', 'fn f(s: State) { step(~s) }', 'plain-lens'],
        ['go to a writer from an alias', 'fn f(s: State) { let a = ~s\n  step(~a) }', 'plain-lens'],
        ['go to an owner', `${own}fn f(s: State) { keep(~s) }`, 'plain-lens'],
        [
            'go to a writer as a part of it',
            'fn w(mut ~v: mut ~Vector(Int)) { v[0] := 1 }\nfn f(s: State) { w(~s.v) }',
            'plain-lens',
        ],
        [
            'go to a callback that writes',
            'fn f(h: (mut ~State) => Int, s: State) { h(~s) }',
            'plain-lens',
        ],
        [
            'go to a callback of unknown type that turns out to write',
            'fn ap(h, s: State) { h(~s) }\nfn f(s: State) { ap(step, s) }',
            'lens-access-mismatch',
        ],
        ['be sliced', 'fn f(s: State) { Vector.size(~Vector.slice(~s.v, 0, 1)) }', 'plain-lens'],
        [
            'have its elements swapped',
            'fn f(s: State) { Vector.swapElements(~s.v, 0, 1) }',
            'plain-lens',
        ],
        ['assign to the value', 'fn f(s: State) { s.n := 2 }', 'plain-lens'],
        ['assign through an alias', 'fn f(s: State) { let a = ~s.n\n  a := 2 }', 'plain-lens'],
        ['assign to an element', 'fn f(s: State) { let a = ~s.v[0]\n  a := 2 }', 'plain-lens'],
        [
            'assign to a name of a borrowed match',
            'fn f(s: State) { match ~s.load { Load.Full(v) -> { v[0] := 1\n  1 }\n  Empty -> 0 } }',
            'plain-lens',
        ],
        [
            'be written where another arm could be',
            `fn f(s: State, mut ~m: mut ~State) { let l = ~{match true {true -> m; false -> s}}
  l.n := 2 }`,
            'plain-lens',
        ],
        ['be moved out of', 'fn f(s: State) { let a = ~s\n  a }', 'readonly-lens-write'],
        [
            'be moved out of by a field',
            'fn f(s: State) { let a = ~s\n  a.v }',
            'readonly-lens-write',
        ],
        ['be spread', 'fn f(s: State) { let a = ~s\n  {...a, n = 2} }', 'readonly-lens-write'],
        ['be stored', 'fn f(s: State) { let a = ~s\n  (a, 1) }', 'readonly-lens-write'],
        ['be captured', 'fn f(s: State) { let a = ~s\n  fn () { draw(~a) } }', 'borrowed-capture'],
        [
            'be captured as an element',
            'fn f(s: State) { let a = ~s.v[0]\n  fn () { dup(~a) } }',
            'borrowed-capture',
        ],
        ['be returned', 'fn f(s: State): ~Int { ~s.n }', 'escaping-lens'],
        [
            'be returned through a function that gives one',
            'fn g(~s: ~State): ~Int { ~s.n }\nfn f(s: State): ~Int { ~g(~s) }',
            'escaping-lens',
        ],
        [
            'write a constant',
            'const c = [:1:]\nfn w(mut ~v) { v[0] := 2 }\nfn f() { w(~c) }',
            'constant-place',
        ],
        [
            'assign to a constant',
            'const c = [:1:]\nfn f() { let a = ~c[0]\n  a := 2 }',
            'constant-place',
        ],
    ];
    for (const [name, source, code] of rejected)
        it(`cannot ${name}`, () => {
            expect(outcome(dual(state + source)).code).toBe(code);
        });

    it('says which binding to change, and how', () => {
        const found = outcome(dual(`${state}fn f(s: State) { let a = ~s.v\n  a[0] := 2 }`));
        expect(found.message).toContain('s is not mut');
        expect(found.message).toContain('declare it `mut`');
        expect(found.message).toContain('`dup(s)`');
    });
});

describe('what keeps the exclusive borrow of mutable storage', () => {
    const local = `let mut m = ${made}\n  `;
    const rejected: [string, string, string][] = [
        ['two readers of one mutable value', `fn f() { ${local}both(~m, ~m) }`, 'alias-conflict'],
        [
            'a read-only alias of a mutable value and another reader',
            `fn f() { ${local}let a = ~m\n  draw(~a) + draw(~m) }`,
            'use-while-borrowed',
        ],
        [
            'two views of a read-only parameter, whose storage may be mutable',
            'fn f(~s: ~State) { both(~s, ~s) }',
            'alias-conflict',
        ],
        [
            'an alias of a read-only parameter and the parameter',
            'fn f(~s: ~State) { let a = ~s\n  draw(~a) + draw(~s) }',
            'use-while-borrowed',
        ],
        [
            'a match of a read-only parameter, and the parameter',
            'fn f(~s: ~State) { match ~s.load { Load.Full(_) -> draw(~s)\n  Empty -> 0 } }',
            'use-while-borrowed',
        ],
        [
            'the mutable value a lens may be of, written while it is open',
            `fn f(s: State) { ${local}let l = ~{match true {true -> s; false -> m}}
  m.n := 2
  draw(~l) }`,
            'use-while-borrowed',
        ],
        [
            'two views of a lens that may be of a mutable value',
            `fn f(s: State) { ${local}let l = ~{match true {true -> s; false -> m}}
  both(~l, ~l) }`,
            'alias-conflict',
        ],
    ];
    for (const [name, source, code] of rejected)
        it(`refuses ${name}`, () => {
            expect(outcome(dual(state + source)).code).toBe(code);
        });
});

describe('what is written', () => {
    /** Readers of every kind of place, and a caller that lends them only shared ones. */
    const source = checkedEntry(
        dual(`${state}type Item = [B(String, Int), C]
const start = ${made}
fn items(~s: ~State): ~Vector(Int) { ~s.v }
fn item(~(p, (s, n)): ~(Item, (String, Int)), c: Bool): ~Item { ~{match c {true -> p; false -> Item.B(s, n)}} }
fn count(~i: ~Item): Int { match ~i { Item.B(_, n) -> dup(~n)
  C -> 0 } }
fn fails(~s: ~State): Int { draw(~s) + dup(~s.v[9]) }
{ let s = ${made}
  let x = (Item.B("q", 1), ("w", 2))
  let v = ~items(~s)
  (both(~s, ~s), held(~s), draw(~start), Vector.size(~v), count(~item(~x, true)), count(~item(~x, false)),
    try { fails(~s) } catch { _ -> 0 }) }`),
    );
    /** A store through a field of a lens, in C or in Go: `*s.read = ...`, `*s.item0.read = ...`. */
    const store = /^\s*\*(\(\*)?&?[\w>.()-]*\.(read|v\d+(_\d+)?)\)? = /m;

    it('is not by C', () => {
        const { code } = compileSource(source, { target: cTestTarget('test') });
        expect(code).toContain('.read');
        expect(code.match(store)).toBeNull();
    });

    it('is no copy either: lending, projecting and indexing leave the elements alone', () => {
        // Passing the value by name lends it. Storing it counts one more holder, which this can tell.
        const reads = (by: string) =>
            compileSource(
                checkedEntry(
                    dual(`${state}fn named(s: State): Int { draw(~s) }
{ let s = ${made}
  let item = ~s.v[1]
  (both(~s, ~s), held(~s), dup(~item), match ~s.load { Load.Full(v) -> Vector.size(~v)
    Empty -> 0 }, ${by}) }`),
                ),
                { target: cTestTarget('test') },
            ).code;
        const copies =
            /\b(vector|\w*State|\w*Load)_(dup|share)\w*\(|\b(dup|share)_(Load|Tuple)\w*\(/;
        expect(reads('draw(~s)')).not.toMatch(copies);
        expect(reads('named(s)')).not.toMatch(copies);
        expect(reads('{ let two = {a: s, b: s}\n draw(~two.a) }')).toMatch(copies);
    });

    it('is not by Go', () => {
        const { code } = compileSource(source, {
            target: goTarget('go version go1.24'),
        });
        expect(code).toContain('.read');
        expect(code.match(store)).toBeNull();
    });

    it('is not by TypeScript', () => {
        const { code } = compileTs(checkSource(source));
        const program = code.slice(code.indexOf('function draw'));
        expect(program).toContain('.peek()');
        expect(program).not.toContain('.replace(');
    });

    it('is by a writer that gets a mutable value, as the pattern above can tell', () => {
        const writes = checkedEntry(
            dual(`${state}{ let mut s = ${made}\n  step(~s)\n  draw(~s) }`),
        );
        const { code } = compileSource(writes, { target: cTestTarget('test') });
        expect(code).toMatch(store);
    });
});

describe('the typed IR', () => {
    /** A copy in which no two positions share an object, so that a test can change one of them. */
    const unshared = <T>(value: T): T => {
        if (value === null || typeof value !== 'object') return value;
        if (Array.isArray(value)) return value.map(unshared) as T;
        if (value instanceof Map) return new Map([...value].map(([k, v]) => [k, unshared(v)])) as T;
        if (value instanceof Set) return new Set([...value].map(unshared)) as T;
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, unshared(v)])) as T;
    };
    const program = (source: string) => unshared(checkSource(dual(state + source)));
    const instructions = (b: IRBlock): Instruction[] =>
        b.instructions.flatMap((i) => [i, ...nestedBlocks(i).flatMap(instructions)]);
    const body = (p: ReturnType<typeof program>, name: string) =>
        p.units.find((u) => u.definition?.endsWith(name))!;

    it('says which places are shared, and borrows none of them', () => {
        const unit = body(program('fn f(s: State) { let a = ~s\n  both(~a, ~s) }'), '40f');
        expect(unit.shared).toHaveLength(1);
        expect(unit.loans).toEqual([]);
    });

    it('says nothing of a place that is only read by name', () => {
        const unit = body(program('fn f(s: State) { s.n + s.v[0] }'), '40f');
        expect(unit.shared).toBeUndefined();
    });

    it('is refused where lenses of a place that is not shared overlap', () => {
        const p = program('fn f(s: State) { both(~s, ~s) }');
        verifyTypedProgram(p);
        delete body(p, '40f').shared;
        expect(() => verifyTypedProgram(p)).toThrow('Overlapping call lenses');
    });

    it('is refused where it moves out of a shared place or writes one', () => {
        const p = program('fn f(s: State) { draw(~s) }');
        const f = body(p, '40f').functions[0]!;
        const at = f.body.instructions.findIndex((i) => i.op === 'acquire');
        const acquire = f.body.instructions[at] as Instruction & { op: 'acquire' };
        const type = acquire.out.type as Extract<typeof acquire.out.type, { tag: 'flow' }>;
        const moved = structuredClone(p);
        body(moved, '40f').functions[0]!.body.instructions[at] = {
            op: 'move',
            origin: acquire.origin,
            slot: acquire.slot,
            out: { id: acquire.out.id, type: { tag: 'plain', value: type.read } },
        };
        expect(() => verifyTypedProgram(moved)).toThrow('Moved out of a read-only place');
    });

    it('is refused where it writes through a lens of a read-only parameter', () => {
        // The writer's body, given a parameter that is only read.
        const p = program('fn f(mut ~n: mut ~Int) { n := 3 }');
        const f = body(p, '40f').functions[0]!;
        const parameter = f.type.args[0]!;
        if (parameter.tag !== 'flow') throw Error('Expected a lens');
        Object.assign(parameter, { lensMode: 'read', replaceable: false });
        expect(instructions(f.body).some((i) => i.op === 'swap')).toBe(true);
        expect(() => verifyTypedProgram(p)).toThrow('A read-only lens is written');
    });

    /** Every instruction of every body in the program. */
    const everything = (p: ReturnType<typeof program>): Instruction[] =>
        p.units.flatMap((u) => [u.entry, ...u.functions.map((f) => f.body)].flatMap(instructions));
    /** Make what an instruction produces a read-only lens, as the checker would have made it. */
    const asReadOnly = (i: Instruction) => {
        if (!('out' in i) || i.out.type.tag !== 'flow') throw Error('Expected a lens');
        Object.assign(i.out.type, {
            lensMode: 'read',
            replaceable: false,
            write: structuredClone(i.out.type.read),
        });
    };
    /** The function type a `global` produces. */
    const plainType = (i: Extract<Instruction, { op: 'global' }>): SemanticType => {
        if (i.out.type.tag !== 'plain') throw Error('Expected a function value');
        return i.out.type.value;
    };
    /** The first parameter of a function type, which is a lens. */
    const firstLens = (t: SemanticType) => {
        const arg = t.tag === 'fn' ? t.args[0] : undefined;
        if (arg?.tag !== 'flow') throw Error('Expected a lens parameter');
        return arg;
    };
    /** A net of the owned-lens tests, so that a lens of a call can be given on. */
    const net = `fn accept(listener) { listener + 0 }
fn closeHandle(fd) { let _ = fd\n () }
fn recv(conn) { let _ = conn\n "" }
fn connection(listener) ~{
    lens fd <- accept(listener)
    closeHandle(fd)
}
fn peek(mut ~conn) { recv(dup(~conn)) }
fn handle(text, own ~conn) {
    let request = peek(~conn)
    let _ = request
    ()
}
`;

    it('is refused where a read-only lens is passed where it may be written', () => {
        // A callee that takes its lens fixed and writable: the position a read-only one fits.
        const p = program('fn w(mut ~n: mut ~Int) { dup(~n) }\nfn f(mut ~x: mut ~Int) { w(~x) }');
        verifyTypedProgram(p);
        const callee = body(p, '40w');
        const fixed = (t: SemanticType) => {
            firstLens(t).replaceable = false;
        };
        fixed(callee.functions[0]!.type);
        fixed(callee.signature.type);
        for (const i of instructions(callee.entry))
            if (i.op === 'closure' && i.out.type.tag === 'plain') fixed(i.out.type.value);
        const f = body(p, '40f');
        for (const i of instructions(f.functions[0]!.body))
            if (i.op === 'global' && i.out.type.tag === 'plain') {
                fixed(i.out.type.value);
                fixed(i.instance.type);
            }
        asReadOnly(instructions(f.functions[0]!.body).find((i) => i.op === 'acquire')!);
        expect(() => verifyTypedProgram(p)).toThrow(
            'A read-only lens is passed where it may be written',
        );
    });

    it('is refused where a read-only lens is given', () => {
        const p = program(`${net}fn f(l) { let x = ~connection(l)\n handle("a", ~x)\n 0 }\n0`);
        verifyTypedProgram(p);
        const give = everything(p).find((i) => i.op === 'give')!;
        asReadOnly(give);
        expect(() => verifyTypedProgram(p)).toThrow('A read-only lens is given');
    });

    it('is refused where a read-only lens is written, though its place is writable', () => {
        const p = program('fn w(mut ~n: mut ~Int) { n := 3 }');
        const w = body(p, '40w').functions[0]!;
        asReadOnly(instructions(w.body).find((i) => i.op === 'acquire')!);
        expect(() => verifyTypedProgram(p)).toThrow('A read-only lens is written');
    });

    it('is refused where a computed lens is read-only', () => {
        const p = program(`${net}fn f(l) ~{ lens fd <- accept(l)\n  fd }\n0`);
        verifyTypedProgram(p);
        asReadOnly(everything(p).find((i) => i.op === 'aslens')!);
        expect(() => verifyTypedProgram(p)).toThrow('A computed lens cannot be read-only');
    });

    it('is canonical: a read-only lens is fixed and writes what it reads', () => {
        const p = program('fn f(s: State) { draw(~s) }');
        // The read-only parameter of `draw`, as a call sees it.
        const readOnly = (q: ReturnType<typeof program>) =>
            instructions(body(q, '40f').functions[0]!.body).find(
                (i): i is Extract<Instruction, { op: 'global' }> =>
                    i.op === 'global' &&
                    i.out.type.tag === 'plain' &&
                    firstLens(i.out.type.value).lensMode === 'read',
            )!;
        const replaceable = structuredClone(p);
        Object.assign(firstLens(plainType(readOnly(replaceable))), { replaceable: true });
        expect(() => verifyTypedProgram(replaceable)).toThrow('A read-only lens is replaceable');
        const widened = structuredClone(p);
        firstLens(plainType(readOnly(widened))).write = { tag: 'con', name: 'Bool', args: [] };
        expect(() => verifyTypedProgram(widened)).toThrow(
            'A read-only lens writes a type other than its read type',
        );
    });
});

describe('a constant of another module', () => {
    it('is lent as one of this file is', () => {
        const files = {
            '/app/Lib.lm': `type Lib = [Lib]
impl Lib {
  const table = [:4, 5:]
  fn size(~v: ~Vector(Int)): Int { Vector.size(~v) }
}
`,
        };
        const check = (source: string) =>
            checkProgram(
                { id: '/app/main.lm', path: '/app/main.lm', text: dual(`import Lib\n${source}`) },
                { host: new MemoryModuleHost(files) },
            );
        const program = check('{ let v = ~Lib.table\n  (Lib.size(~Lib.table), Lib.size(~v)) }');
        expect(executeTypedProgram(program) as unknown).toEqual([2, 2]);
    });
});

describe('pure mode', () => {
    it('keeps every binding lendable, and `~` writable', () => {
        const source = `fn bump(~s) { s = s + 1 }
{ let s = 1
  bump(~s)
  { let a = ~s
    a = a + 1 }
  s }`;
        expect(executeTypedProgram(checkSource(source, { pure: true })) as unknown).toBe(3);
    });

    it('keeps the exclusive borrow of all of them', () => {
        const two = 'fn two(~a, ~b) { !a + !b }\n';
        expect(outcome(`${two}{ let s = 1\n  two(~s, ~s) }`, 'pure').code).toBe('alias-conflict');
    });
});
