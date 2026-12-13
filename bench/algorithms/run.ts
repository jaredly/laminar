import { baseline as baselineId, benchmarkResult } from './implementations.ts';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { cpus, platform, arch, release, totalmem } from 'node:os';
import {
    distribution,
    ratioInterval,
    resourceRun,
    nextBatchCount,
    percentDifference,
} from './measure.ts';
import { manifest } from './manifest.ts';
import { fixtures, expected, input } from './fixtures.ts';
const args = process.argv.slice(2);
const quick = args.includes('--quick'),
    sanitize = args.includes('--sanitize');
const outIndex = args.indexOf('--out');
const out = resolve(outIndex < 0 ? `bench/algorithms/results/${Date.now()}` : args[outIndex + 1]!);
if (existsSync(join(out, 'environment.json')))
    throw Error('Output directory already contains an experiment; use a fresh --out');
mkdirSync(out, { recursive: true });
const positive = (flag: string, fallback: number) => {
    const i = args.indexOf(flag);
    if (i < 0) return fallback;
    const n = Number(args[i + 1]);
    if (!Number.isSafeInteger(n) || n < 1) throw Error(`${flag} needs a positive integer`);
    return n;
};
const backendIndex = args.indexOf('--backends');
const available = sanitize
    ? ['c']
    : manifest.implementations.filter((id) => !id.startsWith('laminar-'));
const backends = backendIndex < 0 ? available : args[backendIndex + 1]?.split(',');
if (!backends?.length || backends.some((b) => !available.includes(b)))
    throw Error('--backends expects a subset of ' + available.join(','));
const implementations = manifest.implementations.filter((id) => backends.includes(baselineId(id)));
const sampleCount = positive('--samples', quick || sanitize ? 1 : manifest.samples);
const batchCount = positive(
    '--batches',
    quick || sanitize ? 1 : backends.includes('wasm') ? manifest.wasmBatches : manifest.batches,
);
const warmupCount = positive('--warmups', quick ? 0 : manifest.warmups);
const targetMs = positive('--target-ms', 0);
const maxBatches = positive(
    '--max-batches',
    backends.includes('wasm') ? Math.max(batchCount, 4) : 20000,
);
if (targetMs && batchCount > maxBatches) throw Error('--batches exceeds --max-batches');
const sizeIndex = args.indexOf('--sizes');
const sizes =
    sizeIndex < 0
        ? quick
            ? [0, 1, 16]
            : manifest.sizes
        : args[sizeIndex + 1]!.split(',').map(Number);
if (sizes.some((n) => !Number.isSafeInteger(n) || n < 0 || n > 1000000))
    throw Error('--sizes must be comma-separated integers in [0,1000000]');
const coldGo = args.includes('--cold-go');
const root = resolve(import.meta.dir, '../..');
const workloadIndex = args.indexOf('--workloads');
const workloads = workloadIndex < 0 ? [...manifest.workloads] : args[workloadIndex + 1]!.split(',');
if (!workloads.length || workloads.some((w) => !manifest.workloads.includes(w as never)))
    throw Error('--workloads must name manifest workloads');
const compilerIndex = args.indexOf('--compiler-root');
const compilerRoot = compilerIndex < 0 ? root : resolve(args[compilerIndex + 1]!);

const command = (cmd: string, args: string[]) =>
    spawnSync(cmd, args, { cwd: root, encoding: 'utf8', timeout: manifest.timeoutMs });
const git = (...args: string[]) => {
    const result = command('git', args);
    return result.status === 0 ? (result.stdout ?? '').trim() : 'unavailable';
};
const write = (path: string, value: unknown) =>
    writeFileSync(join(out, path), JSON.stringify(value, null, 2) + '\n');
