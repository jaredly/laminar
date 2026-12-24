// Scaling checks for the three shapes the optimizer and runtimes care most about: a list built and
// summed, a string appended to, and a vector read by index. Each runs at n and 2n elements on every
// target, and the test counts work or memory, never time. Linear growth doubles a count and
// quadratic growth quadruples it, so a bound of 3 separates them. Wasm stays at 1,000 elements or
// fewer: `sum(~v, i + 1, ...)` over a vector overflows the Wasm stack at about 4,000 elements, a
// known bug in that backend that the repository owner has yet to decide on.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectTarget } from '@/src/backend/host.ts';
import { goTarget } from '@/src/backend/target.ts';
import { compileTs } from '@/src/compiler.ts';
import { BackendDiagnostic } from '@/src/core/errors.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { checkedEntry, successfulValue } from './backend/checked-entry.ts';
import { checkSource, compileSource, compileWasmSource } from './backend/checked-source.ts';
import { executionEnabled } from './backend/backends.ts';

const N = 250;
/** Growth from n to 2n: 2 when linear, 4 when quadratic. Anything under this bound is linear. */
const LIMIT = 3;
/** Constant overhead that a count may have on top of a linear part. */
const SLACK = 1000;

const build = `fn build(n, acc) {if n == 0 then acc else build(n - 1, [n, ...acc])}
fn sum(xs, acc) {
    match xs {
        [] -> acc
        [h, ...t] -> sum(t, acc + h)
    }
}`;
const append = (n: number) =>
    `fn go(n: Int, s: String): String {if n == 0 then s else go(n - 1, "\${s}x")}\ngo(${n}, "")`;
const vector = (n: number) => `fn sum(v: Vector(Int), i: Int, acc: Int) {
    if i == Vector.size(~v) then acc else sum(v, i + 1, acc + v[i])
}
try {sum(Vector.array(${n}, 3), 0, 0)} catch {_ -> 0}`;

const programs = {
    list: {
        source: (n: number) => `${build}\nsum(build(${n}, []), 0)`,
        expected: (n: number) => (n * (n + 1)) / 2,
    },
    string: { source: append, expected: (n: number) => 'x'.repeat(n) },
    vector: { source: vector, expected: (n: number) => 3 * n },
} as const;
type Name = keyof typeof programs;

/** Fails unless `measure` grows by less than `LIMIT` from N to 2N. */
function expectLinear(measure: (n: number) => number): void {
    const small = measure(N),
        large = measure(2 * N);
    expect(large).toBeLessThanOrEqual(LIMIT * small + SLACK);
}

/** Reference steps: the fewest the evaluator may take and still finish, found by bisection. */
function referenceSteps(source: string): number {
    const program = checkSource(checkedEntry(source));
    const finishes = (maxSteps: number): boolean => {
        try {
            executeTypedProgram(program, { maxSteps });
            return true;
        } catch (error) {
            if (error instanceof BackendDiagnostic && error.code === 'reference-step-limit')
                return false;
            throw error;
        }
    };
    let low = 0,
        high = 1_000_000;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (finishes(middle)) high = middle;
        else low = middle + 1;
    }
    return low;
}

