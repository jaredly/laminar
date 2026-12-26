// Tests for docs/done/ts-pointer-lenses-plan.md. In the first group each program keeps a value, then writes
// through a `mut` lens to the storage that value was copied or shared from, and returns both.
// A wrong alias would change the kept value, so these tests pass only while the compiled
// TypeScript keeps the two apart. Every program runs through the reference evaluator and through
// compiled TypeScript in three builds: ordinary (no optimizer), optimized, and debug. The helper
// mirrors `test/ts/phase6-gate.ts`, which always uses the optimizer, so it takes the mode here.
//
// Two write forms are used. `setB(~src)` passes the source to a `mut ~` parameter, whose callee
// writes through a pointer into the lent object. `src.a.b := 9` writes the local directly. Both
// write in place, so both reveal a wrong alias.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { runsAsync } from '../backend/backends.ts';
import { checkSource, compileTs, startsTasks } from '../backend/checked-source.ts';
import { checkedEntry } from '@/src/entry-boundary.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { buildTs, type TsSample } from '@/src/backends/ts/build.ts';
import { createRuntime, Vector, type Lens } from '@/src/backends/ts/runtime.ts';
import {
    rebuildMiddleSource,
    toggleMiddleSource,
    readItemsSource,
} from './pointer-lenses-programs.ts';

setDefaultTimeout(240_000);

const canonical = (v: unknown): unknown => {
    if (typeof v === 'bigint')
        return Number.isSafeInteger(Number(v)) ? Number(v) : { bigint: String(v) };
    if (typeof v === 'number')
        return Number.isNaN(v)
            ? { number: 'NaN' }
            : !Number.isFinite(v)
              ? { number: String(v) }
              : Object.is(v, -0)
                ? { number: '-0' }
                : v;
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if ('bigint' in o) return canonical(BigInt(o.bigint as string));
        if (o.kind === 'variant') return { tag: o.name, items: canonical(o.items) };
        return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, canonical(x)]));
    }
    return v;
};

const modes = [
    { name: 'ordinary', optimize: false, debug: false },
    { name: 'optimized', optimize: true, debug: false },
    { name: 'debug', optimize: true, debug: true },
] as const;
/** The same builds as runs of a scheduler, which the other cases use only if they spawn a task. */
const suspendingModes = modes.map((mode) => ({
    ...mode,
    name: `${mode.name}, suspending`,
    suspending: true,
}));
type Mode = { name: string; optimize: boolean; debug: boolean; suspending?: boolean };

type Case = { name: string; source: string };

/** Runs every case in every build, comparing each run with the reference evaluator. */
/** Until the TypeScript scheduler runs `async` (docs/plans/async-plan.md, phase 4). */
const compiles = (c: Case): boolean => runsAsync('ts') || !startsTasks(c.source);
const itRuns = (c: Case) => it.skipIf(!compiles(c));

function pointerGate(cases: Case[], builds: readonly Mode[] = modes) {
    let serial = 0;
    const entries = cases.flatMap((c) => {
        const program = checkSource(checkedEntry(c.source));
        let disposed = 0;
        const expected = canonical(
            executeTypedProgram(program, {
                maxSteps: 20_000_000,
                seed: 7,
                stdout: () => {},
                onDisposeClosure: () => {
                    disposed++;
                },
            }),
        );
        return builds.map((mode) => {
            const code = compileTs(program, {
                debug: mode.debug,
                ...(mode.suspending ? { suspending: true } : {}),
                optimization: { optimize: mode.optimize },
            }).code.replace('export function main(host:', 'export function programMain(host:');
            const source =
                code +
                '\nexport function main(host:TsHost={}) {const value=programMain(host);return [value,disposalCount()] as const;}';
            return {
                name: `pl_${serial++}`,
                label: `${c.name} (${mode.name})`,
                source,
                expected: { result: [expected, mode.debug ? disposed : 0] },
            };
        });
    });
    const build = buildTs(
        entries.map(({ name, source }): TsSample => ({ name, source, stdin: '' })),
    );
    try {
        expect(build.tscInvocations).toBe(1);
        expect(build.runs.length).toBe(entries.length * 2);
        // Collect every mismatch, so one failure lists each case and build that disagrees.
        const mismatches = build.runs
            .map((run) => {
                const entry = entries.find((e) => e.name === run.name)!;
                const got = canonical(run.result);
                return Bun.deepEquals(got, entry.expected, true)
                    ? undefined
                    : { label: `${entry.label} on ${run.runtime}`, got, expected: entry.expected };
            })
            .filter((m) => m !== undefined);
        expect(mismatches.map((m) => m.label)).toEqual([]);
        expect(mismatches).toEqual([]);
    } finally {
        build.cleanup();
    }
}

const setB = `fn setB(mut ~r) {
    r.a.b := 9
    ()
}
`;
const setV = `fn setV(mut ~r) {
    r.outer.inner.v := 9
    ()
}
`;
// The two write forms. `{W}` in a template is replaced by one of them.
const throughLens = 'setB(~src)';
const direct = 'src.a.b := 9\n    ()';

