// Benchmarks where compile time goes. Two reports:
//
// 1. The playground check of `examples/platforms/hello-cli/draw.lm` the playground perf plan tracks:
//    `checkPlaygroundSource`, once with a fresh session per run and once with one shared session.
//    Two warm-up runs are discarded (JIT), then the median of five is reported with its elaborations.
// 2. A per-stage table over every `examples/*.lm` for the reference, ts and wasm backends. Each
//    (example, backend) pair runs in a fresh child process: iteration 1 is cold (new process, no
//    JIT or module caches warmed), iterations 2-4 are warm (same process) and the median is shown.
//
// Stages: parse, graph (module graph load, excluding parse), check (analysis, excluding graph
// load), lower (typed IR), optimize (prepareProgram), emit (backend lowering and code or binary
// emission; for the reference backend this is evaluating the typed program). `bun run
// bench:playground` runs both reports. `--cached` runs the second report with an item cache
// shared by the iterations of a process (docs/done/aggressive-caching.md, Phases 3 and 4):
// iteration 1 fills it, so cold is a first check, lowering and optimization and warm is one that
// restores or reuses what it can. With it, `--no-emit-cache` leaves out the artifact cache of
// Phase 5, so the emit stage is as it was after Phase 4.
import { readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, join } from 'node:path';
import '../web/bundled-platform-files.ts';
import { checkPlaygroundSource } from '../web/platform.ts';
import { countElaborations } from './count-elaborations.ts';
import { parseSource, programSource, type SourceOptions } from '../src/frontend.ts';
import { loadModuleGraph } from '../src/modules.ts';
import { analyzeProgram, lowerCheckedProgram } from '../src/module-check.ts';
import { splitOptions, type SplitOptions } from '../src/check-options.ts';
import { sessionMemos, sessionOf, ItemCache } from '../src/item-cache.ts';
import type { CompileSession } from '../src/cache-types.ts';
import { createFilesystemModuleHost } from '../src/module-filesystem.ts';
import { prepareProgram } from '../src/optimized-ir/optimize.ts';
import { installRuntimeWrappers } from '../src/runtime-services.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { lowerOptimizedTs } from '../src/backends/ts/lower.ts';
import { runtimeExportNames } from '../src/backends/ts/runtimeExportNames.ts';
import { emitOptimizedWasm } from '../src/compiler-core.ts';
import { isPlatformApplication, prepareProject } from '../src/platform-project.ts';
import { contractCheckTarget } from '../src/platform-target.ts';
import type { TypedProgram } from '../src/typed-ir/typed-ir.ts';

type SourceUnit = ReturnType<typeof programSource>;

const examplesDirectory = join(import.meta.dir, '../examples');
const childMarker = 'BENCH_STAGE_JSON ';
/** Check with an item cache that lives as long as the process. */
const cached = process.argv.includes('--cached');
const itemCache = cached ? new ItemCache() : undefined;
const session = itemCache === undefined ? undefined : sessionOf(itemCache);
/** `--no-emit-cache` leaves out the Phase 5 artifact cache, to see Phase 4's emit stage. */
const emitCache = process.argv.includes('--no-emit-cache') ? undefined : session?.emit;
const iterations = 4;
const childTimeoutMs = 120_000;

const stages = ['parse', 'graph', 'check', 'lower', 'optimize', 'emit'] as const;
type Stage = (typeof stages)[number];
const backends = ['reference', 'ts', 'wasm'] as const;
type Backend = (typeof backends)[number];
type Timings = Partial<Record<Stage, number>>;
type ChildResult = { timings: Timings[]; error?: string };

function timed<T>(run: () => T): [T, number] {
    const start = performance.now();
    const value = run();
    return [value, performance.now() - start];
}

