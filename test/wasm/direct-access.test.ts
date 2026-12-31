/**
 * Phase 4 of docs/done/wasm-boxing-and-allocation-plan.md and Phase 2 of
 * docs/plans/reduce-asteroids-wasm-memory.md: short-lived accesses and known field paths are
 * resolved directly. These tests use the phase 1 measurement helpers for the exit checks and
 * exercise nested fields, field writes and swaps in loops, sibling updates, replaced parents,
 * overlapping slices, aliasing, shared scalar boxes, failing later arguments, restoration,
 * checked payloads and the real AVL audit and sort comparisons.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { compileWasmSource } from '../backend/checked-source.ts';
import { runWasmValue, type WasmValue } from '@/src/backends/wasm/run.ts';
import {
    WORKLOAD_CASES,
    measureSmall,
    measureWorkload,
    type SmallFixture,
} from './measure-costs.ts';

setDefaultTimeout(300_000);

const compile = (source: string, optimize = true) =>
    compileWasmSource(source, {
        singleValue: true,
        maxMemoryPages: 4096,
        optimization: { optimize },
    });

/** Run one single-value entry and require the reserved low memory area to stay untouched. */
const runSingle = (source: string, optimize = true): WasmValue => {
    const { value, instance } = runWasmValue(compile(source, optimize).bytes);
    const memory = instance.exports.memory as WebAssembly.Memory;
    expect(Array.from(new Uint8Array(memory.buffer, 0, 16))).toEqual(Array(16).fill(0));
    return value;
};

const bothOptimizations = (source: string): WasmValue => {
    const optimized = runSingle(source, true);
    expect(runSingle(source, false)).toEqual(optimized);
    return optimized;
};

const directReadLoop: SmallFixture = {
    name: 'direct scalar read loop',
    dataSize: 8,
    source: (n) =>
        `fn read(i, n, acc, mut ~v) { if i == n { acc } else { read(i + 1, n, acc + dup(~v[i % 8]), ~v) } }
{ let mut v = [:1, 2, 3, 4, 5, 6, 7, 8:]
  try { read(0, ${n}, 0, ~v) } catch { mut IndexOutOfBounds(_) -> 0 } }`,
};

const recordSwapLoop: SmallFixture = {
    name: 'record field read/write/swap loop',
    dataSize: null,
    source: (n) =>
        `{
  let mut r = {a: 1, b: 2, p: {x: 3}}
  for i in 0..${n} {
    let old = dup(~r.a)
    r.a = dup(~r.b)
    r.b := dup(old)
    r.p.x := dup(old)
  }
  (r.a, r.b, r.p.x)
}`,
};

const inlineRecordFieldSwapLoop: SmallFixture = {
    name: 'inline record field read/write/swap loop',
    dataSize: 4,
    source: (n) =>
        `{
  let mut v = [:{a: 1, b: 2}, {a: 3, b: 5}, {a: 8, b: 13}, {a: 21, b: 34}:]
  try {
    for i in 0..${n} {
      let j = i % 4
      let k = (j + 1) % 4
      let old = dup(~v[j].a)
      v[j].a = dup(~v[k].a)
      v[k].a := dup(old)
    }
    (dup(~v[0].a), dup(~v[1].a))
  } catch { mut IndexOutOfBounds(_) -> (0, 0) }
}`,
};

