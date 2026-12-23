import { executionEnabled } from '../backend/backends.ts';
import { checkedEntry, returned } from '../backend/checked-entry.ts';
import { describe, it, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { goTarget } from '@/src/backend/target.ts';
import { typedProgram } from '../backend/typed-program.ts';
import { compileConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { emitGo } from '@/src/backends/go/emit.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';
import { printGo } from '@/src/backends/go/syntax.ts';
import { backendCorpus } from '../backend/corpus.ts';

const goAvailable = executionEnabled('go');
const goNativeTarget = goAvailable
    ? goTarget(spawnSync('go', ['version'], { encoding: 'utf8' }).stdout.trim())
    : undefined;

const normalize = (v: unknown): unknown =>
    typeof v === 'number'
        ? Number.isNaN(v)
            ? { number: 'NaN' }
            : !Number.isFinite(v)
              ? { number: v < 0 ? '-Infinity' : 'Infinity' }
              : Object.is(v, -0)
                ? { number: '-0' }
                : v
        : Array.isArray(v)
          ? v.map(normalize)
          : v && typeof v === 'object'
            ? Object.fromEntries(Object.entries(v).map(([k, value]) => [k, normalize(value)]))
            : v;

// Phase 1 samples: scalars, records, tuples, direct calls, and arithmetic
const phase1Corpus = backendCorpus.filter((s) =>
    ['scalar', 'tuple', 'generic-calls', 'annotated-generic', 'narrow-contract'].includes(s.name),
);

const phase1ArithmeticSamples = [
    { name: 'double-division', source: '3.0 / 2.0', expected: 1.5 },
    { name: 'nan', source: '0.0 / 0.0', expected: { number: 'NaN' } },
    { name: 'infinity', source: '1.0 / 0.0', expected: { number: 'Infinity' } },
    { name: 'negative-zero', source: '0.0 / (0.0 - 1.0)', expected: { number: '-0' } },
    {
        name: 'nested-tuple',
        source: '((1, 2), (true, ()))',
        expected: [
            [1, 2],
            [true, null],
        ],
    },
    { name: 'arithmetic-precedence', source: '1 + 2 * 3', expected: 7 },
    { name: 'comparisons', source: '(1 == 1, 1 >= 2, 2 <= 2)', expected: [true, false, true] },
    { name: 'boolean-literals', source: '(true, false)', expected: [true, false] },
];

const phase1Samples = [...phase1Corpus, ...phase1ArithmeticSamples];

describe('Go Backend Execution Harness', () => {
    (goAvailable ? it : it.skip)('executes a smoke test with build slot concurrency', async () => {
        const source = printGo({
            packageName: 'main',
            imports: ['fmt'],
            declarations: [],
            functions: [
                {
                    signature: 'func main()',
                    body: ['fmt.Println("100")'],
                },
            ],
        });

        const results = await buildAndRunGo(source, { expected: [100] });
        expect(results).toEqual([100]);
    });

    (goAvailable ? it : it.skip)('detects expected runtime trap', async () => {
        const source = printGo({
            packageName: 'main',
            declarations: [],
            functions: [
                {
                    signature: 'func main()',
                    body: ['panic("unmatched case")'],
                },
            ],
        });

        try {
            await buildAndRunGo(source);
            expect().fail('Expected runtime trap');
        } catch (error) {
            expect((error as { code?: string }).code).toBe('go-runtime');
            const directory = String(error).match(/Artifacts: (.+)/)![1]!;
            await rm(directory, { recursive: true, force: true });
        }
    });
});

describe('Go Backend Phase 1: Scalars, Records, and Direct Calls', () => {
    for (const sample of phase1Samples) {
        (goAvailable ? it : it.skip)(
            `Go: ${sample.name}`,
            async () => {
                const boundary = /[/%]/.test(sample.source);
                const expected = boundary ? returned(sample.expected) : sample.expected;
                const p = typedProgram(boundary ? checkedEntry(sample.source) : sample.source);
                const c = compileConcreteProgram(p, goNativeTarget!, [
                    { unit: p.units.at(-1)!.id, arguments: [] },
                ]);
                const source = emitGo(c);
                expect(normalize(executeTypedProgram(p))).toEqual(expected);
                const results = await buildAndRunGo(source, {
                    expected: [expected],
                });
                expect(results).toEqual([expected]);
            },
            30000,
        );
    }
});

// Phase 2 samples: lenses (mutable references) and swaps
const phase2CorpusSamples = backendCorpus.filter((s) =>
    ['thin-update', 'scattered-update', 'thin-pair-update'].includes(s.name),
);

const phase2ExtraSamples = [
    { name: 'simple-swap', source: '{let mut x = 1\n x := x + 1\n x}', expected: 2 },
    {
        name: 'lexical-alias',
        source: '{let mut x = 1\n {let y = ~x\n y := y + 1}\n x}',
        expected: 2,
    },
];

const phase2Samples = [...phase2CorpusSamples, ...phase2ExtraSamples];

describe('Go Backend Phase 2: Lenses and Swaps', () => {
    for (const sample of phase2Samples) {
        (goAvailable ? it : it.skip)(
            `Go: ${sample.name}`,
            async () => {
                const p = typedProgram(sample.source);
                const c = compileConcreteProgram(p, goNativeTarget!, [
                    { unit: p.units.at(-1)!.id, arguments: [] },
                ]);
                const source = emitGo(c);
                expect(normalize(executeTypedProgram(p))).toEqual(sample.expected);
                const results = await buildAndRunGo(source, {
                    expected: [sample.expected],
                });
                expect(results).toEqual([sample.expected]);
            },
            30000,
        );
    }
});

// Phase 3 samples: branches and recursion
const phase3Samples = backendCorpus.filter((s) => ['branch', 'recursion'].includes(s.name));

describe('Go Backend Phase 3: Branches and Recursion', () => {
    for (const sample of phase3Samples) {
        (goAvailable ? it : it.skip)(
            `Go: ${sample.name}`,
            async () => {
                const p = typedProgram(sample.source);
                const c = compileConcreteProgram(p, goNativeTarget!, [
                    { unit: p.units.at(-1)!.id, arguments: [] },
                ]);
                const source = emitGo(c);
                expect(normalize(executeTypedProgram(p))).toEqual(sample.expected);
                const results = await buildAndRunGo(source, {
                    expected: [sample.expected],
                });
                expect(results).toEqual([sample.expected]);
            },
            30000,
        );
    }
});