/** A case whose source is written through the lens parameter and directly, as two programs. */
const bothWrites = (name: string, template: string): Case[] => [
    { name: `${name} (through a mut lens)`, source: template.replace('{W}', throughLens) },
    { name: `${name} (direct write)`, source: template.replace('{W}', direct) },
];

const cases: Case[] = [
    ...bothWrites(
        'dup: a copy kept while its source is written',
        `${setB}{
    let mut src = {a: {b: 1}, c: 2}
    let kept = dup(~src)
    {W}
    (kept, src)
}`,
    ),
    ...bothWrites(
        'frozen binding: a shared value kept while a copy is written',
        `${setB}{
    let frozen = {a: {b: 1}, c: 2}
    let mut src = dup(frozen)
    {W}
    (frozen, src)
}`,
    ),
    ...bothWrites(
        'record spread: the spread-from record kept while the new record is written',
        `${setB}{
    let mut base = {a: {b: 1}, c: 2}
    let kept = dup(~base)
    let mut src = {...base, c = 5}
    {W}
    (kept, src)
}`,
    ),
    ...bothWrites(
        'closure capture: a closure over a copy keeps it while the source is written',
        `${setB}{
    let mut src = {a: {b: 1}, c: 2}
    let snap = dup(~src)
    let f = fn () { snap.a.b }
    {W}
    (f(), snap, src)
}`,
    ),
    {
        name: 'nested record: a copy of an inner record kept while the outer is written',
        source: `${setV}{
    let mut src = {outer: {inner: {v: 1}}, other: 0}
    let kept = dup(~src.outer)
    setV(~src)
    (kept, src)
}`,
    },
    {
        name: 'nested record: a copy of an inner record kept while it is written directly',
        source: `{
    let mut src = {outer: {inner: {v: 1}}, other: 0}
    let kept = dup(~src.outer)
    src.outer.inner.v := 9
    ()
    (kept, src)
}`,
    },
    ...bothWrites(
        'constant: a shared constant read, a copy written',
        `const k = {a: {b: 1}, c: 2}
${setB}{
    let first = k
    let mut src = dup(k)
    {W}
    (first, src, k)
}`,
    ),
    ...bothWrites(
        'constant used twice: a mutated copy, then the constant read again',
        `const k = {a: {b: 1}, c: 2}
${setB}fn readTwice() {
    let first = dup(~k.a.b)
    let mut src = dup(k)
    {W}
    (first, src, dup(~k.a.b))
}
{
    let kept = k
    (readTwice(), kept, k)
}`,
    ),
    ...bothWrites(
        'swap: the previous contents kept while the new contents are written',
        `${setB}{
    let mut src = {a: {b: 1}, c: 2}
    let kept = src.a := {b: 5}
    {W}
    (kept, src)
}`,
    ),
    ...bothWrites(
        'a value caught from an error, kept while the source is written',
        `alias Shape = {a: {b: Int}}
alias Problem = [Bad(Shape)]
${setB}fail :: (mut ~Shape) ={Problem}> Shape
fn fail(mut ~r) {
    r.a.b := 5
    throw Bad(dup(~r))
}
{
    let mut src = {a: {b: 1}}
    let kept = try { fail(~src) } catch { Bad(v) -> v }
    {W}
    (kept, src)
}`,
    ),
    {
        name: 'list tail: a copied tail kept while the head is written through a match',
        source: `fn bumpAll(mut ~xs) {
    match ~xs {
        [] -> ()
        [h, ...t] -> {
            h.a.b := 9
            bumpAll(~t)
        }
    }
}
{
    let mut xs = [{a: {b: 1}}, {a: {b: 2}}]
    let kept = match ~xs {
        [_, ...rest] -> dup(~rest)
        [] -> []
    }
    bumpAll(~xs)
    (kept, xs)
}`,
    },
    {
        name: 'toggling through a match: items kept before the toggle, list written',
        source: `alias Item = {on: Bool}
fn toggle(mut ~xs) {
    match ~xs {
        [] -> ()
        [item, ...rest] -> {
            item.on := not dup(~item.on)
            toggle(~rest)
        }
    }
}
{
    let mut xs = [{on: false}, {on: false}, {on: true}]
    let before = dup(~xs)
    toggle(~xs)
    (before, xs)
}`,
    },
    {
        name: 'toggling through a match inside a closure',
        source: `alias Item = {on: Bool}
fn toggle(mut ~xs) {
    match ~xs {
        [] -> ()
        [item, ...rest] -> {
            item.on := not dup(~item.on)
            toggle(~rest)
        }
    }
}
{
    let mut xs = [{on: false}, {on: true}]
    let before = dup(~xs)
    let flip = fn (mut ~ys) { toggle(~ys) }
    flip(~xs)
    flip(~xs)
    flip(~xs)
    (before, xs)
}`,
    },
    {
        name: 'a throw midway through a match through a lens: writes before it stay',
        source: `alias Stop = [Halt(Int)]
alias Item = {n: Int}
bumpUntil :: (mut ~List(Item), Int) ={Stop}> ()
fn bumpUntil(mut ~xs, limit) {
    match ~xs {
        [] -> ()
        [item, ...rest] -> {
            item.n := dup(~item.n) + 1
            if dup(~item.n) > limit {
                throw Halt(dup(~item.n))
            }
            bumpUntil(~rest, limit)
        }
    }
}
{
    let mut xs = [{n: 1}, {n: 2}, {n: 3}, {n: 4}]
    let before = dup(~xs)
    let stopped = try {
        bumpUntil(~xs, 3)
        0
    } catch { Halt(n) -> n }
    (stopped, before, xs)
}`,
    },
    ...bothWrites(
        'channel: a value sent is written by the receiver while the sender keeps a copy',
        `${setB}{
    let mut src = {a: {b: 1}, c: 2}
    let kept = dup(~src)
    let ch = chanNew()
    Task.detach(~async chanSend(ch, src))
    let mut src = chanRecv(ch)
    {W}
    (kept, src)
}`,
    ),
    ...bothWrites(
        'injected dependency: a dup of a dependency is written while the dependency is kept',
        `${setB}{
    let frozen = {a: {b: 1}, c: 2}
    inject cfg = frozen
    let mut src = dup(#cfg)
    {W}
    (#cfg, src)
}`,
    ),
];

