/**
 * Phase 1 of docs/done/wasm-boxing-and-allocation-plan.md: test-only cost measurement,
 * baseline controls and structural assertions.
 *
 * Exact counts and uninstrumented binary sizes are captured in cost-baselines.json for both
 * compiler verification settings. Later phases intentionally change those controls and update
 * the baseline with the phase commit. The committed baseline is refreshed for phase 7 (bounded
 * discard regions: unchanged one-batch controls, lower multi-batch peak cursors and capacity,
 * and the +16-byte checkpoint/rewind code); process timings are recorded there descriptively
 * only.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
    ALLOCATION_CATEGORIES,
    HELPER_CATEGORIES,
    SMALL_FIXTURES,
    SMALL_ITERATIONS,
    WORKLOAD_CASES,
    dominantCategory,
    measureSmall,
    stableCapture,
    type Capture,
    type CostSnapshot,
} from './measure-costs.ts';

setDefaultTimeout(300_000);

const repoRoot = resolve(import.meta.dir, '../..');
const scriptPath = join(import.meta.dir, 'measure-costs.ts');
const baselinePath = join(import.meta.dir, 'cost-baselines.json');

const captures = new Map<'normal' | 'verified', Capture>();

const captureFresh = (verified: boolean): Capture => {
    const key = verified ? 'verified' : 'normal';
    const cached = captures.get(key);
    if (cached) return cached;
    const env = { ...process.env };
    delete env.LAMINAR_VERIFY_IR;
    const command = [process.execPath];
    // The verified capture uses the test preload, matching the test process's setting.
    if (verified) command.push(`--preload=${join(repoRoot, 'test/setup.ts')}`);
    command.push(scriptPath, '--json');
    const child = spawnSync(command[0]!, command.slice(1), {
        cwd: repoRoot,
        env,
        encoding: 'utf8',
        timeout: 300_000,
    });
    if (child.status !== 0)
        throw Error(
            `measure-costs capture failed (${key}):\n${child.stderr || child.stdout || child.error?.message}`,
        );
    const capture = JSON.parse(child.stdout) as Capture;
    captures.set(key, capture);
    return capture;
};

const expectReconciled = (counters: CostSnapshot): void => {
    expect(counters.overflow).toBe(false);
    expect(counters.reconciled).toBe(true);
    let entries = counters.allocations.external.entries;
    let requested = counters.allocations.external.requestedBytes;
    let aligned = counters.allocations.external.alignedBytes;
    for (const category of ALLOCATION_CATEGORIES) {
        const bucket = counters.allocations.byCategory[category];
        expect(bucket.entries).toBeGreaterThanOrEqual(0);
        entries += bucket.entries;
        requested += bucket.requestedBytes;
        aligned += bucket.alignedBytes;
    }
    expect(entries).toBe(counters.allocations.entries);
    expect(requested).toBe(counters.allocations.requestedBytes);
    expect(aligned).toBe(counters.allocations.alignedBytes);
    expect(counters.heap.cumulativeBytes).toBe(counters.allocations.alignedBytes);
    expect(counters.heap.highWaterBytes).toBe(
        Math.max(0, counters.heap.peakOffset - counters.heap.startOffset),
    );
};

const describeSnapshot = (capture: Capture): unknown => stableCapture(capture);

describe('Wasm cost baselines', () => {
    it('measures the small cases with full outcomes, reconciled buckets and valid binaries', () => {
        for (const fixture of SMALL_FIXTURES) {
            // Iteration counts vary independently of the fixed data size.
            for (const iterations of [0, 8] as const) {
                const measured = measureSmall(fixture, iterations);
                expect(measured.dataSize).toBe(fixture.dataSize);
                expect(measured.valid).toBe(true);
                expect(measured.countedMatchesOrdinary).toBe(true);
                expectReconciled(measured.counters);
                expect(measured.binary.binaryBytes).toBeGreaterThan(
                    measured.binary.codeSectionBytes,
                );
                expect(measured.binary.customSectionBytes).toBeGreaterThan(0);
                expect(measured.binary.codeSectionBytes).toBeGreaterThan(
                    measured.binary.customSectionBytes,
                );
                expect(measured.binary.bodies.generated.functions).toBeGreaterThan(0);
                expect(measured.binary.helpers.functions).toBeGreaterThan(0);
                expect(measured.binary.helpers.bytes).toBeGreaterThan(0);
                expect(measured.binary.largestBodies.length).toBeGreaterThan(0);
                expect(measured.binary.largestBodies[0]!.bytes).toBeLessThanOrEqual(
                    measured.binary.codeSectionBytes,
                );
                expect(measured.timings.compileMs).toBeGreaterThanOrEqual(0);
                expect(measured.timings.runMs).toBeGreaterThanOrEqual(0);
                // The full result is recorded in the baseline; the helper also compares it
                // against the reference evaluator and checks output/error payloads there.
                expect(measured.outcome).toBeDefined();
            }
        }
        // The fixed-vector fixtures keep their data size while iterations grow.
        expect(SMALL_ITERATIONS).toEqual([0, 1, 8, 64]);
        for (const fixture of SMALL_FIXTURES)
            if (fixture.dataSize !== null) expect(fixture.dataSize).toBe(8);
    });

    it('counts dynamic wrapper calls and lens operations through the instrumented module', () => {
        const measured = measureSmall(
            {
                name: 'dynamic callable',
                dataSize: null,
                source: () => `fn inc(x) { x + 1 }
fn dec(x) { x - 1 }
fn apply(up) { let f = if up { inc } else { dec }
  f(4) }
(apply(true), apply(false))`,
            },
            0,
        );
        expect(measured.valid).toBe(true);
        expect(measured.countedMatchesOrdinary).toBe(true);
        expect(measured.counters.dynamicCalls.wrapper).toBeGreaterThan(0);
        expect(measured.counters.lensOps.get).toBeGreaterThan(0);
        expectReconciled(measured.counters);
    });

    it('captures fresh normal and verified baselines with byte-identical valid binaries', () => {
        const normal = captureFresh(false);
        const verified = captureFresh(true);
        expect(normal.verification).toBe(false);
        expect(verified.verification).toBe(true);
        expect(normal.smallCases.length).toBe(SMALL_FIXTURES.length * SMALL_ITERATIONS.length);
        expect(normal.workloads.length).toBe(WORKLOAD_CASES.length);
        expect(verified.smallCases.length).toBe(normal.smallCases.length);
        expect(verified.workloads.length).toBe(normal.workloads.length);

        for (const capture of [normal, verified]) {
            for (const measured of [...capture.smallCases, ...capture.workloads]) {
                expect(measured.valid).toBe(true);
                expect(measured.countedMatchesOrdinary).toBe(true);
                expect(measured.binaryBytes).toBe(measured.binary.binaryBytes);
                expect(measured.binary.bodies.generated.functions).toBeGreaterThan(0);
                expectReconciled(measured.counters);
            }
        }

        // Normal and verified compilation produce byte-identical valid binaries and counters.
        expect(describeSnapshot(normal)).toEqual({
            ...(describeSnapshot(verified) as object),
            verification: false,
        });
        for (let index = 0; index < normal.smallCases.length; index++) {
            const a = normal.smallCases[index]!,
                b = verified.smallCases[index]!;
            expect(a.binaryHash).toBe(b.binaryHash);
            expect(a.binaryBytes).toBe(b.binaryBytes);
            expect(a.outcome).toEqual(b.outcome);
            expect(a.counters).toEqual(b.counters);
        }
        for (let index = 0; index < normal.workloads.length; index++) {
            const a = normal.workloads[index]!,
                b = verified.workloads[index]!;
            expect(a.binaryHash).toBe(b.binaryHash);
            expect(a.binaryBytes).toBe(b.binaryBytes);
            expect(a.outcome).toEqual(b.outcome);
            expect(a.counters).toEqual(b.counters);
        }

        // Fresh uninstrumented binaries and counts match the recorded controls (phase 7 baseline).
        const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as {
            schemaVersion: number;
            normal: Capture;
            verified: Capture;
        };
        expect(baseline.schemaVersion).toBe(2);
        expect(describeSnapshot(normal)).toEqual(describeSnapshot(baseline.normal));
        expect(describeSnapshot(verified)).toEqual(describeSnapshot(baseline.verified));
    });

    it('identifies the dominant allocation constructors and reports size and heap separately', () => {
        const verified = captureFresh(true);
        for (const workload of verified.workloads) {
            const counters = workload.counters;
            const dominant = dominantCategory(counters);
            // Direct calls removed most call-boundary scalar boxes and lens descriptors from
            // these workloads. Large trees are still scalar-box dominated; in the sort workloads
            // the places and lenses for each element read now lead.
            expect(['scalarBox', 'tuple', 'lensDescriptor', 'placeCell', 'unclassified']).toContain(
                dominant.category,
            );
            for (const category of ALLOCATION_CATEGORIES)
                expect(
                    counters.allocations.byCategory[dominant.category].entries,
                ).toBeGreaterThanOrEqual(counters.allocations.byCategory[category].entries);
            // The named constructors still classify the real workloads. Inline storage removed
            // restoration environments from both, and vector buffers use their planned stride.
            for (const category of [
                'scalarBox',
                'placeCell',
                'lensDescriptor',
                'tuple',
                'vectorData',
            ] as const)
                expect(counters.allocations.byCategory[category].entries).toBeGreaterThan(0);
            expect(counters.allocations.byCategory.restorationEnvironment.entries).toBe(0);
            expect(counters.allocations.external.entries).toBeGreaterThan(0);
            expect(counters.heap.highWaterBytes).toBeGreaterThan(0);
            expect(counters.heap.cumulativeBytes).toBeGreaterThan(0);
            // Uninstrumented binary measurements come from ordinary binaries, not counted ones.
            expect(workload.binaryHash.length).toBe(64);
            expect(workload.binary.bodies.generated.bytes).toBeGreaterThan(
                workload.binary.bodies.wrapper.bytes,
            );
            // Custom sections (names, traps) are tracked separately from code bytes.
            expect(workload.binary.customSectionBytes).toBeGreaterThan(0);
            expect(workload.binary.customSectionBytes).toBeLessThan(workload.binary.binaryBytes);
            // Helper count and total helper body bytes are reported alongside execution costs.
            expect(workload.binary.helpers.functions).toBeGreaterThan(0);
            expect(workload.binary.helpers.bytes).toBe(
                HELPER_CATEGORIES.reduce(
                    (sum, category) => sum + workload.binary.bodies[category].bytes,
                    0,
                ),
            );
            expect(workload.binary.largestBodies[0]!.name).toMatch(/^code\d+(?:_direct)?$/);
            expect(workload.binary.bodies.failure.functions).toBeGreaterThan(0);
            expect(workload.timings.compileMs).toBeGreaterThanOrEqual(0);
            expect(workload.timings.runMs).toBeGreaterThanOrEqual(0);
        }
        // The same source has the same uninstrumented binary regardless of input batches.
        const sort = verified.workloads.filter((workload) => workload.workload === 'mergesort');
        const avl = verified.workloads.filter((workload) => workload.workload === 'avl-tree');
        expect(new Set(sort.map((workload) => workload.binaryHash)).size).toBe(1);
        expect(new Set(avl.map((workload) => workload.binaryHash)).size).toBe(1);
    });
});
