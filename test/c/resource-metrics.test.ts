/**
 * The counters of compiled C (`src/backends/c/lower/counters.ts`). Every number is worked out by
 * hand from the program. `resourceMetrics` itself checks that -O0 with the sanitizers and -O2 agree.
 */
import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emitCBoundarySource } from '@/src/backends/c/boundary.ts';
import { emitC } from '@/src/backends/c/emit.ts';
import { cTestTarget } from '@/test/backend/test-target.ts';
import { executionEnabled } from '../backend/backends.ts';
import { compileSource } from '../backend/checked-source.ts';
import {
    parseMetrics,
    resourceMetrics,
    type ResourceMetrics,
} from '../backend/resource-metrics.ts';
import { C_HOST } from '../boundary/rich-c-host.ts';
import { buildRich } from '../boundary/rich.ts';

const execute = executionEnabled('native') ? it : it.skip;

const none: ResourceMetrics = {
    allocations: 0,
    frees: 0,
    liveBlocks: 0,
    payloadBytes: 0,
    headerBytes: 0,
    liveBytes: 0,
    peakLiveBytes: 0,
    retains: 0,
    releases: 0,
    copiedBytes: 0,
    constants: { blocks: 0, payloadBytes: 0, retains: 0, releases: 0 },
};

/** A string is its length, one word, and its bytes. */
const text = 'fn text(n) {"n=${n}"}\n';
/** A cell of a `List(Int)` is an item and the rest, which is a tag and a pointer: 24 bytes. */
const build = 'fn build(n: Int) {match n {0 -> []; _ -> [n, ...build(n - 1)]}}\n';
const look = 'fn look(xs: List(Int)) {match xs {[] -> 0; [x, ...t] -> x + look(t)}}\n';

const samples: [name: string, source: string, result: unknown, metrics: ResourceMetrics][] = [
    ['allocates nothing', '1 + 2', 3, none],
    [
        'makes a string',
        `${text}text(12)`,
        'n=12',
        {
            ...none,
            allocations: 1,
            frees: 1,
            payloadBytes: 12,
            headerBytes: 8,
            peakLiveBytes: 12,
            releases: 1,
            copiedBytes: 4,
        },
    ],
    [
        // One half of the pair is one more reference, and the other takes the one that `s` had.
        'shares a value',
        `${text}{let s = text(12)\n (s, s)}`,
        ['n=12', 'n=12'],
        {
            ...none,
            allocations: 1,
            frees: 1,
            payloadBytes: 12,
            headerBytes: 8,
            peakLiveBytes: 12,
            retains: 1,
            releases: 2,
            copiedBytes: 4,
        },
    ],
    [
        // A step matches its cell where it is, and lends the rest to the next step. The program
        // drops the list after the call, which releases each cell once.
        'walks a list',
        `${build}${look}look(build(3))`,
        6,
        {
            ...none,
            allocations: 3,
            frees: 3,
            payloadBytes: 72,
            headerBytes: 24,
            peakLiveBytes: 72,
            releases: 3,
        },
    ],
    [
        // The inner match reads the rest where the outer one found it, and lends what it found
        // in turn. Each of the four cells is released once, after the call.
        'matches inside a match',
        `${build}fn pairs(xs: List(Int)) {match xs {
    [] -> 0
    [x, ...t] -> match t {[] -> x; [y, ...u] -> x * y + pairs(u)}
}}
pairs(build(4))`,
        14,
        {
            ...none,
            allocations: 4,
            frees: 4,
            payloadBytes: 96,
            headerBytes: 32,
            peakLiveBytes: 96,
            releases: 4,
        },
    ],
    [
        // The error holds a copy of the string. Its handler gives it as the result.
        'throws',
        `${text}fn fail(n) {{let s = text(n)\n if n > 1 {throw Bad(s)} else {s}}}
try {fail(12)} catch {Bad(s) -> s}`,
        'n=12',
        {
            ...none,
            allocations: 2,
            frees: 2,
            payloadBytes: 24,
            headerBytes: 16,
            peakLiveBytes: 24,
            releases: 2,
            copiedBytes: 8,
        },
    ],
    [
        // Four items fit in the first buffer. The fifth moves them to one of twice the size.
        'grows a vector',
        '{let v = [:1, 2, 3, 4, 5:]\n Vector.size(~v)}',
        5,
        {
            ...none,
            allocations: 2,
            frees: 2,
            payloadBytes: 96,
            headerBytes: 16,
            peakLiveBytes: 96,
            releases: 2,
            copiedBytes: 32,
        },
    ],
    [
        // `array` copies all but the last item, and `dup` all three.
        'copies a vector',
        `try {let v = Vector.array(3, 7)
 let w = dup(~v)
 Vector.size(~v) + Vector.size(~w)} catch {_ -> -1}`,
        6,
        {
            ...none,
            allocations: 2,
            frees: 2,
            payloadBytes: 48,
            headerBytes: 16,
            peakLiveBytes: 48,
            releases: 2,
            copiedBytes: 40,
        },
    ],
    [
        // `dup` makes both cells again. The pair takes `b`, but adds a reference to `a`, which a lens
        // was of. `a` gives that up, and then each of the four cells is released once more.
        'copies a list',
        `${build}{let a = build(2)\n let b = dup(~a)\n (a, b)}`,
        [
            [2, 1],
            [2, 1],
        ],
        {
            ...none,
            allocations: 4,
            frees: 4,
            payloadBytes: 96,
            headerBytes: 32,
            peakLiveBytes: 96,
            retains: 1,
            releases: 5,
            copiedBytes: 48,
        },
    ],
    [
        // Reading the constant is a retain, given back after the call. Neither changes a count,
        // and the heap is never used.
        'reads a constant',
        `const kept = [1, 2]\n${look}look(kept)`,
        3,
        { ...none, constants: { blocks: 2, payloadBytes: 48, retains: 1, releases: 1 } },
    ],
    [
        // The buffer that the loader outgrew is not kept, and its copy is not counted.
        'keeps what a constant ends with',
        'const kept = [:1, 2, 3, 4, 5:]\nkept',
        [1, 2, 3, 4, 5],
        { ...none, constants: { blocks: 1, payloadBytes: 64, retains: 1, releases: 1 } },
    ],
];