// A place that is lent directly may be replaced by a later argument, or by the right side of an
// assignment. The checker refuses that only for a computed lens. The pointer has to be into what the
// place holds when the lens is used, not when it is written in the source.
const later: Case[] = [
    {
        name: 'the right side of an assignment replaces the root of its target',
        source: `{
    let mut p = {a: {b: 1}, c: 2}
    let old = p.a.b := { p := {a: {b: 7}, c: 5}
        3 }
    p.a.b := { p.a := {b: 8}
        4 }
    (old, p)
}`,
    },
    {
        name: 'a later argument replaces what an earlier one points into',
        source: `fn add(mut ~x, y) { x := x + y
    () }
{
    let mut p = {a: {b: 1}, c: 2}
    add(~p.a.b, { p := {a: {b: 7}, c: 5}
        3 })
    p
}`,
    },
    {
        name: 'a later argument replaces what a part of an aggregate lens points into',
        source: `fn set(mut ~(x, y), n) { x := dup(n)
    y := y + 1
    () }
{
    let mut p = {a: {b: 1}, c: 2}
    set(~(p.a.b, p.c), { p := {a: {b: 7}, c: 5}
        3 })
    p
}`,
    },
    {
        name: 'a later argument replaces what a match through a lens bound',
        source: `fn set(mut ~x, n) { x := dup(n)
    () }
{
    let mut p = ({a: {b: 1}}, 2)
    match ~p {
        (x, y) -> {
            set(~x.a.b, { x := {a: {b: 10}}
                y := 6
                4 })
            x.a.b := { x := {a: {b: 11}}
                x.a.b + 1 }
        }
    }
    p
}`,
    },
];

const shifted = `fn shifted(mut ~x) ~{
    lens final <- x + 2
    x := final * 10
}
fn bump(mut ~y) { y := y * 3
    () }
`;
// A reborrow is the lens itself, so whoever holds one must not finish it. The clean-up of `shifted`
// multiplies, so running it twice, or not at all, changes the result.
const finishing: Case[] = [
    {
        name: 'a computed lens is finished once, however often it is reborrowed',
        source: `${shifted}fn twice(mut ~y) { bump(~y)
    bump(~y) }
{
    let mut n = 1
    twice(~shifted(~n))
    n
}`,
    },
    {
        name: 'a function that returns the lens it was lent does not end it',
        source: `${shifted}fn pass(mut ~y) ~y
{
    let mut n = 1
    bump(~pass(~shifted(~n)))
    pass(~pass(~n)) := 4
    pass(~shifted(~n)) := 5
    n
}`,
    },
    {
        name: 'an aggregate lens ends its computed parts and not its lent ones',
        source: `${shifted}fn both(mut ~(a, b)) { a := a * 3
    b := b + 1
    () }
fn go(mut ~x, mut ~y) { both(~(x, shifted(~y)))
    both(~(x, y))
    both(~(x, shifted(~y))) }
{
    let mut n = 1
    let mut m = 1
    go(~shifted(~n), ~m)
    (n, m)
}`,
    },
];

