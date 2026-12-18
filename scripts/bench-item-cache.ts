// Benchmarks the item cache (docs/done/aggressive-caching.md, Phase 3) on the biggest example,
// `examples/flow.lm`: how long a check takes with no cache, with a cold cache, and with a warm one
// after each kind of edit, and how many definitions each elaborates. Run with `bun run
// bench:item-cache`. Each row is the median of several checks in one process; the cache rows
// start from the cache a check of the unedited file left.
import { readFileSync } from 'node:fs';
import '../web/bundled-platform-files.ts';
import { ItemCache } from '../src/item-cache.ts';
import { analyzeProgram } from '../src/module-check.ts';
import { splitOptions } from '../src/check-options.ts';
import { prepareProject } from '../src/platform-project.ts';
import { contractCheckTarget } from '../src/platform-target.ts';
import { countElaborations } from './count-elaborations.ts';

const file = new URL('../examples/flow.lm', import.meta.url).pathname;
const original = readFileSync(file, 'utf8');
const runs = 9;

function prepare(text: string) {
    return prepareProject({
        file,
        text,
        sourceId: file,
        target: 'ts',
        typeErrors: 'defer',
        resolveTarget: contractCheckTarget,
    });
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]!;

type Row = { name: string; ms: number; elaborations: number; hits: number; misses: number };
const rows: Row[] = [];

function measure(name: string, text: string, setup?: (cache: ItemCache) => void, cached = true) {
    const prepared = prepare(text);
    const times: number[] = [];
    let elaborations = 0;
    let hits = 0;
    let misses = 0;
    for (let i = 0; i < runs; i++) {
        const cache = new ItemCache();
        setup?.(cache);
        const before = { ...cache.stats };
        const start = performance.now();
        const counted = countElaborations(() =>
            analyzeProgram(
                prepared.root,
                splitOptions({
                    ...prepared.moduleOptions,
                    itemCache: cached ? cache : undefined,
                }),
            ),
        );
        times.push(performance.now() - start);
        elaborations = counted.elaborations;
        hits = cache.stats.hits - before.hits;
        misses = cache.stats.misses - before.misses;
        if (counted.value.diagnostics.length) throw new Error(`${name}: diagnostics`);
    }
    rows.push({ name, ms: median(times.slice(1)), elaborations, hits, misses });
}

/** A cache holding what checking `text` leaves. */
const filledBy = (text: string) => (cache: ItemCache) => {
    const prepared = prepare(text);
    analyzeProgram(prepared.root, splitOptions({ ...prepared.moduleOptions, itemCache: cache }));
};

const edit = (from: string, to: string) => {
    if (!original.includes(from)) throw new Error(`no ${from}`);
    return original.replace(from, to);
};

measure('no cache', original, undefined, false);
measure('cold cache', original);
measure('warm, unchanged', original, filledBy(original));
measure(
    'warm, one body edited',
    edit('fn double(x) {(x * 2)}', 'fn double(x) {(x * 3)}'),
    filledBy(original),
);
measure('warm, a comment on top', `// a comment above everything\n${original}`, filledBy(original));
measure(
    'warm, whitespace in one function',
    edit('fn swapPair(~(x, y)) {y := x := y}', 'fn swapPair(~(x, y)) {\n    y := x := y\n}'),
    filledBy(original),
);
measure(
    'warm, one test added',
    `${original}\ntest "added" {\n    assertEqual(1, 1)\n}\n`,
    filledBy(original),
);

console.log('| check of flow.lm | ms | elaborated | restored | checked |');
console.log('| --- | ---: | ---: | ---: | ---: |');
for (const row of rows)
    console.log(
        `| ${row.name} | ${row.ms.toFixed(0)} | ${row.elaborations} | ${row.hits} | ${row.misses} |`,
    );
