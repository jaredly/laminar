import { executionEnabled } from '../backend/backends.ts';
import { expect, it } from 'bun:test';
import { compileSource } from '../backend/checked-source.ts';
import { resourceMetrics } from '../backend/resource-metrics.ts';
import { cTestTarget } from '@/test/backend/test-target.ts';
import { emitC } from '@/src/backends/c/emit.ts';
import { buildAndRun } from '@/src/backends/c/build.ts';
import { verifyConcreteProgram } from '@/src/concrete-ir/verify-concrete.ts';

/** A function that runs its one `arm` ten times, and calls `fn times(n - 1)` from there. */
const loop = (arm: string, before = '') =>
    `${before}fn times(n: Int) {match n {0 -> 0; _ -> ${arm}}}\ntimes(10)`;
const closure = (captured: string) => `let f = fn (x) {let v = ${captured}\n x + 1}`;

type Sample = [
    name: string,
    source: string,
    result: number,
    /** Sites in the C that allocate an environment, and that the optimization removes. */
    removedSites: number,
    /** Blocks the program allocates without the optimization, and with it. */
    allocations: [baseline: number, optimized: number],
];

const samples: Sample[] = [
    ['called', `{let u = ()\n ${closure('u')}\n f(2)}`, 3, 1, [1, 0]],
    ['dropped', `{let u = ()\n ${closure('u')}\n 4}`, 4, 1, [1, 0]],
    ['escaping', `fn make(u) {fn (x) {let v = u\n x + 1}}\nmake(())(2)`, 3, 1, [1, 0]],
    ['owned capture', `{let u = "owned"\n ${closure('u')}\n f(2)}`, 3, 0, [2, 2]],
    // One site, run ten times.
    ['called in a loop', loop(`{let u = ()\n ${closure('u')}\n f(times(n - 1))}`), 10, 1, [10, 0]],
    [
        'dropped in a loop',
        loop(`{let u = ()\n ${closure('u')}\n 1 + times(n - 1)}`),
        10,
        1,
        [10, 0],
    ],
    [
        'escaping in a loop',
        loop('make(())(times(n - 1))', 'fn make(u) {fn (x) {let v = u\n x + 1}}\n'),
        10,
        1,
        [10, 0],
    ],
    // A string and an environment each time, which the optimization leaves alone.
    [
        'owning in a loop',
        loop(`{let s = "n=\${n}"\n ${closure('s')}\n f(times(n - 1))}`),
        10,
        0,
        [20, 20],
    ],
    [
        // Ten environments hold the one string, which is counted once.
        'sharing a capture',
        `fn times(s: String, n: Int) {match n {0 -> 0; _ -> {${closure('s')}\n f(times(s, n - 1))}}}
{let s = "n=\${12}"\n times(s, 10)}`,
        10,
        0,
        [11, 11],
    ],
    [
        // Ten calls share the one environment.
        'sharing an environment',
        `fn times(f: (Int) => Int, n: Int) {match n {0 -> 0; _ -> f(times(f, n - 1))}}
{let s = "n=\${12}"\n ${closure('s')}\n times(f, 10)}`,
        10,
        0,
        [2, 2],
    ],
];

const sites = (code: string) => (code.match(/= allocate_context\(/g) ?? []).length;

for (const [name, source, expected, removedSites, allocations] of samples) {
    it(`unit environment optimization: ${name}`, async () => {
        const concrete = compileSource(source, { target: cTestTarget('test') }).concrete();
        const before = JSON.stringify(concrete);
        const baseline = emitC(concrete);
        const optimized = emitC(concrete, { optimize: true });
        verifyConcreteProgram(concrete);
        expect(JSON.stringify(concrete)).toBe(before);
        if (!removedSites) expect(optimized).toBe(baseline);
        else {
            expect(optimized.length).toBeLessThan(baseline.length);
            expect(sites(optimized)).toBe(sites(baseline) - removedSites);
        }
        if (!executionEnabled('native')) return;
        for (const [optimize, code] of [
            [false, baseline],
            [true, optimized],
        ] as const) {
            expect(await buildAndRun(code, { compiler: 'clang', sanitize: true })).toEqual([
                expected,
            ]);
            expect(await buildAndRun(code, { compiler: 'clang', optimize: true })).toEqual([
                expected,
            ]);
            const { results, metrics } = await resourceMetrics(source, { optimize });
            expect(results).toEqual([expected]);
            expect(metrics.allocations).toBe(allocations[optimize ? 1 : 0]);
            // Everything is freed, and each reference is given up once.
            expect(metrics.liveBlocks).toBe(0);
            expect(metrics.liveBytes).toBe(0);
            expect(metrics.releases).toBe(metrics.allocations + metrics.retains);
        }
    }, 60000);
}