// An aggregate lens has no object of its own to point into.
const aggregates: Case[] = [
    {
        name: 'a field written through an aggregate lens reaches the place it is of',
        source: `fn inner(mut ~x) { x := x + 1
    () }
fn w(mut ~(p, q)) { p.a := 5
    q := 6
    () }
fn w2(mut ~t) {
    w(~t)
    let (a, b) = ~t
    inner(~b)
    inner(~a.a)
}
{
    let mut n = {a: 1, z: 0}
    let mut m = {q: 2}
    w2(~(n, m.q))
    (n, m)
}`,
    },
    {
        name: 'lenses returned as a swapped pair',
        source: `${shifted}fn flip(mut ~(x, y)) ~(y, x)
fn w(mut ~(x, y)) { x := 7
    y := y + 1
    () }
{
    let mut p = (1, 2)
    w(~flip(~flip(~p)))
    w(~flip(~p))
    let mut a = 1
    let mut b = 2
    w(~flip(~(a, shifted(~b))))
    (p, a, b)
}`,
    },
    {
        name: 'elements of nested vectors, and a slice',
        source: `fn inner(mut ~x) { x := x + 1
    () }
fn first(mut ~s) { s[0] := {a: 77}
    () }
{
    let mut v = [:[:1, 2:], [:3:]:]
    inner(~v[0][1])
    v[1][0] := 9
    let mut old = v[0][0] := 8
    let mut r = [:{a: 1}, {a: 2}, {a: 3}:]
    first(~Vector.slice(1, 3, ~r))
    (old, v, r)
}`,
    },
];

describe('pointer lenses point at what a place holds when they are used', () => {
    for (const c of [...later, ...finishing, ...aggregates])
        itRuns(c)(
            `${c.name}: matches the reference evaluator in ordinary, optimized and debug builds`,
            () => {
                pointerGate([c]);
            },
        );

    it('emits none of the helpers that rebuilt or registered a lens', () => {
        for (const c of [...cases, ...later, ...finishing, ...aggregates, ...matches].filter(
            compiles,
        ))
            for (const mode of modes) {
                const { code } = compileTs(checkSource(checkedEntry(c.source)), {
                    debug: mode.debug,
                    optimization: { optimize: mode.optimize },
                });
                // The whole module, with its runtime.
                expect(code).not.toMatch(/\b(setPath|references)\b|\bconst (project|borrow)\b/);
                expect(code).not.toMatch(/\brt\.(project|borrow)\b/);
            }
    });
});

describe('debug builds still see an empty part', () => {
    // A pointer empties a part without telling the vectors around it, so the check looks for itself.
    it('finds a hole inside a nested vector, a record and a tuple, and sees it filled again', () => {
        const rt = createRuntime({ debug: true });
        const parent = rt.cell(new Vector([new Vector([{ a: [1, 2] as [number, number] }])]));
        const record = rt.element(0, rt.element(0, parent, false), false);
        const part = rt.part<number>(record, ['a', 1]);
        expect(rt.move(part)).toBe(2);
        expect(() => rt.read(parent)).toThrow('empty-place');
        part.replace(3);
        expect(rt.read(parent).items).toHaveLength(1);
        rt.move(record);
        expect(() => rt.read(parent)).toThrow('empty-place');
        record.replace({ a: [4, 5] });
        expect(() => rt.read(parent)).not.toThrow();
    });
});

