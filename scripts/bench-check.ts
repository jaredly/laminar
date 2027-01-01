// Check benchmark (docs/plans/check-performance.md, Phase 0): wall time of `laminar check` on the
// game-2d asteroids and empty apps, cold and warm. Run with `bun run bench:check`.
//
// Each app is checked in a child process `RUNS` times with an empty item cache (a new temporary
// LAMINAR_CACHE directory per run), then `RUNS` times more against the cache the last cold run
// populated. The script prints the median, min and max of each group. LAMINAR_VERIFY_IR is removed
// from the child environment, so the timings are the normal, unverified path. A child that exits
// non-zero makes the script fail with its output.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const cli = join(root, 'cli', 'laminar.ts');
const apps = ['asteroids', 'empty'].map((name) =>
    join(root, 'examples', 'platforms', 'game-2d', 'apps', `${name}.lm`),
);
const RUNS = 5;

const temporary: string[] = [];

function checkOnce(app: string, cache: string): number {
    const env: NodeJS.ProcessEnv = { ...process.env, LAMINAR_CACHE: cache };
    delete env.LAMINAR_VERIFY_IR;
    const start = performance.now();
    const child = spawnSync(process.execPath, [cli, 'check', app], {
        cwd: root,
        env,
        encoding: 'utf8',
    });
    const ms = performance.now() - start;
    if (child.error || child.status !== 0) {
        throw new Error(
            `laminar check ${app} failed (status ${child.status ?? child.signal}` +
                `${child.error ? `, ${child.error.message}` : ''})\n` +
                `--- stdout ---\n${child.stdout}\n--- stderr ---\n${child.stderr}`,
        );
    }
    return ms;
}

function newCache(): string {
    const dir = mkdtempSync(join(tmpdir(), 'laminar-bench-check-'));
    temporary.push(dir);
    return dir;
}

function summary(times: number[]): { median: number; min: number; max: number } {
    const sorted = [...times].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
    return { median, min: sorted[0]!, max: sorted[sorted.length - 1]! };
}

function format(label: string, times: number[]): string {
    const { median, min, max } = summary(times);
    return (
        `  ${label.padEnd(6)} median ${(median / 1000).toFixed(2)} s` +
        `   min ${(min / 1000).toFixed(2)} s   max ${(max / 1000).toFixed(2)} s`
    );
}

try {
    console.log(`bun ${Bun.version}, ${process.platform}; ${RUNS} runs per group`);
    for (const app of apps) {
        const name = app.split(/[\\/]/).pop();
        const cold: number[] = [];
        let warmCache = '';
        for (let i = 0; i < RUNS; i++) {
            warmCache = newCache();
            cold.push(checkOnce(app, warmCache));
        }
        const warm: number[] = [];
        for (let i = 0; i < RUNS; i++) warm.push(checkOnce(app, warmCache));
        console.log(`${name}`);
        console.log(format('cold', cold));
        console.log(format('warm', warm));
    }
} finally {
    for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
}
