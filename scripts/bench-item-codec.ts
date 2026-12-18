// Measures the checked-item codec (docs/done/aggressive-caching.md, Phase 2): encoded size, gzip
// size, and encode and decode time of every example's elaborated definitions, and of each
// dependency unit on its own (`laminar:schema` is the largest). Decode is timed whole and, for
// the biggest unit, per definition, since a cache can restore definitions one at a time. Run it
// with `bun run bench:codec`.
import { gzipSync } from 'node:zlib';
import { checkedExamples } from './checked-examples.ts';
import { decodeDefinition, encodeDefinition } from '../src/cache/item-codec.ts';
import type { AnalysisDefinition } from '../src/frontend/elaborated.ts';

const median = (values: readonly number[]) =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
const mb = (bytes: number) => (bytes / 1e6).toFixed(2);
const timed = <T>(run: () => T): [T, number] => {
    const start = performance.now();
    const value = run();
    return [value, performance.now() - start];
};

type Measure = { definitions: number; bytes: number; gzip: number; encode: number; decode: number };
function measure(definitions: readonly AnalysisDefinition[]): Measure {
    const [texts, encode] = timed(() => definitions.map(encodeDefinition));
    const decodes: number[] = [];
    for (let i = 0; i < 4; i++) decodes.push(timed(() => texts.map(decodeDefinition))[1]);
    return {
        definitions: definitions.length,
        bytes: texts.reduce((n, t) => n + t.length, 0),
        gzip: gzipSync(texts.join('\n')).length,
        encode,
        // Iteration 1 is the first decode in this process; the median is the steady state.
        decode: median(decodes.slice(1)),
        ...{ first: decodes[0] },
    };
}

const units = new Map<string, readonly AnalysisDefinition[]>();
const rows: [string, Measure & { first?: number }][] = [];
for (const { id, checked, error } of checkedExamples()) {
    if (!checked) {
        console.error(`skipped ${id}: ${error?.slice(0, 80)}`);
        continue;
    }
    for (const definition of checked.elaborations) {
        const unit = definition.sourceId ?? '?';
        // Dependency units are the same text across examples; keep the largest sighting.
        const so_far = units.get(unit) ?? [];
        const current = checked.elaborations.filter((d) => (d.sourceId ?? '?') === unit);
        if (current.length >= so_far.length) units.set(unit, current);
    }
    rows.push([id, measure(checked.elaborations)]);
}

const line = (name: string, m: Measure & { first?: number }) =>
    `| ${name} | ${m.definitions} | ${mb(m.bytes)} | ${mb(m.gzip)} | ${m.encode.toFixed(0)} | ${m.first?.toFixed(0) ?? '-'} | ${m.decode.toFixed(0)} |`;
const header = '| name | definitions | MB | gzip MB | encode ms | first decode ms | decode ms |';
const rule = '| --- | ---: | ---: | ---: | ---: | ---: | ---: |';

console.log('\n### Largest examples (all elaborations of the checked program)\n');
console.log(header);
console.log(rule);
for (const [id, m] of rows.sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 8))
    console.log(line(id, m));

console.log('\n### Largest dependency units\n');
console.log(header);
console.log(rule);
const unitRows = [...units].map(([unit, defs]) => [unit, measure(defs)] as const);
for (const [unit, m] of unitRows.sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 8))
    console.log(line(unit, m));

const schema = units.get('laminar:schema');
if (schema) {
    const texts = schema.map(encodeDefinition);
    const per = texts.map((text) => timed(() => decodeDefinition(text))[1]);
    console.log(
        `\nlaminar:schema per definition: ${schema.length} definitions, decode median ${median(per).toFixed(2)} ms, max ${Math.max(...per).toFixed(2)} ms`,
    );
}
const total = [...rows].reduce((n, [, m]) => n + m.bytes, 0);
console.log(`\n${rows.length} examples checked, ${mb(total)} MB encoded in all.`);