// Every name of a borrowed match is a pointer into the value that was matched, unless its arm leaves
// another type. The arm copies nothing out and puts nothing back.
const matches: Case[] = [
    {
        name: 'swapping the two fields of a cell, down a tree',
        source: `type Tree = [Leaf(Int), Node(Tree, Tree)]
fn mirror(mut ~t) {
    match ~t {
        Tree.Leaf(n) -> {
            n := n + 10
            ()
        }
        Tree.Node(a, b) -> {
            let mut held = a
            a := b
            b := held
            mirror(~a)
            mirror(~b)
        }
    }
}
{
    let mut t = Tree.Node(Tree.Node(Tree.Leaf(1), Tree.Leaf(2)), Tree.Leaf(3))
    let before = dup(~t)
    mirror(~t)
    (before, t)
}`,
    },
    {
        name: 'the two fields of a cell exchanged through a chained assignment',
        source: `type Row(a, b) = [Row(a, b)]
{
    let mut r = Row.Row([1, 2], [3])
    match ~r {
        Row.Row(a, b) -> {
            a := b := a
            ()
        }
    }
    r
}`,
    },
    {
        name: '`rest` replaced while iterating, and a match inside a match',
        source: `fn walk(mut ~xs) {
    match ~xs {
        [] -> ()
        [item, ...rest] -> {
            if dup(~item) == 2 {
                rest := [10, 20]
                ()
            } else { () }
            if dup(~item) == 10 {
                let mut tail = rest
                rest := [11, ...tail]
                ()
            } else { () }
            item := item + 100
            walk(~rest)
        }
    }
}
fn dropEven(mut ~xs) {
    match ~xs {
        [] -> ()
        [item, ...rest] -> {
            match ~rest {
                [] -> ()
                [next, ...more] -> {
                    next := next * 2
                    ()
                }
            }
            dropEven(~rest)
        }
    }
}
{
    let mut xs = [1, 2, 3, 4]
    let before = dup(~xs)
    walk(~xs)
    let mid = dup(~xs)
    dropEven(~xs)
    (before, mid, xs)
}`,
    },
    {
        name: 'reshaping arms next to pointing arms, one inside the other',
        source: `type Row(a, b) = [Row(a, b), Empty]
fn mark(mut ~xs) {
    match ~xs {
        [] -> ()
        [item, ...rest] -> {
            item := "s"
            mark(~rest)
        }
    }
}
fn half(mut ~r) {
    match ~r {
        Row.Row(a, b) -> {
            a := true
            b.n := 5
            ()
        }
        Row.Empty -> ()
    }
}
fn outer(mut ~p) {
    match ~p {
        (r, xs, k) -> {
            half(~r)
            k := k + 1
            mark(~xs)
        }
    }
}
{
    let mut p = (Row.Row(1, {n: 2}), [1, 2, 3], 7)
    let before = dup(~p)
    outer(~p)
    (before, p)
}`,
    },
    {
        name: 'reshaping arms of aggregate lenses, with a computed part',
        source: `fn shifted(mut ~x) ~{
    lens final <- x + 2
    x := final * 10
}
fn retype(mut ~t) {
    match ~t {
        ((a, b), Some(c)) -> {
            a := "a"
            c := [dup(~b)]
            b := b + 1
            ()
        }
        ((a, _), None) -> {
            a := "none"
            ()
        }
    }
}
{
    let mut x = 1
    let mut y = 2
    let mut z = Some(3)
    retype(~((x, y), z))
    let mut p = (4, 5)
    let mut q = None
    retype(~(p, q))
    let mut m = 1
    let mut n = 2
    let mut w = Some(6)
    match ~((m, shifted(~n)), w) {
        ((a, b), Some(c)) -> {
            a := "m"
            b := b + 1
            c := true
            ()
        }
        ((a, _), None) -> {
            a := "z"
            ()
        }
    }
    let mut both = ((1, 2), (3, 4))
    match ~both {
        (l, (c, d)) -> {
            c := "c"
            match ~l {
                (a, b) -> {
                    a := dup(~b)
                    b := dup(~a) + 1
                    ()
                }
            }
        }
    }
    (x, y, z, p, q, m, n, w, both)
}`,
    },
    {
        name: 'aggregate lenses matched and then written, known and passed',
        source: `type Row(a, b) = [Row(a, b)]
fn either(mut ~pair) {
    match ~pair {
        (Some(x), y) -> {
            x := x + 1
            y.n := y.n + dup(~x)
            ()
        }
        (None, y) -> {
            y := {n: 50}
            ()
        }
    }
}
fn whole(mut ~pair) {
    match ~pair {
        (a, b) -> {
            let mut held = a
            a := b
            b := held
            ()
        }
    }
}
fn some(mut ~o) {
    match ~o {
        Some(p) -> {
            p.a := p.a + 5
            ()
        }
        None -> ()
    }
}
fn deep(mut ~t) {
    match ~t {
        ((a, b), Row.Row(c, d)) -> {
            a := a + 1
            b.n := 9
            c := c * 2
            d := [dup(~c), ...d]
            ()
        }
    }
}
fn deepWhole(mut ~t) {
    match ~t {
        (ab, c) -> {
            let (a, b) = ~ab
            a := a + 100
            let mut kept = dup(~b)
            b.n := dup(~a) + 1
            c := (dup(~a), kept)
            ()
        }
    }
}
{
    let mut o = Some(1)
    let mut n = {n: 2}
    either(~(o, n))
    let mut z = None
    if dup(~n.n) == 0 { z := Some(1)
        () } else { () }
    let mut m = {n: 3}
    either(~(z, m))
    let mut p = 1
    let mut q = 2
    whole(~(p, q))
    let mut r = {a: 1}
    some(~Some(r))
    let mut v = 1
    let mut w = {n: 1}
    let mut c = 3
    let mut d = [4]
    deep(~((v, w), Row.Row(c, d)))
    let mut log = ((0, {n: 0}), (0, {n: 0}))
    deepWhole(~((v, w), log))
    match ~(p, (v, w)) {
        (x, (y, u)) -> {
            x := dup(~y)
            y := 1000
            u.n := u.n + 1
            ()
        }
    }
    match ~(o, r) {
        (Some(x), y) -> {
            x := dup(~y.a)
            y := {a: 77}
            ()
        }
        (None, _) -> ()
    }
    (o, n, m, p, q, r, v, w, c, d, log)
}`,
    },
    {
        name: 'a match through a computed lens ends it once',
        source: `fn shifted(mut ~x) ~{
    lens final <- x + 2
    x := final * 10
}
fn shown(mut ~o) ~{
    lens final <- Some(o)
    o := match final { Some(v) -> v * 3
        None -> 0 }
}
fn bumpAll(mut ~xs, mut ~n) {
    match ~xs {
        [] -> { n := n + 1
            () }
        [item, ...rest] -> {
            match ~shifted(~item) {
                v -> {
                    v := v + 1
                    ()
                }
            }
            n := n + dup(~item)
            bumpAll(~rest, ~n)
        }
    }
}
fn both(mut ~t) { match ~t { (a, b) -> { a := dup(~b)
    b := 3
    () } } }
{
    let mut xs = [1, 2, 3]
    let mut n = 0
    bumpAll(~xs, ~n)
    let mut a = 1
    match ~shown(~a) { Some(v) -> { v := v + 1
            () }
        None -> () }
    let mut b = 4
    both(~(shifted(~a), shifted(~b)))
    (xs, n, a, b)
}`,
    },
    {
        name: 'a throw midway, after swaps and refills: writes before it stay',
        source: `type Tree = [Leaf(Int), Node(Tree, Tree)]
alias Stop = [Halt(Int)]
walk :: (mut ~Tree) ={Stop}> ()
fn walk(mut ~t) {
    match ~t {
        Tree.Leaf(n) -> {
            n := n + 10
            if dup(~n) > 12 { throw Halt(dup(~n)) } else { () }
        }
        Tree.Node(a, b) -> {
            let mut held = a
            a := b
            b := held
            walk(~a)
            walk(~b)
        }
    }
}
refill :: (mut ~List(Int), Int) ={Stop}> ()
fn refill(mut ~xs, limit) {
    match ~xs {
        [] -> ()
        [item, ...rest] -> {
            let mut old = item
            item := dup(~old) + 1
            let mut tail = rest
            rest := [dup(~old), ...tail]
            if dup(~old) == limit { throw Halt(dup(~old)) } else { () }
            match ~rest {
                [] -> ()
                [_, ...more] -> refill(~more, limit)
            }
        }
    }
}
{
    let mut t = Tree.Node(Tree.Node(Tree.Leaf(3), Tree.Leaf(2)), Tree.Leaf(1))
    let a = try { walk(~t)
        0 } catch { Halt(n) -> n }
    let mut xs = [1, 2, 3]
    let b = try { refill(~xs, 2)
        0 } catch { Halt(n) -> n }
    (a, t, b, xs)
}`,
    },
    {
        name: 'lenses returned out of a match',
        source: `fn find(mut want, mut ~xs) ~{
    match ~xs {
        [item, ...rest] -> {
            match (dup(~item) == dup(~want)) {
                true -> Some(item)
                false -> {
                    find(want, ~rest)
                }
            }
        }
        [] -> None
    }
}
fn rest(mut ~xs) ~{
    match ~xs {
        [_, ...more] -> {
            Some(more)
        }
        [] -> None
    }
}
fn first(mut ~p) ~{
    match ~p {
        (a, b) -> a
    }
}
{
    let mut xs = [1, 2, 3]
    match ~find(2, ~xs) {
        Some(x) -> {
            x := 20
            ()
        }
        None -> ()
    }
    match ~rest(~xs) {
        Some(more) -> {
            more := [5, ...more]
            ()
        }
        None -> ()
    }
    let mut p = ({n: 1}, 2)
    first(~p) := {n: 7}
    let mut a = 1
    let mut b = 2
    first(~(a, b)) := 9
    (xs, p, a, b)
}`,
    },
    {
        name: 'literals, wildcards, records and whole values in patterns',
        source: `type Shape = [Circle(Int, String), Box({w: Int, h: Int}), Dot]
fn go(mut ~s) {
    match ~s {
        Shape.Circle(1, name) -> { name := "one"
            () }
        Shape.Circle(r, "big") -> { r := r * 2
            () }
        Shape.Circle(_, name) -> { name := "other"
            () }
        Shape.Box({w: 1, h}) -> { h := 0
            () }
        Shape.Box({w, h}) -> { w := dup(~h)
            h := dup(~w) + 1
            () }
        other -> { other := Shape.Circle(0, "dot")
            () }
    }
}
fn nested(mut ~p) {
    match ~p {
        (Some([1, ...rest]), k) -> { rest := [dup(~k), ...rest]
            k := 0
            () }
        (Some([x, y, ...rest]), 5) -> { x := dup(~y)
            y := 50
            () }
        (_, k) -> { k := k + 1
            () }
    }
}
{
    let mut a = Shape.Circle(1, "a")
    let mut b = Shape.Circle(2, "big")
    let mut c = Shape.Circle(3, "c")
    let mut d = Shape.Box({w: 1, h: 2})
    let mut e = Shape.Box({w: 2, h: 3})
    let mut f = Shape.Dot
    go(~a)
    go(~b)
    go(~c)
    go(~d)
    go(~e)
    go(~f)
    let mut n1 = (Some([1, 2]), 3)
    let mut n2 = (Some([2, 3, 4]), 5)
    let mut n3 = (Some([2, 3, 4]), 6)
    nested(~n1)
    nested(~n2)
    nested(~n3)
    (a, b, c, d, e, f, n1, n2, n3)
}`,
    },
    {
        name: 'nominal wrappers and boxes',
        source: `type Counter = Int
type Wrap(a) = {inner: a, tag: Int}
type Name = [Name(List(Int))]
fn addTo(mut ~n) { match ~n { Name.Name(xs) -> { xs := [0, ...xs]
    () } } }
fn bumpW(mut ~w) { match ~w { Wrap({inner, tag}) -> { inner.k := inner.k + 1
    tag := tag + dup(~inner.k)
    () } } }
fn bumpC(mut ~c) { match ~c { Counter(n) -> { n := n + 1
    () } } }
{
    let mut n = Name.Name([1])
    addTo(~n)
    let mut c = Counter(1)
    bumpC(~c)
    let mut w = Wrap({inner: {k: 1}, tag: 2})
    let kept = dup(~w)
    bumpW(~w)
    let Counter(k) = c
    (n, k, kept, w)
}`,
    },
    {
        name: 'vectors in patterns, and matches on their elements',
        source: `fn go(mut ~p) {
    match ~p {
        {items, count} -> {
            match ~items[0] { {on, xs} -> { on := true
                () } }
            items[1] := {on: true, xs: [:4:]}
            match ~items[1] { {on, xs} -> { on := false
                xs[0] := 5
                () } }
            count := 2
            ()
        }
    }
}
{
    let mut p = {items: [:{on: false, xs: [:1:]}, {on: false, xs: [:2, 3:]}:], count: 0}
    let before = dup(~p)
    go(~p)
    let mut ys = [:[1, 2], [3]:]
    match ~ys[1] { [] -> ()
        [y, ...rest] -> { rest := [dup(~y)]
            y := 9
            () } }
    (before, p, ys)
}`,
    },
    {
        name: 'a name captured by a closure and refilled',
        source: `{
    let mut r = (1, [2, 3])
    match ~r {
        (h, rest) -> {
            let mut f = fn () h
            h := 4
            rest := [10, ...rest]
            h := h + f()
            ()
        }
    }
    r
}`,
    },
    {
        name: 'shared values and constants matched through read-only lenses',
        source: `fn sum(~xs, acc) {
    match ~xs {
        [] -> acc
        [{n}, ...rest] -> sum(~rest, acc + dup(~n))
    }
}
fn same(~a, ~b) {
    match ~(a, b) {
        ([], []) -> true
        ([x, ...p], [y, ...q]) -> dup(~x.n) == dup(~y.n) && same(~p, ~q)
        _ -> false
    }
}
const k = [{n: 1}, {n: 2}]
{
    let s = [{n: 1}, {n: 2}]
    let first = match ~s { [] -> {n: 0}
        [h, ...rest] -> dup(~h) }
    let mut m = dup(~s)
    match ~m { [] -> ()
        [h, ...rest] -> { h.n := 5
            () } }
    (sum(~s, 0), sum(~k, 0), same(~s, ~k), same(~m, ~k), first, s, m, k)
}`,
    },
    {
        name: 'a match suspended between its writes',
        source: `fn walk(ch, mut ~xs) {
    match ~xs {
        [] -> ()
        [item, ...rest] -> {
            let old = !item.n
            item := {n: chanRecv(ch) + old}
            walk(ch, ~rest)
        }
    }
}
{
    let ch = chanNew()
    Task.detach(~async (fn () { chanSend(ch, 10)
        chanSend(ch, 20)
        chanSend(ch, 30) })())
    let mut xs = [{n: 1}, {n: 2}, {n: 3}]
    walk(ch, ~xs)
    xs
}`,
    },
];

