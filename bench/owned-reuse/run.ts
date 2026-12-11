// Owned-reuse benchmark: what does one rebuilt list cell cost, per update style, in C and Go?
//
// Each workload builds an n-element list and does one pass that touches every cell:
//   build      build the list and sum it                      (baseline, no update)
//   owned      `incr(xs)` consumes the list and rebuilds it    (`[h + 1, ...incr(t)]`)
//   borrowed   `bump(~xs)` updates each head in place          (the doc's borrowed example)
//   dup        `dup(~xs)` copies the list, then sums the copy  (cost of the Go/C dup copy)
// The cost of an update is its time minus the `build` baseline at the same n.
// Every run performs the same number of cell visits (about CELLS), so sizes are comparable.
//
// Usage: bun bench/owned-reuse/run.ts [--samples 5] [--sizes 1000,10000,100000] [--out <dir>]

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkSource, compileProgram, buildCompiled } from '../../src/compiler.ts';
import { detectTarget } from '../../src/backend/host.ts';

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1]! : fallback;
};
const samples = Number(flag('--samples', '5'));
const sizes = flag('--sizes', '1000,10000,100000').split(',').map(Number);
const out = resolve(flag('--out', '/tmp/owned-reuse-bench'));
const CELLS = 1e7;

const prelude = `
fn build(i, n, acc) {
    if i == n then acc else build(i + 1, n, [i, ...acc])
}
fn total(xs, acc) {
    match xs {
        [] -> acc
        [h, ...t] -> total(t, acc + h)
    }
}
fn incr(xs) {
    match xs {
        [] -> []
        [h, ...t] -> [h + 1, ...incr(t)]
    }
}
fn bump(~xs) {
    match ~xs {
        [] -> ()
        [head, ...tail] -> {
            head := head + 1
            bump(~tail)
        }
    }
}
`;

const steps: Record<string, (n: number) => string> = {
    build: (n) => `total(build(0, ${n}, []), 0)`,
    owned: (n) => `total(incr(build(0, ${n}, [])), 0)`,
    // A `mut` binding must start from an owned value, and a built list is shared, so the
    // borrowed workload starts from a dup copy. The `dup` workload pays the same copy, so
    // borrowed minus dup isolates the in-place update.
    borrowed: (n) => `{
        let mut xs = dup(build(0, ${n}, []))
        bump(~xs)
        total(xs, 0)
    }`,
    dup: (n) => `total(dup(build(0, ${n}, [])), 0)`,
};

// Expected result of one step: sum(0..n-1) plus n for the two updating workloads.
const expectedStep = (name: string, n: number) => {
    const sum = (n * (n - 1)) / 2;
    return name === 'owned' || name === 'borrowed' ? sum + n : sum;
};

const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)]!;
};

mkdirSync(out, { recursive: true });
const results: Record<string, unknown>[] = [];
let failed = false;

for (const n of sizes) {
    const reps = Math.max(1, Math.round(CELLS / n));
    for (const [name, step] of Object.entries(steps)) {
        const source = `// laminar: dual
${prelude}
fn step() {
    ${step(n)}
}
fn rep(r, acc) {
    if r == 0 then acc else rep(r - 1, acc + step())
}
rep(${reps}, 0)
`;
        const expected = String(expectedStep(name, n) * reps);
        for (const targetName of ['native', 'go'] as const) {
            const dir = join(out, `${targetName}-${name}-${n}`);
            mkdirSync(dir, { recursive: true });
            const target = detectTarget(targetName);
            const program = checkSource(source);
            const compiled = compileProgram(program, source, { target });
            const built = buildCompiled(compiled, target, {
                directory: dir,
                optimize: true,
                sanitize: false,
            });
            const times: number[] = [];
            let output = '';
            let ok = true;
            for (let s = 0; s < samples + 1; s++) {
                const at = performance.now();
                const run = spawnSync(built.command, built.args, {
                    encoding: 'utf8',
                    timeout: 600_000,
                });
                const ms = performance.now() - at;
                output = (run.stdout ?? '').trim();
                if (run.status !== 0 || output !== expected) {
                    ok = false;
                    output =
                        `${output} (expected ${expected}, status ${run.status}) ${run.stderr ?? ''}`.trim();
                    break;
                }
                if (s > 0) times.push(ms); // the first run warms caches and is dropped
            }
            if (!ok) failed = true;
            results.push({
                target: targetName,
                workload: name,
                n,
                reps,
                ok,
                medianMs: ok ? median(times) : null,
                minMs: ok ? Math.min(...times) : null,
                maxMs: ok ? Math.max(...times) : null,
                output,
            });
            console.log(
                `${targetName.padEnd(6)} ${name.padEnd(9)} n=${String(n).padEnd(7)} ` +
                    (ok ? `median ${median(times).toFixed(1)} ms` : `FAILED: ${output}`),
            );
        }
    }
}

writeFileSync(
    join(out, 'results.json'),
    JSON.stringify({ samples, cells: CELLS, results }, null, 2),
);
console.log(`wrote ${join(out, 'results.json')}`);
if (failed) process.exit(1);
