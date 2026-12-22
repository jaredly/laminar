// Small benchmark for the generated JavaScript schema runtime
// (docs/plans/schema-spec-unification.md, Phase 6, design decision 6).
//
// It measures decode and encodeInput on representative conformance fixtures: a record with
// defaults and nested nominals, lists of lists, a recursive union, and cross-module nominals.
// The plans are built once when the artifact's module is evaluated; the benchmark only times
// validation and canonical encoding. Run it with `bun run bench:schema-runtime`.
import { fixtures } from '../test/support/schema-conformance/fixtures.ts';
import { prepareFixture } from '../test/support/schema-conformance/differential.ts';

const names = ['recordDefaults', 'lists', 'recursiveTree', 'crossModuleNominal'] as const;
const iterations = 2_000;
const trials = 7;

const median = (values: readonly number[]) =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

type Subject = {
    decode: (value: unknown) => { ok: boolean };
    encodeInput: (value: unknown) => { ok: boolean };
};

const time = (run: () => void): number => {
    const start = performance.now();
    run();
    return performance.now() - start;
};

const perOpUs = (elapsedMs: number): string =>
    ((elapsedMs * 1000) / iterations).toFixed(3).padStart(8);

console.log(
    `| fixture | decode us/op | encodeInput us/op | encode bytes | runtime bytes | plan bytes |`,
);
console.log(`| --- | ---: | ---: | ---: | ---: | ---: |`);

for (const name of names) {
    const fixture = fixtures.find((one) => one.name === name);
    if (!fixture) throw Error(`No fixture named ${name}`);
    const state = prepareFixture(fixture);
    const runtime = state.runtime as unknown as Subject;
    const value = fixture.accept[0]!.value;
    if (!runtime.decode(value).ok || !runtime.encodeInput(value).ok)
        throw Error(`${name}: representative value does not round-trip`);
    // Warm up so the measurement sees the steady-state interpreter.
    for (let index = 0; index < 200; index++) {
        runtime.decode(value);
        runtime.encodeInput(value);
    }
    const decodeTimes: number[] = [];
    const encodeTimes: number[] = [];
    for (let trial = 0; trial < trials; trial++) {
        decodeTimes.push(
            time(() => {
                for (let index = 0; index < iterations; index++) runtime.decode(value);
            }),
        );
        encodeTimes.push(
            time(() => {
                for (let index = 0; index < iterations; index++) runtime.encodeInput(value);
            }),
        );
    }
    const encoded = runtime.encodeInput(value) as { bytes?: Uint8Array };
    const planJson = state.artifact.runtime.match(/^const __plan = (.*);$/m)?.[1] ?? '';
    console.log(
        `| ${name} | ${perOpUs(median(decodeTimes))} | ${perOpUs(
            median(encodeTimes),
        )} | ${encoded.bytes?.length ?? 0} | ${state.artifact.runtime.length} | ${
            planJson.length
        } |`,
    );
}
