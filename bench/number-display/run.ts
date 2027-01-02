// Number display benchmark: what does one Float interpolation cost on C, Go and direct Wasm?
//
// For each input set, every target builds three programs (see sources.ts):
//   format   interpolates each Float and folds the display text into a checksum
//   control  the same loop with the formatting replaced by a bit test
//   check    prints every input's display text and bits, to compare with JS String(x)
// Before timing, the check outputs must agree across targets and with String(x) on the bits.
// Every timed run must print the expected checksum, so the formatting cannot be removed.
// Timed samples run one at a time, interleaved across sets, targets and modes.
// The net cost per value is the format median minus the control median at the same rounds, so
// process startup and the loop itself cancel. See README.md.
//
// Usage: bun bench/number-display/run.ts [--targets c,go,wasm] [--samples 5] [--out <file.json>]
//                                        [--compare <baseline.json>] [--rounds-scale <n>]
//                                        [--quick] [--keep-work]

import { spawnSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, platform, arch, cpus, totalmem, release } from 'node:os';
import { join, resolve } from 'node:path';
import { setNames, valuesPerRound, checksumModulus } from './sources.ts';
import type { Mode, SetName } from './sources.ts';

type Target = 'c' | 'go' | 'wasm';
type Kind = 'small' | 'extreme' | 'random';

/** The input sets and their gates from the plan: the slowest allowed ratio against baseline. */
const setInfo: Record<SetName, { kind: Kind; gate: number }> = {
    'small-integers': { kind: 'small', gate: 1.25 },
    'typical-decimals': { kind: 'small', gate: 1.25 },
    'extreme-magnitudes': { kind: 'extreme', gate: 2 },
    'random-bits': { kind: 'random', gate: 2 },
};
/** Rounds of 4096 values per timed sample, by target and set: roughly 200 to 300 ms of formatting
 * each, against process startup of about 10 ms (C, Go) or 60 ms (Wasm in Bun). The C counts for
 * the last two sets suit the `snprintf` search of the baseline; use `--rounds-scale` when a faster
 * formatter makes samples short. Direct Wasm may retain arena memory, so its counts stay moderate. */
