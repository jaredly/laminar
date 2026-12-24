#!/usr/bin/env bun
// Emit generated code for every backend variant over a fixed set of programs, so that a refactor
// can show that it changes no emitted byte. Each (program, target, variant) job writes its files
// below `<output>/<NNNN-slug>/<target>/` and one manifest row: emitted, rejected, crash or skipped.
//
// Usage
//   bun scripts/emit-backend-snapshot.ts <output-dir> [--target c,go,ts,wasm|all] [--shard i/n] [--timings <file>]
//   bun scripts/emit-backend-snapshot.ts --summary <output-dir>
//
// Four shards in parallel into one directory. Each shard writes its own manifest, named
// manifest.<i>of<n>.tsv, so the shards never overwrite one another. Use a fresh directory per run:
//   OUT=/tmp/emit-new; rm -rf "$OUT"
//   for i in 1 2 3 4; do bun scripts/emit-backend-snapshot.ts "$OUT" --shard $i/4 --timings /tmp/emit-time-$i.json & done; wait
//   bun scripts/emit-backend-snapshot.ts --summary "$OUT"
// Compare with another run made with the same shard count (the manifest names must match):
//   diff -r /tmp/emit-baseline /tmp/emit-new && echo identical
// The output holds no timestamps, timings or absolute paths. Timings are printed to stdout and
// written to --timings, which must be outside the output directory. Within one run, the same
// tree always produces the same bytes; `--target` restricts a run to some targets.
//
// What is emitted (see VARIANTS and buildEntries):
//   - Every source program (samples, task samples, accepted corpus cases and a few programs whose
//     entry is Int) gets `plain` on every target.
//   - The other variants run on a fixed sample: every 8th source program, plus at least four more
//     per feature (lens, try, closure, union, vector, task). `exitCode` needs an Int entry, so it
//     runs on every source program.
//   - `exports` exports the first function, in source order, that the backend accepts.
//   - Platform apps (examples/platforms/**/*.lm with an app header, and examples/guess-my-number.lm)
//     get the boundary variant for each adapter of the profile the target emits, with tool-free
//     targets. `reference` is the TypeScript ts-node adapter on ABI 3.
//
// Statuses in the manifest:
//   emitted  output written
//   rejected a CompileError or BackendDiagnostic, the normal diagnostic a user would see
//   crash    any other error; the message is recorded and the run goes on
//   skipped  the variant does not apply to this program (no function to export, no entry)
// Messages have the repository root replaced with <repo>, so they do not depend on the checkout.
//
// Output does not depend on where the repository is checked out. A platform's type identities and
// hashes include the absolute path of its application, so the examples are copied to
// /tmp/laminar-emit-snapshot-<digest> and emitted from there, where the path depends only on their
// content. The checkout and that copy are then replaced by placeholders: <repo> and <snapshot> in
// plain text, REPO and SNAPSHOT inside type tags and C or Go identifiers. Two checkouts with the same
// examples give the same bytes, which was checked by running from a copy at another path.
// Ignored files count: a `laminar_generated` directory that a test left in examples/ changes the
// path, and with it the order of some declarations. Remove those directories before comparing.
//
// The summary counts each target and variant. For variants with a plain counterpart it counts how
// many programs' output differs from their plain output; boundary and reference variants have none.
//
// Imports are the compiler's public entry points (src/compiler.ts, src/platform-project.ts,
// src/platform-target.ts, src/backend/target.ts) and the test corpora the snapshot has always used.
// Two imports reach inside: printWasm, for the Wasm text, because no public entry prints a module,
// and BackendDiagnostic from src/core/errors.ts, to tell a rejection from a crash.

import { createHash } from 'node:crypto';
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    realpathSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
    checkSourceWithItems,
    compileLibrary,
    CompileError,
} from '../test/backend/checked-source.ts';
import { checkedEntry } from '../test/backend/checked-entry.ts';
import { cTestTarget } from '../test/backend/test-target.ts';
import { snapshots } from '../test/backend/corpus-cases.ts';
import { samples } from '../test/backend/execution-samples.ts';
import { taskSamples } from '../test/backend/task-samples.ts';
import {
    compileProgram,
    compileTs,
    compileWasmProgram,
    type CompileOptions,
    type TsOptions,
} from '../src/compiler.ts';
import { BackendDiagnostic } from '../src/core/errors.ts';
import { goTarget, wasmTarget } from '../src/backend/target.ts';
import { printWasm } from '../src/backends/wasm/print.ts';
import { contractCheckTarget } from '../src/platform-target.ts';
import { emitProject, prepareProject } from '../src/platform-project.ts';

