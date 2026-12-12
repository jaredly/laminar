// Turns the raw JSONL of `bench/tea-ui-reference-compare.ts` into the markdown tables of
// docs/plans/platform-retained-value-bindings-stage6.md.
//
//   bun bench/summarize-tea-ui-compare.ts bench/results/tea-ui-reference-compare.jsonl [rerun.jsonl]
//
// Times are medians in microseconds with the min to p90 spread in parentheses. When a second run is
// given, its largest relative difference of medians (phases of at least 5 microseconds) is reported.
import { readFileSync } from 'node:fs';

type Row = {
    kind?: string;
    arm?: string;
    size?: number;
    group?: string;
    phase?: string;
    median: number;
    min: number;
    p90: number;
    [key: string]: unknown;
};
const read = (path: string): Row[] =>
    readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Row);

const [first, second] = process.argv.slice(2);
if (first === undefined)
    throw Error('usage: summarize-tea-ui-compare.ts <run.jsonl> [rerun.jsonl]');
const rows = read(first);
const key = (row: Row) => `${row.arm}/${row.size}/${row.group}.${row.phase}`;
const table = new Map(rows.filter((row) => row.phase !== undefined).map((row) => [key(row), row]));
const sizes = [
    ...new Set(rows.filter((row) => row.size !== undefined).map((row) => row.size!)),
].sort((a, b) => a - b);
const env = rows[0] as unknown as { warmup: number; samples: number; date: string; bun: string };

const us = (value: number) => {
    const micro = value * 1000;
    return micro >= 100 ? micro.toFixed(0) : micro >= 10 ? micro.toFixed(1) : micro.toFixed(2);
};
const cell = (arm: string, size: number, phase: string, spread: boolean) => {
    const row = table.get(`${arm}/${size}/${phase}`);
    if (row === undefined) return '-';
    return spread ? `${us(row.median)} (${us(row.min)} to ${us(row.p90)})` : us(row.median);
};

const sections: [string, string, string[]][] = [
    [
        "Program call (shipped entry, in the arm's own representation)",
        'program',
        ['step.view', 'step.host', 'step.reject', 'update.only', 'view.build'],
    ],
    [
        'Pass-through (no work is the goal; structural converts, reference passes)',
        'program',
        ['pass.msg', 'pass.model', 'pass.view', 'echo.model', 'echo.view'],
    ],
    [
        'Host traversal of the returned view',
        'traversal',
        [
            'select.leftmost',
            'walk.actions',
            'helper.actions',
            'helper.toVirtual',
            'helper.toVirtualText',
            'helper.toHtml',
            'plain.actions',
            'plain.toVirtual',
            'plain.toHtml',
        ],
    ],
    [
        'Explicit materialization (ABI 3, third arm)',
        'materialize',
        ['model.in', 'msg.in', 'model.out', 'view.out'],
    ],
    ['Persistence (explicit, off the hot path)', 'persistence', ['save', 'load']],
    [
        'Frame: one interaction, trace off',
        'frame',
        [
            'view.select',
            'view.render',
            'host.select',
            'host.render',
            'reject.select',
            'reject.render',
            'loop.reject',
        ],
    ],
];

console.log(
    `Run ${env.date} on Bun ${env.bun}; ${env.warmup} warmup rounds, ${env.samples} samples per cell; microseconds, median (min to p90).\n`,
);
for (const [title, group, phases] of sections) {
    console.log(`### ${title}\n`);
    console.log(`| phase | arm | ${sizes.join(' items | ')} items |`);
    console.log(`| --- | --- | ${sizes.map(() => '---:').join(' | ')} |`);
    for (const phase of phases)
        for (const arm of ['structural', 'reference', 'materialized']) {
            if (!sizes.some((size) => table.has(`${arm}/${size}/${group}.${phase}`))) continue;
            console.log(
                `| ${group}.${phase} | ${arm} | ${sizes.map((size) => cell(arm, size, `${group}.${phase}`, true)).join(' | ')} |`,
            );
        }
    console.log();
}

const scaling = rows.find((row) => row.kind === 'scaling') as unknown as {
    scaling: Record<string, Record<string, number>>;
};
if (scaling !== undefined) {
    console.log('### Pass-through scaling\n');
    console.log('| entry | arm | smallest (ns) | largest (ns) | extra ns per item |');
    console.log('| --- | --- | ---: | ---: | ---: |');
    for (const [name, entry] of Object.entries(scaling.scaling)) {
        const [arm, phase] = name.split('/');
        const keys = Object.keys(entry).filter((k) => k.startsWith('median'));
        console.log(
            `| ${phase} | ${arm} | ${(entry[keys[0]!]! * 1e6).toFixed(1)} | ${(entry[keys[1]!]! * 1e6).toFixed(1)} | ${entry.perItemNs!.toFixed(3)} |`,
        );
    }
    console.log();
}

for (const heap of rows.filter((row) => row.kind === 'heap') as unknown as {
    arm: string;
    size: number;
    frames: number;
    series: { frame: number; heapMb: number }[];
    history50: Record<string, { kbPerStep: number }>;
}[])
    console.log(
        `heap ${heap.arm} (${heap.size} items, ${heap.frames} frames): settled heap MB at ${heap.series.map((s) => `${s.frame}=${s.heapMb.toFixed(1)}`).join(', ')}; KB held per step: ${Object.entries(
            heap.history50,
        )
            .map(([name, one]) => `${name} ${one.kbPerStep.toFixed(0)}`)
            .join(', ')}`,
    );

if (second !== undefined) {
    const other = new Map(
        read(second)
            .filter((row) => row.phase !== undefined)
            .map((row) => [key(row), row]),
    );
    const diffs: { name: string; ratio: number }[] = [];
    for (const [name, row] of table) {
        const twin = other.get(name);
        if (twin === undefined || row.median * 1000 < 5) continue;
        diffs.push({ name, ratio: Math.abs(twin.median - row.median) / row.median });
    }
    diffs.sort((a, b) => a.ratio - b.ratio);
    const at = (q: number) => diffs[Math.min(diffs.length - 1, Math.floor(q * diffs.length))]!;
    const pct = (ratio: number) => `${(ratio * 100).toFixed(0)}%`;
    console.log(
        `\nRelative difference of medians between the two runs, ${diffs.length} phases of 5 us or more: median ${pct(at(0.5).ratio)}, p90 ${pct(at(0.9).ratio)}, largest ${pct(at(1).ratio)} (${at(1).name}).`,
    );
}
