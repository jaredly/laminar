/**
 * Read-only lenses (`~A` in dual mode) across function boundaries: what a call, a return, a
 * branch and a function value make of a lens's mode. A writable lens weakens to a read-only one
 * and never the other way round, so a function that takes `~A` fits where one that takes
 * `mut ~A` is expected, and one that gives `mut ~A` fits where one that gives `~A` is.
 */
import { describe, expect, it } from 'bun:test';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { ownershipFits, typeKey } from '../src/typed-ir/typed-ir.ts';
import type { SemanticType } from '../src/frontend/elaborated.ts';
import { runWasm } from '../src/backends/wasm/run.ts';
import { checkedEntry } from './backend/checked-entry.ts';
import { checkSource, compileWasmSource } from './backend/checked-source.ts';
import { checkProgram, MemoryModuleHost } from './module-check.ts';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import { referenceRun } from './backend/reference-run.ts';

const dual = (body: string) => `// laminar: dual\n${body}\n`;

/** The first diagnostic a program gets, or `ok`. */
function outcome(source: string, mode: 'dual' | 'pure' = 'dual') {
    try {
        checkSource(source, { mode });
        return { code: 'ok', message: '' };
    } catch (error) {
        const found = (error as { diagnostics?: { code: string; message: string }[] }).diagnostics;
        if (!found?.length) throw error;
        return { code: found[0]!.code, message: found[0]!.message };
    }
}

/** A reader, a writer, and functions that give a lens. */
const peek = 'fn peek(~n: ~Int) { dup(~n) }\n';
const bump = 'fn bump(mut ~n: mut ~Int) { n := n + 1\n  dup(~n) }\n';
const field = 'fn field(mut ~r: mut ~{a: Int}) { ~r.a }\n';
const view = 'fn view(~r: ~{a: Int}) { ~r.a }\n';