type Target = 'c' | 'go' | 'ts' | 'wasm';
type WasmModule = Parameters<typeof printWasm>[0];

const TARGETS: readonly Target[] = ['c', 'go', 'ts', 'wasm'];
/** Variants per target, in job order. `plain` runs on every source program; the rest on the sample. */
const VARIANTS: Record<Target, readonly string[]> = {
    c: ['plain', 'optimize-off', 'dispatch', 'exports', 'boundary'],
    go: ['plain', 'boundary'],
    ts: [
        'plain',
        'debug',
        'javascript',
        'ints-exact',
        'optimize-off',
        'suspending',
        'hot',
        'exports',
        'reference',
    ],
    wasm: ['plain', 'singleValue', 'exitCode', 'dispatch', 'boundary'],
};
/** The variants that come from a platform app, not from a source program. */
const PLATFORM_VARIANTS = new Set(['boundary', 'reference']);
const EXTENSION: Record<Target, string> = { c: 'c', go: 'go', ts: 'ts', wasm: 'txt' };
const SAMPLE_STRIDE = 8;
const FEATURES: readonly [string, RegExp][] = [
    ['lens', /~|:=/],
    ['try', /\btry\b/],
    ['closure', /\bfn\s*\(/],
    ['union', /\[[A-Z]\w*\(/],
    ['vector', /\bVector\b/],
    ['task', /\btask\b|\bTask\b|\bspawn\b/],
];
const MIN_PER_FEATURE = 4;
const EXIT_PROGRAMS: readonly [string, string][] = [
    ['literal', '42\n'],
    ['arithmetic', '1 + 2 * 3\n'],
    ['function call', 'fn double(n) { n + n }\ndouble(21)\n'],
    ['nested call', 'fn inc(n) { n + 1 }\nfn twice(n) { inc(inc(n)) }\ntwice(5)\n'],
];

const checkout = realpathSync(resolve(import.meta.dir, '..'));

/** Every file under `directory`, as a path relative to the checkout, sorted. */
function filesUnder(directory: string): string[] {
    const found: string[] = [];
    const walk = (dir: string) => {
        for (const name of readdirSync(dir).sort()) {
            const path = join(dir, name);
            if (statSync(path).isDirectory()) walk(path);
            else found.push(relative(checkout, path));
        }
    };
    walk(directory);
    return found;
}

/**
 * The platform examples, copied to a directory named by their content. A platform's type identities
 * and hashes include the absolute path of the application they come from, so the applications are
 * emitted from this copy, which has the same path in every checkout with the same examples. Shards
 * may create it at once: each copies into a staging directory, and the rename into place is atomic.
 */
function snapshotExamples(): string {
    const files = [
        ...filesUnder(join(checkout, 'examples/platforms')),
        'examples/guess-my-number.lm',
    ];
    const digest = createHash('sha256');
    for (const file of files)
        digest
            .update(file + '\0')
            .update(readFileSync(join(checkout, file)))
            .update('\0');
    const target = `/tmp/laminar-emit-snapshot-${digest.digest('hex').slice(0, 16)}`;
    if (!existsSync(target)) {
        const staging = `${target}.${process.pid}`;
        rmSync(staging, { recursive: true, force: true });
        for (const file of files) {
            mkdirSync(dirname(join(staging, file)), { recursive: true });
            copyFileSync(join(checkout, file), join(staging, file));
        }
        try {
            renameSync(staging, target);
        } catch (error) {
            rmSync(staging, { recursive: true, force: true });
            if (!existsSync(target)) throw error;
        }
    }
    return realpathSync(target);
}
const snapshot = snapshotExamples();

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
/** The root as a type tag writes it: percent-encoded, with `/` and `.` escaped (`%2F`, `%2E`). */
const encodeTag = (path: string) =>
    path.replace(
        /[^A-Za-z0-9_-]/g,
        (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'),
    );
/** The same spelled as a C or Go identifier, which writes each other character as `_u<hex>_` (`src/backend/names.ts`). */
const mangle = (text: string) =>
    text.replace(/[^A-Za-z0-9_]/g, (c) => `_u${c.codePointAt(0)!.toString(16)}_`);
/**
 * The roots that the output would otherwise depend on: the checkout, and the snapshot of the
 * examples. Each is replaced by a fixed placeholder, in plain text and in its tag and identifier
 * spellings, so the output does not depend on where the repository is checked out.
 */
const ROOTS: [root: string, plain: string, bare: string][] = [
    [snapshot, '<snapshot>', 'SNAPSHOT'],
    [checkout, '<repo>', 'REPO'],
];
const portable = (text: string) =>
    ROOTS.reduce(
        (out, [root, plain, bare]) =>
            out
                .split(encodeTag(root))
                .join(bare)
                .split(mangle(encodeTag(root)))
                .join(bare)
                .split(root)
                .join(plain),
        text,
    );
/** The same for a file's bytes; latin1 keeps every byte, so only the roots' bytes change. */
function portableBytes(bytes: Uint8Array): Uint8Array {
    const text = Buffer.from(bytes).toString('latin1');
    const replaced = portable(text);
    return replaced === text ? bytes : new Uint8Array(Buffer.from(replaced, 'latin1'));
}
/** Keeps the checkout's location out of messages, which the manifest records. */
const sanitize = (text: string) => portable(text).replace(/\t/g, ' ').replace(/\r?\n/g, ' | ');

/** A variant that does not apply to this program. */
class Skip extends Error {}

type Adapter = {
    target: Target;
    variant: 'boundary' | 'reference';
    profile: string;
    adapterId: string;
    /** The target name `prepareProject` takes, which selects the profile. */
    platformTarget: string;
};

type Entry = {
    name: string;
    /** Number and slug: the directory name, unique because of the number. */
    stem: string;
    source?: string;
    /** Absolute path of a platform application. */
    file?: string;
    /** Source programs only: whether the non-plain variants run on this program. */
    sampled: boolean;
    adapters: Adapter[];
};

type Job = { index: number; entry: Entry; target: Target; variant: string; adapter?: Adapter };
type Output = { path: string; data: string | Uint8Array };
type Result =
    | { status: 'emitted'; files: Output[]; ms: number }
    | { status: 'rejected' | 'crash' | 'skipped'; message: string; ms: number };

function adapterFor(profile: string, abiVersion: number): Omit<Adapter, 'adapterId'> | undefined {
    switch (profile) {
        case 'c-native':
            return { target: 'c', variant: 'boundary', profile, platformTarget: 'native' };
        case 'go-native':
            return { target: 'go', variant: 'boundary', profile, platformTarget: 'go' };
        case 'wasm-direct-node':
            return { target: 'wasm', variant: 'boundary', profile, platformTarget: 'wasm' };
        case 'wasm-direct-browser':
            return {
                target: 'wasm',
                variant: 'boundary',
                profile,
                platformTarget: 'wasm-direct-browser',
            };
        case 'ts-node':
            return abiVersion === 3
                ? { target: 'ts', variant: 'reference', profile, platformTarget: 'ts' }
                : undefined;
        default:
            return undefined;
    }
}

/** The adapters of the platform an application names, or none when it names no local platform. */
function adaptersOf(file: string): { adapters: Adapter[]; reason?: string } {
    const header = /platform\s+"([^"]+)"/.exec(readFileSync(file, 'utf8'));
    if (!header) return { adapters: [], reason: 'no local platform path' };
    const platformJson = join(dirname(file), header[1]!, 'platform.json');
    if (!existsSync(platformJson)) return { adapters: [], reason: 'no platform.json' };
    const config = JSON.parse(readFileSync(platformJson, 'utf8')) as {
        adapters?: { id: string; profile: string; abiVersion: number }[];
    };
    const adapters: Adapter[] = [];
    for (const adapter of config.adapters ?? []) {
        const kind = adapterFor(adapter.profile, adapter.abiVersion);
        if (kind) adapters.push({ ...kind, adapterId: adapter.id });
    }
    return { adapters };
}

function listApplications(directory: string): string[] {
    const found: string[] = [];
    const walk = (dir: string) => {
        for (const name of readdirSync(dir).sort()) {
            const path = join(dir, name);
            if (statSync(path).isDirectory()) walk(path);
            else if (name.endsWith('.lm') && /^app\s*\{/m.test(readFileSync(path, 'utf8')))
                found.push(path);
        }
    };
    walk(directory);
    return found;
}

function buildEntries(): { entries: Entry[]; unresolved: string[]; coverage: string } {
    const raw: { name: string; source?: string; file?: string }[] = [
        ...samples.map((s) => ({ name: `sample: ${s.name}`, source: checkedEntry(s.source) })),
        ...taskSamples.map((s) => ({ name: `task: ${s.name}`, source: checkedEntry(s.source) })),
        // The exit status needs an Int entry, which no corpus program has, so these are not wrapped.
        ...EXIT_PROGRAMS.map(([name, source]) => ({ name: `exit: ${name}`, source })),
        ...snapshots.flatMap((s) =>
            s.cases
                .filter((c) => !c.rejection())
                .map((c) => ({ name: `snapshot: ${c.name}`, source: checkedEntry(c.source) })),
        ),
        ...[
            ...listApplications(join(snapshot, 'examples/platforms')),
            join(snapshot, 'examples/guess-my-number.lm'),
        ].map((file) => ({
            name: `app: ${relative(snapshot, file)}`,
            file,
        })),
    ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    const sampled = new Set<number>();
    const sources = raw.flatMap((r, i) => (r.source === undefined ? [] : [i]));
    sources.forEach((i, k) => {
        if (k % SAMPLE_STRIDE === 0) sampled.add(i);
    });
    for (const [, pattern] of FEATURES) {
        const have = () => sources.filter((i) => sampled.has(i) && pattern.test(raw[i]!.source!));
        for (const i of sources) {
            if (have().length >= MIN_PER_FEATURE) break;
            if (!sampled.has(i) && pattern.test(raw[i]!.source!)) sampled.add(i);
        }
    }

    const coverage = FEATURES.map(
        ([name, pattern]) =>
            `${name} ${sources.filter((i) => sampled.has(i) && pattern.test(raw[i]!.source!)).length}`,
    ).join(', ');
    const unresolved: string[] = [];
    const entries = raw.map((r, i): Entry => {
        const stem = `${String(i + 1).padStart(4, '0')}-${slug(r.name)}`;
        if (r.file === undefined)
            return { name: r.name, stem, source: r.source, sampled: sampled.has(i), adapters: [] };
        const { adapters, reason } = adaptersOf(r.file);
        if (reason) unresolved.push(`${r.name}: ${reason}`);
        return { name: r.name, stem, file: r.file, sampled: false, adapters };
    });
    return { entries, unresolved, coverage };
}

function slug(name: string): string {
    return name
        .replace(/[^a-zA-Z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 80)
        .toLowerCase();
}

function jobsFor(entries: Entry[], targets: readonly Target[]): Job[] {
    const jobs: Job[] = [];
    for (const entry of entries) {
        for (const target of TARGETS) {
            if (!targets.includes(target)) continue;
            if (entry.source !== undefined) {
                for (const variant of VARIANTS[target]) {
                    if (PLATFORM_VARIANTS.has(variant)) continue;
                    // exitCode needs an Int entry, which few programs have, so it runs on all of them.
                    if (variant !== 'plain' && variant !== 'exitCode' && !entry.sampled) continue;
                    jobs.push({ index: jobs.length, entry, target, variant });
                }
            } else {
                for (const adapter of entry.adapters) {
                    if (adapter.target !== target) continue;
                    jobs.push({
                        index: jobs.length,
                        entry,
                        target,
                        variant: adapter.variant,
                        adapter,
                    });
                }
            }
        }
    }
    return jobs;
}

const TS_OPTIONS: Record<string, TsOptions> = {
    plain: {},
    debug: { debug: true },
    javascript: { javascript: true },
    'ints-exact': { ints: 'exact' },
    'optimize-off': { optimization: { optimize: false } },
    suspending: { suspending: true },
    hot: { hot: true, javascript: true, suspending: true },
};

/**
 * The first function, in source order, that the export variant accepts. A function the backend
 * rejects (a lens crossing the boundary, a throwing result) is passed over. When none is accepted,
 * the first rejection is raised, so the manifest records why the first candidate failed.
 */
function firstExportable<T>(
    names: readonly string[],
    timed: <R>(run: () => R) => R,
    lower: (name: string) => T,
): { name: string; value: T } {
    if (names.length === 0) throw new Skip('no function definition to export');
    let first: unknown;
    for (const name of names) {
        try {
            return { name, value: timed(() => lower(name)) };
        } catch (error) {
            if (!(error instanceof CompileError || error instanceof BackendDiagnostic)) throw error;
            first ??= error;
        }
    }
    throw first;
}

/** Lowers a source program. `timed` wraps only the lowering call, not checking. */
function sourceOutputs(job: Job, timed: <T>(run: () => T) => T): Output[] {
    const { entry, target, variant } = job;
    const source = entry.source!;
    const { program, items } = checkSourceWithItems(source);
    const base = `${entry.stem}/${target}/${variant}`;
    const entryIds = program.units.filter((u) => !u.definition).map((u) => u.id);
    const functions = items.filter((item) => item.kind === 'function').map((item) => item.name);
    const needs = (applies: boolean, what: string) => {
        if (!applies) throw new Skip(what);
    };
    switch (target) {
        case 'wasm': {
            const options: Partial<CompileOptions> & { singleValue?: boolean; exitCode?: boolean } =
                variant === 'singleValue'
                    ? { singleValue: true }
                    : variant === 'exitCode'
                      ? { exitCode: true }
                      : variant === 'dispatch'
                        ? { dispatch: entryIds }
                        : {};
            if (variant === 'dispatch') needs(entryIds.length > 0, 'no top-level expression');
            let module: WasmModule | undefined;
            const compiled = timed(() =>
                compileWasmProgram(program, source, {
                    ...options,
                    target: wasmTarget(),
                    onLowered: (lowered) => {
                        module = lowered;
                    },
                }),
            );
            const text =
                printWasm(module!) +
                `;; binary sha256 ${sha256(compiled.bytes)} bytes ${compiled.bytes.length}\n`;
            return [{ path: `${base}.txt`, data: text }];
        }
        case 'ts': {
            if (variant === 'exports') {
                const exported = firstExportable(functions, timed, (name) =>
                    compileTs(program, { exports: [{ name }] }),
                );
                return [
                    {
                        path: `${base}.ts`,
                        data: `// export ${exported.name}\n${exported.value.code}\n// castCount ${exported.value.castCount}\n`,
                    },
                ];
            }
            const compiled = timed(() => compileTs(program, TS_OPTIONS[variant]!));
            return [
                {
                    path: `${base}.ts`,
                    data: `${compiled.code}\n// castCount ${compiled.castCount}\n`,
                },
            ];
        }
        case 'c': {
            if (variant === 'exports') {
                const exported = firstExportable(functions, timed, (name) =>
                    compileLibrary(source, { target: cTestTarget(), exports: [{ name }] }),
                );
                return [
                    {
                        path: `${base}.c`,
                        data: `// export ${exported.name}\n${exported.value.code}`,
                    },
                    { path: `${base}.h`, data: exported.value.header },
                ];
            }
            const options: Partial<CompileOptions> =
                variant === 'optimize-off'
                    ? { optimization: { optimize: false } }
                    : variant === 'dispatch'
                      ? { dispatch: entryIds }
                      : {};
            if (variant === 'dispatch') needs(entryIds.length > 0, 'no top-level expression');
            const compiled = timed(() =>
                compileProgram(program, source, { ...options, target: cTestTarget() }),
            );
            return [{ path: `${base}.c`, data: compiled.code }];
        }
        case 'go': {
            const compiled = timed(() =>
                compileProgram(program, source, { target: goTarget('test') }),
            );
            return [{ path: `${base}.go`, data: compiled.code }];
        }
    }
}

/** Emits a platform application through its adapter, with tool-free targets. */
function platformOutputs(job: Job): Output[] {
    const { entry, adapter } = job;
    const project = prepareProject({
        file: entry.file!,
        text: readFileSync(entry.file!, 'utf8'),
        sourceId: entry.name,
        target: adapter!.platformTarget,
        adapterId: adapter!.adapterId,
        resolveTarget: contractCheckTarget,
        typeErrors: 'strict',
        writeGeneratedSources: false,
    });
    const emitted = emitProject(project);
    const base = `${entry.stem}/${adapter!.target}/${adapter!.variant}/${adapter!.profile}`;
    return emitted.files.map((file) => ({ path: `${base}/${file.path}`, data: file.bytes }));
}

function runJob(job: Job): Result {
    let lowering = 0;
    const timed = <T>(run: () => T): T => {
        const start = performance.now();
        try {
            return run();
        } finally {
            lowering += performance.now() - start;
        }
    };
    try {
        const files = job.adapter ? platformOutputs(job) : sourceOutputs(job, timed);
        const portableFiles = files.map((file) => ({
            path: file.path,
            data: typeof file.data === 'string' ? portable(file.data) : portableBytes(file.data),
        }));
        return { status: 'emitted', files: portableFiles, ms: lowering };
    } catch (error) {
        if (error instanceof Skip)
            return { status: 'skipped', message: sanitize(error.message), ms: lowering };
        const described =
            error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        const status =
            error instanceof CompileError || error instanceof BackendDiagnostic
                ? 'rejected'
                : 'crash';
        return { status, message: sanitize(described), ms: lowering };
    }
}

function writeOutputs(dir: string, files: Output[]): void {
    for (const file of files) {
        const path = join(dir, file.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, file.data);
    }
}

const MANIFEST_HEADER = 'program\ttarget\tvariant\tstatus\tname\tmessage';

function summarize(dir: string): void {
    const rows: string[][] = [];
    for (const name of readdirSync(dir).sort()) {
        if (!/^manifest\.\d+of\d+\.tsv$/.test(name)) continue;
        for (const line of readFileSync(join(dir, name), 'utf8').split('\n')) {
            if (!line || line === MANIFEST_HEADER) continue;
            rows.push(line.split('\t'));
        }
    }
    type Tally = {
        emitted: number;
        rejected: number;
        crash: number;
        skipped: number;
        compared: number;
        differs: number;
    };
    const tallies = new Map<string, Tally>();
    const crashes: string[] = [];
    for (const [stem, target, variant, status, name, message] of rows as [
        string,
        string,
        string,
        string,
        string,
        string,
    ][]) {
        const key = `${target} ${variant}`;
        const tally = tallies.get(key) ?? {
            emitted: 0,
            rejected: 0,
            crash: 0,
            skipped: 0,
            compared: 0,
            differs: 0,
        };
        tallies.set(key, tally);
        if (status === 'emitted') {
            tally.emitted++;
            if (!PLATFORM_VARIANTS.has(variant) && variant !== 'plain') {
                const ext = EXTENSION[target as Target];
                const own = join(dir, stem!, target!, `${variant}.${ext}`);
                const plain = join(dir, stem!, target!, `plain.${ext}`);
                if (existsSync(own) && existsSync(plain)) {
                    tally.compared++;
                    if (readFileSync(own, 'utf8') !== readFileSync(plain, 'utf8')) tally.differs++;
                }
            }
        } else if (status === 'rejected') tally.rejected++;
        else if (status === 'crash') {
            tally.crash++;
            crashes.push(`${stem} ${target} ${variant} ${name}: ${message}`);
        } else tally.skipped++;
    }
    console.log('target variant emitted rejected crash skipped compared differs-from-plain');
    for (const [key, t] of [...tallies].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
        const differs = t.compared === 0 ? 'n/a' : `${t.differs}/${t.compared}`;
        console.log(
            `${key.padEnd(20)} ${String(t.emitted).padStart(7)} ${String(t.rejected).padStart(8)} ${String(t.crash).padStart(5)} ${String(t.skipped).padStart(7)}  ${differs}`,
        );
    }
    console.log(`crashes: ${crashes.length}`);
    for (const line of crashes) console.log(`  ${line}`);
}

function valueOf(args: string[], flag: string): string | undefined {
    const at = args.indexOf(flag);
    if (at < 0) return undefined;
    const value = args[at + 1];
    if (value === undefined || value.startsWith('--')) throw Error(`${flag} needs a value`);
    return value;
}

const args = process.argv.slice(2);
const summaryDir = valueOf(args, '--summary');
if (summaryDir !== undefined) {
    summarize(resolve(summaryDir));
    process.exit(0);
}

const outDir = args.find(
    (arg, i) => !arg.startsWith('--') && !(i > 0 && args[i - 1]!.startsWith('--')),
);
if (!outDir) {
    console.error(
        'usage: bun scripts/emit-backend-snapshot.ts <output-dir> [--target c,go,ts,wasm] [--shard i/n] [--timings <file>]\n       bun scripts/emit-backend-snapshot.ts --summary <output-dir>',
    );
    process.exit(2);
}
const dir = resolve(outDir);
const timingsFile = valueOf(args, '--timings');
if (timingsFile !== undefined && resolve(timingsFile).startsWith(dir + '/')) {
    console.error('--timings must be outside the output directory');
    process.exit(2);
}
const targetArg = valueOf(args, '--target') ?? 'all';
const targets: readonly Target[] =
    targetArg === 'all'
        ? TARGETS
        : (targetArg.split(',') as Target[]).map((t) => {
              if (!TARGETS.includes(t)) throw Error(`Unknown target ${t}`);
              return t;
          });
const shardArg = valueOf(args, '--shard') ?? '1/1';
const [shardNumber, shardCount] = shardArg.split('/').map(Number) as [number, number];
if (!(shardCount >= 1) || !(shardNumber >= 1) || shardNumber > shardCount)
    throw Error(`--shard must be i/n with 1 <= i <= n, not ${shardArg}`);

mkdirSync(dir, { recursive: true });
const { entries, unresolved, coverage } = buildEntries();
const sourceCount = entries.filter((e) => e.source !== undefined).length;
const sampledCount = entries.filter((e) => e.sampled).length;
const appCount = entries.filter((e) => e.file !== undefined).length;
const allJobs = jobsFor(entries, targets);
const jobs = allJobs.filter((job) => job.index % shardCount === shardNumber - 1);

const manifestName = `manifest.${shardNumber}of${shardCount}.tsv`;
rmSync(join(dir, manifestName), { force: true });
const rows = [MANIFEST_HEADER];
const counts = new Map<string, number>();
const timing = new Map<Target, { programs: number; ms: number }>();
for (const job of jobs) {
    const result = runJob(job);
    const key = `${job.target}/${result.status}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    const stem = job.entry.stem;
    const message = result.status === 'emitted' ? '' : result.message;
    if (result.status === 'emitted') writeOutputs(dir, result.files);
    rows.push([stem, job.target, job.variant, result.status, job.entry.name, message].join('\t'));
    if (job.variant === 'plain' && job.entry.source !== undefined) {
        const t = timing.get(job.target) ?? { programs: 0, ms: 0 };
        t.programs++;
        t.ms += result.ms;
        timing.set(job.target, t);
    }
}
writeFileSync(join(dir, manifestName), rows.join('\n') + '\n');

console.log(
    `shard ${shardNumber}/${shardCount}: ${jobs.length} of ${allJobs.length} jobs; ${sourceCount} source programs (${sampledCount} sampled), ${appCount} platform applications`,
);
console.log(`sampled programs with each feature: ${coverage}`);
for (const note of unresolved) console.log(`  no platform adapters: ${note}`);
for (const target of targets) {
    const parts = ['emitted', 'rejected', 'crash', 'skipped'].map(
        (status) => `${status} ${counts.get(`${target}/${status}`) ?? 0}`,
    );
    console.log(`${target}: ${parts.join(', ')}`);
}
const timingLines = [...timing].map(([target, t]) => ({
    target,
    programs: t.programs,
    ms: Math.round(t.ms),
}));
for (const line of timingLines)
    console.log(`lowering ${line.target}: ${line.ms} ms over ${line.programs} plain programs`);
if (timingsFile !== undefined)
    writeFileSync(
        resolve(timingsFile),
        JSON.stringify({ shard: shardArg, timings: timingLines }, null, 2) + '\n',
    );