const versions = Object.fromEntries(
    [
        ['bun', ['--version']],
        ['clang', ['--version']],
        ['go', ['version']],
    ].map(([cmd, args]) => {
        const r = command(cmd as string, args as string[]);
        return [cmd, r.stdout || r.stderr || r.error?.message];
    }),
);
write('environment.json', {
    revision: git('rev-parse', 'HEAD'),
    compilerRoot,
    compilerRevision: existsSync(join(compilerRoot, 'REVISION'))
        ? readFileSync(join(compilerRoot, 'REVISION'), 'utf8').trim()
        : git('-C', compilerRoot, 'rev-parse', 'HEAD'),
    compilerDirty: git('-C', compilerRoot, 'status', '--porcelain'),
    dirty: git('status', '--porcelain'),
    platform: platform(),
    arch: arch(),
    os: release(),
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    memory: totalmem(),
    versions,
    watr: backends.includes('wasm') ? Bun.which('watr') : null,
    settings: {
        implementations,
        workloads,
        sizes,
        sampleCount,
        batchCount,
        warmupCount,
        targetMs,
        maxBatches,
        coldGo,
        sanitize,
    },
    powerMode: 'unavailable',
    goEnvironment: Object.fromEntries(
        [
            'GOFLAGS',
            'GOEXPERIMENT',
            'GOOS',
            'GOARCH',
            'CGO_ENABLED',
            'GOTOOLCHAIN',
            'GOCACHE',
            'GODEBUG',
        ].map((name) => [name, process.env[name] ?? 'toolchain/runtime default']),
    ),
    goRuntime: {
        GOGC: process.env.GOGC ?? 'default',
        GOMAXPROCS: process.env.GOMAXPROCS ?? 'default',
        GOMEMLIMIT: process.env.GOMEMLIMIT ?? 'default',
    },
    manifest,
});
const builds: any[] = [];
const results: any[] = [];
let failed = false;
for (const workload of workloads)
    for (const implementation of implementations) {
        const id = `${workload}-${implementation}`,
            directory = join(out, id);
        mkdirSync(directory, { recursive: true });
        const start = performance.now();
        const buildArgs = [
            join(import.meta.dir, 'build.ts'),
            implementation,
            workload,
            directory,
            sanitize ? 'sanitize' : 'timing',
        ];
        const env = {
            ...process.env,
            LAMINAR_BENCH_COMPILER_ROOT: compilerRoot,
            ...(coldGo && implementation.endsWith('go')
                ? { GOCACHE: join(directory, 'go-cache') }
                : {}),
        };
        const r = spawnSync(process.execPath, buildArgs, {
            cwd: root,
            env,
            encoding: 'utf8',
            timeout: manifest.timeoutMs,
        });
        writeFileSync(join(directory, 'build.stdout'), r.stdout ?? '');
        writeFileSync(join(directory, 'build.stderr'), r.stderr ?? '');
        const record: any = {
            id,
            workload,
            implementation,
            directory,
            sourceToExecutableMs: performance.now() - start,
        };
        if (r.status !== 0) {
            record.status =
                (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT'
                    ? 'timeout'
                    : /required for this target|ENOENT|Executable not found in \$PATH/.test(
                            r.stderr ?? '',
                        )
                      ? 'missing-toolchain'
                      : 'compile-failure';
            failed = true;
        } else
            Object.assign(record, JSON.parse(readFileSync(join(directory, 'build.json'), 'utf8')), {
                status: 'ok',
            });
        if (record.status === 'ok') {
            if (record.binaryFile)
                record.binaryBytes = statSync(join(directory, record.binaryFile)).size;
            if (record.sourceFiles.length)
                record.emittedSourceBytes = record.sourceFiles.reduce(
                    (size: number, file: string) => size + statSync(join(directory, file)).size,
                    0,
                );
            record.cacheCondition =
                coldGo && implementation.endsWith('go')
                    ? 'isolated initially empty GOCACHE'
                    : 'inherited warm toolchain cache; OS filesystem cache uncontrolled';
            // Resource rebuild is separately labelled and uses a warm cache after the timed build.
            const resourceDirectory = join(directory, 'resource-build');
            mkdirSync(resourceDirectory);
            record.compileResource = resourceRun(
                process.execPath,
                [...buildArgs.slice(0, 3), resourceDirectory, ...buildArgs.slice(4)],
                undefined,
                env,
            );
        }
        builds.push(record);
        console.log(`build ${id}: ${record.status}`);
    }
write('builds.json', builds);
const cases = fixtures(sizes, manifest.seed).filter((f) => workloads.includes(f.workload));
for (const f of cases) {
    const candidates = builds.filter((b) => b.workload === f.workload && b.status === 'ok');
    let batches = batchCount;
    const calibration: any[] = [];
    const calibrationFailures = new Map<string, string>();
    if (targetMs && candidates.length)
        for (;;) {
            const data = input(f, batches),
                want = JSON.stringify(expected(f, batches));
            writeFileSync(join(out, `${f.id}-calibration-${batches}.input`), data);
            const times: number[] = [];
            for (const b of candidates)
                for (let repetition = 0; repetition < 2; repetition++) {
                    if (calibrationFailures.has(b.id)) continue;
                    const start = performance.now();
                    const r = spawnSync(b.command, b.args, {
                        input: data,
                        encoding: 'utf8',
                        timeout: manifest.timeoutMs,
                        maxBuffer: 32 * 1024 * 1024,
                    });
                    const ms = performance.now() - start;
                    const prefix = join(
                        out,
                        `${f.id}-calibration-${batches}-${b.implementation}-${repetition}`,
                    );
                    writeFileSync(prefix + '.stdout', r.stdout ?? '');
                    writeFileSync(prefix + '.stderr', r.stderr ?? '');
                    let status = 'ok';
                    if (r.status !== 0)
                        status =
                            (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT'
                                ? 'timeout'
                                : 'crash';
                    else
                        try {
                            if (
                                JSON.stringify(benchmarkResult(r.stdout, b.implementation)) !== want
                            )
                                status = 'wrong-result';
                        } catch {
                            status = 'wrong-result';
                        }
                    calibration.push({
                        implementation: b.implementation,
                        batches,
                        repetition,
                        ms,
                        status,
                    });
                    if (status !== 'ok') {
                        calibrationFailures.set(b.id, status);
                        failed = true;
                    } else times.push(ms);
                }
            if (calibrationFailures.size || !times.length) break;
            const next = nextBatchCount(batches, Math.min(...times), targetMs, maxBatches);
            if (next === batches) break;
            batches = next;
        }
    if (targetMs) console.log(`calibrated ${f.id}: ${batches} batches`);
    const data = input(f, batches),
        want = JSON.stringify(expected(f, batches));
    writeFileSync(join(out, `${f.id}.input`), data);
    const identity = createHash('sha256').update(data).digest('hex');
    const records = new Map<string, any>(
        candidates.map((b) => [
            b.id,
            {
                fixture: f.id,
                workload: f.workload,
                implementation: b.implementation,
                inputSha256: identity,
                batches,
                status: calibrationFailures.get(b.id) ?? 'ok',
                calibration,
                targetProcessMs: targetMs || null,
                batchLimitReached: !!targetMs && batches === maxBatches,
                samplesMs: [],
                warmups: warmupCount,
            },
        ]),
    );
    for (let sample = -warmupCount; sample < sampleCount; sample++) {
        // Deterministically shuffle each round, avoiding fixed implementation order.
        const order = [...candidates];
        let state = (manifest.seed + sample + f.values.length) >>> 0;
        for (let i = order.length - 1; i > 0; i--) {
            state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
            const j = state % (i + 1);
            [order[i], order[j]] = [order[j], order[i]];
        }
        for (const b of order) {
            const record = records.get(b.id);
            if (record.status !== 'ok') continue;
            const start = performance.now();
            const r = spawnSync(b.command, b.args, {
                input: data,
                encoding: 'utf8',
                timeout: manifest.timeoutMs,
                maxBuffer: 32 * 1024 * 1024,
            });
            const ms = performance.now() - start;
            const prefix = join(out, `${f.id}-${b.implementation}-${sample}`);
            writeFileSync(prefix + '.stdout', r.stdout ?? '');
            writeFileSync(prefix + '.stderr', r.stderr ?? '');
            if (r.status !== 0)
                record.status =
                    (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT'
                        ? 'timeout'
                        : 'crash';
            else {
                try {
                    if (JSON.stringify(benchmarkResult(r.stdout, b.implementation)) !== want)
                        record.status = 'wrong-result';
                } catch {
                    record.status = 'wrong-result';
                }
            }
            if (record.status !== 'ok') {
                failed = true;
                record.exitStatus = r.status;
                record.signal = r.signal;
                record.error = r.error?.message;
            } else if (sample >= 0) record.samplesMs.push(ms);
        }
    }
    for (const b of candidates) {
        const record = records.get(b.id);
        record.distribution = distribution(record.samplesMs);
        record.inputItems = f.values.length;
        record.includedNsPerInputItem =
            record.distribution && f.values.length
                ? (record.distribution.medianMs * 1e6) / (batches * f.values.length)
                : null;
        if (f.workload === 'zlib-stored') record.encodedBytes = f.values.length + 11;
        record.executionResource = resourceRun(b.command, b.args, data);
    }
    results.push(...records.values());
    console.log(
        `${f.id}: ${candidates.length === 0 ? 'unavailable' : candidates.length !== implementations.length || [...records.values()].some((r) => r.status !== 'ok') ? 'failed' : 'ok'}`,
    );
}
for (const record of results) {
    const baseline = results.find(
        (b) =>
            b.fixture === record.fixture && b.implementation === baselineId(record.implementation),
    );
    record.ratioToBaseline =
        record.status === 'ok' && baseline?.status === 'ok'
            ? ratioInterval(record.samplesMs, baseline.samplesMs)
            : null;
    record.percentDifference = record.ratioToBaseline
        ? percentDifference(record.ratioToBaseline.ratio)
        : null;
    record.percentDifference95 = record.ratioToBaseline
        ? record.ratioToBaseline.bootstrap95.map(percentDifference)
        : null;
}
write('results.json', results);
write(
    'calibration.json',
    results
        .filter((r) => r.implementation === implementations[0])
        .map((r) => ({
            fixture: r.fixture,
            batches: r.batches,
            limitReached: r.batchLimitReached,
            pilots: r.calibration,
        })),
);
const lines = [
    '# Process execution and build costs',
    '',
    'All times include startup, parsing, construction, repeated work, final full output and cleanup. No kernel-only attribution. RSS comes from separate runs. Go GC defaults preserved. Timing profile: ' +
        (sanitize ? 'sanitizers, correctness only' : 'uninstrumented') +
        '.',
    '',
    'Percent difference = 100 × (Laminar median / matching handwritten median − 1). Positive means slower. Intervals are descriptive 95% bootstrap intervals, not guarantees on this uncontrolled host.',
    '',
    '| Fixture | Implementation | Status | Median ms | p10–p90 ms | Difference | 95% interval | Batches |',
    '| --- | --- | --- | ---: | --- | ---: | --- | ---: |',
];
for (const r of results)
    lines.push(
        `| ${r.fixture} | ${r.implementation} | ${r.status} | ${r.distribution?.medianMs.toFixed(3) ?? '—'} | ${r.distribution ? `${r.distribution.p10Ms.toFixed(3)}–${r.distribution.p90Ms.toFixed(3)}` : '—'} | ${r.implementation.startsWith('laminar') && r.percentDifference !== null ? `${r.percentDifference >= 0 ? '+' : ''}${r.percentDifference.toFixed(1)}%` : '—'} | ${r.implementation.startsWith('laminar') && r.percentDifference95 ? r.percentDifference95.map((p: number) => `${p >= 0 ? '+' : ''}${p.toFixed(1)}%`).join(' to ') : '—'} | ${r.batches} |`,
    );
lines.push(
    '',
    '| Build | Status | Fresh-process ms | Source bytes | Binary bytes |',
    '| --- | --- | ---: | ---: | ---: |',
);
for (const b of builds)
    lines.push(
        `| ${b.id} | ${b.status} | ${b.sourceToExecutableMs.toFixed(1)} | ${b.emittedSourceBytes ?? '—'} | ${b.binaryBytes ?? '—'} |`,
    );
writeFileSync(join(out, 'report.md'), lines.join('\n') + '\n');
write('summary.json', {
    status: failed ? 'failed' : 'ok',
    profile: sanitize ? 'ASan/UBSan correctness' : 'timing',
    buildCount: builds.length,
    resultCount: results.length,
    unavailable: [
        'kernel-only time',
        'allocation volume',
        'peak live bytes',
        'retains/releases',
        'copied bytes',
        'Go GC statistics',
        'allocation/GC heap statistics (RSS is separate)',
        'individual lowering/emission subphases',
    ],
    out,
});
console.log(`Artifacts: ${out}`);
if (failed) process.exitCode = 1;