/** Programs that check and run, with what they give. */
const accepted: { name: string; source: string; expected: unknown }[] = [
    {
        name: 'a reader called by a function that has a writable lens',
        source: `${peek}fn ap(h, mut ~n: mut ~Int) { h(~n) }
{ let mut n = 4
  let a = ap(peek, ~n)
  (a, n) }`,
        expected: [4, 4],
    },
    {
        name: 'a reader passed as an annotated writer',
        source: `${peek}fn ap(h: (mut ~Int) => Int, mut ~n: mut ~Int) { h(~n) }
{ let mut n = 4
  let a = ap(peek, ~n)
  (a, n) }`,
        expected: [4, 4],
    },
    {
        name: 'a writable lens given to an annotated reader',
        source: `${peek}fn ap(h: (~Int) => Int, mut ~n: mut ~Int) { n := h(~n) + 1
  h(~n) }
{ let mut n = 4
  let a = ap(peek, ~n)
  (a, n) }`,
        expected: [5, 5],
    },
    {
        name: 'the builtin readers as callbacks of either kind',
        source: `fn reads(h: (~Vector(Int)) => Int, ~v: ~Vector(Int)) { h(~v) }
fn writes(h: (mut ~Vector(Int)) => mut Vector(Int), mut ~v: mut ~Vector(Int)) { h(~v) }
fn loose(h, mut ~v: mut ~Vector(Int)) { h(~v) }
{ let mut v = [:4, 5:]
  let a = reads(Vector.size, ~v)
  let mut copy = writes(dup, ~v)
  let b = loose(Vector.size, ~v)
  (a, b, Vector.size(~copy), Vector.size(~v)) }`,
        expected: [2, 2, 2, 2],
    },
    {
        name: 'a branch between a reader and a writer',
        source: `${peek}${bump}fn go(c: Bool) { let mut n = 4
  let h = if c { peek } else { bump }
  let a = h(~n)
  (a, n) }
(go(true), go(false))`,
        expected: [
            [4, 4],
            [5, 5],
        ],
    },
    {
        name: 'a list of readers and writers',
        source: `${peek}${bump}fn each(fs: List((mut ~Int) => Int), mut ~n: mut ~Int): Int { match fs {
  [] -> 0
  [f, ...rest] -> f(~n) + each(rest, ~n)
} }
{ let mut n = 4
  let a = each([peek, bump, peek], ~n)
  (a, n) }`,
        expected: [14, 5],
    },
    {
        name: 'a reader held in a record',
        source: `type R = {f: (mut ~Int) => Int}
${peek}fn use(r: R, mut ~n: mut ~Int) { (r.f)(~n) }
{ let mut n = 4
  let a = use({f: peek}, ~n)
  (a, n) }`,
        expected: [4, 4],
    },
    {
        name: 'a reader held in a constructor',
        source: `type Box := [Box((mut ~Int) ={![]}> Int)]
${peek}{ let Box.Box(f) = Box.Box(peek)
  let mut n = 4
  f(~n) }`,
        expected: 4,
    },
    {
        name: 'one local used as both kinds of function, and called both ways',
        source: `${peek}fn writes(h: (mut ~Int) => Int, mut ~n: mut ~Int) { h(~n) }
fn reads(h: (~Int) => Int, ~n: ~Int) { h(~n) }
fn f(~q: ~Int) { let h = peek
  let mut n = 4
  (writes(h, ~n), reads(h, ~n), h(~n), h(~q)) }
{ let mut z = 7
  f(~z) }`,
        expected: [4, 4, 4, 7],
    },
    {
        name: 'a callee that is not known, given a read-only lens and then a writable one',
        source: `${peek}fn f(h, ~r: ~Int, mut ~w: mut ~Int) { h(~r) + h(~w) }
{ let mut n = 4
  let mut m = 5
  f(peek, ~n, ~m) }`,
        expected: 9,
    },
    {
        name: 'a reader passed through a generic function',
        source: `${peek}fn same(x) { x }
fn f(~r: ~Int, mut ~w: mut ~Int) { let g = same(peek)
  g(~r) + g(~w) }
{ let mut n = 4
  let mut m = 5
  f(~n, ~m) }`,
        expected: 9,
    },
    {
        name: 'a reader passed down a recursion',
        source: `${peek}fn rec(f, mut ~n, k) { if k == 0 { 0 } else { f(~n) + rec(f, ~n, k - 1) } }
{ let mut n = 4
  let a = rec(peek, ~n, 3)
  (a, n) }`,
        expected: [12, 4],
    },
    {
        name: 'a reader passed around an unannotated mutual recursion',
        source: `fn a(h, ~n, k) { if k == 0 { 0 } else { h(~n) + b(h, ~n, k - 1) } }
fn b(h, ~m, k) { if k == 0 { 0 } else { h(~m) + a(h, ~m, k - 1) } }
${peek}{ let mut n = 4
  a(peek, ~n, 3) }`,
        expected: 12,
    },
    {
        name: 'a function that is given readers, where one given writers is expected',
        source: `fn len(~v: ~Vector(Int)) { Vector.size(~v) }
fn calls(h: (mut ~Vector(Int)) => Int) { let mut v = [:1, 2:]
  h(~v) }
fn use(k: ((~Vector(Int)) => Int) => Int) { k(len) }
(use(calls), use(fn (h: (mut ~Vector(Int)) => Int) { let mut v = [:1, 2, 3:]
  h(~v) }))`,
        expected: [2, 3],
    },
    {
        name: 'a closure that gives a reader where one that gives a writer is expected',
        source: `fn len(~v: ~Vector(Int)) { Vector.size(~v) }
fn use(k: () => mut ((mut ~Vector(Int)) => Int), mut ~v: mut ~Vector(Int)) { let g = k()
  g(~v) }
{ let mut v = [:1, 2:]
  use(fn () { len }, ~v) }`,
        expected: 2,
    },
    {
        name: 'a reader that throws',
        source: `fn at(~v: ~Vector(Int)) { dup(~v[5]) }
fn ap(h, mut ~v: mut ~Vector(Int)) { h(~v) }
{ let mut v = [:1, 2:]
  try { ap(at, ~v) } catch { IndexOutOfBounds(_) -> Vector.size(~v) } }`,
        expected: 2,
    },
    {
        name: 'an owned lens lent to a reader',
        source: `${peek}fn make(n: Int) { ~{lens v <- n
  ()} }
fn ap(h: (~Int) => Int, own ~n: own ~Int) { h(~n) }
(peek(~make(7)), ap(peek, ~make(8)))`,
        expected: [7, 8],
    },
    {
        name: 'a writable lens returned as a read-only one',
        source: `fn at(mut ~r: mut ~{a: Int}): ~Int { ~r.a }
said :: (mut ~{a: Int}) => ~Int
fn said(mut ~r) { ~r.a }
{ let mut r = {a: 5}
  (dup(~at(~r)), dup(~said(~r)), r.a) }`,
        expected: [5, 5, 5],
    },
    {
        name: 'a function that gives a writable lens where a read-only one is expected',
        source: `${field}${view}fn ap(h: (mut ~{a: Int}) => ~Int, mut ~r: mut ~{a: Int}) { dup(~h(~r)) }
make :: () => mut ((mut ~{a: Int}) => ~Int)
fn make() { field }
{ let mut r = {a: 5}
  let f = make()
  let a = dup(~f(~r))
  (ap(field, ~r), ap(view, ~r), ap(fn (mut ~r: mut ~{a: Int}) ~r.a, ~r), a, r.a) }`,
        expected: [5, 5, 5, 5, 5],
    },
    {
        name: 'a writable result beside a parameter that is only read',
        source: `fn pick(~s: ~Int, mut ~r: mut ~{a: Int}) { ~r.a }
fn set(mut ~n: mut ~Int) { n := 9 }
fn f(~s: ~Int, mut ~r: mut ~{a: Int}) { set(~pick(~s, ~r)) }
{ let mut q = 1
  let mut r = {a: 1}
  f(~q, ~r)
  (q, r.a) }`,
        expected: [1, 9],
    },
    {
        name: 'a choice between a read-only lens and a writable one',
        source: `fn low(mut ~r: mut ~Int): ~Int { ~r }
fn pick(c: Bool, ~a: ~Int, mut ~b: mut ~Int): ~Int { ~{match c {true -> a; false -> b}} }
fn go(c: Bool) { let mut n = 6
  let mut m = 7
  let a = dup(~pick(c, ~n, ~m))
  let b = dup(~{match c {true -> low(~n); false -> m}})
  (a, b, n, m) }
(go(true), go(false))`,
        expected: [
            [6, 6, 6, 7],
            [7, 7, 6, 7],
        ],
    },
    {
        name: 'a choice between read-only lenses as part of a tuple',
        source: `fn sum(~(a, b): ~(Int, Int)) { dup(~a) + dup(~b) }
fn f(c: Bool, ~a: ~Int, ~b: ~Int, mut ~w: mut ~Int) { sum(~({match c {true -> a; false -> b}}, w)) }
{ let mut n = 6
  let mut m = 7
  let mut k = 10
  (f(true, ~n, ~m, ~k), f(false, ~n, ~m, ~k)) }`,
        expected: [16, 17],
    },
    {
        // A read-only lens of a union may be built from lenses of the parts of a case, which a
        // compiled backend holds another way than a lens of the whole.
        name: 'read-only lenses of a union, some of them built from their parts',
        source: `type Item := [A(String), B(String, Int), C]
fn text(~x: ~Item) { match dup(~x) {
  A(s) -> s
  B(s, n) -> "\${s}\${n}"
  C -> "c"
} }
fn whole(mut ~(p, _): mut ~(Item, (String, Int))) { ~p }
fn built(~(_, (s, n)): ~(Item, (String, Int))): ~Item { ~Item.B(s, n) }
fn reads(~(p, _): ~(Item, (String, Int))): ~Item { ~p }
fn either(c: Bool, ~(p, (s, n)): ~(Item, (String, Int))): ~Item {
  ~{match c {true -> p; false -> Item.B(s, n)}}
}
fn ap(f: (mut ~(Item, (String, Int))) => ~Item, mut ~x: mut ~(Item, (String, Int))) { text(~f(~x)) }
fn each(fs: List((mut ~(Item, (String, Int))) => ~Item), mut ~x: mut ~(Item, (String, Int))): String {
  match fs {
    [] -> "."
    [f, ...rest] -> {
      let one = text(~f(~x))
      "\${one},\${each(rest, ~x)}"
    }
  }
}
{ let mut x = (Item.B("q", 1), ("w", 2))
  let one = "\${ap(whole, ~x)} \${ap(built, ~x)} \${ap(reads, ~x)}"
  let two = "\${text(~either(true, ~x))} \${text(~either(false, ~x))}"
  let all = each([whole, built, reads], ~x)
  let left = text(~whole(~x))
  let (_, (s, n)) = x
  "\${one} \${two} \${all} \${left} \${s}\${n}" }`,
        expected: 'q1 w2 q1 q1 w2 q1,w2,q1,. q1 w2',
    },
];

