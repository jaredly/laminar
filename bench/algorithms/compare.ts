// Compare retained experiments. Never compare samples with different inputs or batches.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { variantControls } from './fixtures.ts';
import { createHash } from 'node:crypto';
import { ratioInterval } from './measure.ts';
const [beforeArg, afterArg, outputArg] = process.argv.slice(2);
if (!beforeArg || !afterArg || !outputArg)
    throw Error('Usage: bun bench/algorithms/compare.ts BEFORE AFTER OUTPUT.md');
const read = (root: string, file: string) => JSON.parse(readFileSync(join(root, file), 'utf8'));
const before = resolve(beforeArg),
    after = resolve(afterArg);
for (const root of [before, after]) {
    const summary = read(root, 'summary.json');
    if (summary.status !== 'ok' || summary.profile !== 'timing')
        throw Error(`Not a successful timing experiment: ${root}`);
}
const a = read(before, 'results.json'),
    b = read(after, 'results.json');
const sources = (root: string) =>
    read(root, 'builds.json').map((build: any) => ({
        ...build,
        sourceHash: createHash('sha256')
            .update(
                readFileSync(
                    join(
                        build.directory,
                        build.implementation.startsWith('laminar')
                            ? 'source.lm'
                            : build.implementation === 'go'
                              ? 'main.go'
                              : 'program.c',
                    ),
                ),
            )
            .digest('hex'),
    }));
const beforeSources = sources(before),
    afterSources = sources(after);
function sourceHash(builds: any[], row: any) {
    const direct = [...builds]
        .sort((a, b) => b.workload.length - a.workload.length)
        .find(
            (b) =>
                b.implementation === row.implementation && row.fixture.startsWith(b.workload + '-'),
        );
    const workload =
        direct?.workload ??
        (row.fixture.startsWith('sort-')
            ? 'mergesort'
            : row.fixture.startsWith('queue-')
              ? 'ring-queue'
              : row.fixture.startsWith('adler-')
                ? 'adler32'
                : undefined);
    const found = builds.find(
        (b) => b.implementation === row.implementation && b.workload === workload,
    );
    if (!found) throw Error('No source for ' + row.fixture);
    return found.sourceHash;
}
const rows: any[] = [];
function compare(kind: string, old: any, next: any) {
    if (
        old.status !== 'ok' ||
        next.status !== 'ok' ||
        old.inputSha256 !== next.inputSha256 ||
        old.batches !== next.batches
    )
        throw Error(`Incomparable input/status: ${next.fixture}/${next.implementation}`);
    const ratio = ratioInterval(next.samplesMs, old.samplesMs);
    if (!ratio) throw Error('At least three samples per case required');
    rows.push({
        kind,
        fixture: next.fixture,
        implementation: next.implementation,
        beforeMs: old.distribution.medianMs,
        afterMs: next.distribution.medianMs,
        speedup: 1 / ratio.ratio,
        changePercent: 100 * (ratio.ratio - 1),
        change95: ratio.bootstrap95.map((r) => 100 * (r! - 1)),
        beforeRss: old.executionResource.peakRssBytes,
        afterRss: next.executionResource.peakRssBytes,
        batches: next.batches,
        inputSha256: next.inputSha256,
        samplesBefore: old.samplesMs,
        samplesAfter: next.samplesMs,
    });
}
for (const next of b) {
    const old = a.find(
        (r: any) => r.fixture === next.fixture && r.implementation === next.implementation,
    );
    if (before !== after && old) {
        if (sourceHash(beforeSources, old) !== sourceHash(afterSources, next))
            throw Error('Source changed across compiler comparison: ' + next.fixture);
        compare('compiler revision (unchanged source)', old, next);
    }
    const variant = Object.keys(variantControls).find((v) => next.fixture.startsWith(v + '-')) as
        | keyof typeof variantControls
        | undefined;
    if (variant) {
        const baseFixture = next.fixture.slice(variant.length + 1);
        const controlFixture =
            variant === 'adler32-view' ? `adler32-packed-${baseFixture}` : baseFixture;
        // Source A/B always uses the AFTER compiler for both cases.
        const control = b.find(
            (r: any) => r.fixture === controlFixture && r.implementation === next.implementation,
        );
        if (control)
            compare(
                `source: ${variant} / ${variant === 'adler32-view' ? 'adler32-packed' : variantControls[variant]}`,
                control,
                next,
            );
    }
}
if (!rows.length) throw Error('No matching comparison cases');
const env = { before: read(before, 'environment.json'), after: read(after, 'environment.json') };
const lines = [
    '# Implemented benchmark suggestions: measured changes',
    '',
    `Before artifacts: ${before}. After artifacts: ${after}.`,
    '',
    `Compiler revisions: ${env.before.compilerRevision} → ${env.after.compilerRevision}.`,
    '',
    'Negative time change means faster. Source variants compare against controls built with the same after compiler. Revision comparisons use unchanged source. Samples include process startup, text input parsing, construction, all batch work, validation, final output and cleanup. RSS is a separate single run. Intervals are descriptive bootstrap 95%; runs are sequential cohorts on an uncontrolled host. No kernel-only or allocation-volume claims.',
    '',
    '| Comparison | Fixture | Target | Before ms | After ms | Speedup | Time change (95%) | RSS before → after |',
    '| --- | --- | --- | ---: | ---: | ---: | --- | --- |',
];
for (const r of rows)
    lines.push(
        `| ${r.kind} | ${r.fixture} | ${r.implementation} | ${r.beforeMs.toFixed(3)} | ${r.afterMs.toFixed(3)} | ${r.speedup.toFixed(2)}× | ${r.changePercent.toFixed(1)}% (${r.change95.map((x: number) => x.toFixed(1) + '%').join(' to ')}) | ${r.beforeRss} → ${r.afterRss} |`,
    );
writeFileSync(resolve(outputArg), lines.join('\n') + '\n');
writeFileSync(
    resolve(outputArg).replace(/\.md$/, '') + '.json',
    JSON.stringify({ before, after, environment: env, rows }, null, 2) + '\n',
);
console.log(`Wrote ${rows.length} comparisons to ${resolve(outputArg)}`);
