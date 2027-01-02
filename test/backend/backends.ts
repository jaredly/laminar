import { checkedEntry, returned } from './checked-entry.ts';
import { spawnSync } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { compileTs } from '@/src/compiler.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { goTarget, type TargetConfig } from '@/src/backend/target.ts';
import { buildAndRun } from '@/src/backends/c/build.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';
import { buildTs } from '@/src/backends/ts/build.ts';
import { referenceRun } from './reference-run.ts';
import {
    checkSource,
    compileLinear,
    compileSource,
    compileWasmSource,
    CompileError,
    startsTasks,
} from './checked-source.ts';
import { runJs } from '@/src/backends/js/emit.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { internalOutputBindings } from './internal-output.ts';

/**
 * Execution backends for the shared corpus. Select them explicitly with
 * `LAMINAR_BACKENDS=reference,native,go,linear,ts,wasm`. Without it, the typed-IR reference
 * always runs, and `LAMINAR_EXEC=1` adds every compiled backend. The shared corpus also
 * runs `linear`, the value-passing backend, which needs no toolchain: see
 * `corpusBackends`.
 */
export type BackendName = 'reference' | 'native' | 'go' | 'linear' | 'ts' | 'wasm';
export const backendNames: readonly BackendName[] = [
    'reference',
    'native',
    'go',
    'linear',
    'ts',
    'wasm',
];
const defaultBackends: readonly BackendName[] = ['reference', 'native', 'go'];

export function selectedBackends(env = process.env): BackendName[] {
    const requested = env.LAMINAR_BACKENDS?.split(',')
        .map((name) => name.trim())
        .filter(Boolean);
    if (!requested) return env.LAMINAR_EXEC ? [...defaultBackends] : ['reference'];
    for (const name of requested)
        if (!backendNames.includes(name as BackendName))
            throw Error(`Unknown backend ${name}; expected ${backendNames.join(', ')}`);
    return requested as BackendName[];
}

/**
 * What corpus.test.ts runs: `linear` too, unless backends are chosen explicitly. Other
 * tests have programs it cannot take, such as those with shared reads, so they do not default to it.
 */
export function corpusBackends(env = process.env): BackendName[] {
    const selected = selectedBackends(env);
    return env.LAMINAR_BACKENDS ? selected : [...selected, 'linear'];
}

const available = (command: string, args: string[]) =>
    spawnSync(command, args, { encoding: 'utf8' }).status === 0;
const toolchains = new Map<string, boolean>();
function hasTool(command: string, args: string[]) {
    if (!toolchains.has(command)) toolchains.set(command, available(command, args));
    return toolchains.get(command)!;
}

/** A selected CI backend must be available. */
export function backendAvailable(name: BackendName): boolean {
    const present =
        name === 'reference' ||
        name === 'linear' ||
        // Generated TypeScript needs only Bun and the pinned compiler, both installed.
        name === 'ts' ||
        // Direct Wasm is encoded by the compiler and runs in Bun's own engine.
        name === 'wasm' ||
        (name === 'native' ? hasTool('clang', ['--version']) : hasTool('go', ['version']));
    if (!present && process.env.CI && selectedBackends().includes(name))
        throw Error(`Required backend toolchain missing for ${name}`);
    return present;
}

export function executionEnabled(name: 'native' | 'go') {
    return selectedBackends().includes(name) && backendAvailable(name);
}

/** The result protocol spells non-finite numbers and negative zero as objects. */
export const normalize = (v: unknown): unknown =>
    typeof v === 'number'
        ? Number.isNaN(v)
            ? { number: 'NaN' }
            : !Number.isFinite(v)
              ? { number: v < 0 ? '-Infinity' : 'Infinity' }
              : Object.is(v, -0)
                ? { number: '-0' }
                : v
        : Array.isArray(v)
          ? v.map(normalize)
          : v && typeof v === 'object'
            ? Object.fromEntries(Object.entries(v).map(([key, value]) => [key, normalize(value)]))
            : v;

