// Phase 1 of docs/plans/ts-pointer-lenses-plan.md. Each program keeps a value, then writes
// through a `mut` lens to the storage that value was copied or shared from, and returns both.
// A wrong alias would change the kept value, so these tests pass only while the compiled
// TypeScript keeps the two apart. Every program runs through the reference evaluator and through
// compiled TypeScript in three builds: ordinary (no optimizer), optimized, and debug. The helper
// mirrors `test/ts/phase6-gate.ts`, which always uses the optimizer, so it takes the mode here.
//
// Two write forms are used. `setB(~src)` passes the source to a `mut ~` parameter, whose callee
// writes through `setPath`. But the call site first rebuilds the lent record (`materialize`, then
// `replace`), so the callee writes into a fresh copy and an alias never reaches it. That copy goes
// away in phase 3, and then these variants can reveal aliases too. `src.a.b := 9` writes the local
// directly, through `rt.project(...).replace` and so `setPath`, and reveals an alias today.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { checkedEntry } from '@/src/entry-boundary.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { buildTs, type TsSample } from '@/src/backends/ts/build.ts';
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
