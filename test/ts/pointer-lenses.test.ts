// Phase 1 of docs/plans/ts-pointer-lenses-plan.md. Each program keeps a value, then writes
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
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { checkedEntry } from '@/src/entry-boundary.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { buildTs, type TsSample } from '@/src/backends/ts/build.ts';
import { createRuntime, Vector } from '@/src/backends/ts/runtime.ts';
import { toggleMiddleSource, readItemsSource } from './pointer-lenses-programs.ts';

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

type Case = { name: string; source: string };

/** Runs every case in every build, comparing each run with the reference evaluator. */
function pointerGate(cases: Case[]) {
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
        return modes.map((mode) => {
            const code = compileTs(program, {
                debug: mode.debug,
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
    spawn(fn () { chanSend(ch, src) })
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
        it(`${c.name}: matches the reference evaluator in ordinary, optimized and debug builds`, () => {
            pointerGate([c]);
        });

    it('emits none of the helpers that rebuilt or registered a lens', () => {
        for (const c of [...cases, ...later, ...finishing, ...aggregates])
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

// One test per program, so a failure names the program and a crash in one does not hide the others.
describe('pointer lenses keep their values', () => {
    for (const c of cases)
        it(`${c.name}: matches the reference evaluator in ordinary, optimized and debug builds`, () => {
            pointerGate([c]);
        });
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
            { name: 'read 10 items 12 times', source: readItemsSource(10, 12) },
        ]);
    });
});