/** One shape for a reference result and the generated module's result protocol. */
export const canonical = (v: unknown): unknown =>
    typeof v === 'bigint'
        ? Number.isSafeInteger(Number(v))
            ? Number(v)
            : { bigint: String(v) }
        : typeof v === 'number'
          ? Number.isNaN(v)
              ? { number: 'NaN' }
              : !Number.isFinite(v)
                ? { number: v < 0 ? '-Infinity' : 'Infinity' }
                : Object.is(v, -0)
                  ? { number: '-0' }
                  : v
          : Array.isArray(v)
            ? v.map(canonical)
            : v && typeof v === 'object'
              ? (() => {
                    const o = v as Record<string, unknown>;
                    if (typeof o.bigint === 'string' && Object.keys(o).length === 1)
                        return canonical(BigInt(o.bigint));
                    if (o.kind === 'variant' && typeof o.name === 'string')
                        return { tag: o.name, items: canonical(o.items) };
                    if (typeof o.tag === 'string' && 'items' in o)
                        return { tag: o.tag, items: canonical(o.items) };
                    return Object.fromEntries(
                        Object.entries(o).map(([key, item]) => [key, canonical(item)]),
                    );
                })()
              : v;

const targets = new Map<BackendName, TargetConfig>();
const targetFor = (name: 'native' | 'go') => {
    let target = targets.get(name);
    if (!target) {
        target =
            name === 'native'
                ? detectTarget('native')
                : goTarget(spawnSync('go', ['version'], { encoding: 'utf8' }).stdout.trim());
        targets.set(name, target);
    }
    return target;
};

/** A file the program must leave behind: removed before the run, compared byte for byte after. */
export type ExpectedFile = { path: string; bytes: number[] };
export type Expectation = {
    expected: unknown;
    stdin?: string;
    output?: string;
    file?: ExpectedFile;
    /** For the `ts` backend: the trap code the program must stop with instead of a result. */
    trap?: string;
    /** For the `ts` backend: `exact` gives `Int` its 64-bit range, as the other backends do. */
    ints?: 'exact';
    /** For the `wasm` backend: the arena limit, for a program that needs more than the default. */
    maxMemoryPages?: number;
};

async function expectFile(file: ExpectedFile | undefined, name: string): Promise<void> {
    if (!file) return;
    const actual = [...(await readFile(file.path))];
    if (JSON.stringify(actual) !== JSON.stringify(file.bytes))
        throw Error(
            `${name} wrote ${JSON.stringify(actual)}, expected ${JSON.stringify(file.bytes)}`,
        );
}

/**
 * What the `linear` backend does not support in a sample, as `expectRun` runs it. Any other
 * failure is left for running it to report.
 */
export function linearRejection(source: string): string | undefined {
    try {
        compileLinear(checkedEntry(source));
    } catch (error) {
        if (error instanceof CompileError && error.code === 'unsupported-linear')
            return error.message;
    }
    return undefined;
}

/**
 * The backends that run `async` (docs/done/async-plan.md). Every sample that starts a task runs there,
 * and the others have to refuse it.
 */
const asyncBackends: ReadonlySet<BackendName> = new Set(['reference', 'ts', 'go']);
export const runsAsync = (name: BackendName): boolean => asyncBackends.has(name);
/** Do `run`, which compiles a program that starts a task; it has to be refused for now if so. */
export async function whereAsync(name: BackendName, run: () => unknown): Promise<void> {
    if (runsAsync(name)) return void (await run());
    let refusal: { code?: string; message: string } | undefined;
    try {
        await run();
    } catch (error) {
        refusal = error as typeof refusal;
    }
    if (!refusal?.message.includes('`async` starts a task, which'))
        throw Error(`${name} did not refuse \`async\`: ${refusal?.message ?? 'it ran'}`);
}

/**
 * Run one program on a backend and check its result and host output. Native builds
 * twice: at -O0 under ASan/UBSan, and at -O2. A backend that does not run `async` has to say so of
 * a program that uses it.
 */
export async function expectRun(name: BackendName, source: string, e: Expectation): Promise<void> {
    if (startsTasks(source) && !runsAsync(name)) {
        // The linear backend may meet something else that it has no support for first.
        if (name === 'linear' && linearRejection(source)) return;
        return whereAsync(name, () => expectRunOutput(name, source, e));
    }
    await expectRunOutput(name, source, e);
    // The TypeScript host writes virtual files, compared inside its run.
    if (name !== 'ts') await expectFile(e.file, name);
}