for (const [name, source, result, metrics] of samples)
    execute(
        `counts a program that ${name}`,
        async () => {
            expect(await resourceMetrics(source)).toEqual({
                results: [result],
                output: '',
                metrics,
            });
        },
        60000,
    );

it('counts only when asked', () => {
    const concrete = compileSource(samples[1]![1], { target: cTestTarget() }).concrete();
    const plain = emitC(concrete);
    expect(plain).not.toMatch(/counter/);
    expect(emitC(concrete, { counters: false })).toBe(plain);
    expect(emitC(concrete, { counters: true })).toContain('laminar_counters');
});

execute(
    'counts the same on a platform, whether its blocks come from the pool or not',
    () => {
        const valid = buildRich('c-native').validate();
        if (!valid.ok) throw Error(JSON.stringify(valid.diagnostics));
        const emitted = emitCBoundarySource(valid.value, { counters: true });
        const root = mkdtempSync(join(tmpdir(), 'laminar-counters-'));
        try {
            const generated = join(root, 'laminar_generated');
            mkdirSync(generated);
            writeFileSync(join(generated, 'bindings.h'), emitted.header);
            writeFileSync(join(generated, 'bindings_internal.h'), emitted.internalHeader);
            writeFileSync(join(generated, 'bindings.c'), emitted.bindings);
            writeFileSync(join(generated, 'program.c'), emitted.program);
            writeFileSync(join(root, 'host.c'), C_HOST);
            const run = (command: string, args: string[]) => {
                const out = spawnSync(command, args, { cwd: root, encoding: 'utf8' });
                if (out.status !== 0) throw Error(`${command}: ${out.error ?? out.stderr}`);
                return out;
            };
            const [pooled, separate] = [1, 0].map((on) => {
                const flags = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic', '-O1'];
                const files = [
                    'laminar_generated/program.c',
                    'laminar_generated/bindings.c',
                    'host.c',
                    '-Ilaminar_generated',
                    '-lm',
                ];
                run('clang', [...flags, `-DLM_POOLED=${on}`, ...files, '-o', `program${on}`]);
                const out = run(`./program${on}`, []);
                expect(out.stdout).toBe('OK\n');
                return parseMetrics(out.stderr);
            });
            expect(pooled!.allocations).toBeGreaterThan(0);
            expect(pooled).toEqual(separate!);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    },
    60000,
);
