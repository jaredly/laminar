/**
 * What does the C emitter's optimization save? Each workload is built with it off and on. The
 * counts come from builds with counters (`test/backend/resource-metrics.ts`) and the times from
 * builds without them. Every build's result must be the reference evaluator's.
 *
 * Usage: bun bench/optimization-costs/run.ts [--quick] [--samples 7] [--out <dir>]
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { cpus, platform, arch, release } from 'node:os';
import { join, resolve } from 'node:path';
import { detectTarget } from '@/src/backend/host.ts';
import { parseRun } from '@/src/backend/protocol.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { emitC } from '@/src/backends/c/emit.ts';
import { writeStackGuard } from '@/src/backends/c/stack-guard.ts';
import { checkSource, compileSource } from '@/test/backend/checked-source.ts';
import { resourceMetrics, type ResourceMetrics } from '@/test/backend/resource-metrics.ts';
import { workloads } from './workloads.ts';

const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
    if (args[i] === '--quick') continue;
    if (!['--samples', '--out'].includes(args[i]!)) throw Error(`Unknown option: ${args[i]}`);
    if (!args[++i] || args[i]!.startsWith('--')) throw Error(`Missing value for ${args[i - 1]}`);
}
const flag = (name: string, fallback: string) => {
    const i = args.indexOf(name);
    return i < 0 ? fallback : args[i + 1]!;
};
const quick = args.includes('--quick');
const samples = Number(flag('--samples', quick ? '1' : '7'));
if (!Number.isSafeInteger(samples) || samples < 1)
    throw Error('--samples must be a positive integer');
const out = resolve(flag('--out', `/tmp/optimization-costs-${Date.now()}`));
// Never mix an earlier run with this one.
mkdirSync(out, { recursive: false });

const flags = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic', '-O2'];

function command(name: string, args: string[]) {
    const result = spawnSync(name, args, { encoding: 'utf8', timeout: 120_000 });
    if (result.error || result.status !== 0)
        throw Error(`${name}: ${result.error ?? result.stderr}`);
    return result.stdout.trim();
}
const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

const environment = {
    revision: command('git', ['rev-parse', 'HEAD']),
    dirty: command('git', ['status', '--porcelain']) !== '',
    date: new Date().toISOString(),
    machine: { platform: platform(), arch: arch(), release: release(), cpu: cpus()[0]?.model },
    bun: Bun.version,
    clang: command('clang', ['--version']),
    countedBuilds: ['-O0 with AddressSanitizer and UndefinedBehaviorSanitizer', '-O2'],
    timedFlags: flags,
    samples,
    quick,
    timing: 'one whole process for each sample, after one warm-up that is discarded',
};

type Job = {
    workload: string;
    what: string;
    n: number;
    rounds: number;
    optimize: boolean;
    checksum: number;
    counters: ResourceMetrics;
    cBytes: number;
    binaryBytes: number;
    binary: string;
    times: number[];
};

const target = detectTarget('native');
const jobs: Job[] = [];
for (const { name, what, n, rounds: full, source: program } of workloads) {
    const rounds = quick ? Math.max(1, Math.floor(full / 100)) : full;
    const source = program(n, rounds);
    // The workloads take more steps than the evaluator allows by default.
    const checksum = executeTypedProgram(checkSource(source), { maxSteps: 1e9 });
    if (typeof checksum !== 'number' || !Number.isSafeInteger(checksum))
        throw Error(`${name}: the reference gave ${String(checksum)}`);
    for (const optimize of [false, true]) {
        const directory = join(out, `${name}-${optimize ? 'optimized' : 'baseline'}`);
        mkdirSync(directory);
        writeFileSync(join(directory, 'source.lm'), source);
        // Counted: built twice, and the two builds must agree on every number.
        const counted = await resourceMetrics(source, { optimize });
        if (counted.results.length !== 1 || counted.results[0] !== checksum)
            throw Error(`${name}: counted ${String(counted.results)}, reference ${checksum}`);
        // Timed: no counters.
        const code = emitC(compileSource(source, { target }).concrete(), { optimize });
        const input = join(directory, 'program.c');
        const binary = join(directory, 'program');
        writeFileSync(input, code);
        command('clang', [...flags, input, writeStackGuard(directory), '-o', binary, '-lm']);
        jobs.push({
            workload: name,
            what,
            n,
            rounds,
            optimize,
            checksum,
            counters: counted.metrics,
            cBytes: Buffer.byteLength(code),
            binaryBytes: statSync(binary).size,
            binary,
            times: [],
        });
    }
}

// The jobs take turns, so that a slow spell of the machine falls on all of them.
for (let sample = -1; sample < samples; sample++)
    for (const job of jobs) {
        const start = performance.now();
        const stdout = command(job.binary, []);
        const ms = performance.now() - start;
        const { results } = parseRun(`${stdout}\n`);
        if (results.length !== 1 || results[0] !== job.checksum)
            throw Error(`${job.workload}: timed ${String(results)}, reference ${job.checksum}`);
        if (sample >= 0) job.times.push(ms);
    }

const results = jobs.map(({ binary: _, times, ...job }) => ({
    ...job,
    samplesMs: times,
    medianMs: median(times),
    minMs: Math.min(...times),
    maxMs: Math.max(...times),
}));
writeFileSync(join(out, 'results.json'), JSON.stringify({ environment, results }, null, 4) + '\n');

const header = [
    'Workload',
    'Optimized',
    'n',
    'Rounds',
    'Checksum',
    'Allocations',
    'Peak live bytes',
    'Retains',
    'Releases',
    'Copied bytes',
    'C bytes',
    'Binary bytes',
    'Median ms',
    'Min–max ms',
];
const row = (cells: unknown[]) => `| ${cells.join(' | ')} |`;
const table = [
    row(header),
    row(header.map(() => '---')),
    ...results.map((r) =>
        row([
            r.workload,
            r.optimize ? 'yes' : 'no',
            r.n,
            r.rounds,
            r.checksum,
            r.counters.allocations,
            r.counters.peakLiveBytes,
            r.counters.retains,
            r.counters.releases,
            r.counters.copiedBytes,
            r.cBytes,
            r.binaryBytes,
            r.medianMs.toFixed(2),
            `${r.minMs.toFixed(2)}–${r.maxMs.toFixed(2)}`,
        ]),
    ),
].join('\n');
writeFileSync(
    join(out, 'results.md'),
    `# Optimization costs

Revision \`${environment.revision}\`${environment.dirty ? ' with uncommitted changes' : ''}, \
${environment.clang.split('\n')[0]}, Bun ${environment.bun}, ${environment.machine.cpu} on \
${environment.machine.platform} ${environment.machine.arch}. ${environment.date.slice(0, 10)}.

Timed builds use \`${flags.join(' ')}\`, without counters. Each time is one process, ${samples} \
samples after a warm-up.

${table}
`,
);
console.log(table);
console.log(`\nArtifacts: ${out}`);
