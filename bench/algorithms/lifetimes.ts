import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { resourceRun } from './measure.ts';
const [before, after, inputPath, destination] = process.argv.slice(2);
if (!before || !after || !inputPath || !destination)
    throw Error(
        'usage: lifetimes.ts <before build root> <after build root> <sort input> <fresh out>',
    );
const out = resolve(destination);
mkdirSync(out, { recursive: true });
const original = readFileSync(inputPath, 'utf8').trim().split('\n');
const records: any[] = [];
for (const batches of [100, 1000, 10000])
    for (const [version, root] of [
        ['before', before],
        ['after', after],
    ])
        for (const implementation of ['laminar-c', 'laminar-go', 'c', 'go']) {
            const input = [...original];
            input[1] = String(batches);
            const built = JSON.parse(
                readFileSync(join(root, `mergesort-${implementation}/build.json`), 'utf8'),
            );
            const result = resourceRun(built.command, built.args, input.join('\n') + '\n');
            writeFileSync(
                join(out, `${version}-${implementation}-${batches}.json`),
                JSON.stringify(result, null, 2),
            );
            records.push({
                version,
                implementation,
                batches,
                status: result.status,
                peakRssBytes: 'peakRssBytes' in result ? result.peakRssBytes : null,
            });
        }
writeFileSync(
    join(out, 'lifetimes.json'),
    JSON.stringify({ inputPath, before, after, records }, null, 2),
);
console.log(records);