function median(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function playgroundCheck(): void {
    const warmUps = 2;
    const runs = 5;
    const documentPath = '/playground/platforms/hello-cli/draw.lm';
    const source = readFileSync(
        join(import.meta.dir, '../examples/platforms/hello-cli/draw.lm'),
        'utf8',
    );
    const check = (session: CompileSession) =>
        countElaborations(() =>
            checkPlaygroundSource(source, { path: documentPath, typeErrors: 'strict', session }),
        );
    // Each run gets a new session, so every run is a first check and elaborates everything.
    const fresh = () => check(sessionOf(new ItemCache()));
    // One session for all runs: after the first, a check restores what it cached, so its
    // elaboration count is 0. The median is then the cost of a repeat check.
    const shared = sessionOf(new ItemCache());
    const repeat = () => check(shared);
    const report = (label: string, run: () => ReturnType<typeof check>) => {
        for (let i = 0; i < warmUps; i++) run();
        const times: number[] = [];
        let elaborations = 0;
        for (let i = 0; i < runs; i++) {
            const start = performance.now();
            const counted = run();
            const elapsed = performance.now() - start;
            if (counted.value.diagnostics.length)
                throw new Error(`draw.lm has ${counted.value.diagnostics.length} diagnostics`);
            elaborations = counted.elaborations;
            times.push(elapsed);
        }
        console.log(
            `draw.lm playground check, ${label}: ${warmUps} warm-up runs discarded, median of ${runs}`,
        );
        console.log(`median ms: ${median(times).toFixed(0)}`);
        console.log(`samples ms: ${times.map((t) => t.toFixed(0)).join(', ')}`);
        console.log(`elaborations per check: ${elaborations}`);
    };
    report('fresh session per run', fresh);
    report('one shared session', repeat);
}

/**
 * One iteration. Standalone examples are analyzed from their own text. A platform application is
 * analyzed as its linked root, with the platform's module options, and its optimize and emit
 * stages run on the program the platform pipeline already lowered (`prepared.program`).
 */
function measureIteration(
    root: SourceUnit,
    options: SplitOptions,
    backend: Backend,
    t: Timings,
    platformProgram?: TypedProgram,
): void {
    const [, parseMs] = timed(() => parseSource(root.text));
    t.parse = parseMs;
    // The module graph load parses again, so its time includes the parse measured above.
    const [, graphMs] = timed(() =>
        loadModuleGraph(root, {
            ...options.graph,
            ints: options.check.ints,
        }),
    );
    t.graph = Math.max(0, graphMs - parseMs);
    const [checked, analyzeMs] = timed(() =>
        analyzeProgram(root, { ...options, ...sessionMemos(session) }),
    );
    t.check = Math.max(0, analyzeMs - graphMs);
    // With an item cache the program is lowered through it (so its units are cached units), and
    // a platform application's is assembled from that as the platform pipeline does, rather than
    // being the one program the platform pipeline lowered once.
    const [program, lowerMs] = timed(() => {
        const lowered = lowerCheckedProgram(checked);
        if (!platformProgram) return lowered;
        if (!session) return platformProgram;
        const assembled = {
            ...lowered,
            units: [...lowered.units],
            imports: [...lowered.imports],
            runtimeAuthority: platformProgram.runtimeAuthority,
        };
        return installRuntimeWrappers(assembled);
    });
    t.lower = lowerMs;
    if (backend === 'reference') {
        const [, evalMs] = timed(() => executeTypedProgram(program));
        t.emit = evalMs;
        return;
    }
    const optimizationMemo = session?.optimization;
    const [optimized, optimizeMs] = timed(() =>
        prepareProgram(program, undefined, optimizationMemo),
    );
    t.optimize = optimizeMs;
    if (backend === 'ts') {
        const [, emitMs] = timed(() =>
            lowerOptimizedTs(optimized, {
                runtimeExports: runtimeExportNames(),
                emitCache,
                optimizationMemo,
            }),
        );
        t.emit = emitMs;
        return;
    }
    if (!optimized.body.units.some((u) => !u.definition))
        throw new Error('no top-level expression to run');
    const [, emitMs] = timed(() =>
        emitOptimizedWasm(program, optimized, { emitCache, optimizationMemo }),
    );
    t.emit = emitMs;
}

/** Runs one example through one backend `iterations` times in this process. */
function measureExample(file: string, backend: Backend): ChildResult {
    const text = readFileSync(file, 'utf8');
    const timings: Timings[] = [];
    // A failed iteration keeps the stages it finished, so a run that fails late still shows them.
    const iterate = (run: (t: Timings) => void) => {
        for (let i = 0; i < iterations; i++) {
            const t: Timings = {};
            try {
                run(t);
            } catch (error) {
                timings.push(t);
                return { timings, error: error instanceof Error ? error.message : String(error) };
            }
            timings.push(t);
        }
        return { timings };
    };
    if (isPlatformApplication(text)) {
        // The explicit-platform CLI path has no reference target.
        if (backend === 'reference')
            return { timings, error: 'explicit platforms have no reference target' };
        // Platform assembly is set-up, not a measured stage. It runs once, before iteration 1.
        const prepared = prepareProject({
            file,
            text,
            sourceId: file,
            target: backend,
            typeErrors: 'defer',
            resolveTarget: contractCheckTarget,
        });
        return iterate((t) =>
            measureIteration(prepared.root, prepared.moduleOptions, backend, t, prepared.program),
        );
    }
    const options: SourceOptions = {
        source: { id: basename(file), path: file },
        host: createFilesystemModuleHost(),
        typeErrors: 'defer',
    };
    const root = programSource(text, options);
    const split = splitOptions(options);
    return iterate((t) => measureIteration(root, split, backend, t));
}

/** Parent side: runs each (example, backend) in a fresh child process so iteration 1 is cold. */
function runChild(file: string, backend: Backend): ChildResult {
    const flags = process.argv.filter((a) => a === '--cached' || a === '--no-emit-cache');
    const result = spawnSync(
        process.execPath,
        [import.meta.path, '--child', file, backend, ...flags],
        {
            encoding: 'utf8',
            timeout: childTimeoutMs,
            maxBuffer: 256 << 20,
        },
    );
    const line = result.stdout?.split('\n').find((l) => l.startsWith(childMarker));
    if (line) return JSON.parse(line.slice(childMarker.length)) as ChildResult;
    if (result.signal) return { timings: [], error: `killed (${result.signal}) after timeout` };
    const reason = result.stderr?.trim().split('\n').at(-1) ?? `exit ${result.status}`;
    return { timings: [], error: reason };
}

const fmt = (ms: number | undefined) => (ms === undefined ? '-' : Math.round(ms).toString());

function warmMedian(runs: readonly Timings[], stage: Stage): number | undefined {
    const values = runs.map((r) => r[stage]).filter((v): v is number => v !== undefined);
    return values.length ? median(values) : undefined;
}

function total(timings: Timings): number {
    return stages.reduce((sum, stage) => sum + (timings[stage] ?? 0), 0);
}

function stageReport(): void {
    const files = readdirSync(examplesDirectory)
        .filter((f) => f.endsWith('.lm'))
        .sort();
    // Lines as `wc -l` counts them: the newline-terminated count, not one more for the tail.
    const lines = (file: string) => {
        const text = readFileSync(join(examplesDirectory, file), 'utf8');
        return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
    };
    console.log(
        `\nPer-stage ms, cold / warm (cold = first run in a fresh process; warm = median of ${iterations - 1} later runs in that process)`,
    );
    for (const backend of backends) {
        type Row = { file: string; result: ChildResult };
        const rows: Row[] = files.map((file) => ({
            file,
            result: runChild(join(examplesDirectory, file), backend),
        }));
        const summarized = rows.map(({ file, result }) => {
            const [cold, ...warm] = result.timings;
            const warmTimings = warm.length ? warm : [];
            const coldTotal = cold ? total(cold) : undefined;
            const warmTotal = warmTimings.length ? median(warmTimings.map(total)) : undefined;
            return { file, result, cold, warmTimings, coldTotal, warmTotal };
        });
        summarized.sort((a, b) => (b.warmTotal ?? -1) - (a.warmTotal ?? -1));
        console.log(`\n### ${backend}\n`);
        console.log(
            '| example | lines | parse | graph | check | lower | optimize | emit | total |',
        );
        console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
        for (const row of summarized) {
            const cell = (stage: Stage) => {
                if (!row.cold) return '-';
                const c = row.cold[stage];
                const w = warmMedian(row.warmTimings, stage);
                if (c === undefined && w === undefined) return '-';
                return `${fmt(c)} / ${fmt(w)}`;
            };
            const totalCell =
                row.coldTotal === undefined
                    ? 'err'
                    : `${fmt(row.coldTotal)} / ${fmt(row.warmTotal)}`;
            const name = row.file === 'flow.lm' ? `**${row.file}**` : row.file;
            const note = row.result.error ? ` (${row.result.error.slice(0, 80)})` : '';
            console.log(
                `| ${name}${note} | ${lines(row.file)} | ${stages.map(cell).join(' | ')} | ${totalCell} |`,
            );
        }
    }
}

if (process.argv[2] === '--child') {
    const result = (() => {
        try {
            return measureExample(process.argv[3]!, process.argv[4] as Backend);
        } catch (error) {
            return { timings: [], error: error instanceof Error ? error.message : String(error) };
        }
    })();
    console.log(`${childMarker}${JSON.stringify(result)}`);
} else {
    if (!cached) playgroundCheck();
    stageReport();
}
