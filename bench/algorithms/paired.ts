import { baseline as baselineId, benchmarkResult } from './implementations.ts';
// Remeasure source controls and variants in common randomized rounds, reusing retained builds.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fixtures, expected, variantControls } from './fixtures.ts';
import { distribution, ratioInterval, resourceRun } from './measure.ts';
const [experimentArg, outputArg] = process.argv.slice(2);
if (!experimentArg || !outputArg)
    throw Error('Usage: bun bench/algorithms/paired.ts EXPERIMENT OUTPUT');
const original = resolve(experimentArg),
    out = resolve(outputArg);
const read = (name: string) => JSON.parse(readFileSync(join(original, name), 'utf8'));
if (read('summary.json').status !== 'ok' || read('summary.json').profile !== 'timing')
    throw Error('Expected a successful timing experiment');
if (existsSync(out)) throw Error('Use a fresh output directory');
mkdirSync(out, { recursive: true });
const environment = read('environment.json');
const builds = read('builds.json');
const inputs = new Map(
    fixtures(environment.settings.sizes, environment.manifest.seed).map((f) => [f.id, f]),
);
const groups = new Map<string, any[]>();
const results: any[] = [];
for (const record of read('results.json')) {
    const f = inputs.get(record.fixture);
    if (!f) throw Error('Unknown fixture ' + record.fixture);
    if (!['heap', 'adler32', 'zlib-stored', ...Object.keys(variantControls)].includes(f.workload))
        continue;
    const variant = Object.keys(variantControls).find((v) => record.fixture.startsWith(v + '-'));
    const key = variant ? record.fixture.slice(variant.length + 1) : record.fixture;
    const candidates = groups.get(key) ?? [];
    const build = builds.find(
        (b: any) => b.workload === f.workload && b.implementation === record.implementation,
    );
    if (!build || build.status !== 'ok') throw Error('Missing build');
    const data = readFileSync(join(original, record.fixture + '.input'), 'utf8');
    if (createHash('sha256').update(data).digest('hex') !== record.inputSha256)
        throw Error('Changed input');
    writeFileSync(join(out, record.fixture + '.input'), data);
    const next = {
        ...record,
        workload: f.workload,
        samplesMs: [],
        executionResource: { status: 'unavailable', peakRssBytes: null },
    };
    candidates.push({
        record: next,
        build,
        data,
        want: JSON.stringify(expected(f, record.batches)),
    });
    groups.set(key, candidates);
    results.push(next);
}
if (![...groups.values()].some((group) => group.some((c) => c.record.workload in variantControls)))
    throw Error('No variants');
writeFileSync(join(out, 'builds.json'), JSON.stringify(builds, null, 2) + '\n');
writeFileSync(
    join(out, 'environment.json'),
    JSON.stringify(
        {
            ...environment,
            pairedSourceExperiment: original,
            measurementOrder:
                'controls and source variants interleaved in deterministic shuffled rounds per input fixture; inherited settings and builds',
            measuredAt: new Date().toISOString(),
        },
        null,
        2,
    ) + '\n',
);
let state = environment.manifest.seed;
for (const [key, candidates] of groups) {
    // Every candidate in one group must receive exactly the same input.
    if (new Set(candidates.map((c) => c.record.inputSha256)).size !== 1)
        throw Error('Unequal group inputs');
    for (
        let sample = -environment.settings.warmupCount;
        sample < environment.settings.sampleCount;
        sample++
    ) {
        const order = [...candidates];
        for (let i = order.length - 1; i > 0; i--) {
            state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
            const j = state % (i + 1);
            [order[i], order[j]] = [order[j], order[i]];
        }
        for (const { record, build, data, want } of order) {
            const start = performance.now();
            const ran = spawnSync(build.command, build.args, {
                input: data,
                encoding: 'utf8',
                timeout: environment.manifest.timeoutMs,
                maxBuffer: 32 * 1024 * 1024,
            });
            const ms = performance.now() - start;
            const prefix = join(out, `${record.fixture}-${record.implementation}-${sample}`);
            writeFileSync(prefix + '.stdout', ran.stdout ?? '');
            writeFileSync(prefix + '.stderr', ran.stderr ?? '');
            if (
                ran.status !== 0 ||
                JSON.stringify(benchmarkResult(ran.stdout, record.implementation)) !== want
            )
                throw Error(`Failed ${prefix}: ${ran.error?.message ?? ran.stderr}`);
            if (sample >= 0) record.samplesMs.push(ms);
        }
    }
    for (const { record, build, data } of candidates) {
        record.distribution = distribution(record.samplesMs);
        record.executionResource = resourceRun(build.command, build.args, data);
        record.includedNsPerInputItem = record.inputItems
            ? (record.distribution.medianMs * 1e6) / (record.batches * record.inputItems)
            : null;
    }
    console.log(key + ': ok');
}
for (const r of results) {
    const baseline = results.find(
        (b) => b.fixture === r.fixture && b.implementation === baselineId(r.implementation),
    );
    r.ratioToBaseline = baseline ? ratioInterval(r.samplesMs, baseline.samplesMs) : null;
    r.percentDifference = r.ratioToBaseline ? (r.ratioToBaseline.ratio - 1) * 100 : null;
    r.percentDifference95 =
        r.ratioToBaseline?.bootstrap95.map((n: number) => (n - 1) * 100) ?? null;
}
writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
writeFileSync(
    join(out, 'summary.json'),
    JSON.stringify(
        {
            status: 'ok',
            profile: 'timing',
            resultCount: results.length,
            buildCount: builds.length,
            out,
        },
        null,
        2,
    ) + '\n',
);
console.log('Artifacts: ' + out);