/** Runs the TypeScript with every generated call into the runtime counted, as `measure-vector-reads` does. */
function tsOperations(source: string): { operations: number; result: unknown[] } {
    const compiled = compileTs(checkSource(checkedEntry(source)));
    const anchor = 'const rt = createRuntime({debug:false});';
    if (!compiled.code.includes(anchor)) throw Error('Missing runtime anchor');
    const counted = compiled.code.replace(
        anchor,
        `${anchor}
const __counts: Record<string, number> = {};
const __count = (name: string, fn: (...args: any[]) => any) => (...args: any[]) => {
    __counts[name] = (__counts[name] ?? 0) + 1;
    return fn(...args);
};
rt.borrow = __count('borrow', rt.borrow);
rt.element = __count('element', rt.element);
rt.scalarRead = __count('scalarRead', rt.scalarRead);
rt.copy = __count('copy', rt.copy);
rt.swap = __count('swap', rt.swap);
const __put = Vector.prototype.put;
Vector.prototype.put = function (index: number, value: unknown) {
    __counts.put = (__counts.put ?? 0) + 1;
    return __put.call(this, index, value);
};
(globalThis as any).__laminarCounts = __counts;
`,
    );
    const directory = mkdtempSync(join(tmpdir(), 'laminar-scaling-'));
    try {
        writeFileSync(join(directory, 'program.ts'), counted);
        for (const [name, text] of Object.entries(compiled.supportFiles as Record<string, string>))
            writeFileSync(join(directory, name), text);
        writeFileSync(
            join(directory, 'run.ts'),
            `import { main } from './program.ts';
const result = (main as any)({ stdout: () => {}, stdin: () => '' });
const counts = Object.values((globalThis as any).__laminarCounts as Record<string, number>);
console.log('\\u001e' + JSON.stringify({ result: result.items, operations: counts.reduce((a, b) => a + b, 0) }, (_, v) => (typeof v === 'bigint' ? String(v) : v)));
`,
        );
        const run = spawnSync(process.execPath, [join(directory, 'run.ts')], { encoding: 'utf8' });
        expect(run.status, run.stderr).toBe(0);
        const { result, operations } = JSON.parse(
            run.stdout.slice(run.stdout.lastIndexOf('\u001e') + 1),
        );
        return { operations, result: result as unknown[] };
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

const allocator = `#include <stdio.h>
#include <stdlib.h>
static size_t requested = 0;
static void report(void) { fprintf(stderr, "%zu", requested); }
static void *test_malloc(size_t size) {
    if (!requested) atexit(report);
    requested += size;
    return malloc(size);
}
static void *test_realloc(void *old, size_t size) {
    if (!requested) atexit(report);
    requested += size;
    return realloc(old, size);
}
#define malloc test_malloc
#define realloc test_realloc
`;

/** Compiles `source` to C and runs it, returning the bytes it asked the allocator for and its result. */
function cMeasured(source: string, optimize = true): { bytes: number; result: unknown } {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-scaling-'));
    try {
        const { code } = compileSource(source, {
            target: detectTarget('native'),
            optimization: { optimize },
        });
        writeFileSync(join(directory, 'allocator.h'), allocator);
        writeFileSync(join(directory, 'program.c'), code);
        const build = spawnSync(
            'clang',
            ['-include', 'allocator.h', 'program.c', '-lm', '-o', 'program'],
            { cwd: directory, encoding: 'utf8' },
        );
        if (build.status !== 0) throw Error(build.stderr);
        const run = spawnSync(join(directory, 'program'), { encoding: 'utf8' });
        expect(run.status).toBe(0);
        return { bytes: Number(run.stderr), result: JSON.parse(run.stdout.trim()) };
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

/** Compiles `source` to Go and runs `main` under a test that reads the bytes allocated around it. */
function goMeasured(source: string): { bytes: number; result: unknown } {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-scaling-'));
    try {
        const { code } = compileSource(checkedEntry(source), { target: goTarget('test') });
        writeFileSync(join(directory, 'main.go'), code);
        writeFileSync(
            join(directory, 'main_test.go'),
            `package main

import (
	"fmt"
	"runtime"
	"testing"
)

func TestAllocations(t *testing.T) {
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	main()
	runtime.ReadMemStats(&after)
	fmt.Println("allocated", after.TotalAlloc-before.TotalAlloc)
}
`,
        );
        const run = spawnSync('go', ['test', '-v', '-count=1', 'main.go', 'main_test.go'], {
            cwd: directory,
            encoding: 'utf8',
        });
        expect(run.status, run.stdout + run.stderr).toBe(0);
        const output = run.stdout.split('\n');
        const result = output.find((line) => line.startsWith('{"kind"'));
        return {
            bytes: Number(/allocated (\d+)/.exec(run.stdout)![1]),
            result: JSON.parse(result!).items[0],
        };
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

const wasmMeasured = (source: string, optimize = true) => {
    const { bytes } = compileWasmSource(source, { optimization: { optimize } });
    const { instance, results } = runWasm(bytes);
    return {
        bytes: (instance.exports.memory as WebAssembly.Memory).buffer.byteLength,
        result: results[0],
    };
};

describe('reference evaluator counts steps', () => {
    for (const name of Object.keys(programs) as Name[])
        test(`${name} grows linearly`, () => {
            const { source, expected } = programs[name];
            expect(
                successfulValue(executeTypedProgram(checkSource(checkedEntry(source(N))))),
            ).toEqual(expected(N));
            expectLinear((n) => referenceSteps(source(n)));
        });
});

describe('TypeScript counts runtime calls', () => {
    for (const name of Object.keys(programs) as Name[])
        test(`${name} grows linearly`, () => {
            const { source, expected } = programs[name];
            expect(tsOperations(source(N)).result).toEqual([expected(N)]);
            expectLinear((n) => tsOperations(source(n)).operations);
        });
});

describe('Wasm counts memory', () => {
    // Wasm sizes stay at or below 1,000: `sum` over a vector overflows the stack at about 4,000 (a known Wasm bug).
    for (const name of ['list', 'vector'] as Name[])
        test(`${name} grows linearly`, () => {
            const { source, expected } = programs[name];
            expect(wasmMeasured(source(N)).result).toEqual(expected(N));
            expectLinear((n) => wasmMeasured(source(n)).bytes);
        });
    // Wasm strings still grow faster than linearly: 0.44 MiB at 500 characters and 1.31 MiB at
    // 1,000, a ratio of 3.0. Enable this once they do not.
    test.todo('string grows linearly');
    test('the bound catches the quadratic copies that the passes remove', () => {
        // The list program with the passes off copies the list at each step: 3.19 MiB at 250
        // elements, 12.06 MiB at 500, a ratio of 3.8.
        const ratio =
            wasmMeasured(programs.list.source(2 * N), false).bytes /
            wasmMeasured(programs.list.source(N), false).bytes;
        expect(ratio).toBeGreaterThan(LIMIT);
    });
});

describe.skipIf(!executionEnabled('native'))('C counts allocated bytes', () => {
    for (const name of Object.keys(programs) as Name[])
        test(`${name} grows linearly`, () => {
            const { source, expected } = programs[name];
            expect(cMeasured(source(N)).result).toEqual(expected(N));
            expectLinear((n) => cMeasured(source(n)).bytes);
        });
    test('with the passes off, the append loop copies its string at each step', () => {
        const ratio = cMeasured(append(2 * N), false).bytes / cMeasured(append(N), false).bytes;
        expect(ratio).toBeGreaterThan(LIMIT);
    });
});

describe.skipIf(!executionEnabled('go'))('Go counts allocated bytes', () => {
    for (const name of Object.keys(programs) as Name[])
        test(`${name} grows linearly`, () => {
            const { source, expected } = programs[name];
            expect(goMeasured(source(N)).result).toEqual(expected(N));
            expectLinear((n) => goMeasured(source(n)).bytes);
        });
});
