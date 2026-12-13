// Phase 1 of docs/plans/ts-benchmark-improvements-plan.md. These fixtures describe the vector
// field reads the AVL tree and mergesort benchmarks depend on. They lock down observable
// semantics only: later phases may remove adapters and preparation writes, so nothing here
// requires the current lowering to persist. Adapter traffic is measured by
// test/ts/measure-vector-reads.ts, never asserted from timings here.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { checkSource } from '../backend/checked-source.ts';
import { checkedEntry, successfulValue } from '../../src/entry-boundary.ts';
import { executeTypedProgram } from '../../src/eval-typed.ts';
import { lowerTs } from '../../src/backends/ts/lower.ts';
import { gate } from './phase6-gate.ts';
import {
    benchmarkFunctionBody,
    lowerBenchmark,
    vectorReadSources,
    type BenchmarkWorkload,
} from './vector-read-bench.ts';

setDefaultTimeout(180_000);

const dual = (source: string) => checkSource(source, { mode: 'dual' });

const functionBody = (code: string, name: string): string => {
    const start = code.indexOf(`function ${name}`);
    if (start < 0) throw Error(`Missing ${name} in emitted code`);
    const next = code.indexOf('\nfunction ', start + 1);
    return code.slice(start, next < 0 ? undefined : next);
};

type Fixture = { name: string; source: string; expected: unknown; functions: string[] };

// Four readers over a vector of `(key, left, right, height)` tuples. `height` keeps the
// benchmark's negative-index guard: a null child (-1) has height 0 without reading.
const avlReaders: Fixture = {
    name: 'AVL key, left, right and guarded height readers',
    source: vectorReadSources.avlReaders,
    expected: [10, 1, 2, 3, 0, 20],
    functions: ['key', 'left', 'right', 'height'],
};

// The sort's generic tuple-key helper, called on indexed element borrows.
const pairKey: Fixture = {
    name: 'generic pair-key reader over indexed elements',
    source: vectorReadSources.pairKey,
    expected: [9, 3, 7],
    functions: ['key'],
};

// Two consecutive comparisons of the shape merge uses to choose a run, including equal keys.
const comparisons: Fixture = {
    name: 'two consecutive key comparisons',
    source: vectorReadSources.comparisons,
    expected: [true, false],
    functions: ['key', 'compareBoth'],
};

// A tail-recursive loop forwarding one borrowed vector while reading a fixed vector each pass.
const loopForwarding: Fixture = {
    name: 'loop forwarding one vector',
    source: vectorReadSources.loopForwarding,
    // (10 + 4 + 20 + 7) twice.
    expected: 82,
    functions: ['key', 'sumKeys'],
};

// The merge copy loop: one pair copied from the source vector into a scratch vector.
const pairCopy: Fixture = {
    name: 'pair copied between two vectors',
    source: vectorReadSources.pairCopy,
    expected: [
        [
            [9, 0],
            [3, 1],
            [7, 2],
        ],
        [
            [9, 0],
            [3, 1],
            [7, 2],
        ],
    ],
    functions: ['copy'],
};

const fixtures = [avlReaders, pairKey, comparisons, loopForwarding, pairCopy];

describe('vector read fixtures match hand-derived semantics', () => {
    for (const fixture of fixtures)
        it(fixture.name, () => {
            const value = successfulValue(
                executeTypedProgram(dual(checkedEntry(fixture.source)), {
                    maxSteps: 20_000_000,
                    seed: 7,
                }),
            );
            expect(value).toEqual(fixture.expected);
        });
});

describe('compiled TypeScript matches the reference evaluator', () => {
    it('runs every fixture in default and exact integers, debug and release', () => {
        gate(
            fixtures.map((fixture) => ({ name: fixture.name, source: fixture.source })),
            'vector-reads',
            [true, false],
        );
    });
});

describe('emission keeps each reader in its own function', () => {
    for (const fixture of fixtures)
        it(fixture.name, () => {
            const code = lowerTs(dual(checkedEntry(fixture.source))).code;
            for (const name of fixture.functions) {
                const body = functionBody(code, name);
                expect(body.length).toBeGreaterThan(0);
            }
        });

    it('keeps the height negative-index guard before any read', () => {
        const body = functionBody(lowerTs(dual(checkedEntry(avlReaders.source))).code, 'height');
        expect(body).toContain('< 0');
        expect(body).toContain('return 0');
    });

    it('keeps both comparisons in the merge-shaped reader', () => {
        const body = functionBody(
            lowerTs(dual(checkedEntry(comparisons.source))).code,
            'compareBoth',
        );
        expect(body.match(/scalarOrder\("<=",/g)?.length).toBe(2);
    });
});

// Capture the real corpus with the benchmark's checked entry and platform. The measurement
// helper imports the same lowering, so structural assertions here describe the code it counts.
describe('real benchmark bodies are capturable', () => {
    const bodies = (workload: BenchmarkWorkload, names: readonly string[]) => {
        const { code } = lowerBenchmark(workload);
        return Object.fromEntries(names.map((name) => [name, benchmarkFunctionBody(code, name)]));
    };

    it('captures the AVL readers with the guarded height', () => {
        const avl = bodies('avl-tree', ['key', 'left', 'right', 'height']);
        for (const [name, body] of Object.entries(avl)) {
            expect([name, body.length > 0]).toEqual([name, true]);
            expect(body).toContain('nodes');
        }
        expect(avl.height).toContain('< 0');
    });

    it('captures the sort key, merge and copy loops', () => {
        const sort = bodies('mergesort', ['key', 'merge', 'copyRange']);
        for (const [name, body] of Object.entries(sort)) {
            expect([name, body.length > 0]).toEqual([name, true]);
        }
        expect(sort.key).toContain('item');
        expect(sort.merge).toContain('scratch');
        expect(sort.merge).toContain('scalarOrder("<="');
        expect(sort.copyRange).toContain('scratch');
    });
});
