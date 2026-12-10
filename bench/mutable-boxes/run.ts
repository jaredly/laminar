/** Build once, then interleave C/Go owned-rebuild and borrowed-update processes. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cpus, platform, arch, release } from 'node:os';
import { checkSource, compileProgram, buildCompiled } from '../../src/compiler.ts';
import { detectTarget } from '../../src/backend/host.ts';
import { executeTypedProgram } from '../../src/eval-typed.ts';
import { workload } from './workloads.ts';

const args = process.argv.slice(2);
const allowed = new Set(['--quick', '--sanitize', '--samples', '--visits', '--out']);
for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!allowed.has(arg)) throw Error(`Unknown option: ${arg}`);
    if (!['--quick', '--sanitize'].includes(arg)) {
        if (!args[++i] || args[i].startsWith('--')) throw Error(`Missing value for ${arg}`);
    }
}
const flag = (name: string, fallback: string) => {
    const i = args.indexOf(name);
    return i < 0 ? fallback : args[i + 1];
};
const positive = (name: string, fallback: string) => {
    const n = Number(flag(name, fallback));
    if (!Number.isSafeInteger(n) || n < 1) throw Error(`${name} must be a positive safe integer`);
    return n;
};
const quick = args.includes('--quick');
const sanitize = args.includes('--sanitize');
if (sanitize && !quick) throw Error('--sanitize requires --quick; do not time sanitizer builds');
const samples = positive('--samples', quick ? '1' : '7');
const visits = positive('--visits', '50000000');
const out = resolve(flag('--out', `/tmp/mutable-boxes-${Date.now()}`));
// Never silently mix an earlier experiment with this run.
mkdirSync(out, { recursive: false });
function save(path: string, value: unknown) {
    writeFileSync(join(out, path), JSON.stringify(value, null, 2) + '\n');
}
function command(cmd: string, args: string[]) {
    const result = spawnSync(cmd, args, { encoding: 'utf8', timeout: 60000 });
    if (result.error || result.status !== 0)
        throw Error(`${cmd}: ${result.error ?? result.stderr}`);
    return result.stdout.trim();
}
const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
save('environment.json', {
    revision: command('git', ['rev-parse', 'HEAD']),
    dirty: command('git', ['status', '--porcelain']),
    timestamp: new Date().toISOString(),
    machine: { platform: platform(), arch: arch(), release: release(), cpu: cpus()[0]?.model },
    bun: Bun.version,
    clang: command('clang', ['--version']),
    go: command('go', ['version']),
    goRuntime: Object.fromEntries(
        ['GOGC', 'GOMEMLIMIT', 'GOMAXPROCS'].map((k) => [k, process.env[k] ?? '(default)']),
    ),
    quick,
    sanitize,
    samples,
    visits,
    timing: 'process startup, one construction, repeated updates, consuming checksum and cleanup; excludes compilation',
});

const fixtures = [
    ...(quick ? [0, 1, 8] : [1000, 10000]).map((size) => ({ kind: 'list' as const, size })),
    ...(quick ? [0, 1, 4] : [8, 12, 16]).map((size) => ({ kind: 'tree' as const, size })),
];
type Job = {
    id: string;
    kind: 'list' | 'tree';
    size: number;
    rounds: number;
    style: 'owned' | 'borrowed';
    backend: 'native' | 'go';
    expected: number;
    nodes: number;
    visits: number;
    built: ReturnType<typeof buildCompiled>;
    times: number[];
};
const results: unknown[] = [];
for (const { kind, size } of fixtures) {
    const rounds = quick ? 3 : Math.max(1, Math.ceil(visits / Math.max(1, size)));
    const jobs: Job[] = [];
    for (const style of ['owned', 'borrowed'] as const) {
        const input = workload(kind, style, size, rounds);
        if (!Number.isSafeInteger(input.expected))
            throw Error('Checksum exceeds exact integer range');
        const program = checkSource(input.source);
        if (quick && executeTypedProgram(program) !== input.expected)
            throw Error(`Reference mismatch: ${kind}/${size}/${style}`);
        for (const backend of (sanitize ? ['native'] : ['native', 'go']) as ('native' | 'go')[]) {
            const id = `${kind}-${size}-${style}-${backend}`;
            const directory = join(out, id);
            mkdirSync(directory);
            writeFileSync(join(directory, 'source.lm'), input.source);
            const target = detectTarget(backend);
            const compiled = compileProgram(program, input.source, { target });
            const kernelName = style === 'owned' ? 'incr' : 'bump';
            const kernel = compiled.code.match(
                new RegExp(String.raw`^.*\b${kernelName}\([^;\n]*\)[^{;\n]*\{[\s\S]*?^\}`, 'm'),
            )?.[0];
            if (!kernel) throw Error(`Cannot locate generated ${kernelName}`);
            writeFileSync(join(directory, 'kernel.txt'), kernel + '\n');
            // Audit the suspected mechanism, rather than inferring it from timings.
            const allocates = backend === 'native' ? /allocate_context\(/ : /new\(/;
            if (allocates.test(kernel) !== (style === 'owned'))
                throw Error(`Unexpected allocation behavior in ${id}`);
            const built = buildCompiled(compiled, target, { directory, optimize: true, sanitize });
            jobs.push({
                id,
                kind,
                size,
                rounds,
                style,
                backend,
                expected: input.expected,
                nodes: input.nodes,
                visits: input.visits,
                built,
                times: [],
            });
        }
    }
    // Fixed seeded shuffle interleaves all styles/targets; one discarded warmup per job.
    let seed = 12345;
    for (let sample = -1; sample < samples; sample++) {
        const order = [...jobs];
        for (let i = order.length - 1; i > 0; i--) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            const j = seed % (i + 1);
            [order[i], order[j]] = [order[j], order[i]];
        }
        for (const job of order) {
            const start = performance.now();
            const run = spawnSync(job.built.command, job.built.args, {
                encoding: 'utf8',
                timeout: 60000,
            });
            const ms = performance.now() - start;
            const ok = !run.error && run.status === 0 && run.stdout.trim() === String(job.expected);
            save(`${job.id}/sample-${sample}.json`, {
                sample,
                warmup: sample < 0,
                ms,
                ok,
                command: job.built.command,
                args: job.built.args,
                status: run.status,
                signal: run.signal,
                error: run.error?.message,
                stdout: run.stdout,
                stderr: run.stderr,
            });
            if (!ok) throw Error(`Failed ${job.id}; retained ${out}`);
            if (sample >= 0) job.times.push(ms);
        }
    }
    for (const { built, times, ...job } of jobs) {
        const result = {
            ...job,
            samplesMs: times,
            medianMs: median(times),
            minMs: Math.min(...times),
            maxMs: Math.max(...times),
        };
        results.push(result);
        console.log(`${job.id}: ${result.medianMs.toFixed(2)} ms`);
    }
    save('results.json', { complete: false, results });
}
save('results.json', { complete: true, results });
console.log(`Artifacts: ${out}`);
