/**
 * Phase 7 of docs/done/wasm-boxing-and-allocation-plan.md: reclaim temporary storage only at a
 * proven discard point.
 *
 * A proven region marks the arena cursor, runs a call whose result is reduced to a raw scalar and
 * whose logical cleanup finishes inside the region, then rewinds. The tests cover bounded peak
 * cursor across 1, 2, 4 and 8 batches at fixed input size, an escaping control that must retain
 * its storage, live outputs and error payloads after intervening allocations, mutable input that
 * survives rewinds, a test-only build that poisons reclaimed bytes, and the hard page limit.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { compileWasmSource } from '../backend/checked-source.ts';
import { checkedEntry } from '@/src/entry-boundary.ts';
import { startModule, checkOptions } from '@/src/backends/wasm/lower/module.ts';
import { selectStoragePlans } from '@/src/backends/wasm/lower/access.ts';
import { arenaRegions } from '@/src/backends/wasm/lower/arena.ts';
import { eligibleScalarPlaces } from '@/src/backends/wasm/lower/places.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { measureSmall, type SmallMeasurement } from './measure-costs.ts';

setDefaultTimeout(300_000);

const MOD = 1_000_000_007;

/** The value inside the checked-entry outcome wrapper used by the measurement helper. */
const measuredValue = (measurement: SmallMeasurement): unknown => {
    const results = measurement.outcome.results as { items?: unknown[] }[] | undefined;
    return results?.[0]?.items?.[0] ?? results?.[0];
};

/** All proven arena regions selected for a source, for structural assertions. */
const regionsOf = (source: string) => {
    const concrete = compileWasmSource(checkedEntry(source), {
        optimization: { optimize: true },
        maxMemoryPages: 4096,
    }).concrete();
    const options = { maxMemoryPages: 4096 };
    const low = startModule(concrete, options, checkOptions(concrete, options));
    selectStoragePlans(low);
    const regions: { code: string; start: number; end: number; live: number }[] = [];
    for (const code of concrete.code) {
        const plan = arenaRegions(low, code, eligibleScalarPlaces(low, code));
        for (const [, starts] of plan.starts)
            for (const [start, region] of starts)
                regions.push({
                    code: code.id,
                    start,
                    end: region.endIndex,
                    live: region.liveScalars.length,
                });
    }
    return regions;
};

/**
 * A fixed input vector feeding a discard loop. `kernel` allocates a large scratch buffer and
 * returns a small output vector plus a raw scalar digest. Intermediate iterations use the
 * `{ let (_, value) = kernel(~v); value }` discard form; the final iteration returns the output.
 */
const discardSource = (batches: number, scratchSize = 8192, mutateInput = false) => `
fn kernel(mut ~v) {
  let mut scratch = Vector.array(${scratchSize}, 0)
  let s = (Vector.size(~scratch) + dup(~v[0])) % ${MOD}
  ([:1, 2, 3, 4:], s)
}
fn batch(b, mut ~v, acc) {
  if b == 1 {
    let (out, d) = kernel(~v)
    (out, (acc + d) % ${MOD})
  } else {
    let d = { let (_, value) = kernel(~v)
              value }
    ${mutateInput ? 'v[0] := dup(~v[0]) + 1' : '()'}
    batch(b - 1, ~v, (acc + d) % ${MOD})
  }
}
{ let mut v = Vector.array(8, 3)
  batch(${batches}, ~v, 0) }`;

/** A discard loop whose callee grows an outer vector; the grown buffer must stay live. */
const growInDiscardSource = (batches: number) => `
fn add(mut ~v: mut ~Vector(Int), x) {
  Vector.push(~v, x)
  x
}
fn run(b, mut ~v: mut ~Vector(Int), acc) {
  if b == 0 { acc } else {
    let d = { let value = add(~v, b)
              value }
    run(b - 1, ~v, acc + d)
  }
}
{ let mut v = [:1, 2:]
  let total = run(${batches}, ~v, 0)
  (v, total) }`;