describe('phase 2 direct places', () => {
    it('lowers nested record field reads, writes and swaps through known paths', () => {
        expect(
            bothOptimizations(`{
  let mut r = {p: {x: 1, y: 2}, q: 3}
  let read1 = dup(~r.p.x)
  r.p.x = 8
  let old = dup(~r.p.y)
  r.p.y := dup(old) + 1
  let read2 = dup(~r.p.x)
  (read1, old, read2, r.p.x, r.p.y, r.q)
}`),
        ).toEqual([1n, 2n, 8n, 8n, 3n, 3n]);
    });

    it('keeps direct read, write and swap loops free of per-iteration lenses and scalar boxes', () => {
        for (const fixture of [recordSwapLoop, inlineRecordFieldSwapLoop]) {
            const measured = [0, 8, 64].map((n) => measureSmall(fixture, n));
            for (const one of measured) {
                expect(one.valid).toBe(true);
                expect(one.countedMatchesOrdinary).toBe(true);
                expect(one.counters.overflow).toBe(false);
                expect(one.counters.reconciled).toBe(true);
            }
            const descriptors = measured.map(
                (one) => one.counters.allocations.byCategory.lensDescriptor.entries,
            );
            const scalarBoxes = measured.map(
                (one) => one.counters.allocations.byCategory.scalarBox.entries,
            );
            const allocations = measured.map((one) => one.counters.allocations.entries);
            expect(descriptors[2]! - descriptors[0]!).toBe(0);
            expect(scalarBoxes[2]! - scalarBoxes[0]!).toBe(0);
            expect(allocations[2]! - allocations[0]!).toBe(0);
        }
    });

    it('keeps aliasing through two records coherent without mutating shared storage', () => {
        expect(
            bothOptimizations(`{
  let mut a = {p: {x: 1, y: 2}, q: 3}
  let mut b = dup(~a)
  a.p.x = 9
  let independent = dup(~b.p.x)
  b.p.x := dup(~a.p.x)
  a.p.x = 5
  let old = dup(~b.p.x)
  a.p.x := dup(old)
  (independent, a.p.x, b.p.x, a.p.y, b.p.y, old, a.q, b.q)
}`),
        ).toEqual([1n, 9n, 9n, 2n, 2n, 9n, 3n, 3n]);
    });

    it('lowers nested fields of boxed vector elements through the index path', () => {
        expect(
            bothOptimizations(`{
  let mut rows = [:{p: {x: 1}, s: "a"}, {p: {x: 2}, s: "b"}:]
  try {
    let before = dup(~rows[1].p.x)
    rows[1].p.x = 7
    let old = dup(~rows[0].p.x)
    rows[0].p.x := dup(old) + 4
    (before, old, dup(~rows[1].p.x), dup(~rows[0].p.x), dup(~rows[0].s))
  } catch { mut IndexOutOfBounds(_) -> (0, 0, 0, 0, "") }
}`),
        ).toEqual([2n, 1n, 7n, 5n, 'a']);
    });

    it('keeps equal-index swaps and self-swaps intact', () => {
        expect(
            bothOptimizations(`{
  let mut rows = [:{x: 1, y: 10}, {x: 2, y: 20}, {x: 3, y: 30}:]
  try {
    Vector.swapElements(1, 1, ~rows)
    let before = dup(~rows[1].x)
    rows[1].x = 7
    let old = dup(~rows[1].x)
    rows[1].x := dup(old)
    Vector.swapElements(2, 2, ~rows)
    (before, old, dup(~rows[1].x), dup(~rows[2].y), dup(~rows[0].x))
  } catch { mut IndexOutOfBounds(_) -> (0, 0, 0, 0, 0) }
}`),
        ).toEqual([2n, 7n, 7n, 30n, 1n]);
    });

    it('preserves evaluation order, later-argument failure and throw restoration on nested fields', () => {
        expect(
            bothOptimizations(`fn take(a, b) { a + b }
{
  let mut r = {p: {x: 1}, y: 2}
  let mut restores = 0
  let mut v = [:7:]
  let result = try {
    let l = ~{lens final <- dup(~r.p.x)
      restores := dup(~restores) + 1
      r.p.x := dup(final)}
    take(dup(~l), dup(~v[5]))
  } catch { mut IndexOutOfBounds(_) -> dup(~restores) }
  (result, restores, r.p.x, r.y)
}`),
        ).toEqual([1n, 1n, 1n, 2n]);

        expect(
            bothOptimizations(`type E = [Boom]
{
  let mut r = {p: {x: 1}, y: 0}
  let mut restores = 0
  let result = try {
    {
      let l = ~{lens final <- dup(~r.p.x) + 2
        restores := dup(~restores) + 1
        r.p.x := dup(final) - 2}
      l := 10
      throw Boom
    }
  } catch { Boom -> 0 }
  (result, restores, r.p.x, r.y)
}`),
        ).toEqual([0n, 1n, 8n, 0n]);

        expect(
            bothOptimizations(`{
  let mut r = {p: {x: 1}, y: 0}
  let mut restores = 0
  {
    let _ = ~{lens final <- dup(~r.p.x)
      restores := dup(~restores) + 1
      r.p.x := dup(final) + 5}
    ()
  }
  (restores, r.p.x, r.y)
}`),
        ).toEqual([1n, 6n, 0n]);
    });
});

