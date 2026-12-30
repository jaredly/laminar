/**
 * Phase 1 measurement helper for docs/done/ts-pointer-lenses-plan.md. Explicitly invoked, never
 * by `bun test`:
 *
 *     bun test/ts/measure-pointer-lenses.ts
 *
 * It compiles the programs of the plan's evidence (toggling the middle item of a 1,000-item
 * list 1,001 times through `mut ~List(Item)`, making the same toggles by rebuilding the list from shared
 * values, and reading 1,000 items through `~List(Item)` 1,000
 * times) with the optimizer on, and runs each in a fresh child process, three times. Each child
 * reports the time of `main` alone, and the counts of:
 *  - pointers made (`new Slot`, with `rt.cell` among them), and `rt.ref` lenses of whole locals;
 *  - list cells built by generated code (`{tag:"cons", ...}` literals, including the ones made when
 *    a match writes back).
 * It also says whether the module has a cleanup stack (`pending`).
 * The parent also reports the median wall time of the whole process. Timings are observations; no
 * assertion depends on them.
 *
 * The counts come from text rewrites of the generated module. Each rewrite is applied only if its
 * anchor is present, and the output says which ones were applied, so the helper keeps working
 * when the runtime changes shape. A counter reported as `absent` means its anchor was not found and
 * its count is not meaningful. Phases 1 and 2 counted `borrow`, `project` and `setPath`, which
 * phase 3 removed.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { checkedEntry } from '@/src/entry-boundary.ts';
import { writeSupportFiles } from '@/src/backends/ts/build.ts';
import {
    copyThenToggleSource,
    toggleMiddleSource,
    readItemsSource,
    rebuildMiddleSource,
} from './pointer-lenses-programs.ts';

const RUNS = 3;
const ITEMS = 1000;
const TOGGLES = 1001;
const PASSES = 1000;

const counters = ['slot', 'ref', 'cells'] as const;

/** Each rewrite: the anchor text, and the replacement. `null` replacements rewrite cells. */
const rewrites: { counter: (typeof counters)[number]; anchor: string; replace: string }[] = [
    {
        counter: 'slot',
        anchor: '    constructor(object: object, key: string | number) {',
        replace: '    constructor(object: object, key: string | number) {__pl.slot++;',
    },
    {
        counter: 'ref',
        anchor: 'set: (value: W | Empty) => void): Lens<R, W> => ({',
        replace: 'set: (value: W | Empty) => void): Lens<R, W> => (__pl.ref++, {',
    },
];

const header = `const __pl={slot:0,ref:0,cells:0,cell:(v:any)=>{__pl.cells++;return v;}};(globalThis as any).__pl=__pl;\n`;

/** Wraps each `{tag:"cons",items:...}` literal in a counting call, matching its closing brace. */
function countCells(code: string): { code: string; applied: boolean } {
    const opening = '{tag:"cons",items:';
    let out = '';
    let cursor = 0;
    let found = false;
    for (let at = code.indexOf(opening); at >= 0; at = code.indexOf(opening, cursor)) {
        let depth = 0;
        let end = at;
        for (; end < code.length; end++) {
            if (code[end] === '{') depth++;
            else if (code[end] === '}' && --depth === 0) break;
        }
        out += code.slice(cursor, at) + '__pl.cell(' + code.slice(at, end + 1) + ')';
        cursor = end + 1;
        found = true;
    }
    return { code: out + code.slice(cursor), applied: found };
}

/** Applies every rewrite whose anchor is present; returns the code and the status of each counter. */
function instrument(code: string): { code: string; status: Record<string, 'counted' | 'absent'> } {
    const status: Record<string, 'counted' | 'absent'> = {};
    for (const counter of counters) status[counter] = 'absent';
    let text = code;
    for (const rewrite of rewrites) {
        if (text.includes(rewrite.anchor)) {
            text = text.replace(rewrite.anchor, rewrite.replace);
            status[rewrite.counter] = 'counted';
        }
    }
    const cells = countCells(text);
    text = cells.code;
    status.cells = cells.applied ? 'counted' : 'absent';
    return { code: header + text, status };
}

const launcher = `import { main, resultProtocol } from './program.ts';
const started = performance.now();
const result = (main as (host?: unknown) => unknown)({ stdout: () => {} });
const milliseconds = performance.now() - started;
const pl = (globalThis as any).__pl;
console.log(JSON.stringify({
    milliseconds,
    result: JSON.parse(JSON.stringify(resultProtocol(result), (_k, v) => (typeof v === 'bigint' ? String(v) : v))),
    counts: { slot: pl.slot, ref: pl.ref, cells: pl.cells },
}));
`;

type ChildReport = {
    milliseconds: number;
    result: unknown;
    counts: Record<(typeof counters)[number], number>;
};

function measure(name: string, source: string) {
    const program = checkSource(checkedEntry(source));
    const compiled = compileTs(program, { debug: false, optimization: { optimize: true } });
    const { code, status } = instrument(compiled.code);
    const directory = mkdtempSync(join(tmpdir(), 'pointer-lenses-measure-'));
    try {
        writeSupportFiles(directory);
        writeFileSync(join(directory, 'program.ts'), code);
        writeFileSync(join(directory, 'run.ts'), launcher);
        writeFileSync(join(directory, 'package.json'), JSON.stringify({ type: 'module' }));
        const reports: ChildReport[] = [];
        const wall: number[] = [];
        for (let i = 0; i < RUNS; i++) {
            const started = performance.now();
            const child = spawnSync('bun', [join(directory, 'run.ts')], {
                encoding: 'utf8',
                timeout: 600_000,
            });
            wall.push(performance.now() - started);
            if (child.status !== 0) throw Error(`${name}: child failed\n${child.stderr}`);
            reports.push(JSON.parse(child.stdout.trim().split('\n').at(-1)!) as ChildReport);
        }
        const median = (values: number[]) => {
            const sorted = [...values].sort((a, b) => a - b);
            return sorted[Math.floor(sorted.length / 2)]!;
        };
        const counts = Object.fromEntries(
            counters.map((c) => [c, status[c] === 'absent' ? 'absent' : reports[0]!.counts[c]]),
        );
        return {
            name,
            moduleHash: createHash('sha256').update(code).digest('hex').slice(0, 12),
            result: reports[0]!.result,
            milliseconds: median(reports.map((r) => r.milliseconds)),
            wallMilliseconds: median(wall),
            counts,
            cleanupStacks: compiled.code.split('const pending: {').length - 1,
        };
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

if (import.meta.main) {
    const programs = [
        {
            name: `copy a ${ITEMS}-item list, toggle the copy ${TOGGLES} times`,
            source: copyThenToggleSource(ITEMS, TOGGLES),
        },
        {
            name: `toggle the middle of a ${ITEMS}-item list ${TOGGLES} times`,
            source: toggleMiddleSource(ITEMS, TOGGLES),
        },
        {
            name: `make the same toggles by rebuilding the list from shared values`,
            source: rebuildMiddleSource(ITEMS, TOGGLES),
        },
        {
            name: `read ${ITEMS} items through ~List(Item) ${PASSES} times`,
            source: readItemsSource(ITEMS, PASSES),
        },
    ];
    const selected = process.argv.includes('--copy-only') ? programs.slice(0, 1) : programs;
    const results = selected.map((p) => measure(p.name, p.source));
    console.log(JSON.stringify({ runs: RUNS, results }, null, 2));
}