/** Like discardSource, but the intermediate kernel output is retained in `kept`. */
const escapingSource = (batches: number, inputSize = 16) => `
fn fill(i, mut ~v, mut ~a) {
  if i == Vector.size(~v) { () } else {
    a[i] := dup(~v[i])
    fill(i + 1, ~v, ~a)
  }
}
fn digest(i, mut ~a, acc) {
  if i == Vector.size(~a) { acc } else {
    digest(i + 1, ~a, (acc * 131 + dup(~a[i])) % ${MOD})
  }
}
fn kernel(mut ~v) {
  let n = Vector.size(~v)
  let mut a = Vector.array(n, 0)
  fill(0, ~v, ~a)
  let d = digest(0, ~a, 0)
  (a, d)
}
fn keep(b, mut ~v, mut ~kept, acc) {
  if b == 0 { acc } else {
    let (out, d) = kernel(~v)
    kept[b - 1] := dup(~out)
    keep(b - 1, ~v, ~kept, (acc + d) % ${MOD})
  }
}
{ let mut v = Vector.array(${inputSize}, 2)
  let mut kept = Vector.array(${batches}, Vector.array(${inputSize}, 0))
  let d = keep(${batches}, ~v, ~kept, 0)
  (kept, d) }`;

/** A kernel whose branch throws after earlier discard iterations have succeeded. */
const throwingSource = (batches: number) => `
fn fill(i, mut ~v, mut ~a) {
  if i == Vector.size(~v) { () } else {
    a[i] := dup(~v[i])
    fill(i + 1, ~v, ~a)
  }
}
fn digest(i, mut ~a, acc) {
  if i == Vector.size(~a) { acc } else {
    digest(i + 1, ~a, (acc * 131 + dup(~a[i])) % ${MOD})
  }
}
fn kernel(tag, mut ~v) {
  let n = Vector.size(~v)
  if tag == 2 {
    let bad = dup(~v[n])
    (Vector.array(n, 0), bad)
  } else {
    let mut a = Vector.array(n, 0)
    fill(0, ~v, ~a)
    let d = digest(0, ~a, 0)
    (a, d)
  }
}
fn batch(b, mut ~v, acc) {
  if b == 1 {
    let (out, d) = kernel(b, ~v)
    (out, (acc + d) % ${MOD})
  } else {
    batch(b - 1, ~v, (acc + { let (_, value) = kernel(b, ~v)
      value }) % ${MOD})
  }
}
{ let mut v = Vector.array(32, 3)
  try {
    batch(${batches}, ~v, 0)
  } catch { mut IndexOutOfBounds({index, length}) -> (Vector.array(32, 0), index * 100 + length) } }`;

/** A discard loop followed by printing, intervening allocations and a caught error payload. */
const liveAndErrorSource = (batches: number) => `
fn fill(i, mut ~v, mut ~a) {
  if i == Vector.size(~v) { () } else {
    a[i] := dup(~v[i])
    fill(i + 1, ~v, ~a)
  }
}
fn digest(i, mut ~a, acc) {
  if i == Vector.size(~a) { acc } else {
    digest(i + 1, ~a, (acc * 131 + dup(~a[i])) % ${MOD})
  }
}
fn kernel(mut ~v) {
  let n = Vector.size(~v)
  let mut a = Vector.array(n, 0)
  fill(0, ~v, ~a)
  let d = digest(0, ~a, 0)
  (a, d)
}
fn batch(b, mut ~v, acc) {
  if b == 1 {
    let (out, d) = kernel(~v)
    (out, (acc + d) % ${MOD})
  } else {
    batch(b - 1, ~v, (acc + { let (_, value) = kernel(~v)
      value }) % ${MOD})
  }
}
{
  let mut v = Vector.array(32, 3)
  let (out, digest) = batch(${batches}, ~v, 0)
  let mut between = Vector.array(16, 7)
  between[4] := dup(~between[4]) + 5
  print("built")
  let caught = try {
    let mut w = [:1, 2, 3:]
    let bad = dup(~w[5])
    bad
  } catch { mut IndexOutOfBounds({index, length}) -> index * 100 + length }
  (out, digest, caught, Vector.size(~between), dup(~between[4]))
}`;

