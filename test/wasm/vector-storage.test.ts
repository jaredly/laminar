/**
 * Phase 5 of docs/done/wasm-boxing-and-allocation-plan.md: private inline vector storage.
 *
 * A storage plan is selected per element layout for the whole program and keyed by the layout's
 * origin, not its byte size. The tests measure bytes per element for growing arrays, exercise
 * full sort and AVL outcomes, cover zero length, odd sizes, boundary indices, aliasing and
 * independent copies, and show that an unsupported element-lens use declines the plan.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { compileWasmProgram, compileWasmSource } from '../backend/checked-source.ts';
import { checkedEntry, successfulValue } from '../backend/checked-entry.ts';
import { typedProgram } from '../backend/typed-program.ts';
import { builtinTypes } from '@/src/frontend/builtins.ts';
import { encodeWasm } from '@/src/backends/wasm/encode.ts';
import { lowerWasm } from '@/src/backends/wasm/lower.ts';
import { runWasmValue, type WasmValue } from '@/src/backends/wasm/run.ts';
import { checkOptions, startModule } from '@/src/backends/wasm/lower/module.ts';
import { classifyDirectCodes } from '@/src/backends/wasm/lower/direct-abi.ts';
import { selectStoragePlans } from '@/src/backends/wasm/lower/access.ts';
import {
    WORKLOAD_CASES,
    instrumentModule,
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

/** The value inside the checked-entry outcome wrapper used by the measurement helper. */
const measuredValue = (measurement: { outcome: { results: unknown } }): unknown => {
    const results = measurement.outcome.results as { items?: unknown[] }[];
    return results[0]?.items?.[0] ?? results[0];
};

const bothOptimizations = (source: string): WasmValue => {
    const optimized = runSingle(source, true);
    expect(runSingle(source, false)).toEqual(optimized);
    return optimized;
};

/** The selected inline element plans for a source, before lowering. */
const selectedPlans = (source: string) => {
    const concrete = compileWasmSource(source, {
        singleValue: true,
        maxMemoryPages: 4096,
        optimization: { optimize: true },
    }).concrete();
    const options = { maxMemoryPages: 4096, singleValue: true };
    const low = startModule(concrete, options, checkOptions(concrete, options));
    classifyDirectCodes(low);
    selectStoragePlans(low);
    return [...low.storagePlans.values()];
};

