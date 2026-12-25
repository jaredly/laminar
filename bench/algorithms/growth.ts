/**
 * How time and memory grow with input size, for the programs an experiment already built:
 *
 *   bun bench/algorithms/growth.ts <experiment> <output> [--sizes 500,2000,8000,32000] [--samples 3]
 *
 * A quadratic step is invisible at the small sizes `run.ts` uses and in a ratio at one size.
 * Here it is an exponent near 2, whatever the machine. Crashes and timeouts of generated
 * programs are findings, reported in the table; a wrong result fails the command.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { baseline, benchmarkResult } from './implementations.ts';
import { expected, fixtures, input, type Fixture } from './fixtures.ts';
import { manifest } from './manifest.ts';
import { growthExponent } from './measure.ts';

const [experiment, output, ...flags] = process.argv.slice(2);
if (!experiment || !output) throw Error('Usage: growth.ts <experiment> <output> [--sizes a,b,c]');
const option = (name: string) => {
    const at = flags.indexOf(name);
    return at < 0 ? undefined : flags[at + 1];
};
const sizes = (option('--sizes') ?? '500,2000,8000,32000').split(',').map(Number);
if (
    sizes.length < 2 ||
    sizes.some(
        (n, i) => !Number.isSafeInteger(n) || n < 1 || n > 1000000 || n <= (sizes[i - 1] ?? 0),
    )
)
    throw Error('--sizes needs at least two increasing integers in [1,1000000]');
const samples = Number(option('--samples') ?? 3);
if (!Number.isSafeInteger(samples) || samples < 1)
    throw Error('--samples needs a positive integer');
const timeout = 20_000;
// Below this much work over an empty input, a time difference is mostly process noise.
const minimumMs = 8;
const minimumBytes = 8 * 1024 * 1024;

type Build = {
    workload: string;
    implementation: string;
    status: string;
    command: string;
    args: string[];
};
type Point = { size: number; status: string; ms?: number; rssBytes?: number; stderr?: string };
const builds = (
    JSON.parse(readFileSync(join(resolve(experiment), 'builds.json'), 'utf8')) as Build[]
).filter((build) => build.status === 'ok');
const out = resolve(output);
if (existsSync(join(out, 'growth.json'))) throw Error('Output already contains a report');
mkdirSync(out, { recursive: true });

function measure(build: Build, fixture: Fixture, size: number): Point {
    const data = Buffer.from(input(fixture, 1));
    const want = JSON.stringify(expected(fixture, 1));
    let ms = Infinity;
    let rssBytes = Infinity;
    for (let sample = 0; sample < samples; sample++) {
        const start = performance.now();
        const run = Bun.spawnSync([build.command, ...build.args], {
            stdin: data,
            stdout: 'pipe',
            stderr: 'pipe',
            timeout,
        });
        const elapsed = performance.now() - start;
        if (run.exitCode !== 0)
            return {
                size,
                status: elapsed >= timeout ? 'timeout' : String(run.signalCode ?? 'crash'),
                stderr: run.stderr.toString().slice(-2000),
            };
        let correct = false;
        try {
            const result = benchmarkResult(run.stdout.toString(), build.implementation);
            correct = JSON.stringify(result) === want;
        } catch {}
        if (!correct) return { size, status: 'wrong-result' };
        // The minimum is the least disturbed run; growth needs no distribution.
        ms = Math.min(ms, elapsed);
        rssBytes = Math.min(rssBytes, run.resourceUsage.maxRSS);
    }
    return { size, status: 'ok', ms, rssBytes };
}

// The first fixture of each workload is its random input.
const inputs = new Map<string, Map<string, Fixture>>();
for (const size of [0, ...sizes]) {
    const first = new Map<string, Fixture>();
    for (const f of fixtures([size], manifest.seed))
        if (!first.has(f.workload)) first.set(f.workload, f);
    inputs.set(String(size), first);
}
const results = builds.map((build) => {
    const points: Point[] = [];
    for (const size of [0, ...sizes]) {
        // Some workloads bound their input, such as stored zlib at 65535 bytes.
        const fixture = inputs.get(String(size))!.get(build.workload);
        if (!fixture) continue;
        points.push(measure(build, fixture, size));
        if (points.at(-1)!.status !== 'ok') break;
    }
    const [empty, ...rest] = points;
    const good = rest.filter((point) => point.status === 'ok');
    // Linux reports at least the size of the process that launched a program, so a small native
    // program appears as large as this runner. That floor is not part of its memory, while a
    // hosted program's empty-input memory really is the runtime underneath its data.
    const hosted = ['ts', 'wasm'].includes(baseline(build.implementation));
    const memory = (point: Point) => {
        const added = point.rssBytes! - empty!.rssBytes!;
        return hosted ? added : added < minimumBytes / 2 ? 0 : point.rssBytes!;
    };
    const result = {
        workload: build.workload,
        implementation: build.implementation,
        points,
        timeExponent: growthExponent(
            good.map((point) => [point.size, point.ms! - empty!.ms!]),
            minimumMs,
        ),
        memoryExponent: growthExponent(
            good.map((point) => [point.size, memory(point)]),
            minimumBytes,
        ),
    };
    console.log(
        `${build.workload}-${build.implementation}: time ${result.timeExponent?.toFixed(2) ?? '—'}, memory ${result.memoryExponent?.toFixed(2) ?? '—'}, ${points.at(-1)!.status}`,
    );
    return result;
});

const superlinear = (exponent: number | null, control: number | null | undefined) =>
    exponent !== null && exponent > 1.5 && exponent > (control ?? 1) + 0.4;
const rows = results.map((result) => {
    const control = results.find(
        (other) =>
            other.workload === result.workload &&
            other.implementation === baseline(result.implementation),
    );
    const last = result.points.at(-1)!;
    const findings = [
        ...(last.status === 'ok' ? [] : [`${last.status} at ${last.size}`]),
        ...(superlinear(result.timeExponent, control?.timeExponent) ? ['time'] : []),
        ...(superlinear(result.memoryExponent, control?.memoryExponent) ? ['memory'] : []),
    ];
    return { ...result, findings: result.implementation.startsWith('laminar-') ? findings : [] };
});
const cell = (points: Point[], size: number, show: (point: Point) => string) => {
    const point = points.find((candidate) => candidate.size === size);
    return !point ? '—' : point.status === 'ok' ? show(point) : point.status;
};
writeFileSync(
    join(out, 'growth.json'),
    JSON.stringify({ experiment: resolve(experiment), sizes, samples, timeout, rows }, null, 2) +
        '\n',
);
writeFileSync(
    join(out, 'growth.md'),
    [
        '# Growth with input size',
        '',
        `Fastest of ${samples} processes, one batch, whole process including startup. Exponents compare the two largest measured sizes after subtracting the empty input: 1 is linear, 2 is quadratic, and — means too little work to tell. MiB is peak resident memory; on Linux it is never below this runner, about 70 MiB. A finding is a failure, or an exponent above 1.5 that the handwritten version does not share.`,
        '',
        `| Workload | Implementation | ${sizes.map((n) => `ms at ${n}`).join(' | ')} | Time exponent | MiB at largest | Memory exponent | Finding |`,
        `| --- | --- | ${sizes.map(() => '---:').join(' | ')} | ---: | ---: | ---: | --- |`,
        ...rows.map((row) => {
            const largest = row.points.filter((point) => point.status === 'ok').at(-1);
            const mib = largest ? (largest.rssBytes! / 1024 / 1024).toFixed(0) : '—';
            return `| ${row.workload} | ${row.implementation} | ${sizes.map((n) => cell(row.points, n, (point) => point.ms!.toFixed(1))).join(' | ')} | ${row.timeExponent?.toFixed(2) ?? '—'} | ${mib} | ${row.memoryExponent?.toFixed(2) ?? '—'} | ${row.findings.join(', ')} |`;
        }),
    ].join('\n') + '\n',
);
console.log(`Report: ${join(out, 'growth.md')}`);
if (
    rows.some(
        (row) =>
            row.points.some((point) => point.status === 'wrong-result') ||
            (!row.implementation.startsWith('laminar-') &&
                row.points.some((point) => point.status !== 'ok')),
    )
)
    process.exitCode = 1;
