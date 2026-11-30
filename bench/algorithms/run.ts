import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { cpus, platform, arch, release, totalmem } from 'node:os';
import { distribution, ratioInterval, resourceRun } from './measure.ts';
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
const sampleCount = positive('--samples', quick || sanitize ? 1 : manifest.samples);
const batchCount = positive('--batches', quick || sanitize ? 1 : manifest.batches);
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
const command = (cmd: string, args: string[]) =>
    spawnSync(cmd, args, { cwd: root, encoding: 'utf8', timeout: manifest.timeoutMs });
const git = (...args: string[]) => (command('git', args).stdout ?? '').trim() || 'unavailable';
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
    dirty: git('status', '--porcelain'),
    platform: platform(),
    arch: arch(),
    os: release(),
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    memory: totalmem(),
    versions,
    settings: { sizes, sampleCount, batchCount, coldGo, sanitize },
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
for (const workload of manifest.workloads)
    for (const implementation of manifest.implementations) {
        if (sanitize && implementation.endsWith('go')) continue;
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
                binaryBytes: statSync(join(directory, 'program')).size,
            });
        if (record.status === 'ok') {
            record.emittedSourceBytes = statSync(
                join(directory, implementation.endsWith('go') ? 'main.go' : 'program.c'),
            ).size;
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
const cases = fixtures(sizes, manifest.seed);
for (const f of cases) {
    const batches = batchCount;
    const data = input(f, batches),
        want = JSON.stringify(expected(f, batches));
    writeFileSync(join(out, `${f.id}.input`), data);
    const identity = createHash('sha256').update(data).digest('hex');
    const candidates = builds.filter((b) => b.workload === f.workload && b.status === 'ok');
    const records = new Map<string, any>(
        candidates.map((b) => [
            b.id,
            {
                fixture: f.id,
                implementation: b.implementation,
                inputSha256: identity,
                batches,
                status: 'ok',
                samplesMs: [],
                warmups: quick ? 0 : manifest.warmups,
            },
        ]),
    );
    for (let sample = -(quick ? 0 : manifest.warmups); sample < sampleCount; sample++) {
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
                    if (JSON.stringify(JSON.parse(r.stdout.trim().replace(/^\x1e/, ''))) !== want)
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
        `${f.id}: ${candidates.length === 0 ? 'unavailable' : candidates.length !== (sanitize ? 2 : 4) || [...records.values()].some((r) => r.status !== 'ok') ? 'failed' : 'ok'}`,
    );
}
for (const record of results) {
    const baseline = results.find(
        (b) =>
            b.fixture === record.fixture &&
            b.implementation === (record.implementation.endsWith('go') ? 'go' : 'c'),
    );
    record.ratioToBaseline =
        record.status === 'ok' && baseline?.status === 'ok'
            ? ratioInterval(record.samplesMs, baseline.samplesMs)
            : null;
}
write('results.json', results);
const lines = [
    '# Process execution and build costs',
    '',
    'All times include startup, parsing, construction, repeated work, final full output and cleanup. No kernel-only attribution. RSS comes from separate runs. Go GC defaults preserved. Timing profile: ' +
        (sanitize ? 'sanitizers, correctness only' : 'uninstrumented') +
        '.',
    '',
    '| Fixture | Implementation | Status | Median ms | p10–p90 ms | Batches |',
    '| --- | --- | --- | ---: | --- | ---: |',
];
for (const r of results)
    lines.push(
        `| ${r.fixture} | ${r.implementation} | ${r.status} | ${r.distribution?.medianMs.toFixed(3) ?? '—'} | ${r.distribution ? `${r.distribution.p10Ms.toFixed(3)}–${r.distribution.p90Ms.toFixed(3)}` : '—'} | ${r.batches} |`,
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