async function expectRunOutput(name: BackendName, source: string, e: Expectation): Promise<void> {
    if (e.file) await rm(e.file.path, { force: true });
    const output = e.output ?? '';
    source = checkedEntry(source);
    const expected = returned(e.expected);
    const bindings = internalOutputBindings();
    if (name === 'reference') {
        const run = referenceRun(checkSource(source, { serviceBindings: bindings }), e.stdin);
        const actual = JSON.stringify(normalize(run.result));
        if (actual !== JSON.stringify(expected))
            throw Error(`Reference result ${actual}, expected ${JSON.stringify(expected)}`);
        if (run.output !== output)
            throw Error(
                `Reference output ${JSON.stringify(run.output)}, expected ${JSON.stringify(output)}`,
            );
        return;
    }
    if (name === 'linear') {
        let written = '';
        const result = runJs(compileLinear(source, { serviceBindings: bindings }), {
            stdout: (text) => (written += text),
        });
        const actual = JSON.stringify(normalize(result));
        if (actual !== JSON.stringify(expected))
            throw Error(`Linear result ${actual}, expected ${JSON.stringify(expected)}`);
        if (written !== output)
            throw Error(
                `Linear output ${JSON.stringify(written)}, expected ${JSON.stringify(output)}`,
            );
        return;
    }
    if (name === 'ts') {
        const compiled = compileTs(checkSource(source, { serviceBindings: bindings }), {
            ...(e.ints && { ints: e.ints }),
        });
        const build = buildTs([{ name: 'ts_run', source: compiled.code, stdin: e.stdin }]);
        try {
            for (const run of build.runs) {
                const outcome = run.result as {
                    result?: unknown;
                    trap?: string;
                    runtimeFailure?: string;
                };
                if (e.trap !== undefined) {
                    if (outcome.trap !== e.trap)
                        throw Error(
                            `TS ${run.runtime} trap ${outcome.trap ?? JSON.stringify(outcome)}, expected ${e.trap}`,
                        );
                } else {
                    const actual = JSON.stringify(canonical(outcome.result));
                    const wanted = JSON.stringify(canonical(expected));
                    if (actual !== wanted)
                        throw Error(`TS ${run.runtime} result ${actual}, expected ${wanted}`);
                }
                if (run.stdout !== output)
                    throw Error(
                        `TS ${run.runtime} output ${JSON.stringify(run.stdout)}, expected ${JSON.stringify(output)}`,
                    );
                if (e.file) {
                    const bytes = run.files[e.file.path];
                    if (JSON.stringify(bytes) !== JSON.stringify(e.file.bytes))
                        throw Error(
                            `TS ${run.runtime} wrote ${JSON.stringify(bytes)}, expected ${JSON.stringify(e.file.bytes)}`,
                        );
                }
            }
        } finally {
            build.cleanup();
        }
        return;
    }
    if (name === 'wasm') {
        const lines = (e.stdin ?? '').split('\n');
        let next = 0;
        const { bytes } = compileWasmSource(source, {
            serviceBindings: bindings,
            maxMemoryPages: e.maxMemoryPages,
        });
        const run = runWasm(bytes, { stdin: () => lines[next++] ?? '' });
        const actual = JSON.stringify(canonical(run.results));
        const wanted = JSON.stringify(canonical([expected]));
        if (actual !== wanted) throw Error(`Wasm results ${actual}, expected ${wanted}`);
        if (run.output !== output)
            throw Error(
                `Wasm output ${JSON.stringify(run.output)}, expected ${JSON.stringify(output)}`,
            );
        return;
    }
    const { code } = compileSource(source, {
        target: targetFor(name),
        serviceBindings: bindings,
    });
    const options = { target: targetFor(name), expected: [expected], stdin: e.stdin, output };
    if (name === 'go') await buildAndRunGo(code, options);
    else
        for (const build of [{ sanitize: true }, { optimize: true }])
            await buildAndRun(code, { compiler: 'clang', ...build, ...options });
}
