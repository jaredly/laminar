/** Reproduce Phase 1's measurements: bun test/ts/measure.ts */
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { checkedEntry } from '../../src/entry-boundary.ts';
import { buildTs, runtimeSource } from '../../src/backends/ts/build.ts';
import { stringSamples } from '../backend/string-samples.ts';
import { conversionSamples } from '../backend/conversion-samples.ts';
import { backendCorpus } from '../backend/corpus.ts';
import { phase1Coverage } from './phase1-coverage.ts';
const sizes: {
    family: string;
    name: string;
    ints: string;
    casts: number;
    bytes: number;
    compileMs: number;
}[] = [];
for (const [family, samples] of [
    ['string', stringSamples],
    ['conversion', conversionSamples],
    ['corpus', backendCorpus],
] as const) {
    for (const sample of samples) {
        if (!(phase1Coverage[family].claimed as readonly string[]).includes(sample.name)) continue;
        const program = checkSource(checkedEntry(sample.source));
        for (const ints of ['default', 'exact'] as const) {
            const start = performance.now();
            const compiled = compileTs(program, { ints, debug: true });
            sizes.push({
                family,
                name: sample.name,
                ints,
                casts: compiled.castCount,
                bytes: Buffer.byteLength(compiled.code),
                compileMs: performance.now() - start,
            });
        }
    }
}
const samples = [];
for (const ints of ['default', 'exact'] as const)
    for (const generic of [false, true]) {
        const source = `${generic ? '' : 'add :: (Int, Int) => Int\n'}fn add(a, b) {a + b}\nfn loop(n, total) {if dup(~n) == 0 then total else loop(n - 1, add(total, 1))}\nloop(200000, 0)`;
        const compiled = compileTs(checkSource(source), { ints });
        const code =
            compiled.code.replace('export function main()', 'function benchmarkEntry()') +
            `
export function main(): readonly [number, unknown] {
    let value: unknown = null;
    for(let i=0;i<3;i++) value=benchmarkEntry();
    const times: number[]=[];
    for(let i=0;i<7;i++){const start=performance.now();value=benchmarkEntry();times.push(performance.now()-start);}
    times.sort((a,b)=>a-b);
    return [times[3],value];
}`;
        samples.push({ name: `${ints}-${generic ? 'dictionary' : 'static'}`, source: code });
    }
const build = buildTs(samples);
const timings = build.runs.map((run) => {
    const result = (run.result as { result: unknown[] }).result;
    const value = result[1];
    if (
        !(
            value === 200000 ||
            (value && typeof value === 'object' && 'bigint' in value && value.bigint === '200000')
        )
    )
        throw Error('Benchmark result mismatch');
    return { name: run.name, runtime: run.runtime, medianMs: result[0] };
});
const report = {
    description:
        '200,000 tail-loop iterations; 3 warmups, median of 7; generated release code; same loop with statically typed vs generic add. Includes call/loop/storage cost; not an isolated dictionary microbenchmark.',
    runtimeBytes: Buffer.byteLength(runtimeSource()),
    versions: {
        bun: Bun.version,
        node: spawnSync('node', ['--version'], { encoding: 'utf8' }).stdout.trim(),
    },
    timings,
    samples: sizes,
};
writeFileSync(
    new URL('../../docs/plans/ts-codegen-measurements.json', import.meta.url),
    JSON.stringify(report, null, 2) + '\n',
);
console.log(
    JSON.stringify(
        {
            ...report,
            samples: `${sizes.length} per-sample rows in docs/plans/ts-codegen-measurements.json`,
        },
        null,
        2,
    ),
);
build.cleanup();
