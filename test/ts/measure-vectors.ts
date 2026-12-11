/** Reproduce Phase 5 indexed-write scaling; timings are observations, not flaky assertions. */
import { writeFileSync } from 'node:fs';
import { expect } from 'bun:test';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { checkedEntry } from '../../src/entry-boundary.ts';
import { buildTs } from '../../src/backends/ts/build.ts';
const entries: { name: string; n: number; ints: string; debug: boolean; source: string }[] = [];
for (const n of [10000, 20000, 40000])
    for (const ints of ['default', 'exact'] as const)
        for (const debug of [false, true]) {
            const source = `fn fill(n,end,~v) {if dup(~n) == dup(~end) then () else {v[dup(~n)] := dup(~n)\nfill(n + 1,end,~v)}}\n{let v = Vector.array(${n},0)\nfill(0,${n},~v)\ndup(~v[${n - 1}])}`;
            const code = compileTs(checkSource(checkedEntry(source)), { ints, debug }).code.replace(
                'export function main(',
                'function programMain(',
            );
            entries.push({
                name: `vector_${n}_${ints}_${debug}`,
                n,
                ints,
                debug,
                source:
                    code +
                    `\nexport function main(host:TsHost={}) {for(let k=0;k<3;k++)programMain(host);const times:number[]=[];let result:unknown;for(let k=0;k<7;k++){const start=performance.now();result=programMain(host);times.push(performance.now()-start);}times.sort((a,b)=>a-b);return [result,times[3]];}`,
            });
        }
const build = buildTs(entries);
const rows = build.runs.map((run) => {
    const e = entries.find((e) => e.name === run.name)!;
    const result = (run.result as { result: [{ items: [number | { bigint: string }] }, number] })
        .result;
    const value = result[0].items[0];
    expect(Number(typeof value === 'object' ? value.bigint : value)).toBe(e.n - 1);
    return { runtime: run.runtime, n: e.n, ints: e.ints, debug: e.debug, medianMs: result[1] };
});
writeFileSync(
    new URL('../../docs/plans/ts-codegen-vector-measurements.json', import.meta.url),
    JSON.stringify(
        { warmups: 3, iterations: 7, tscInvocations: build.tscInvocations, rows },
        null,
        2,
    ) + '\n',
);
console.log(JSON.stringify(rows, null, 2));
build.cleanup();