describe('phase 4 direct accesses', () => {
    it('creates no element or projection descriptor per iteration in an eligible read loop', () => {
        const measured = [0, 8, 64].map((n) => measureSmall(directReadLoop, n));
        for (const one of measured) {
            expect(one.valid).toBe(true);
            expect(one.countedMatchesOrdinary).toBe(true);
            expect(one.counters.overflow).toBe(false);
            expect(one.counters.reconciled).toBe(true);
        }
        const descriptors = measured.map(
            (one) => one.counters.allocations.byCategory.lensDescriptor.entries,
        );
        expect(new Set(descriptors).size).toBe(1);
        expect(descriptors[2]! - descriptors[0]!).toBe(0);
        // No per-iteration allocation remains either: only the one-time setup allocates. The
        // planned scalar vector is read directly through the element address, so even the
        // recursive read calls no longer fetch element descriptors.
        const allocations = measured.map((one) => one.counters.allocations.entries);
        expect(new Set(allocations).size).toBe(1);
        expect(measured[2]!.counters.lensOps.get - measured[1]!.counters.lensOps.get).toBe(0);
    });

    it('observes sibling updates and a replaced parent while preserving the result', () => {
        expect(
            bothOptimizations(`{
  let mut r = {a: 5, b: 7}
  let x = dup(~r.a)
  r.b = 9
  let y = dup(~r.a)
  try {
    let mut v = [:1, 2, 3, 4:]
    v[1] = 20
    let z = dup(~v[0]) + dup(~v[1])
    (x, y, r.b, z, v)
  } catch { mut IndexOutOfBounds(_) -> (0, 0, 0, 0, [:0:]) }
}`),
        ).toEqual([5n, 5n, 9n, 21n, [1n, 20n, 3n, 4n]]);

        expect(
            bothOptimizations(`{
  let mut v = [:1, 2, 3:]
  try {
    let first = dup(~v[0])
    v = [:9, 8:]
    let second = dup(~v[0])
    (first, second, Vector.size(~v))
  } catch { mut IndexOutOfBounds(_) -> (0, 0, 0) }
}`),
        ).toEqual([1n, 9n, 2n]);
    });

    it('reads and writes through overlapping slices and sees the shared storage', () => {
        expect(
            bothOptimizations(`{
  let mut v = [:1, 2, 3, 4:]
  let r = try {
    let s = ~Vector.slice(1, 3, ~v)
    let x = dup(~s[0])
    s[1] = 99
    (x, dup(~s[1]), Vector.size(~s))
  } catch { mut InvalidSlice(_) -> (0, 0, 0)
    mut IndexOutOfBounds(_) -> (0, 0, 0) }
  (r, v)
}`),
        ).toEqual([
            [2n, 99n, 2n],
            [1n, 2n, 99n, 4n],
        ]);
    });

    it('keeps checked payloads, negative indices and equal-index swaps intact', () => {
        expect(
            bothOptimizations(`{
  let mut v = [:1, 2:]
  let readPayload = try {
    let x = dup(~v[-1])
    (x, 0)
  } catch { mut IndexOutOfBounds({index, length}) -> (index, length) }
  let swapPayload = try {
    Vector.swapElements(0, -1, ~v)
    (0, 0)
  } catch { mut IndexOutOfBounds({index, length}) -> (index, length) }
  let mut w = [:3, 4:]
  try { Vector.swapElements(1, 1, ~w) } catch { mut IndexOutOfBounds(_) -> () }
  (readPayload, swapPayload, v, w)
}`),
        ).toEqual([
            [-1n, 2n],
            [-1n, 2n],
            [1n, 2n],
            [3n, 4n],
        ]);
    });

    it('preserves evaluation order and exactly-once restoration on a failing later argument', () => {
        expect(
            bothOptimizations(`fn combine(a, b) { a + b }
{
  let mut v = [:1, 2:]
  let result = try {
    combine(try {
      Vector.swapElements(0, 1, ~v)
      10
    } catch { mut IndexOutOfBounds(_) -> 0 }, dup(~v[7]))
  } catch { mut IndexOutOfBounds(_) -> 0 }
  (result, v)
}`),
        ).toEqual([0n, [2n, 1n]]);

        expect(
            bothOptimizations(`fn take(a, b) { a + b }
{
  let mut n = 1
  let mut restores = 0
  let result = try {
    let l = ~{lens final <- dup(~n) + 2
             restores = dup(~restores) + 1
             n := final - 2}
    let mut v = [:7:]
    take(dup(~l), dup(~v[5]))
  } catch { mut IndexOutOfBounds({index, length}) -> dup(~restores) }
  (result, restores, n)
}`),
        ).toEqual([1n, 1n, 1n]);

        expect(
            bothOptimizations(`{
  let mut n = 1
  let mut restores = 0
  let x = {
    let l = ~{lens final <- dup(~n) + 2
             restores = dup(~restores) + 1
             n := final - 2}
    dup(~l)
  }
  (x, restores, n)
}`),
        ).toEqual([3n, 1n, 1n]);
    });

    it('retains the conservative path for changing layouts and aggregate reconstruction', () => {
        expect(
            bothOptimizations(`type R = {a: Int}
{
  let mut x = {p: 0, q: true}
  x.p = R.{a: 11}
  (x.p.a, x.q)
}`),
        ).toEqual([11n, true]);

        expect(
            bothOptimizations(`{
  let mut p = [:(1, 10), (2, 20):]
  try { let (a, b) = dup(~p[1])
    (a, b) } catch { mut IndexOutOfBounds(_) -> (0, 0) }
}`),
        ).toEqual([2n, 20n]);
    });

    it('executes the real AVL audit and both sort comparisons', () => {
        const cases = WORKLOAD_CASES.filter(
            (one) =>
                one.batches === 1 &&
                (one.fixtureId === 'avl-tree-sorted-256' || one.fixtureId === 'sort-random-256'),
        );
        expect(cases.length).toBe(2);
        for (const one of cases) {
            const measured = measureWorkload(one);
            expect(measured.valid).toBe(true);
            expect(measured.countedMatchesOrdinary).toBe(true);
            expect(measured.counters.reconciled).toBe(true);
            expect(measured.binary.bodies.generated.functions).toBeGreaterThan(0);
            expect(measured.outcome).toBeDefined();
        }
    });
});
