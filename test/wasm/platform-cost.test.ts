/**
 * Phase 1 of docs/plans/reduce-asteroids-wasm-memory.md: the repeatable game-2d cost gate.
 *
 * Measures the bundled game-2d Asteroids app on direct Wasm for `platformPlayStart`, one stress
 * frame and one steady frame. The recorded baseline lives in game2d-cost-baseline.json; peak
 * pages are gated, allocation buckets reconcile with allocator totals and function attribution,
 * and timings remain descriptive observations only.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALLOCATION_CATEGORIES, type CostSnapshot } from './measure-costs.ts';
import {
    measureGame2dProgram,
    stablePlatformMeasurement,
    type PlatformProgramMeasurement,
} from './measure-platform.ts';

setDefaultTimeout(300_000);

const baselinePath = join(import.meta.dir, 'game2d-cost-baseline.json');
type Baseline = {
    schemaVersion: number;
    gates: {
        maxMemoryPages: number;
        startMaxPages: number;
        stressMaxPages: number;
        steadyMaxPages: number;
    };
    baseline: PlatformProgramMeasurement;
};

const expectReconciled = (counters: CostSnapshot): void => {
    expect(counters.overflow).toBe(false);
    expect(counters.reconciled).toBe(true);
    let entries = counters.allocations.external.entries;
    let requested = counters.allocations.external.requestedBytes;
    let aligned = counters.allocations.external.alignedBytes;
    let siteEntries = 0,
        siteRequested = 0,
        siteAligned = 0;
    for (const category of ALLOCATION_CATEGORIES) {
        const bucket = counters.allocations.byCategory[category];
        expect(bucket.entries).toBeGreaterThanOrEqual(0);
        expect(bucket.requestedBytes).toBeGreaterThanOrEqual(0);
        expect(bucket.alignedBytes).toBeGreaterThanOrEqual(0);
        entries += bucket.entries;
        requested += bucket.requestedBytes;
        aligned += bucket.alignedBytes;
        siteEntries += bucket.entries;
        siteRequested += bucket.requestedBytes;
        siteAligned += bucket.alignedBytes;
    }
    expect(entries).toBe(counters.allocations.entries);
    expect(requested).toBe(counters.allocations.requestedBytes);
    expect(aligned).toBe(counters.allocations.alignedBytes);
    expect(counters.heap.cumulativeBytes).toBe(counters.allocations.alignedBytes);
    expect(counters.heap.highWaterBytes).toBe(
        Math.max(0, counters.heap.peakOffset - counters.heap.startOffset),
    );
    expect(counters.heap.finalMemoryBytes).toBe(counters.heap.finalMemoryPages * 65536);
    expect(counters.functions).toBeDefined();
    let functionEntries = 0,
        functionRequested = 0,
        functionAligned = 0;
    for (const fn of counters.functions ?? []) {
        expect(fn.entries).toBeGreaterThanOrEqual(0);
        expect(fn.requestedBytes).toBeGreaterThanOrEqual(0);
        expect(fn.alignedBytes).toBeGreaterThanOrEqual(0);
        functionEntries += fn.entries;
        functionRequested += fn.requestedBytes;
        functionAligned += fn.alignedBytes;
    }
    expect(functionEntries).toBe(siteEntries);
    expect(functionRequested).toBe(siteRequested);
    expect(functionAligned).toBe(siteAligned);
};

const gateFor = (baseline: Baseline['gates'], phase: string): number => {
    switch (phase) {
        case 'start':
            return baseline.startMaxPages;
        case 'stress':
            return baseline.stressMaxPages;
        case 'steady':
            return baseline.steadyMaxPages;
        default:
            throw Error(`unknown phase ${phase}`);
    }
};

describe('game-2d direct Wasm cost gate', () => {
    it('gates stress and steady peak pages and matches the recorded baseline', () => {
        const measured = measureGame2dProgram();
        const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Baseline;
        expect(baseline.schemaVersion).toBe(1);
        expect(measured.valid).toBe(true);
        expect(measured.countedMatchesOrdinary).toBe(true);
        expect(measured.done).toEqual({ start: false, stress: false, steady: false });
        expect(measured.verification).toBe(true);
        expect(measured.phases.map((phase) => phase.name)).toEqual(['start', 'stress', 'steady']);
        for (const phase of measured.phases) {
            expectReconciled(phase.counters);
            // The stress frame must fit the instrumented build's configured adapter limit.
            expect(phase.counters.heap.finalMemoryPages).toBeLessThanOrEqual(
                measured.maxMemoryPages,
            );
            expect(phase.counters.heap.finalMemoryPages).toBeLessThanOrEqual(
                gateFor(baseline.gates, phase.name),
            );
            // Bridge frames live in the scratch region; its peak is one frame, not the sum of
            // the thousands of hosted calls in a frame.
            const scratch = phase.counters.scratch;
            expect(scratch).toBeDefined();
            expect(scratch!.capacityBytes).toBeGreaterThanOrEqual(scratch!.highWaterBytes);
            expect(scratch!.highWaterBytes).toBeLessThan(1_000_000);
            // Timings are descriptive only, never a gate.
            expect(phase.timings.runMs).toBeGreaterThanOrEqual(0);
        }
        const stressScratch = measured.phases.find((phase) => phase.name === 'stress')!.counters
            .scratch!;
        const steadyScratch = measured.phases.find((phase) => phase.name === 'steady')!.counters
            .scratch!;
        // The frame scratch high-water stays constant across the stress and steady frames (the
        // exact values are pinned by the baseline: a slightly larger live State is one frame).
        expect(
            Math.abs(steadyScratch.highWaterBytes - stressScratch.highWaterBytes),
        ).toBeLessThanOrEqual(1024);
        expectReconciled(measured.total);
        expect(measured.total.heap.finalMemoryPages).toBe(
            measured.phases[2]!.counters.heap.finalMemoryPages,
        );
        expect(measured.maxMemoryPages).toBeLessThanOrEqual(baseline.gates.maxMemoryPages);
        expect(measured.timings.compileMs).toBeGreaterThanOrEqual(0);
        expect(measured.timings.runMs).toBeGreaterThanOrEqual(0);

        // The stable measurement (everything except process timings) is the checked-in baseline.
        expect(stablePlatformMeasurement(measured)).toEqual(baseline.baseline);
    });
});
