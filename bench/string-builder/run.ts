// What does one short append cost, with a StringBuilder and with `text = "${text}x"`?
//
// Usage: bun bench/string-builder/run.ts [--quick] [--samples 5] [--out <dir>]
// See README.md for the recorded numbers.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
    buildCompiled,
    checkSource,
    compileProgram,
    compileWasmProgram,
} from '@/test/backend/checked-source.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { runWasmValue } from '@/src/backends/wasm/run.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { outOfMemoryPrefix } from '@/src/resource-limits.ts';

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1]! : fallback;
};
const quick = args.includes('--quick');
const samples = quick ? 1 : Number(flag('--samples', '5'));
const out = resolve(flag('--out', '/tmp/string-builder-bench'));

/** The most linear memory that direct Wasm allows here: 1 GiB, where the default is 16 MiB. */
const maxMemoryPages = 16384;

const targets = ['native', 'go', 'wasm'] as const;
type Target = (typeof targets)[number];
type Workload = 'builder' | 'concat';

const sizes: Record<Workload, number[]> = quick
    ? { builder: [10, 1000], concat: [10, 1000] }
    : {
          builder: [1000, 4000, 16_000, 64_000, 256_000, 1_024_000, 4_096_000],
          concat: [1000, 2000, 4000, 8000, 16_000, 32_000, 64_000],
      };

/** How often a program builds its text, so that a run is long enough to time. */
const repeats = (workload: Workload, n: number) => {
    if (quick) return 2;
    const appends = 2e7 / n;
    const copied = 1e10 / (n * n); // Each append of `concat` copies n/2 bytes on average.
    return Math.max(1, Math.round(workload === 'builder' ? appends : Math.min(appends, copied)));
};

const build: Record<Workload, string> = {
    builder: `    let mut out = StringBuilder.empty()
    for _ in 0..n { StringBuilder.append(~out, "x") }
    String.byteCount(StringBuilder.take(~out))`,
    concat: `    let mut text = ""
    for _ in 0..n { text = "\${text}x" }
    String.byteCount(text)`,
};

const source = (workload: Workload, n: number, reps: number) => `fn build(n: Int): Int {
${build[workload]}
}
{
    let mut total = 0
    for _ in 0..${reps} { total = total + build(${n}) }
    total
}
`;

const median = (values: number[]) =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

/** Compiles the program, and gives a function that runs it once. */
function prepare(target: Target, text: string, directory: string): () => string {
    const program = checkSource(text);
    if (target === 'wasm') {
        const { bytes } = compileWasmProgram(program, text, {
            maxMemoryPages,
            singleValue: true,
            optimization: { optimize: true },
        });
        return () => String(runWasmValue(bytes).value);
    }
    const host = detectTarget(target);
    const built = buildCompiled(compileProgram(program, text, { target: host }), host, {
        directory,
        optimize: true,
        sanitize: false,
    });
    return () => {
        const run = spawnSync(built.command, built.args, { encoding: 'utf8', timeout: 600_000 });
        if (run.status !== 0) throw new Error(`status ${run.status}: ${run.stderr}`);
        return run.stdout.trim();
    };
}

type Result = {
    target: Target;
    workload: Workload;
    n: number;
    reps: number;
    /** Nanoseconds for each append, for each sample, or why there are none. */
    nsPerAppend: number[] | string;
};
const results: Result[] = [];

for (const target of targets)
    for (const workload of ['builder', 'concat'] as const)
        for (const n of sizes[workload]) {
            const reps = repeats(workload, n);
            const directory = join(out, `${target}-${workload}-${n}`);
            mkdirSync(directory, { recursive: true });
            const text = source(workload, n, reps);
            writeFileSync(join(directory, 'program.lm'), text);
            const run = prepare(target, text, directory);
            const times: number[] = [];
            let failed: string | undefined;
            // The first run warms caches and is dropped.
            for (let sample = 0; sample <= samples; sample++) {
                const start = performance.now();
                let output: string;
                try {
                    output = run();
                } catch (error) {
                    // Direct Wasm runs out of its arena at some size. Any other failure is a mistake.
                    if (
                        !(error instanceof BackendDiagnostic) ||
                        !error.message.includes(outOfMemoryPrefix)
                    )
                        throw error;
                    failed = 'out of memory';
                    break;
                }
                const ms = performance.now() - start;
                if (output !== String(n * reps))
                    throw new Error(`${target} ${workload} ${n}: ${output}, not ${n * reps}`);
                if (sample > 0) times.push((ms * 1e6) / (n * reps));
            }
            results.push({ target, workload, n, reps, nsPerAppend: failed ?? times });
            console.log(
                `${target.padEnd(6)} ${workload.padEnd(7)} n=${String(n).padEnd(8)}x${String(reps).padEnd(7)} ` +
                    (failed ??
                        `${median(times).toFixed(2)} ns per append, ` +
                            `${((median(times) * n) / 1e6).toFixed(3)} ms per text`),
            );
        }

writeFileSync(join(out, 'results.json'), `${JSON.stringify({ samples, results }, null, 4)}\n`);
console.log(`Programs and samples are in ${out}`);