describe('phase 7 arena region reuse', () => {
    it('bounds the peak cursor of a proven discard loop across 1, 2, 4 and 8 batches', () => {
        const batches = [1, 2, 4, 8] as const;
        const measurements = batches.map((n) =>
            measureSmall(
                {
                    name: 'discard loop',
                    dataSize: 8,
                    source: () => discardSource(n),
                },
                0,
            ),
        );
        for (const [index, measured] of measurements.entries()) {
            expect(measured.valid).toBe(true);
            expect(measured.countedMatchesOrdinary).toBe(true);
            expect(measured.counters.reconciled).toBe(true);
            expect(measured.counters.overflow).toBe(false);
            // The final batch's output stays live through the result protocol.
            expect(measuredValue(measured)).toEqual([[1, 2, 3, 4], (8195 * batches[index]!) % MOD]);
        }
        const peaks = measurements.map((m) => m.counters.heap.peakOffset);
        const highWater = measurements.map((m) => m.counters.heap.highWaterBytes);
        const cumulative = measurements.map((m) => m.counters.heap.cumulativeBytes);
        // Peak cursor is independent of batch count; cumulative allocation keeps growing.
        expect(new Set(peaks).size).toBe(1);
        expect(new Set(highWater).size).toBe(1);
        expect(cumulative[0]!).toBeLessThan(cumulative[1]!);
        expect(cumulative[1]!).toBeLessThan(cumulative[2]!);
        expect(cumulative[2]!).toBeLessThan(cumulative[3]!);
        expect(cumulative[3]!).toBeGreaterThan(7 * highWater[0]!);
        // Report the peak cursor separately from memory capacity. The arena reaches two pages
        // (131,072 bytes); rewinding does not shrink memory, so capacity stays the same even
        // though the eight-batch cumulative allocation is over four times the capacity.
        for (const measured of measurements) {
            expect(measured.counters.heap.peakOffset).toBe(
                measured.counters.heap.startOffset + measured.counters.heap.highWaterBytes,
            );
            expect(measured.counters.heap.finalMemoryBytes).toBe(131_072);
            expect(measured.counters.heap.finalMemoryPages).toBe(2);
            expect(measured.counters.heap.peakOffset).toBeLessThanOrEqual(
                measured.counters.heap.finalMemoryBytes,
            );
        }
        expect(cumulative[3]!).toBeGreaterThan(4 * measurements[3]!.counters.heap.finalMemoryBytes);
    });

    it('selects a discard region only for the discarded call and keeps raw scalars live', () => {
        const discard = regionsOf(discardSource(4, 64));
        expect(discard.length).toBeGreaterThan(0);
        expect(discard.every((region) => region.live >= 1)).toBe(true);
        const escaping = regionsOf(escapingSource(4));
        expect(escaping).toHaveLength(0);
    });

    it('retains storage for an escaping control and keeps every retained output intact', () => {
        const batches = [1, 2, 4, 8] as const;
        const measurements = batches.map((n) =>
            measureSmall(
                {
                    name: 'escaping control',
                    dataSize: 16,
                    source: () => escapingSource(n),
                },
                0,
            ),
        );
        const peaks = measurements.map((m) => m.counters.heap.peakOffset);
        for (const [index, measured] of measurements.entries()) {
            expect(measured.valid).toBe(true);
            expect(measured.countedMatchesOrdinary).toBe(true);
            expect(measured.counters.reconciled).toBe(true);
            const value = measuredValue(measured) as [number[][], number];
            expect(value[0]).toHaveLength(batches[index]!);
            for (const retained of value[0]) expect(retained).toEqual(Array(16).fill(2));
            expect(value[1]).toBeGreaterThanOrEqual(0);
        }
        // The escaping control retains its storage, so its peak grows with batches.
        expect(peaks[0]!).toBeLessThan(peaks[1]!);
        expect(peaks[1]!).toBeLessThan(peaks[2]!);
        expect(peaks[2]!).toBeLessThan(peaks[3]!);
        const cumulative = measurements.map((m) => m.counters.heap.cumulativeBytes);
        expect(cumulative[3]!).toBeGreaterThan(cumulative[0]!);

        const poisoned = measureSmall(
            {
                name: 'escaping control poisoned',
                dataSize: 16,
                source: () => escapingSource(8),
            },
            0,
            { poisonReclaimed: true },
        );
        expect(poisoned.valid).toBe(true);
        expect(poisoned.countedMatchesOrdinary).toBe(true);
        expect(poisoned.outcome).toEqual(measurements[3]!.outcome);
    });

    it('keeps live outputs, error payloads and mutable input correct after intervening allocations', () => {
        const normal = measureSmall(
            {
                name: 'live output and caught error',
                dataSize: 32,
                source: () => liveAndErrorSource(4),
            },
            0,
        );
        const poisoned = measureSmall(
            {
                name: 'live output and caught error poisoned',
                dataSize: 32,
                source: () => liveAndErrorSource(4),
            },
            0,
            { poisonReclaimed: true },
        );
        // The final batch's output vector, digest, mutated intervening vector and caught payload
        // all survive later allocations, in both ordinary and poisoned builds.
        const value = measuredValue(normal) as [number[], number, number, number, number];
        expect(value[0]).toEqual(Array(32).fill(3));
        expect(value[1]).toBe(708_844_512);
        expect(value[2]).toBe(503);
        expect(value[3]).toBe(16);
        expect(value[4]).toBe(12);
        expect(normal.outcome.output).toBe('built\n');
        expect(poisoned.outcome).toEqual(normal.outcome);
        expect(poisoned.counters.reconciled).toBe(true);
        // The poison build adds the scrub loop but leaves counts and peak cursor unchanged.
        expect(poisoned.binaryBytes).toBeGreaterThan(normal.binaryBytes);
        expect(poisoned.counters.heap.peakOffset).toBe(normal.counters.heap.peakOffset);
        expect(poisoned.counters.heap.cumulativeBytes).toBe(normal.counters.heap.cumulativeBytes);

        // The throwing loop succeeds in earlier iterations, reclaims their storage, then throws
        // from inside a region. The caught payload belongs to the error path, which does not rewind.
        const short = measureSmall(
            {
                name: 'throwing discard loop',
                dataSize: 32,
                source: () => throwingSource(4),
            },
            0,
        );
        const long = measureSmall(
            {
                name: 'throwing discard loop long',
                dataSize: 32,
                source: () => throwingSource(8),
            },
            0,
            { poisonReclaimed: true },
        );
        for (const measured of [short, long]) {
            const caught = measuredValue(measured) as [number[], number];
            expect(caught[1]).toBe(3232);
            expect(caught[0]).toEqual(Array(32).fill(0));
            expect(measured.counters.reconciled).toBe(true);
        }
        expect(long.counters.heap.cumulativeBytes).toBeGreaterThan(
            short.counters.heap.cumulativeBytes,
        );
        expect(long.counters.heap.peakOffset).toBe(short.counters.heap.peakOffset);
    });

    it('keeps a mutated input vector and fresh reused slots correct across rewinds', () => {
        const normal = measureSmall(
            {
                name: 'mutated input discard loop',
                dataSize: 8,
                source: () => discardSource(8, 4096, true),
            },
            0,
        );
        const poisoned = measureSmall(
            {
                name: 'mutated input discard loop poisoned',
                dataSize: 8,
                source: () => discardSource(8, 4096, true),
            },
            0,
            { poisonReclaimed: true },
        );
        let expected = 0;
        for (let index = 0; index < 8; index++) expected = (expected + 4096 + 3 + index) % MOD;
        const value = measuredValue(normal) as [number[], number];
        expect(value).toEqual([[1, 2, 3, 4], expected]);
        expect(poisoned.outcome).toEqual(normal.outcome);
        // Reused slots were rewritten with fresh headers and completion state after poisoning.
        expect(poisoned.counters.heap.peakOffset).toBe(normal.counters.heap.peakOffset);
        expect(normal.counters.reconciled).toBe(true);
        expect(poisoned.counters.reconciled).toBe(true);
    });

    it('does not reclaim a grown buffer retained by an outer vector', () => {
        const source = growInDiscardSource(8);
        expect(regionsOf(source)).toHaveLength(0);
        const measured = measureSmall(
            {
                name: 'grown outer vector',
                dataSize: 2,
                source: () => source,
            },
            0,
            { poisonReclaimed: true },
        );
        expect(measured.valid).toBe(true);
        expect(measured.countedMatchesOrdinary).toBe(true);
        expect(measured.counters.reconciled).toBe(true);
        const value = measuredValue(measured) as [number[], number];
        expect(value[0]).toEqual([1, 2, 8, 7, 6, 5, 4, 3, 2, 1]);
        expect(value[1]).toBe(36);
    });

    it('still enforces the hard page limit inside a reclaimable region', () => {
        const compiled = compileWasmSource(checkedEntry(discardSource(4, 16384)), {
            optimization: { optimize: true },
            maxMemoryPages: 1,
        });
        expect(() => runWasm(compiled.bytes)).toThrow(/Laminar trap 1/);
    });

    it('poisons reclaimed bytes and exposes fresh values in the discard loop', () => {
        const normal = measureSmall(
            {
                name: 'poisoned discard loop',
                dataSize: 8,
                source: () => discardSource(8, 4096),
            },
            0,
        );
        const poisoned = measureSmall(
            {
                name: 'poisoned discard loop',
                dataSize: 8,
                source: () => discardSource(8, 4096),
            },
            0,
            { poisonReclaimed: true },
        );
        expect(poisoned.valid).toBe(true);
        expect(poisoned.countedMatchesOrdinary).toBe(true);
        expect(poisoned.outcome).toEqual(normal.outcome);
        expect(poisoned.binaryBytes).toBeGreaterThan(normal.binaryBytes);
        expect(poisoned.counters.heap.peakOffset).toBe(normal.counters.heap.peakOffset);
    });
});