describe('phase 5 inline vector storage plans', () => {
    it('counts fixed stride bytes per element for growing arrays', () => {
        const sizes = [1, 7, 64, 257] as const;
        const fixtures = [
            { name: 'Int', stride: 8, init: '0' },
            { name: 'Int pair', stride: 16, init: '(0, 0)' },
            { name: 'four Int fields', stride: 32, init: '(0, -1, -1, 1)' },
        ] as const;
        for (const { name, stride, init } of fixtures) {
            for (const n of sizes) {
                const measured = measureSmall(
                    {
                        name: `${name} array`,
                        dataSize: n,
                        source: () =>
                            `{ let mut v = Vector.array(${n}, ${init})\n Vector.size(~v) }`,
                    },
                    0,
                );
                expect(measured.valid).toBe(true);
                expect(measured.countedMatchesOrdinary).toBe(true);
                expect(measuredValue(measured)).toBe(Number(n));
                const vector = measured.counters.allocations.byCategory.vectorData;
                expect(vector.entries).toBe(1);
                expect(vector.requestedBytes).toBe(n * stride);
                expect(vector.requestedBytes / n).toBe(stride);
            }
        }
        // U8 keeps distinct byte storage: its allocation grows by one byte per element.
        const u8 = (n: number) =>
            measureSmall(
                {
                    name: 'U8 array',
                    dataSize: n,
                    source: () =>
                        `{ let mut v = Vector.array(${n}, U8.fromInteger(7))\n Vector.size(~v) }`,
                },
                0,
            );
        const small = u8(1000),
            large = u8(2000);
        expect(measuredValue(small)).toBe(1000);
        expect(measuredValue(large)).toBe(2000);
        expect(large.counters.heap.highWaterBytes - small.counters.heap.highWaterBytes).toBe(1000);
    });

    it('keeps plans separate by origin even when the byte size matches', () => {
        const plans = selectedPlans(`{
  let mut signed = [:(1, 2):]
  let mut unsigned = [:(U64.fromInteger(1), U64.fromInteger(2)):]
  (Vector.size(~signed), Vector.size(~unsigned))
}`);
        expect(plans).toHaveLength(2);
        expect(plans.map((plan) => plan.stride)).toEqual([16, 16]);
        expect(plans.map((plan) => plan.fields.map((field) => field.kind)).sort()).toEqual([
            ['i64', 'i64'],
            ['u64', 'u64'],
        ]);
        expect(plans[0]!.key).not.toBe(plans[1]!.key);
    });

    it('matches the full sort result including duplicate positions', () => {
        const definition = WORKLOAD_CASES.find(
            (one) => one.fixtureId === 'sort-random-256' && one.batches === 1,
        )!;
        const measured = measureWorkload(definition);
        expect(measured.valid).toBe(true);
        expect(measured.countedMatchesOrdinary).toBe(true);
        expect(measured.counters.reconciled).toBe(true);
        expect(measured.counters.allocations.entries).toBeLessThan(50_000);
        expect(measured.counters.allocations.alignedBytes).toBeLessThan(1_000_000);
        expect(measured.counters.allocations.byCategory.lensDescriptor.entries).toBeLessThan(3_000);
    });

    it('executes every AVL operation and stays below the generic allocation volume', () => {
        const definition = WORKLOAD_CASES.find(
            (one) => one.fixtureId === 'avl-tree-sorted-256' && one.batches === 1,
        )!;
        const measured = measureWorkload(definition);
        expect(measured.valid).toBe(true);
        expect(measured.countedMatchesOrdinary).toBe(true);
        expect(measured.counters.reconciled).toBe(true);
        expect(measured.counters.allocations.entries).toBeLessThan(900_000);
        expect(measured.counters.allocations.alignedBytes).toBeLessThan(15_000_000);
        expect(measured.counters.allocations.byCategory.lensDescriptor.entries).toBeLessThan(
            10_000,
        );
    });

    it('keeps pair vectors correct across writes, swaps, slices, clones and equality', () => {
        const source = `{ try {
  let mut v = [:(1, 10), (2, 20), (3, 30), (1, 40), (2, 50):]
  v[2] = dup(~v[4])
  Vector.swapElements(~v, 0, 3)
  let (k0, p0) = dup(~v[0])
  let mut copy = dup(~v)
  copy[1] = (99, 98)
  { let s = ~Vector.slice(~v, 1, 4)
    s[0] := (7, 70) }
  let (k1, p1) = dup(~v[1])
  let (c1, d1) = dup(~copy[1])
  let n = Vector.size(~v)
  let eq = dup(~v) == dup(~copy)
  (k0, p0, k1, p1, c1, d1, n, Vector.size(~copy), eq)
} catch { mut IndexOutOfBounds(_) -> (0, 0, 0, 0, 0, 0, 0, 0, false)
  mut InvalidSlice(_) -> (0, 0, 0, 0, 0, 0, 0, 0, false) } }`;
        expect(bothOptimizations(source)).toEqual([1n, 40n, 7n, 70n, 99n, 98n, 5n, 5n, false]);
    });

    it('keeps zero length, odd sizes, boundary indices and full pair swaps intact', () => {
        const source = `{ try {
  let empty = Vector.array(0, (0, 0))
  let mut odd = Vector.array(7, (0, 0))
  odd[6] = (6, 60)
  let mut same = dup(~odd)
  Vector.swapElements(~same, 3, 3)
  let readPayload = try { let x = dup(~odd[7])
    (0, 0) } catch { mut IndexOutOfBounds({index, length}) -> (index, length) }
  let swapPayload = try { Vector.swapElements(~odd, 0, 7)
    (0, 0) } catch { mut IndexOutOfBounds({index, length}) -> (index, length) }
  let slicePayload = try { let s = ~Vector.slice(~odd, 5, 3)
    Vector.size(~s) } catch { mut InvalidSlice({start, end, length}) -> start * 10000 + end * 100 + length }
  let (k, p) = dup(~odd[6])
  let pushed = [:(0, 0):]
  let sameOk = try { let (sk, sp) = dup(~same[3])
    sk + sp } catch { mut IndexOutOfBounds(_) -> (-1) }
  (Vector.size(~empty), Vector.size(~odd), readPayload, swapPayload, slicePayload, k, p, Vector.size(~pushed), sameOk)
} catch { mut IndexOutOfBounds(_) -> (0, 0, (0, 0), (0, 0), 0, 0, 0, 0, 0)
  mut InvalidArrayLength(_) -> (0, 0, (0, 0), (0, 0), 0, 0, 0, 0, 0)
  mut ResourceLimit(_) -> (0, 0, (0, 0), (0, 0), 0, 0, 0, 0, 0) } }`;
        expect(bothOptimizations(source)).toEqual([
            0n,
            7n,
            [7n, 7n],
            [7n, 7n],
            50307n,
            6n,
            60n,
            1n,
            0n,
        ]);
    });

    it('uses byte storage for U8 vectors without masking generic i32 arithmetic', () => {
        const source = `{ try {
  let mut v = [:U8.fromInteger(1), U8.fromInteger(255), U8.fromInteger(300):]
  v[1] = U8.fromInteger(0)
  let mut w = dup(~v)
  Vector.swapElements(~w, 0, 2)
  { let s = ~Vector.slice(~w, 1, 3)
    s[0] := U8.fromInteger(9) }
  let n = Vector.size(~v)
  let eq = v == dup(~w)
  (n, eq, Int.fromInteger(dup(~w[0])), Int.fromInteger(dup(~w[1])))
} catch { mut IndexOutOfBounds(_) -> (0, false, 0, 0)
  mut InvalidSlice(_) -> (0, false, 0, 0) } }`;
        expect(bothOptimizations(source)).toEqual([3n, false, 44n, 9n]);
    });

    it('handles four-field nodes, field writes and checked reader payloads', () => {
        const source = `fn key(i, mut ~nodes) { let (k, _, _, _) = ~nodes[i]
 dup(~k) }
fn setKey(i, v, mut ~nodes) { let (k, _, _, _) = ~nodes[i]
 k = dup(v)
 () }
{ try {
  let mut nodes = [:(0, -1, -1, 1), (0, -1, -1, 1), (0, -1, -1, 1):]
  nodes[1] = (5, 0, 2, 3)
  let k = key(1, ~nodes)
  setKey(1, 9, ~nodes)
  let (k2, l2, r2, h2) = dup(~nodes[1])
  let payload = try { let bad = key(7, ~nodes)
    bad } catch { mut IndexOutOfBounds({index, length}) -> index * 100 + length }
  (k, k2, l2, r2, h2, payload)
} catch { mut IndexOutOfBounds(_) -> (0, 0, 0, 0, 0, 0) } }`;
        expect(bothOptimizations(source)).toEqual([5n, 9n, 0n, 2n, 3n, 703n]);
    });

    it('declines a plan when an element lens escapes to an unknown consumer', () => {
        const source = `fn inc(mut ~x) { x = dup(~x) + 1
 () }
fn apply(f, mut ~e) { f(~e) }
{ try {
  let mut v = [:1, 2:]
  apply(inc, ~v[0])
  v
} catch { mut IndexOutOfBounds(_) -> [:0:] } }`;
        expect(bothOptimizations(source)).toEqual([2n, 2n]);
        expect(selectedPlans(source)).toHaveLength(0);
    });

    it('exposes planned nominal elements directly to known callees', () => {
        const source = `type Rock = {x: Float, y: Int, tag: Int}
fn shift(mut ~r: mut ~Rock, dx: Float, tag: Int) {
  r.x = dup(~r.x) + dup(dx)
  r.tag = dup(~r.tag) + dup(tag)
}
fn bumpX(mut ~x: mut ~Float) { x = dup(~x) + 1.0 }
fn readX(~r: ~Rock): Float { dup(~r.x) }
fn readValue(~x: ~Float): Float { dup(~x) }
fn nextIndex(mut ~v: mut ~Vector(Rock)): Int {
  v = [:(Rock.{x: 9.0, y: 90, tag: 9}):, (Rock.{x: 8.0, y: 80, tag: 8}):]
  1
}
{ try {
  let mut v = [:(Rock.{x: 1.0, y: 10, tag: 100}):, (Rock.{x: 2.0, y: 20, tag: 200}):, (Rock.{x: 3.0, y: 30, tag: 300}):]
  shift(~v[0], 2.0, 5)
  bumpX(~v[1].x)
  let a = readX(~v[0])
  let b = readValue(~v[1].x)
  let old = v[2] := Rock.{x: 7.0, y: 70, tag: 700}
  let oldTag = old.tag
  { let s = ~Vector.slice(~v, 0, 2)
    shift(~s[0], 0.5, 1) }
  Vector.swapElements(~v, 0, 1)
  let c = dup(~v[0].x)
  let d = dup(~v[1].x)
  let e = dup(~v[2].tag)
  let replaced = try {
    let mut w = [:(Rock.{x: 1.0, y: 10, tag: 100}):, (Rock.{x: 2.0, y: 20, tag: 200}):]
    shift(~w[nextIndex(~w)], 10.0, 3)
    let before = dup(~w[0].x)
    let after = dup(~w[1].x)
    let afterTag = dup(~w[1].tag)
    (before, after, afterTag, Vector.size(~w))
  } catch { mut IndexOutOfBounds(_) -> (0.0, 0.0, 0, 0) }
  let (r0, r1, r2, r3) = replaced
  (a, b, oldTag, c, d, e, r0, r1, r2, r3)
} catch { mut IndexOutOfBounds(_) -> (0.0, 0.0, 0, 0.0, 0.0, 0, 0.0, 0.0, 0, 0)
  mut InvalidSlice(_) -> (0.0, 0.0, 0, 0.0, 0.0, 0, 0.0, 0.0, 0, 0) } }`;
        const plans = selectedPlans(source);
        expect(plans).toHaveLength(1);
        expect(plans[0]).toMatchObject({ kind: 'record', stride: 24 });
        expect(plans[0]!.body).toBeDefined();
        expect(bothOptimizations(source)).toEqual([3, 3, 300n, 3, 3.5, 700n, 9, 18, 11n, 2n]);
    });

    it('keeps nominal direct reads, updates and whole-record writes allocation-flat', () => {
        const fixtures: SmallFixture[] = [
            {
                name: 'nominal direct element update loop',
                dataSize: 8,
                source: (n) =>
                    `type Rock = {x: Float, y: Int}
fn update(mut ~r: mut ~Rock, k: Int) { r.x = dup(~r.x) + 0.5
  r.y = dup(~r.y) + k }
fn readY(~r: ~Rock): Int { dup(~r.y) }
{ try { let mut v = Vector.array(8, Rock.{x: 0.0, y: 0})
  let mut acc = 0
  for i in 0..${n} { let j = i % 8
    update(~v[j], 1)
    acc = acc + readY(~v[(j + 3) % 8]) }
  (acc, dup(~v[0].x), dup(~v[7].y))
} catch { mut IndexOutOfBounds(_) -> (0, 0.0, 0)
  mut InvalidArrayLength(_) -> (0, 0.0, 0)
  mut ResourceLimit(_) -> (0, 0.0, 0) } }`,
            },
            {
                name: 'nominal whole-record assignment loop',
                dataSize: 8,
                source: (n) =>
                    `type Rock = {x: Float, y: Int}
{ try { let mut v = Vector.array(8, Rock.{x: 0.0, y: 0})
  for i in 0..${n} { let j = i % 8
    v[j] = Rock.{x: 1.5, y: dup(i)} }
  (dup(~v[0].y), dup(~v[7].y))
} catch { mut IndexOutOfBounds(_) -> (0, 0)
  mut InvalidArrayLength(_) -> (0, 0)
  mut ResourceLimit(_) -> (0, 0) } }`,
            },
        ];
        for (const fixture of fixtures) {
            expect(selectedPlans(fixture.source(0)).some((plan) => plan.body !== undefined)).toBe(
                true,
            );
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

    it('keeps old elements and evaluation order when nominal element writes fail', () => {
        const kept = `type Rock = {x: Int, y: Int}
{ try {
  let mut v = [:(Rock.{x: 1, y: 2}):]
  let old = v[0] := Rock.{x: 7, y: 8}
  v[0].x = 99
  (old.x, old.y, dup(~v[0].x), dup(~v[0].y))
} catch { mut IndexOutOfBounds(_) -> (-1, -1, -1, -1) } }`;
        expect(selectedPlans(kept)[0]!.body).toBeDefined();
        expect(bothOptimizations(kept)).toEqual([1n, 2n, 99n, 8n]);

        const failed = `type Boom = [Boom]
type Rock = {x: Int, y: Int}
fn make(mut ~log: mut ~Int, x: Int): Rock { log = dup(~log) + 1
  Rock.{x: dup(x), y: dup(x) * 2} }
fn throws(): Rock { throw Boom }
{ try {
  let mut v = [:(Rock.{x: 1, y: 2}):]
  let mut log = 0
  let bounds = try { v[5] = make(~log, 9)
    (0, 0, 0) } catch { mut IndexOutOfBounds({index, length}) -> (1, index, length) }
  let swapped = try { let old = v[5] := make(~log, 9)
    (1, old.x, old.y) } catch { mut IndexOutOfBounds({index, length}) -> (0, index, length) }
  let thrown = try { v[0] = throws()
    (0, 0) } catch { Boom -> (1, 0) }
  (bounds, swapped, thrown, dup(log), dup(~v[0].x), dup(~v[0].y))
} catch { mut IndexOutOfBounds(_) -> ((0, 0, 0), (0, 0, 0), (0, 0), -1, 0, 0) } }`;
        expect(selectedPlans(failed)[0]!.body).toBeDefined();
        expect(bothOptimizations(failed)).toEqual([
            [1n, 5n, 1n],
            [0n, 5n, 1n],
            [1n, 0n],
            0n,
            1n,
            2n,
        ]);
    });

    it('handles nominal boundary indices, odd lengths and generic escapes', () => {
        const boundary = `type Rock = {x: Int, y: Int}
fn addTo(mut ~r: mut ~Rock, n: Int) { r.x = dup(~r.x) + dup(n) }
{ try {
  let empty = Vector.array(0, Rock.{x: 0, y: 0})
  let mut odd = Vector.array(7, Rock.{x: 0, y: 0})
  addTo(~odd[0], 1)
  addTo(~odd[6], 6)
  let readBad = try { addTo(~odd[7], 1)
    0 } catch { mut IndexOutOfBounds({index, length}) -> index * 100 + length }
  let swapBad = try { Vector.swapElements(~odd, 0, 7)
    0 } catch { mut IndexOutOfBounds({index, length}) -> index * 100 + length }
  let sliceBad = try { let s = ~Vector.slice(~odd, 5, 3)
    Vector.size(~s) } catch { mut InvalidSlice({start, end, length}) -> start * 10000 + end * 100 + length }
  let mut same = dup(~odd)
  Vector.swapElements(~same, 3, 3)
  Vector.swapElements(~odd, 0, 6)
  (Vector.size(~empty), Vector.size(~odd), readBad, swapBad, sliceBad, dup(~odd[0].x), dup(~odd[6].x), dup(~same[3].x))
} catch { mut IndexOutOfBounds(_) -> (0, 0, 0, 0, 0, 0, 0, 0)
  mut InvalidArrayLength(_) -> (0, 0, 0, 0, 0, 0, 0, 0)
  mut ResourceLimit(_) -> (0, 0, 0, 0, 0, 0, 0, 0) } }`;
        expect(selectedPlans(boundary)[0]!.body).toBeDefined();
        expect(bothOptimizations(boundary)).toEqual([0n, 7n, 707n, 707n, 50307n, 6n, 1n, 0n]);

        const escaping = `type Rock = {x: Int}
fn inc(mut ~r: mut ~Rock) { r.x = dup(~r.x) + 1 }
fn apply(f, mut ~e: mut ~Rock) { f(~e) }
{ try {
  let mut v = [:(Rock.{x: 1}):, (Rock.{x: 2}):]
  apply(inc, ~v[0])
  (dup(~v[0].x), dup(~v[1].x))
} catch { mut IndexOutOfBounds(_) -> (0, 0) } }`;
        expect(selectedPlans(escaping)).toHaveLength(0);
        expect(bothOptimizations(escaping)).toEqual([2n, 2n]);
    });

    it('keeps owning handles on the generic layout', () => {
        const source = `{ try {
  let mut rows = [:(1, "a"), (2, "b"):]
  let (k, text) = dup(~rows[1])
  (k, text, Vector.size(~rows), rows)
} catch { mut IndexOutOfBounds(_) -> (0, "", 0, [:(0, ""):]) } }`;
        expect(bothOptimizations(source)).toEqual([
            2n,
            'b',
            2n,
            [
                [1n, 'a'],
                [2n, 'b'],
            ],
        ]);
        expect(selectedPlans(source)).toHaveLength(0);
    });

    it('grows planned scalar vectors from literals, empty vectors and arrays', () => {
        const source = `{ try {
  let mut literal = [:1, 2:]
  literal.push(3)
  literal.push(4)
  literal.push(5)
  literal.push(6)
  literal.push(7)
  let mut empty = [::]
  empty.push(10)
  empty.push(11)
  let mut array = Vector.array(0, 7)
  array.push(12)
  (literal, empty, array)
} catch { mut ResourceLimit(_) -> ([:0:], [:0:], [:0:]) } }`;
        expect(selectedPlans(source).map((plan) => plan.stride)).toEqual([8]);
        expect(bothOptimizations(source)).toEqual([
            [1n, 2n, 3n, 4n, 5n, 6n, 7n],
            [10n, 11n],
            [12n],
        ]);
    });

    it('keeps planned records and direct access correct across growth', () => {
        const source = `{ try {
  let mut v = [:(1, 10), (2, 20):]
  v.push((3, 30))
  v.push((4, 40))
  v.push((5, 50))
  Vector.swapElements(~v, 0, 4)
  v[2] = (9, 90)
  let (k0, p0) = dup(~v[0])
  let (k2, p2) = dup(~v[2])
  let mut copy = dup(~v)
  copy.push((6, 60))
  let different = dup(~v) == dup(~copy)
  let mut cloned = dup(~v)
  let same = cloned == dup(~v)
  let sliceSize = { let s = ~Vector.slice(~v, 1, 4)
    Vector.size(~s) }
  let sliceFirst = { let s = ~Vector.slice(~v, 1, 4)
    let (sk, sp) = dup(~s[0])
    sk * 1000 + sp }
  (k0, p0, k2, p2, Vector.size(~v), Vector.size(~copy),
   different, same, sliceSize, sliceFirst)
} catch { mut IndexOutOfBounds(_) -> (0, 0, 0, 0, 0, 0, false, false, 0, 0)
  mut InvalidSlice(_) -> (0, 0, 0, 0, 0, 0, false, false, 0, 0) } }`;
        expect(selectedPlans(source).map((plan) => plan.stride)).toEqual([16]);
        expect(bothOptimizations(source)).toEqual([
            5n,
            50n,
            9n,
            90n,
            5n,
            6n,
            false,
            true,
            3n,
            2020n,
        ]);
    });

    it('grows U8 vectors in byte storage', () => {
        const source = `{ try {
  let mut v = [:U8.fromInteger(1), U8.fromInteger(255):]
  v.push(U8.fromInteger(2))
  v.push(U8.fromInteger(3))
  v.push(U8.fromInteger(4))
  v.push(U8.fromInteger(5))
  v.push(U8.fromInteger(300))
  (Int.fromInteger(dup(~v[0])), Int.fromInteger(dup(~v[1])),
   Int.fromInteger(dup(~v[4])), Int.fromInteger(dup(~v[6])), Vector.size(~v))
} catch { mut IndexOutOfBounds(_) -> (0, 0, 0, 0, 0) } }`;
        expect(selectedPlans(source).map((plan) => plan.stride)).toEqual([1]);
        expect(bothOptimizations(source)).toEqual([1n, 255n, 4n, 44n, 7n]);
    });

    it('grows generic owning-handle vectors with slice, clone and equality intact', () => {
        const source = `{ try {
  let mut v = [:"a":]
  v.push("b")
  v.push("c")
  v.push("d")
  v.push("e")
  let mut copy = dup(~v)
  copy.push("f")
  let different = dup(~v) == dup(~copy)
  let same = dup(~v) == dup(~v)
  let sliceSize = { let s = ~Vector.slice(~v, 1, 4)
    Vector.size(~s) }
  let second = { let s = ~Vector.slice(~v, 1, 4)
    dup(~s[0]) }
  (v, copy, different, same, sliceSize, second)
} catch { mut IndexOutOfBounds(_) -> ([::], [::], false, false, 0, "")
  mut InvalidSlice(_) -> ([::], [::], false, false, 0, "") } }`;
        expect(selectedPlans(source)).toHaveLength(0);
        expect(bothOptimizations(source)).toEqual([
            ['a', 'b', 'c', 'd', 'e'],
            ['a', 'b', 'c', 'd', 'e', 'f'],
            false,
            true,
            3n,
            'b',
        ]);
    });
});

describe('phase 5 growable vectors in Wasm', () => {
    const queueLoopSource = (iterations: number) => `fn fill(n, mut ~q: mut ~Vector(Int)) {
    if n > 0 {
        vectorPush(~q, n)
        fill(n - 1, ~q)
    } else { () }
}
fn spin(n, mut ~q: mut ~Vector(Int), acc) {
    if n == 0 { acc } else {
        vectorPush(~q, 1)
        let sz = size(~q)
        vectorMove(~q, 0, sz - 1)
        let first = vectorTakeLast(~q)
        spin(n - 1, ~q, acc + first)
    }
}
{
    let mut q = [::]
    fill(64, ~q)
    spin(${iterations}, ~q, 0)
}`;

    /** Compile the library-native queue loop and report its instrumented peak heap. */
    const measureQueueLoop = (iterations: number) => {
        const source = queueLoopSource(iterations);
        const program = typedProgram(checkedEntry(source), {
            environment: new Map(builtinTypes()),
        });
        const compiled = compileWasmProgram(program, source, {
            singleValue: true,
            maxMemoryPages: 4096,
            optimization: { optimize: true },
            poisonReclaimed: true,
        });
        const module = lowerWasm(compiled.concrete(), {
            singleValue: true,
            maxMemoryPages: 4096,
            poisonReclaimed: true,
        });
        const ordinary = runWasmValue(compiled.bytes);
        const counted = runWasmValue(encodeWasm(instrumentModule(module)));
        const exports = counted.instance.exports as Record<string, unknown>;
        const peak = Number((exports.cost_peak_heap as WebAssembly.Global).value);
        const start = module.globals.find((global) => global.name === 'heap')!.value;
        const pages = (exports.memory as WebAssembly.Memory).buffer.byteLength / 65536;
        return {
            value: successfulValue(counted.value),
            ordinaryValue: successfulValue(ordinary.value),
            highWater: peak - start,
            pages,
        };
    };

    it('keeps a long push/shift loop heap bounded', () => {
        const small = measureQueueLoop(100);
        const large = measureQueueLoop(100_000);
        // 64 initial elements are shifted out, then each remaining spin shifts a new 1.
        expect(small.value).toBe(2116n);
        expect(large.value).toBe(102016n);
        expect(small.ordinaryValue).toBe(small.value);
        expect(large.ordinaryValue).toBe(large.value);
        expect(large.highWater).toBe(small.highWater);
        expect(large.highWater).toBeLessThan(65536);
        expect(large.pages).toBe(1);
    });
});