describe('what fits where', () => {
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

describe('what does not fit', () => {
    const access = 'lens-access-mismatch';
    const rejected: [string, string, string][] = [
        [
            'a writer called by a function that only has a read-only lens',
            `fn g(mut ~n: mut ~Int) { n := 3 }
fn ap(h, ~n: ~Int) { h(~n) }
fn f(~n: ~Int) { ap(g, ~n) }`,
            access,
        ],
        [
            'a writer passed as an annotated reader',
            `${bump}fn ap(h: (~Int) => Int, mut ~n: mut ~Int) { h(~n) }
fn f(mut ~n: mut ~Int) { ap(bump, ~n) }`,
            access,
        ],
        [
            'a closure that writes passed as an annotated reader',
            `fn ap(f: (~Int) => (), ~n: ~Int) { f(~n) }
fn f(~n: ~Int) { ap(fn (mut ~x) { x := 3 }, ~n) }`,
            access,
        ],
        [
            'a writer in a list of readers',
            `${peek}${bump}fn use(fs: List((~Int) => Int)) { () }
fn f() { use([peek, bump]) }`,
            access,
        ],
        [
            'a read-only lens given to one of several functions, any of which may write',
            `${peek}${bump}fn f(~r: ~Int) { let fs = [peek, bump]
  match fs {
    [] -> 0
    [h, ..._] -> h(~r)
  } }`,
            access,
        ],
        [
            'a writer in a constructor that holds a reader',
            `type Box := [Box((~Int) ={![]}> Int)]
${bump}fn f() { Box.Box(bump) }`,
            access,
        ],
        [
            'a container of readers as one of writers, which has to match exactly',
            `fn use(fs: List((mut ~Int) => Int)) { () }
fn f(fs: List((~Int) => Int)) { use(fs) }`,
            access,
        ],
        [
            'a callee that is not known, given a writable lens and then a read-only one',
            'fn f(h, ~r: ~Int, mut ~w: mut ~Int) { h(~w) + h(~r) }',
            access,
        ],
        [
            'a writer that comes back from a generic function',
            `${bump}fn same(x) { x }
fn f(~r: ~Int) { let g = same(bump)
  g(~r) }`,
            access,
        ],
        [
            'a writer stored where a reader was',
            `${peek}${bump}fn f(~r: ~Int) { let mut h = peek
  let a = h(~r)
  h := bump
  h(~r) }`,
            access,
        ],
        [
            'a writer stored through a lens of where a reader was',
            `${peek}${bump}fn set(mut ~h: mut ~((mut ~Int) => Int)) { h := bump }
fn f(~r: ~Int) { let mut h = peek
  set(~h)
  h(~r) }`,
            access,
        ],
        [
            'a dependency that writes',
            `${bump}fn show(~r: ~Int) { #draw(~r) }
fn f(~n: ~Int) { inject draw = bump
  show(~n) }`,
            access,
        ],
        [
            'a writer passed down a recursion that reads',
            `${bump}fn rec(f, ~n, k) { if k == 0 { 0 } else { f(~n) + rec(f, ~n, k - 1) } }
fn f(mut ~n: mut ~Int) { rec(bump, ~n, 3) }`,
            access,
        ],
        [
            'a read-only lens that a recursion passes to its own writable parameter',
            `fn low(mut ~r: mut ~Int): ~Int { ~r }
fn f(mut ~a, k) { if k == 0 { a := 3 } else { f(~low(~a), k - 1) } }`,
            access,
        ],
        [
            'a member that only reads passing its lens to one that writes, first',
            `fn a(~n, k) { if k == 0 { 0 } else { b(~n, k - 1) } }
fn b(mut ~m: mut ~Int, k) { m := 3
  a(~m, k) }`,
            access,
        ],
        [
            'a member that only reads passing its lens to one that writes, last',
            `fn b(mut ~m: mut ~Int, k) { m := 3
  a(~m, k) }
fn a(~n, k) { if k == 0 { 0 } else { b(~n, k - 1) } }`,
            access,
        ],
        [
            'the callback of a group, which one member gives a read-only lens',
            `${bump}fn b(h, mut ~m: mut ~Int, k) { if k == 0 { 0 } else { h(~m) + a(h, ~m, k - 1) } }
fn a(h, ~n: ~Int, k) { if k == 0 { 0 } else { h(~n) } }
fn f(mut ~n: mut ~Int) { b(bump, ~n, 3) }`,
            access,
        ],
        [
            'a function given a writer, where one given only readers is expected',
            `fn calls(h: (~Int) => Int) { let mut v = 1
  h(~v) }
${bump}fn use(k: ((mut ~Int) => Int) => Int) { k(bump) }
fn f() { use(calls) }`,
            access,
        ],
        [
            'a function that gives a read-only lens where a writable one is expected',
            `${view}fn ap(h: (mut ~{a: Int}) => mut ~Int, mut ~r: mut ~{a: Int}) { h(~r) := 3 }
fn f(mut ~r: mut ~{a: Int}) { ap(view, ~r) }`,
            access,
        ],
        [
            'a function that gives a read-only lens where the caller writes through it',
            `${view}fn ap(h, mut ~r: mut ~{a: Int}) { h(~r) := 3 }
fn f(mut ~r: mut ~{a: Int}) { ap(view, ~r) }`,
            access,
        ],
        [
            'writing through what a function that is not known gives of a read-only lens',
            'fn ap(h, ~n: ~{a: Int}) { h(~n) := 3 }',
            'readonly-lens-write',
        ],
        [
            'a lens that changes its type, where a read-only one is expected',
            `fn change(mut ~r: mut Int/Bool): (mut Int/Bool) { ~r }
fn use(h: (mut Int/Bool) => ~Int) { () }
fn f() { use(change) }`,
            access,
        ],
        [
            'a reader where a function that changes the type is expected',
            `${peek}fn use(h: (mut Int/Bool) => Int) { () }
fn f() { use(peek) }`,
            'type-mismatch',
        ],
        [
            'a function that ends a lens where one that reads is expected',
            `fn end(own ~r: own ~Int) { dup(~r) }
fn use(h: (~Int) => Int) { () }
fn f() { use(end) }`,
            'lens-ownership-mismatch',
        ],
        [
            'a reader where a function that ends the lens is expected',
            `${peek}fn use(h: (own ~Int) => Int) { () }
fn f() { use(peek) }`,
            'lens-ownership-mismatch',
        ],
        [
            'a writable result of a read-only parameter',
            'fn at(~r: ~{a: Int}): (mut ~Int) { ~r.a }',
            access,
        ],
        [
            'a writable result of a read-only parameter, by its signature',
            'at :: (~{a: Int}) => mut ~Int\nfn at(~r) { ~r.a }',
            access,
        ],
        [
            'a writable result that one branch takes from a read-only lens',
            'fn pick(c: Bool, ~a: ~Int, mut ~b: mut ~Int) { ~{match c {true -> a; false -> b}} }',
            access,
        ],
        [
            'a writable result that one branch takes from a function that only lets it be read',
            `fn low(mut ~r: mut ~Int): ~Int { ~r }
fn pick(c: Bool, mut ~w: mut ~Int) { ~{match c {true -> w; false -> low(~w)}} }`,
            access,
        ],
        [
            'writing through a choice, one branch of which is read-only',
            `fn low(mut ~r: mut ~Int): ~Int { ~r }
fn f(c: Bool, mut ~w: mut ~Int) { let x = ~{match c {true -> low(~w); false -> w}}
  x := 3 }`,
            'readonly-lens-write',
        ],
        [
            'writing through part of a read-only result',
            `fn at(mut ~r: mut ~{a: {b: Int}}): ~{b: Int} { ~r.a }
fn f(mut ~r: mut ~{a: {b: Int}}) { let x = ~at(~r)
  x.b := 3 }`,
            'readonly-lens-write',
        ],
        ['a parameter annotated as another kind of lens', 'fn f(mut ~r: ~Int) { dup(~r) }', access],
        [
            'a definition that writes, whose signature says it reads',
            'f :: (~Int) => ()\nfn f(mut ~r) { r := 3 }',
            access,
        ],
        [
            'a borrowed result annotated as an owned one',
            'fn at(mut ~r: mut ~{a: Int}): (own ~Int) { ~r.a }',
            'lens-ownership-mismatch',
        ],
        [
            'an element view of a read-only result, passed to a writer',
            `fn at(mut ~r: mut ~{a: Vector(Int)}): ~Vector(Int) { ~r.a }
${bump}fn f(mut ~r: mut ~{a: Vector(Int)}) { let v = ~at(~r)
  bump(~v[0]) }`,
            access,
        ],
    ];
    for (const [name, source, code] of rejected)
        it(name, () => expect(outcome(dual(source)).code).toBe(code));

    it('names both spellings and which way round they fit', () => {
        const { message } = outcome(
            dual(`${bump}fn ap(h, ~n: ~Int) { h(~n) }
fn f(~n: ~Int) { ap(bump, ~n) }`),
        );
        expect(message).toContain('(mut ~Int) => mut Int');
        expect(message).toContain('parameter 1');
        expect(message).toContain(
            'A function that takes `~` fits where one that takes `mut ~` is expected, but not the other way round',
        );
    });
});

describe('the typed IR', () => {
    type Lens = 'read' | 'own' | undefined;
    const int = { tag: 'con' as const, name: 'Int', args: [] };
    const lens = (lensMode: Lens) => ({
        tag: 'flow' as const,
        read: int,
        write: int,
        ...(lensMode ? { lensMode } : {}),
        ...(lensMode === 'read' ? { replaceable: false as const } : {}),
    });
    const takes = (mode: Lens): SemanticType => ({
        tag: 'fn',
        args: [lens(mode)],
        result: { tag: 'plain', value: int },
    });
    const gives = (mode: Lens): SemanticType => ({ tag: 'fn', args: [], result: lens(mode) });
    const given = (value: SemanticType): SemanticType => ({
        tag: 'fn',
        args: [{ tag: 'plain', value }],
        result: { tag: 'plain', value: int },
    });

    it('lets a function value weaken one way, which turns round inside a parameter', () => {
        expect(ownershipFits(takes('read'), takes(undefined))).toBe(true);
        expect(ownershipFits(takes(undefined), takes('read'))).toBe(false);
        expect(ownershipFits(gives(undefined), gives('read'))).toBe(true);
        expect(ownershipFits(gives('read'), gives(undefined))).toBe(false);
        expect(ownershipFits(given(takes(undefined)), given(takes('read')))).toBe(true);
        expect(ownershipFits(given(takes('read')), given(takes(undefined)))).toBe(false);
    });

    it('keeps who ends a lens exact', () => {
        for (const other of ['read', undefined] as const)
            for (const make of [takes, gives]) {
                expect(ownershipFits(make('own'), make(other))).toBe(false);
                expect(ownershipFits(make(other), make('own'))).toBe(false);
            }
    });

    it('compiles functions that differ only in lens access as one type', () => {
        expect(typeKey(takes('read'))).toBe(typeKey(takes(undefined)));
        expect(typeKey(gives('read'))).toBe(typeKey(gives(undefined)));
        expect(typeKey(takes('own'))).not.toBe(typeKey(takes(undefined)));
    });
});

describe('pure mode', () => {
    it('gives a builtin reader to a callback that takes a writable lens, as before', () => {
        const source = `fn apply(f, ~s) { f(~s) }
fn choose(c) { match c {true -> fn (~x) (dup(~x) + 3); false -> dup} }
{let x = 2
 let f = choose(true)
 let g = choose(false)
 let v = [:1, 2:]
 (f(~x), g(~x), apply(Vector.size, ~v), x)}`;
        expect(executeTypedProgram(checkSource(source, { mode: 'pure' })) as unknown).toEqual([
            5, 2, 2, 2,
        ]);
    });
});

describe('functions of another module', () => {
    const files = {
        '/app/Lib.lm': `// laminar: dual
type Lib := [Lib]
impl Lib {
  peek :: (~Int) ={![]}> Int
  fn peek(~n) { dup(~n) }
  fn bump(mut ~n) { n := n + 1
    dup(~n) }
  each :: ((mut ~Int) => Int, mut ~Int) => Int
  fn each(h, mut ~n) { h(~n) + h(~n) }
  fn look(h: (~Int) => Int, ~n: ~Int) { h(~n) }
  fn field(mut ~r: mut ~{a: Int}) { ~r.a }
}
`,
    };
    const check = (body: string) =>
        checkProgram(
            { id: '/app/main.lm', path: '/app/main.lm', text: dual(`import Lib\n${body}`) },
            { host: new MemoryModuleHost(files), mode: 'dual' },
        );

    it('weakens through a published signature', () => {
        const program =
            check(`fn via(h: (mut ~{a: Int}) => ~Int, mut ~r: mut ~{a: Int}) { dup(~h(~r)) }
{ let mut n = 4
  let mut r = {a: 7}
  let a = Lib.each(Lib.peek, ~n)
  let b = Lib.each(Lib.bump, ~n)
  let c = Lib.look(Lib.peek, ~n)
  (a, b, c, via(Lib.field, ~r)) }`);
        expect(executeTypedProgram(program) as unknown).toEqual([8, 11, 6, 7]);
    });

    it('refuses a writer where a published signature reads', () => {
        let code: string | undefined;
        try {
            check('fn f(~n: ~Int) { Lib.look(Lib.bump, ~n) }');
        } catch (error) {
            code = (error as { diagnostics: { code: string }[] }).diagnostics[0]!.code;
        }
        expect(code).toBe('lens-access-mismatch');
    });
});