/** The generated text of one function. */
const functionText = (code: string, name: string): string => {
    const start = code.search(new RegExp(`\\nfunction\\*? ${name}\\b`));
    expect(start).toBeGreaterThan(-1);
    const end = code.slice(start + 1).search(/\n(export )?function\b/);
    return code.slice(start, end < 0 ? undefined : start + 1 + end);
};

describe('a match through a lens points into what it matched', () => {
    for (const c of matches)
        itRuns(c)(`${c.name}: matches the reference evaluator in every build`, () => {
            pointerGate([c], [...modes, ...suspendingModes]);
        });

    it('walks a list in a plain loop: no cleanup stack, and no cells built', () => {
        const emitted = (source: string, optimize: boolean, suspending: boolean) =>
            compileTs(checkSource(checkedEntry(source)), {
                debug: false,
                ...(suspending ? { suspending } : {}),
                optimization: { optimize },
            }).code;
        for (const optimize of [false, true])
            for (const suspending of [false, true]) {
                const toggle = emitted(toggleMiddleSource(10, 11), optimize, suspending);
                const read = emitted(readItemsSource(10, 11), optimize, suspending);
                for (const text of [
                    functionText(toggle, 'walk'),
                    functionText(toggle, 'countOn'),
                    functionText(read, 'countOn'),
                ]) {
                    expect(text).toContain('tail: while(true)');
                    expect(text).toContain('rt.slot');
                    expect(text).not.toMatch(/\bpending\b|\bsettle\b|\bdrain\b/);
                    expect(text).not.toContain('tag:"cons"');
                    expect(text).not.toMatch(/rt\.(cell|scoped)\b/);
                }
            }
        const debug = compileTs(checkSource(checkedEntry(toggleMiddleSource(10, 11))), {
            debug: true,
        }).code;
        expect(functionText(debug, 'walk')).not.toMatch(/tag:"cons"|rt\.cell/);
    });

    it('builds one new value for an arm that reshapes, and none for the arm beside it', () => {
        const { code } = compileTs(
            checkSource(
                checkedEntry(`fn mark(mut ~p) {
    match ~p {
        (Some(x), k) -> {
            x := "s"
            k := k + 1
            ()
        }
        (None, k) -> {
            k := 0
            ()
        }
    }
}
fn bump(mut ~p) {
    match ~p {
        (Some(x), k) -> {
            x := x + 1
            k := k + 1
            ()
        }
        (None, k) -> {
            k := 0
            ()
        }
    }
}
{
    let mut p = (Some(1), 1)
    bump(~p)
    mark(~p)
    p
}`),
            ),
            { debug: false },
        );
        expect(functionText(code, 'mark').split('{tag:"Some"')).toHaveLength(2);
        expect(functionText(code, 'bump')).not.toContain('{tag:');
        expect(functionText(code, 'bump')).not.toContain('rt.cell');
    });

    it('never writes to a shared value that it matches', () => {
        for (const mode of modes) {
            const { code } = compileTs(checkSource(checkedEntry(readItemsSource(10, 11))), {
                debug: mode.debug,
                optimization: { optimize: mode.optimize },
            });
            const text = functionText(code, 'countOn');
            expect(text).toContain('cell.items');
            // A debug build empties its own parameter, `acc`, at the end.
            expect(text).not.toMatch(/cell[^;]*\.replace\(/);
        }
    });

    it('toggles a list of 50,000 items without growing the stack', () => {
        const source = (items: number) => `alias Item = {on: Bool}
fn build(i, mut acc) {
    if i <= 0 { acc } else { build(i - 1, [{on: i < 11}, ...acc]) }
}
fn toggle(mut ~xs) {
    match ~xs {
        [] -> ()
        [item, ...rest] -> {
            item.on := not dup(~item.on)
            toggle(~rest)
        }
    }
}
fn countOn(~xs, acc) {
    match ~xs {
        [] -> acc
        [item, ...rest] -> countOn(~rest, if dup(~item.on) { acc + 1 } else { acc })
    }
}
{
    let mut xs = build(${items}, [])
    toggle(~xs)
    countOn(~xs, 0)
}`;
        // The reference shows what it means at a length it can run.
        pointerGate([{ name: 'toggle 60 items', source: source(60) }]);
        const program = checkSource(checkedEntry(source(50_000)));
        const entries = [false, true].flatMap((optimize) =>
            [false, true].map((suspending) => ({
                name: `long_${optimize}_${suspending}`,
                stdin: '',
                source: compileTs(program, {
                    debug: false,
                    ...(suspending ? { suspending } : {}),
                    optimization: { optimize },
                }).code,
            })),
        );
        const build = buildTs(entries);
        try {
            expect(build.runs).toHaveLength(entries.length * 2);
            for (const run of build.runs)
                expect(canonical(run.result)).toEqual({
                    result: { tag: 'CorpusReturned', items: [49_990] },
                });
        } finally {
            build.cleanup();
        }
    });

    it('passes the name of an aggregate on without a chain of lenses', () => {
        const rt = createRuntime();
        const cell = rt.cell<number>(1);
        let lens: Lens<unknown, never> = cell as unknown as Lens<unknown, never>;
        for (let k = 0; k < 50_000; k++) {
            const box = rt.constructorLens('Box', [lens]);
            lens = rt.slot((rt.target(box) as { items: object }).items, 0);
        }
        lens.replace(2 as never);
        expect(cell.peek()).toBe(2);
    });
});

// One test per program, so a failure names the program and a crash in one does not hide the others.
describe('pointer lenses keep their values', () => {
    for (const c of cases)
        itRuns(c)(
            `${c.name}: matches the reference evaluator in ordinary, optimized and debug builds`,
            () => {
                pointerGate([c]);
            },
        );
});

// The two measurement programs at a size small enough to check meaning. The full sizes are
// measured by test/ts/measure-pointer-lenses.ts; this test only fixes what they must return.
describe('measurement programs keep their meaning', () => {
    it('toggles the middle item and counts the items that are on', () => {
        pointerGate([
            {
                name: 'toggle the middle of a 10-item list 11 times',
                source: toggleMiddleSource(10, 11),
            },
            {
                name: 'make the same toggles by rebuilding the list',
                source: rebuildMiddleSource(10, 11),
            },
            { name: 'read 10 items 12 times', source: readItemsSource(10, 12) },
        ]);
    });
});
