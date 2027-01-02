/**
 * Phase 1 of docs/done/reduce-asteroids-wasm-memory.md: the repeatable game-2d cost gate.
 *
 * Measures the bundled game-2d Asteroids app on direct Wasm for `platformPlayStart`, classic
 * mode, one stress frame, one steady stress frame, and the scripted raise with "=" to the
 * advertised 16,000 asteroid maximum. The recorded baseline lives in game2d-cost-baseline.json;
 * peak pages are gated against the outcome table, allocation buckets reconcile with allocator
 * totals and function attribution, and timings remain descriptive observations only.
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
        classicMaxPages: number;
        stressMaxPages: number;
        steadyMaxPages: number;
        stress16000MaxPages: number;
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
        case 'classic':
            return baseline.classicMaxPages;
        case 'stress':
            return baseline.stressMaxPages;
        case 'steady':
            return baseline.steadyMaxPages;
        case 'stress16000':
            return baseline.stress16000MaxPages;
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
        expect(measured.done).toEqual({
            start: false,
            classic: false,
            stress: false,
            steady: false,
            stress16000: false,
        });
        expect(measured.verification).toBe(true);
        expect(measured.phases.map((phase) => phase.name)).toEqual([
            'start',
            'classic',
            'stress',
            'steady',
            'stress16000',
        ]);
        // Classic and the scripted stress outputs stay on the expected game states. The hash
        // pins the start/stress/steady outputs, so a change to what the game draws updates it.
        expect(measured.outcomeHash).toBe(
            '02683f93f878ca61d1032296f286daa9fa37ae9b128398837e3b16a59766a908',
        );
        expect(measured.observations).toEqual({
            classic: {
                done: false,
                stress: false,
                stressCount: 2000,
                asteroidCount: 4,
                boidCount: 0,
                bulletCount: 0,
                sparkCount: 0,
                popupCount: 0,
                score: 0,
                lives: 3,
                wave: 1,
                over: false,
                faults: 0,
            },
            stress: {
                done: false,
                stress: true,
                stressCount: 2000,
                asteroidCount: 2000,
                boidCount: 600,
                bulletCount: 0,
                sparkCount: 0,
                popupCount: 0,
                score: 0,
                lives: 3,
                wave: 1,
                over: false,
                faults: 0,
            },
            steady: {
                done: false,
                stress: true,
                stressCount: 2000,
                asteroidCount: 2000,
                boidCount: 600,
                bulletCount: 0,
                sparkCount: 0,
                popupCount: 0,
                score: 0,
                lives: 3,
                wave: 1,
                over: false,
                faults: 0,
            },
            stress16000: {
                done: false,
                stress: true,
                stressCount: 16000,
                asteroidCount: 16000,
                boidCount: 600,
                bulletCount: 0,
                sparkCount: 0,
                popupCount: 0,
                score: 0,
                lives: 3,
                wave: 1,
                over: false,
                faults: 0,
            },
        });
        for (const phase of measured.phases) {
            expectReconciled(phase.counters);
            // Every mode must fit the configured adapter limit and its outcome-table gate.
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
            // Even the 16,000-asteroid State frame is a few MiB, far below the 64 MiB frame cap.
            expect(scratch!.highWaterBytes).toBeLessThan(4_000_000);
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
            measured.phases.find((phase) => phase.name === 'stress16000')!.counters.heap
                .finalMemoryPages,
        );
        expect(measured.maxMemoryPages).toBe(1024);
        expect(measured.maxMemoryPages).toBeLessThanOrEqual(baseline.gates.maxMemoryPages);
        expect(baseline.gates).toEqual({
            maxMemoryPages: 1024,
            startMaxPages: 128,
            classicMaxPages: 128,
            stressMaxPages: 896,
            steadyMaxPages: 896,
            stress16000MaxPages: 960,
        });
        expect(measured.timings.compileMs).toBeGreaterThanOrEqual(0);
        expect(measured.timings.runMs).toBeGreaterThanOrEqual(0);

        // The stable measurement (everything except process timings) is the checked-in baseline.
        expect(stablePlatformMeasurement(measured)).toEqual(baseline.baseline);
    });
});