const defaultRounds: Record<Target, Record<SetName, number>> = {
    c: { 'small-integers': 16, 'typical-decimals': 12, 'extreme-magnitudes': 2, 'random-bits': 2 },
    go: {
        'small-integers': 120,
        'typical-decimals': 80,
        'extreme-magnitudes': 45,
        'random-bits': 45,
    },
    wasm: {
        'small-integers': 50,
        'typical-decimals': 40,
        'extreme-magnitudes': 40,
        'random-bits': 40,
    },
};
const quickRounds = 1;
const modes: Mode[] = ['format', 'control'];
const buildConcurrency = 6;
const root = resolve(import.meta.dir, '../..');
const hostPath = join(import.meta.dir, 'wasm-host.ts');
const workerPath = join(import.meta.dir, 'build-worker.ts');

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const value = args[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${name} needs a value`);
    return value;
};
const quick = args.includes('--quick');
const keepWork = args.includes('--keep-work');
const outFile = flag('--out');
const compareFile = flag('--compare');
const samples = quick ? 1 : Number(flag('--samples') ?? 5);
if (!Number.isSafeInteger(samples) || samples < 1)
    throw new Error('--samples needs an integer >= 1');
const roundsScale = Number(flag('--rounds-scale') ?? 1);
if (!Number.isSafeInteger(roundsScale) || roundsScale < 1)
    throw new Error('--rounds-scale needs an integer >= 1');
const targets = (flag('--targets') ?? 'c,go,wasm').split(',') as Target[];
if (targets.some((t) => !['c', 'go', 'wasm'].includes(t)) || targets.length === 0)
    throw new Error('--targets expects a subset of c,go,wasm');
const roundsOf = (target: Target, set: SetName): number =>
    quick ? quickRounds : defaultRounds[target][set] * roundsScale;

const say = (line = '') => console.log(line);
const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)]!;
};
const minOf = (xs: number[]) => Math.min(...xs);
const nsPerValue = (ms: number, passes: number) => (ms * 1e6) / (passes * valuesPerRound);

const key = (target: Target, set: SetName, mode: Mode) => `${target}/${set}/${mode}`;

type Build = { program: string; bytes: number; buildMs: number };

function buildOne(target: Target, set: SetName, mode: Mode, dir: string): Promise<Build> {
    return new Promise((done, fail) => {
        const child = spawn(
            process.execPath,
            [workerPath, target, set, mode, String(roundsOf(target, set)), dir],
            { cwd: root },
        );
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d) => (stdout += d));
        child.stderr.on('data', (d) => (stderr += d));
        child.on('error', fail);
        child.on('close', (code) => {
            if (code !== 0)
                return fail(new Error(`build ${target} ${set} ${mode} failed:\n${stderr}`));
            done(JSON.parse(stdout.trim().split('\n').at(-1)!));
        });
    });
}

/** The value a program printed: CR and the Wasm result marker removed, and a string value unquoted. */
function printedValue(stdout: string): string {
    const text = stdout.replaceAll('\x1e', '').replaceAll('\r', '').trim();
    return text.startsWith('"') ? (JSON.parse(text) as string) : text;
}

/** Runs one program once. Wasm runs in a fresh Bun process, so the timing covers the same steps. */
function execute(target: Target, program: string, env: NodeJS.ProcessEnv = process.env) {
    const at = performance.now();
    const run =
        target === 'wasm'
            ? spawnSync(process.execPath, [hostPath, program], {
                  cwd: root,
                  encoding: 'utf8',
                  env,
                  timeout: 600_000,
              })
            : spawnSync(program, [], { cwd: root, encoding: 'utf8', env, timeout: 600_000 });
    const ms = performance.now() - at;
    const memory = /memory-bytes (\d+)/.exec(run.stderr ?? '');
    return {
        ms,
        status: run.status,
        stdout: printedValue(run.stdout ?? ''),
        stderr: run.stderr ?? '',
        memoryBytes: memory ? Number(memory[1]) : null,
    };
}

/** The display text and the bits of each input, from a check run. */
function parseCheck(printed: string): { displays: string[]; bits: bigint[] } {
    const lines = printed.split('\n');
    if (lines.length !== 2) throw new Error(`check output has ${lines.length} lines, expected 2`);
    // The check builds prepend each input to a list, so the lists come out in reverse order.
    const displays = lines[0]!.split('|').reverse();
    const bits = lines[1]!
        .split('|')
        .reverse()
        .map((b) => BigInt(b));
    if (displays.length !== valuesPerRound || bits.length !== valuesPerRound)
        throw new Error(`check output has ${displays.length} values, expected ${valuesPerRound}`);
    return { displays, bits };
}

/** JS String(x) for each input, built from its bits. */
function jsDisplays(bits: bigint[]): string[] {
    const view = new DataView(new ArrayBuffer(8));
    return bits.map((b) => {
        view.setBigUint64(0, b);
        return String(view.getFloat64(0));
    });
}

const utf8 = new TextEncoder();
/** show(x) in the format program: charCount * 131 + byteCount of the display text. */
const formatShow = (text: string) => [...text].length * 131 + utf8.encode(text).length;
/** show(x) in the control program: the low seven bits of the input's bits. */
const controlShow = (bits: bigint) => Number(bits & 127n);

/** The checksum a fold of `rounds` passes gives, as the program prints it. */
function expectedChecksum(shows: number[], passes: number): string {
    let acc = 0;
    for (let r = 0; r < passes; r++) for (const v of shows) acc = (acc * 31 + v) % checksumModulus;
    return String(acc);
}

function commandVersion(command: string, argv: string[]): string {
    const r = spawnSync(command, argv, { encoding: 'utf8' });
    return r.status === 0 ? (r.stdout ?? '').trim() : 'unavailable';
}

async function main() {
    const work = mkdtempSync(join(tmpdir(), 'number-display-'));
    try {
        say(`work directory: ${work}`);
        const jobs: { key: string; target: Target; set: SetName; mode: Mode; dir: string }[] = [];
        for (const set of setNames)
            for (const target of targets)
                for (const mode of [...modes, 'check' as Mode])
                    jobs.push({
                        key: key(target, set, mode),
                        target,
                        set,
                        mode: mode as Mode,
                        dir: join(work, `${target}-${set}-${mode}`),
                    });

        // Builds run up to six at a time. Timing starts only after all of them finish.
        const builds = new Map<string, Build>();
        const buildStart = performance.now();
        let next = 0;
        // A failed build stops new work, and the pool waits for the builds in flight before it throws.
        let buildError: unknown;
        await Promise.all(
            Array.from({ length: Math.min(buildConcurrency, jobs.length) }, async () => {
                while (next < jobs.length && buildError === undefined) {
                    const job = jobs[next++]!;
                    try {
                        builds.set(job.key, await buildOne(job.target, job.set, job.mode, job.dir));
                    } catch (error) {
                        buildError ??= error;
                    }
                }
            }),
        );
        if (buildError !== undefined) throw buildError;
        say(
            `built ${jobs.length} programs in ${((performance.now() - buildStart) / 1000).toFixed(1)} s`,
        );

        // Correctness first: every target's check output, against the bits and JS String(x).
        const expectedOut = new Map<string, string>();
        const checks: Record<string, unknown>[] = [];
        let failed = false;
        for (const set of setNames) {
            let reference: { displays: string[]; bits: bigint[] } | undefined;
            for (const target of targets) {
                const run = execute(target, builds.get(key(target, set, 'check'))!.program);
                if (run.status !== 0)
                    throw new Error(`${target} ${set} check exited ${run.status}: ${run.stderr}`);
                const parsed = parseCheck(run.stdout);
                reference ??= parsed;
                const agrees =
                    parsed.bits.every((b, i) => b === reference!.bits[i]) &&
                    parsed.displays.join('|') === reference.displays.join('|');
                const matchesJs = parsed.displays.every((d, i) => d === jsDisplays(parsed.bits)[i]);
                checks.push({
                    set,
                    target,
                    agreesWithOtherTargets: agrees,
                    matchesJsString: matchesJs,
                });
                if (!agrees || !matchesJs) {
                    failed = true;
                    say(
                        `CHECK FAILED ${target} ${set}: agreement ${agrees}, JS String(x) ${matchesJs}`,
                    );
                }
            }
            const js = jsDisplays(reference!.bits);
            for (const target of targets) {
                expectedOut.set(
                    key(target, set, 'format'),
                    expectedChecksum(js.map(formatShow), roundsOf(target, set)),
                );
                expectedOut.set(
                    key(target, set, 'control'),
                    expectedChecksum(reference!.bits.map(controlShow), roundsOf(target, set)),
                );
            }
        }
        if (failed) throw new Error('check failed; not timing');
        say('checks: every target agrees with every other and with JS String(x)');

        // Timed samples: one process at a time, interleaved across sets, targets and modes.
        const series = new Map<
            string,
            { ms: number[]; memoryBytes: number | null; outputOk: boolean }
        >();
        for (const set of setNames)
            for (const target of targets)
                for (const mode of modes)
                    series.set(key(target, set, mode), {
                        ms: [],
                        memoryBytes: null,
                        outputOk: true,
                    });
        // Sample -1 is a discarded warm-up: the first run of a new executable is far slower.
        for (let s = quick ? 0 : -1; s < samples; s++)
            for (const set of setNames)
                for (const target of targets)
                    for (const mode of modes) {
                        const k = key(target, set, mode);
                        const run = execute(target, builds.get(k)!.program);
                        const entry = series.get(k)!;
                        if (run.status !== 0 || run.stdout !== expectedOut.get(k)) {
                            throw new Error(
                                `${k} sample ${s}: status ${run.status}, output ${run.stdout}, expected ${expectedOut.get(k)}`,
                            );
                        }
                        if (s >= 0) entry.ms.push(run.ms);
                        if (run.memoryBytes !== null) entry.memoryBytes = run.memoryBytes;
                    }
        say(`timed ${samples} sample(s) per series; rounds per series are in the JSON config`);
        for (const [name, entry] of series)
            if (name.endsWith('/format') && median(entry.ms) < 100)
                say(
                    `WARNING ${name}: median sample ${median(entry.ms).toFixed(0)} ms is under 100 ms`,
                );

        // Go exposes its collector through GODEBUG. One untimed run per series counts cycles.
        const gcCycles = new Map<string, number | null>();
        for (const set of setNames)
            for (const target of targets)
                for (const mode of modes) {
                    const k = key(target, set, mode);
                    if (target !== 'go') {
                        gcCycles.set(k, null);
                        continue;
                    }
                    const run = execute(target, builds.get(k)!.program, {
                        ...process.env,
                        GODEBUG: 'gctrace=1',
                    });
                    gcCycles.set(k, (run.stderr.match(/^gc \d+ @/gm) ?? []).length);
                }

        // Summaries. Net = format median minus control median, per value.
        const sizes: Record<string, unknown>[] = [];
        const net: Record<string, unknown>[] = [];
        const seriesOut: Record<string, unknown>[] = [];
        for (const set of setNames)
            for (const target of targets) {
                const fmt = series.get(key(target, set, 'format'))!;
                const ctl = series.get(key(target, set, 'control'))!;
                const fmtNs = fmt.ms.map((ms) => nsPerValue(ms, roundsOf(target, set)));
                const ctlNs = ctl.ms.map((ms) => nsPerValue(ms, roundsOf(target, set)));
                const fmtMedian = median(fmtNs),
                    ctlMedian = median(ctlNs);
                const fmtMin = minOf(fmtNs),
                    ctlMin = minOf(ctlNs);
                const netMedian = fmtMedian - ctlMedian;
                const netMin = fmtMin - ctlMin;
                const fb = builds.get(key(target, set, 'format'))!.bytes;
                const cb = builds.get(key(target, set, 'control'))!.bytes;
                sizes.push({ set, target, formatBytes: fb, controlBytes: cb, deltaBytes: fb - cb });
                net.push({
                    set,
                    kind: setInfo[set].kind,
                    target,
                    netMedianNs: netMedian,
                    netMinNs: netMin,
                    formatMedianNs: fmtMedian,
                    controlMedianNs: ctlMedian,
                });
                for (const mode of modes) {
                    const k = key(target, set, mode);
                    const entry = series.get(k)!;
                    const ns = entry.ms.map((ms) => nsPerValue(ms, roundsOf(target, set)));
                    seriesOut.push({
                        set,
                        target,
                        mode,
                        rounds: roundsOf(target, set),
                        samplesMs: entry.ms.map((ms) => Math.round(ms * 10) / 10),
                        nsPerValueMin: minOf(ns),
                        nsPerValueMedian: median(ns),
                        wasmMemoryBytes: target === 'wasm' ? entry.memoryBytes : null,
                        goGcCycles: gcCycles.get(k) ?? null,
                    });
                }
            }

        const table = net.map((row) => {
            const size = sizes.find((s) => s.set === row.set && s.target === row.target)!;
            return {
                set: row.set,
                target: row.target,
                formatMedian: (row.formatMedianNs as number).toFixed(1),
                controlMedian: (row.controlMedianNs as number).toFixed(1),
                netMedian: (row.netMedianNs as number).toFixed(1),
                netMin: (row.netMinNs as number).toFixed(1),
                codeBytes: size.deltaBytes,
            };
        });
        say();
        console.table(table);
        say(
            'ns per formatted value. format/control are medians of per-value times; net = format - control.',
        );
        say('codeBytes = executable or module size, format build minus control build.');

        let comparison: Record<string, unknown>[] | undefined;
        if (compareFile) {
            const baseline = JSON.parse(readFileSync(resolve(compareFile), 'utf8'));
            comparison = [];
            say();
            say('Ratio of net median to baseline (gates: 1.25 small/typical, 2 extreme/random)');
            for (const row of net) {
                const base = (baseline.net as typeof net).find(
                    (b) => b.set === row.set && b.target === row.target,
                );
                if (!base) continue;
                const ratio = (row.netMedianNs as number) / (base.netMedianNs as number);
                const gate = setInfo[row.set as SetName].gate;
                const pass = ratio <= gate;
                comparison.push({ set: row.set, target: row.target, ratio, gate, pass });
                say(
                    `${String(row.target).padEnd(5)} ${String(row.set).padEnd(20)} ratio ${ratio.toFixed(3)} gate ${gate} ${pass ? 'PASS' : 'FAIL'}`,
                );
            }
        }

        if (outFile) {
            const report = {
                environment: {
                    date: new Date().toISOString(),
                    bun: Bun.version,
                    platform: platform(),
                    arch: arch(),
                    osRelease: release(),
                    cpu: cpus()[0]?.model,
                    logicalCpus: cpus().length,
                    memory: totalmem(),
                    clang: commandVersion('clang', ['--version']).split('\n')[0],
                    go: commandVersion('go', ['version']),
                    commit: commandVersion('git', ['rev-parse', 'HEAD']),
                    dirty: commandVersion('git', ['status', '--porcelain']) !== '',
                },
                config: {
                    quick,
                    samples,
                    roundsScale,
                    rounds: defaultRounds,
                    quickRounds: quick ? quickRounds : null,
                    valuesPerRound,
                    targets,
                    sets: setNames,
                },
                checks,
                builds: Object.fromEntries(
                    [...builds].map(([k, b]) => [
                        k,
                        { bytes: b.bytes, buildMs: Math.round(b.buildMs) },
                    ]),
                ),
                sizes,
                series: seriesOut,
                net,
                ...(comparison ? { comparison } : {}),
            };
            writeFileSync(resolve(outFile), JSON.stringify(report, null, 2) + '\n');
            say(`wrote ${resolve(outFile)}`);
        }
        if (failed) process.exitCode = 1;
    } finally {
        if (keepWork) say(`kept ${work}`);
        else rmSync(work, { recursive: true, force: true });
    }
}

await main();
