// Stage 2 phase 3 of the direct Wasm platform integration: the generated guest codecs
// (`bridge_size_N` / `bridge_write_N` / `bridge_read_N`) and checked errors with payloads.
// Hand-written Laminar modules run on the real emitted binary through a small test loader that
// mirrors the generated one, with optimization off and on.
import { afterAll, describe, expect, it } from 'bun:test';
import {
    cpSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    writeFileSync,
    statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildArtifact, prepareProject } from '@/src/platform-project.ts';
import { runArtifact } from '@/src/boundary/index.ts';
import { buildBoundaryFixture, type BuildBoundaryFixtureInput } from '@/test/boundary/fixture.ts';
import { planWasmBoundary } from '@/src/backends/wasm/boundary.ts';
import type { ValidatedBoundary } from '@/src/boundary/index.ts';
import { wasmTarget } from '@/src/backend/target.ts';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { emitWasm } from '@/src/backends/wasm/emit.ts';
import { generateWasmLoader } from '@/src/backends/wasm/loader.ts';
import {
    BRIDGE_VERSION,
    MAX_BRIDGE_FRAME_BYTES,
    readArgumentFrame,
    readOutcomeFrame,
    readWireValue,
    writeArgumentFrame,
    writeErrorOutcomeFrame,
    writeOutcomeFrame,
    type WasmBoundary,
    type WasmWireRecord,
    type WireJsValue,
} from '@/src/backends/wasm/bridge.ts';
import { boundaryEffectAliases } from '../boundary/helpers.ts';

type WasmPlan = {
    readonly concrete: Parameters<typeof emitWasm>[0];
    readonly boundary: WasmBoundary;
};

type HostOutcome =
    | { status: 'ok'; value: unknown }
    | { status: 'declared-error'; error: { tag: string; items?: readonly unknown[] } }
    | { status: 'raw'; bytes: Uint8Array };

type HostImpl = (name: string, values: readonly WireJsValue[]) => HostOutcome;

const HOSTED = ['echoRow', 'ints', 'sum', 'pick', 'pair', 'bytes', 'failing', 'note'] as const;

// Emitting is the slow part of a test instance; one compiled module serves every instance of the
// same plan and arena size.
const compiled = new WeakMap<WasmPlan, Map<number | undefined, WebAssembly.Module>>();
function compile(plan: WasmPlan, maxMemoryPages: number | undefined): WebAssembly.Module {
    const byPages = compiled.get(plan) ?? new Map<number | undefined, WebAssembly.Module>();
    compiled.set(plan, byPages);
    let module = byPages.get(maxMemoryPages);
    if (!module) {
        module = new WebAssembly.Module(
            emitWasm(plan.concrete, { boundary: plan.boundary, maxMemoryPages }),
        );
        byPages.set(maxMemoryPages, module);
    }
    return module;
}

function instantiate(
    plan: WasmPlan,
    host: HostImpl,
    maxMemoryPages?: number,
    hosted: readonly string[] = HOSTED,
) {
    const module = compile(plan, maxMemoryPages);
    let instance!: WebAssembly.Instance;
    let memory!: WebAssembly.Memory;
    let trapCode: number | undefined;
    const allocate = (size: number): number =>
        (instance.exports.allocate as (size: number) => number)(size);
    const region = (ptr: number, length: number): Uint8Array =>
        new Uint8Array(memory.buffer, ptr, length);
    const text = (ptr: number, length: number): string =>
        new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(region(ptr, length));
    const string = (value: string): number => {
        const encoded = new TextEncoder().encode(value);
        const ptr = allocate(Math.max(encoded.length, 1));
        region(ptr, encoded.length).set(encoded);
        return ptr;
    };
    const hostCall = (operationId: number, argsPtr: number, argsLen: number): number => {
        const hostPlan = plan.boundary.hosts[operationId];
        if (!hostPlan) throw new Error(`bridge: unknown operation ${operationId}`);
        const values = readArgumentFrame(
            hostPlan.parameters,
            new DataView(memory.buffer),
            argsPtr,
            argsPtr + argsLen,
            plan.boundary,
        );
        const outcome = host(hosted[operationId]!, values);
        let response: Uint8Array;
        if (outcome.status === 'ok')
            response = writeOutcomeFrame(hostPlan.result, outcome.value, plan.boundary);
        else if (outcome.status === 'declared-error')
            response = writeErrorOutcomeFrame(hostPlan.errors!, outcome.error, plan.boundary);
        else response = outcome.bytes;
        (instance.exports.scratch_reset as () => void)();
        const ptr = (instance.exports.scratch_allocate as (size: number) => number)(
            response.length,
        );
        region(ptr, response.length).set(response);
        return ptr;
    };
    const imports = {
        laminar: {
            print_number: () => {},
            print_int: () => {},
            print_word: () => {},
            print_char: () => {},
            print_string: () => {},
            write_string: () => {},
            string_equal: (p: number, n: number, q: number, m: number) =>
                Number(text(p, n) === text(q, m)),
            format_number: () => string(''),
            format_int: () => string(''),
            format_word: () => string(''),
            format_char: () => string(''),
            quote_string: (p: number, n: number) => string(JSON.stringify(text(p, n))),
            remainder: (a: number, b: number) => a % b,
            putchar: () => {},
            trap: (code: number) => {
                trapCode = code;
            },
        },
        laminar_host: { host_call: hostCall },
    };
    instance = new WebAssembly.Instance(module, imports);
    memory = instance.exports.memory as WebAssembly.Memory;
    expect((instance.exports.bridge_version as WebAssembly.Global).value).toBe(BRIDGE_VERSION);
    const index = (symbol: string): number => {
        const found = plan.boundary.entries.findIndex((entry) => entry.symbol === symbol);
        if (found < 0) throw new Error(`no entry ${symbol}`);
        return found;
    };
    const call = (symbol: string, values: readonly unknown[], rawFrame?: Uint8Array) => {
        const n = index(symbol);
        const entry = plan.boundary.entries[n]!;
        (instance.exports.reset as () => void)();
        const frame = rawFrame ?? writeArgumentFrame(entry.parameters, values, plan.boundary);
        const ptr = (instance.exports.scratch_allocate as (size: number) => number)(frame.length);
        region(ptr, frame.length).set(frame);
        const outcomePtr = (instance.exports[`entry_${n}`] as (p: number, n: number) => number)(
            ptr,
            frame.length,
        );
        const outcome = readOutcomeFrame(
            entry.result,
            entry.errors,
            new DataView(memory.buffer),
            outcomePtr,
            undefined,
            plan.boundary,
        );
        // The error global must be clear after every entry, declared error or not.
        (instance.exports.reset as () => void)();
        return outcome;
    };
    const global = (name: string): number =>
        Number((instance.exports[name] as WebAssembly.Global).value) >>> 0;
    const scratch = () => ({
        base: global('scratch_base'),
        capacity: global('scratch_capacity'),
        cursor: global('scratch_cursor'),
        highWater: global('scratch_high_water'),
    });
    // Linear memory never shrinks, so the current size is the peak.
    const pages = (): number => memory.buffer.byteLength / 65536;
    return {
        call,
        lastTrap: () => trapCode,
        pages,
        heap: () => global('heap'),
        scratch,
        exports: instance.exports,
        memory,
        entryIndex: index,
    };
}

function accepted(
    input: Omit<BuildBoundaryFixtureInput, 'profile' | 'target' | 'abiVersion'>,
): ValidatedBoundary {
    const fixture = buildBoundaryFixture({
        ...input,
        profile: 'wasm-direct-node',
        target: wasmTarget(),
        abiVersion: 1,
    });
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation, index) => ({
                operation: operation.id,
                symbol: `host_${index}`,
            })),
            exports: fixture.exports.map((entry, index) => ({
                definition: entry.definition,
                symbol: input.exports[index]?.name ?? `app_${index}`,
            })),
        },
    };
    const result = fixture.validate();
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, undefined, 2));
    return result.value;
}

const ROW = '{name: String, tags: Vector(String), point: {x: Int, y: Float}, ok: Bool}';
const PICK = '[Found(String), Missing]';
const PAIR = '[Pair(String, Int), None]';

const HOST_MODULE = `alias HostError = [Broken(String), Listed(Vector(String)), Plain]
type Lookup = {}
impl Lookup {
    echoRow :: (mut ${ROW}) => mut ${ROW}
    fn echoRow(mut value) { value }
    ints :: (mut Int) => mut Vector(Int)
    fn ints(mut n) { [::] }
    sum :: (mut Vector(Int)) => mut Int
    fn sum(mut values) { 0 }
    pick :: (mut ${PICK}) => mut ${PICK}
    fn pick(mut value) { value }
    pair :: (mut ${PAIR}) => mut ${PAIR}
    fn pair(mut value) { value }
    bytes :: (mut Vector(U8)) => mut Vector(U8)
    fn bytes(mut value) { value }
    failing :: (mut Int) ={HostError}> mut Int
    fn failing(mut n) { n }
    note :: (String) => ()
    fn note(text) { () }
}

echo_row :: (mut ${ROW}) => mut ${ROW}
fn echo_row(mut value) { value }
echo_pick :: (mut ${PICK}) => mut ${PICK}
fn echo_pick(mut value) { value }
echo_pair :: (mut ${PAIR}) => mut ${PAIR}
fn echo_pair(mut value) { value }
echo_bytes :: (mut Vector(U8)) => mut Vector(U8)
fn echo_bytes(mut value) { value }
echo_ints :: (mut Vector(Int)) => mut Vector(Int)
fn echo_ints(mut value) { value }

make_bytes :: (mut Int) => mut Vector(U8)
fn make_bytes(mut n) { Vector.array(n, U8.fromInteger(7)) }
make_ints :: (mut Int) => mut Vector(Int)
fn make_ints(mut n) { Vector.array(n, 1) }

run_row :: (mut ${ROW}) => mut ${ROW}
fn run_row(mut value) { Lookup.echoRow(value) }
run_ints :: (mut Int) => mut Int
fn run_ints(mut n) {
    let mut values = Lookup.ints(n)
    Vector.size(~values)
}
run_sum :: (mut Vector(Int)) => mut Int
fn run_sum(mut values) { Lookup.sum(values) }
run_pick :: (mut ${PICK}) => mut ${PICK}
fn run_pick(mut value) { Lookup.pick(value) }
run_pair :: (mut ${PAIR}) => mut ${PAIR}
fn run_pair(mut value) { Lookup.pair(value) }
run_bytes :: (mut Vector(U8)) => mut Vector(U8)
fn run_bytes(mut value) { Lookup.bytes(value) }
run_indirect :: (mut Int) ={HostError}> mut Int
fn run_indirect(mut n) {
    let mut operation = Lookup.failing
    operation(n)
}
run_caught :: (mut Int) => mut String
fn run_caught(mut n) {
    try {
        let mut value = Lookup.failing(n)
        "fine"
    } catch {
        mut Broken(message) -> message
        Listed(_) -> "listed"
        Plain -> "plain"
    }
}
run_propagate :: (mut Int) ={HostError}> mut Int
fn run_propagate(mut n) { Lookup.failing(n) }
bump :: (mut ~Int) ={HostError}> mut ()
fn bump(mut ~x) {
    let mut next = Lookup.failing(dup(~x))
    x := next
    ()
}
run_cleanup :: (mut Int) => mut Int
fn run_cleanup(mut n) {
    let mut first = try {
        let mut m = n
        bump(~m)
        m
    } catch { _ -> 0 - 1 }
    let mut second = try { Lookup.failing(10) } catch { _ -> 0 - 2 }
    first + second
}
run_many_notes :: (Int, String) => Int
fn run_many_notes(n, text) {
    let operation = Lookup.note
    for i in 0..n {
        operation(text)
    }
    n - n
}
run_two_ints :: (mut Int) => mut Int
fn run_two_ints(mut n) {
    let mut first = Lookup.ints(n)
    let mut second = Lookup.ints(n)
    Vector.size(~first) * 10000 + Vector.size(~second)
}
run_many_failing :: (Int, Int) => Int
fn run_many_failing(n, acc) {
    if n == 0 {
        let mut tail = Lookup.failing(4)
        acc + tail
    } else {
        let mut value = try { Lookup.failing(-1) } catch { _ -> 7 }
        run_many_failing(n - 1, acc + value)
    }
}
`;

const EXPORT_NAMES = [
    'echo_row',
    'echo_pick',
    'echo_pair',
    'echo_bytes',
    'echo_ints',
    'make_bytes',
    'make_ints',
    'run_row',
    'run_ints',
    'run_sum',
    'run_pick',
    'run_pair',
    'run_bytes',
    'run_indirect',
    'run_caught',
    'run_propagate',
    'run_cleanup',
    'run_many_notes',
    'run_two_ints',
    'run_many_failing',
];

const planFor = (optimize: boolean): WasmPlan =>
    planWasmBoundary(
        accepted({
            root: '/main.lm',
            modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': HOST_MODULE },
            operations: HOSTED.map((name) => ({
                module: '/Lookup.lm',
                name: `Lookup.${name}`,
                ownerId: 'fixture',
            })),
            exports: EXPORT_NAMES.map((name) => ({ name })),
            effectAliases: boundaryEffectAliases,
        }),
        { optimization: { optimize } },
    );

const row = {
    name: 'héllo ☃',
    tags: ['a', '', 'bc \u{1F600}'],
    point: { x: -(2n ** 63n), y: -0 },
    ok: true,
};

const failing = (n: bigint): HostOutcome =>
    n === -1n
        ? { status: 'declared-error', error: { tag: 'Plain' } }
        : n === -2n
          ? { status: 'declared-error', error: { tag: 'Broken', items: ['boom ☃'] } }
          : n === -3n
            ? { status: 'declared-error', error: { tag: 'Listed', items: [['x', 'yy']] } }
            : { status: 'ok', value: n + 1n };

const echoHost: HostImpl = (name, values) => {
    switch (name) {
        case 'ints':
            return {
                status: 'ok',
                value: Array.from({ length: Number(values[0]) }, (_, n) => BigInt(n)),
            };
        case 'sum':
            return {
                status: 'ok',
                value: (values[0] as bigint[]).reduce((total, n) => total + n, 0n),
            };
        case 'failing':
            return failing(values[0] as bigint);
        case 'note':
            return { status: 'ok', value: null };
        default:
            return { status: 'ok', value: values[0] };
    }
};

for (const optimize of [false, true]) {
    describe(`wasm-direct-node compound data (optimize ${optimize})`, () => {
        const plan = planFor(optimize);
        const make = (host: HostImpl = echoHost) => instantiate(plan, host);

        it('plans compound wire types with concrete layouts', () => {
            const entry = plan.boundary.entries.find((e) => e.symbol === 'echo_row')!;
            expect(entry.result.tag).toBe('record');
            const propagate = plan.boundary.entries.find((e) => e.symbol === 'run_propagate')!;
            expect(propagate.errors?.cases.map((c) => c.name)).toEqual([
                'Broken',
                'Listed',
                'Plain',
            ]);
        });

        it('echoes a nested record through an entry and through a hosted call', () => {
            const loader = make();
            expect(loader.call('echo_row', [row])).toEqual({ status: 0, value: row });
            expect(loader.call('run_row', [row])).toEqual({ status: 0, value: row });
            // The arena is reset between calls; the same instance serves a second round.
            const other = { ...row, tags: [], ok: false };
            expect(loader.call('run_row', [other])).toEqual({ status: 0, value: other });
        });

        it('sums and returns Vector(Int) values and bytes', () => {
            const loader = make();
            expect(loader.call('echo_ints', [[1n, -2n, 3n]])).toEqual({
                status: 0,
                value: [1n, -2n, 3n],
            });
            expect(loader.call('echo_ints', [[]])).toEqual({ status: 0, value: [] });
            expect(loader.call('run_sum', [[1n, 2n, 3n, 4n]])).toEqual({ status: 0, value: 10n });
            expect(loader.call('run_ints', [5n])).toEqual({ status: 0, value: 5n });
            const bytes = new Uint8Array([0, 1, 254, 255]);
            expect(loader.call('echo_bytes', [bytes])).toEqual({ status: 0, value: bytes });
            expect(loader.call('run_bytes', [bytes])).toEqual({ status: 0, value: bytes });
        });

        it('round-trips a union with and without payloads', () => {
            const loader = make();
            const found = { tag: 'Found', items: ['yes ☃'] };
            const missing = { tag: 'Missing' };
            expect(loader.call('echo_pick', [found])).toEqual({ status: 0, value: found });
            expect(loader.call('echo_pick', [missing])).toEqual({ status: 0, value: missing });
            expect(loader.call('run_pick', [found])).toEqual({ status: 0, value: found });
            expect(loader.call('run_pick', [missing])).toEqual({ status: 0, value: missing });
            // Several positional payloads travel as the tuple record.
            const pair = { tag: 'Pair', items: ['key', 7n] };
            expect(loader.call('echo_pair', [pair])).toEqual({ status: 0, value: pair });
            expect(loader.call('run_pair', [pair])).toEqual({ status: 0, value: pair });
            expect(loader.call('run_pair', [{ tag: 'None' }])).toEqual({
                status: 0,
                value: { tag: 'None' },
            });
        });

        it('services a hosted call made through a function value', () => {
            const seen: bigint[] = [];
            const loader = make((name, values) => {
                if (name === 'failing') seen.push(values[0] as bigint);
                return echoHost(name, values);
            });
            expect(loader.call('run_indirect', [41n])).toEqual({ status: 0, value: 42n });
            expect(seen).toEqual([41n]);
        });

        it('catches a payload error in the program', () => {
            const loader = make();
            expect(loader.call('run_caught', [4n])).toEqual({ status: 0, value: 'fine' });
            expect(loader.call('run_caught', [-1n])).toEqual({ status: 0, value: 'plain' });
            expect(loader.call('run_caught', [-2n])).toEqual({ status: 0, value: 'boom ☃' });
            expect(loader.call('run_caught', [-3n])).toEqual({ status: 0, value: 'listed' });
        });

        it('propagates a payload error out of an entry as a declared error', () => {
            const loader = make();
            expect(loader.call('run_propagate', [1n])).toEqual({ status: 0, value: 2n });
            expect(loader.call('run_propagate', [-1n])).toEqual({
                status: 1,
                error: { tag: 'Plain' },
            });
            expect(loader.call('run_propagate', [-2n])).toEqual({
                status: 1,
                error: { tag: 'Broken', items: ['boom ☃'] },
            });
            expect(loader.call('run_propagate', [-3n])).toEqual({
                status: 1,
                error: { tag: 'Listed', items: [['x', 'yy']] },
            });
            // A declared error finishes the instance normally: it keeps serving entries.
            expect(loader.call('run_propagate', [9n])).toEqual({ status: 0, value: 10n });
            expect(loader.call('run_indirect', [-2n])).toEqual({
                status: 1,
                error: { tag: 'Broken', items: ['boom ☃'] },
            });
        });

        it('unwinds and restores after a hosted payload error', () => {
            const loader = make();
            // The failing update restores `m`, the handler runs, and a later hosted call works.
            expect(loader.call('run_cleanup', [-2n])).toEqual({ status: 0, value: 10n });
            expect(loader.call('run_cleanup', [4n])).toEqual({ status: 0, value: 16n });
        });

        it('reuses one scratch frame across many host calls without moving the arena', () => {
            let loader!: ReturnType<typeof instantiate>;
            const heaps: number[] = [];
            let noteCalls = 0;
            loader = instantiate(plan, (name, values) => {
                if (name === 'note') {
                    noteCalls++;
                    heaps.push(loader.heap());
                    return { status: 'ok', value: null };
                }
                return echoHost(name, values);
            });
            const text = '0123456789abcdef0123456789abcdef';
            expect(loader.call('run_many_notes', [2000n, text])).toEqual({ status: 0, value: 0n });
            expect(noteCalls).toBe(2000);
            // Every host crossing sees the same arena heap: frames did not allocate there. With
            // optimization off the callable value itself is materialized per invocation, so the
            // frame isolation assertion is meaningful on the optimized lowering.
            if (optimize) expect(new Set(heaps).size).toBe(1);
            const note = plan.boundary.hosts[HOSTED.indexOf('note')]!;
            const entry = plan.boundary.entries.find((e) => e.symbol === 'run_many_notes')!;
            const frames = [
                writeArgumentFrame(entry.parameters, [2000n, text], plan.boundary).length,
                writeOutcomeFrame(entry.result, 0n, plan.boundary).length,
                writeArgumentFrame(note.parameters, [text], plan.boundary).length,
                writeOutcomeFrame(note.result, null, plan.boundary).length,
            ];
            const scratch = loader.scratch();
            expect(scratch.highWater).toBe(Math.max(...frames));
            expect(scratch.capacity).toBeGreaterThanOrEqual(scratch.highWater);
            expect(scratch.cursor).toBe(scratch.base);
        });

        it('decodes large host responses into live arena values before resetting scratch', () => {
            const loader = make();
            const n = 500n;
            expect(loader.call('run_two_ints', [n])).toEqual({
                status: 0,
                value: 5_000_500n,
            });
            const ints = plan.boundary.hosts[HOSTED.indexOf('ints')]!;
            const entry = plan.boundary.entries.find((e) => e.symbol === 'run_two_ints')!;
            const values = Array.from({ length: Number(n) }, (_, k) => BigInt(k));
            const response = writeOutcomeFrame(ints.result, values, plan.boundary);
            const scratch = loader.scratch();
            expect(scratch.highWater).toBe(
                Math.max(
                    writeArgumentFrame(entry.parameters, [n], plan.boundary).length,
                    writeOutcomeFrame(entry.result, 5_000_500n, plan.boundary).length,
                    writeArgumentFrame(ints.parameters, [n], plan.boundary).length,
                    response.length,
                ),
            );
        });

        it('resets scratch around caught declared errors and continues in one entry', () => {
            const loader = make();
            expect(loader.call('run_many_failing', [50n, 0n])).toEqual({
                status: 0,
                value: 355n,
            });
            const failingHost = plan.boundary.hosts[HOSTED.indexOf('failing')]!;
            const entry = plan.boundary.entries.find((e) => e.symbol === 'run_many_failing')!;
            const errorFrame = writeErrorOutcomeFrame(
                failingHost.errors!,
                { tag: 'Plain' },
                plan.boundary,
            );
            const okFrame = writeOutcomeFrame(failingHost.result, 5n, plan.boundary);
            const scratch = loader.scratch();
            expect(scratch.highWater).toBe(
                Math.max(
                    writeArgumentFrame(entry.parameters, [50n, 0n], plan.boundary).length,
                    writeOutcomeFrame(entry.result, 355n, plan.boundary).length,
                    writeArgumentFrame(failingHost.parameters, [-1n], plan.boundary).length,
                    errorFrame.length,
                    okFrame.length,
                ),
            );
            expect(scratch.cursor).toBe(scratch.base);
        });

        it('reads an output frame from scratch after the entry returns', () => {
            const loader = make();
            const n = loader.entryIndex('echo_row');
            const entry = plan.boundary.entries[n]!;
            const frame = writeArgumentFrame(entry.parameters, [row], plan.boundary);
            (loader.exports.reset as () => void)();
            const ptr = (loader.exports.scratch_allocate as (size: number) => number)(frame.length);
            new Uint8Array(loader.memory.buffer, ptr, frame.length).set(frame);
            const outcomePtr = (loader.exports[`entry_${n}`] as (p: number, len: number) => number)(
                ptr,
                frame.length,
            );
            const scratch = loader.scratch();
            expect(outcomePtr).toBe(scratch.base);
            const outcome = readOutcomeFrame(
                entry.result,
                entry.errors,
                new DataView(loader.memory.buffer),
                outcomePtr,
                undefined,
                plan.boundary,
            );
            expect(outcome).toEqual({ status: 0, value: row });
            const payloadLength = new DataView(loader.memory.buffer).getUint32(outcomePtr, true);
            const outputLength = 8 + payloadLength;
            expect(scratch.cursor).toBe(scratch.base + ((outputLength + 7) & ~7));
            expect(scratch.highWater).toBe(Math.max(frame.length, outputLength));
            (loader.exports.reset as () => void)();
            expect(loader.call('echo_row', [row])).toEqual({ status: 0, value: row });
        });

        it('traps 7 on malformed compound host responses', () => {
            const frame = (status: number, payload: number[]): HostOutcome => ({
                status: 'raw',
                bytes: new Uint8Array([payload.length, 0, 0, 0, status, 0, 0, 0, ...payload]),
            });
            const cases: [string, unknown[], HostOutcome][] = [
                // Unknown union discriminator in an ok result.
                ['run_pick', [{ tag: 'Missing' }], frame(0, [99, 0, 0, 0])],
                // A vector whose claimed count cannot fit its frame.
                ['run_ints', [1n], frame(0, [232, 3, 0, 0])],
                // An unknown discriminator in a declared error row.
                ['run_propagate', [1n], frame(1, [99, 0, 0, 0])],
                // Trailing bytes after a complete value.
                ['run_sum', [[1n]], frame(0, [0, 0, 0, 0, 0, 0, 0, 0, 1])],
                // A string whose length overruns the frame.
                ['run_row', [row], frame(0, [255, 255, 0, 0])],
            ];
            for (const [symbol, args, response] of cases) {
                const loader = make(() => response);
                expect(() => loader.call(symbol, args)).toThrow();
                expect(loader.lastTrap()).toBe(7);
            }
        });

        it('traps 8 (not 7) on an oversized outcome payload', () => {
            const length = MAX_BRIDGE_FRAME_BYTES + 1;
            const header = new Uint8Array(8);
            new DataView(header.buffer).setUint32(0, length, true);
            const loader = make(() => ({ status: 'raw', bytes: header }));
            expect(() => loader.call('run_sum', [[1n]])).toThrow();
            expect(loader.lastTrap()).toBe(8);
        });

        describe('memory and limits', () => {
            // Inline Vector(U8) storage is packed bytes: about 3 arena bytes per payload byte
            // through an entry and about 5 through a hosted call, so the 16 MiB default holds
            // several MiB; the larger cases raise `maxMemoryPages`.
            for (const size of [0, 1, 64 * 1024, 1024 * 1024 - 5])
                it(`round trips Vector(U8) of ${size} bytes through entries and a hosted call`, () => {
                    const loader = instantiate(plan, echoHost, 2048);
                    const bytes = Uint8Array.from({ length: size }, (_, n) => (n * 7) & 255);
                    expect(loader.call('echo_bytes', [bytes])).toEqual({ status: 0, value: bytes });
                    expect(loader.call('run_bytes', [bytes])).toEqual({ status: 0, value: bytes });
                    // The arena is reset per call, so peak pages stay bounded after repeats.
                    const peak = loader.pages();
                    loader.call('run_bytes', [bytes]);
                    expect(loader.pages()).toBe(peak);
                });

            it('exhausts the default arena on an 8 MiB payload (trap 1)', () => {
                const loader = make();
                const bytes = new Uint8Array(8 * 1024 * 1024);
                expect(() => loader.call('echo_bytes', [bytes])).toThrow();
                expect(loader.lastTrap()).toBe(1);
                // 256 KiB still fits through a hosted call within the default.
                const fits = make();
                const small = new Uint8Array(256 * 1024).fill(3);
                expect(fits.call('run_bytes', [small])).toEqual({ status: 0, value: small });
                expect(fits.pages()).toBeLessThanOrEqual(256);
            });

            it('grows linear memory for a large result and keeps serving', () => {
                const loader = make();
                const before = loader.pages();
                const result = loader.call('make_bytes', [200_000n]);
                expect(result.status).toBe(0);
                expect((result as { value: Uint8Array }).value.length).toBe(200_000);
                expect((result as { value: Uint8Array }).value.every((b) => b === 7)).toBe(true);
                expect(loader.pages()).toBeGreaterThan(before);
                expect(loader.call('make_bytes', [3n])).toEqual({
                    status: 0,
                    value: new Uint8Array([7, 7, 7]),
                });
            });

            it('exhausts a small arena with trap 1, not an invalid value', () => {
                const loader = instantiate(plan, echoHost, 4);
                expect(loader.call('make_bytes', [10n])).toEqual({
                    status: 0,
                    value: new Uint8Array(10).fill(7),
                });
                expect(() => loader.call('make_bytes', [1_000_000n])).toThrow();
                expect(loader.lastTrap()).toBe(1);
                expect(loader.pages()).toBeLessThanOrEqual(4);
            });

            it('traps 8 when an encoded result is just over the frame cap', () => {
                // Vector(Int) encodes as a u32 count plus 8 bytes per element.
                const over = BigInt(Math.floor((MAX_BRIDGE_FRAME_BYTES - 4) / 8) + 1);
                const loader = instantiate(plan, echoHost, 32767);
                expect(() => loader.call('make_ints', [over])).toThrow();
                expect(loader.lastTrap()).toBe(8);
            }, 60_000);
        });
    });
}

// Stage 3 phase 5: `List(t)` crosses as the same wire list as `Vector(t)`; the guest converts the
// prelude nil/cons chain with loops, so length never costs stack.
const LIST_ROW = '{id: Int, name: String}';
const LIST_FOUND = '[Found(List(String)), Missing]';
const LIST_HOSTED = ['rows', 'total', 'found', 'failing'] as const;
const LIST_EXPORTS = [
    'echo_ints',
    'echo_rows',
    'echo_grid',
    'echo_found',
    'echo_mixed',
    'echo_units',
    'make_list',
    'sum_list',
    'run_rows',
    'run_total',
    'run_found',
    'run_failing',
];

const LIST_MODULE = `alias HostError = [Broken(String), Listed(Vector(String))]
type Lookup = {}
impl Lookup {
    rows :: (mut Int) => mut List(${LIST_ROW})
    fn rows(mut n) { [] }
    total :: (mut List(Int)) => mut Int
    fn total(mut values) { 0 }
    found :: (mut ${LIST_FOUND}) => mut ${LIST_FOUND}
    fn found(mut value) { value }
    failing :: (mut Int) ={HostError}> mut List(Int)
    fn failing(mut n) { [] }
}

echo_ints :: (mut List(Int)) => mut List(Int)
fn echo_ints(mut values) { values }
echo_rows :: (mut List(${LIST_ROW})) => mut List(${LIST_ROW})
fn echo_rows(mut values) { values }
echo_grid :: (mut List(List(Int))) => mut List(List(Int))
fn echo_grid(mut values) { values }
echo_found :: (mut List(${LIST_FOUND})) => mut List(${LIST_FOUND})
fn echo_found(mut values) { values }
echo_mixed :: (mut List(Vector(U8)), mut List(U8)) => mut List(Vector(U8))
fn echo_mixed(mut a, mut b) { a }
echo_units :: (mut List(())) => mut List(())
fn echo_units(mut values) { values }

build :: (mut Int, mut List(Int)) => mut List(Int)
fn build(mut n, mut acc) {
    if (!n == 0) { acc } else { build(!n - 1, [!n, ...acc]) }
}
make_list :: (mut Int) => mut List(Int)
fn make_list(mut n) { build(n, []) }
sum_acc :: (mut List(Int), mut Int) => mut Int
fn sum_acc(mut xs, mut acc) {
    match xs {
        [] -> acc
        mut [head, ...tail] -> sum_acc(tail, acc + head)
    }
}
sum_list :: (mut List(Int)) => mut Int
fn sum_list(mut values) { sum_acc(values, 0) }

run_rows :: (mut Int) => mut List(${LIST_ROW})
fn run_rows(mut n) { Lookup.rows(n) }
run_total :: (mut List(Int)) => mut Int
fn run_total(mut values) { Lookup.total(values) }
run_found :: (mut ${LIST_FOUND}) => mut ${LIST_FOUND}
fn run_found(mut value) { Lookup.found(value) }
run_failing :: (mut Int) ={HostError}> mut List(Int)
fn run_failing(mut n) { Lookup.failing(n) }
`;

const listPlanFor = (optimize: boolean): WasmPlan =>
    planWasmBoundary(
        accepted({
            root: '/main.lm',
            modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': LIST_MODULE },
            operations: LIST_HOSTED.map((name) => ({
                module: '/Lookup.lm',
                name: `Lookup.${name}`,
                ownerId: 'fixture',
            })),
            exports: LIST_EXPORTS.map((name) => ({ name })),
            effectAliases: boundaryEffectAliases,
        }),
        { optimization: { optimize } },
    );

const intsFrom = (n: number): bigint[] => Array.from({ length: n }, (_, k) => BigInt(k + 1));
const listRows = (n: number) =>
    Array.from({ length: n }, (_, k) => ({ id: BigInt(k), name: `row ${k} ☃` }));

const listHost: HostImpl = (name, values) => {
    switch (name) {
        case 'rows':
            return { status: 'ok', value: listRows(Number(values[0])) };
        case 'total':
            return { status: 'ok', value: (values[0] as bigint[]).reduce((a, n) => a + n, 0n) };
        case 'failing':
            return values[0] === -1n
                ? { status: 'declared-error', error: { tag: 'Listed', items: [['a', 'b']] } }
                : { status: 'ok', value: intsFrom(Number(values[0])) };
        default:
            return { status: 'ok', value: values[0] };
    }
};

for (const optimize of [false, true]) {
    describe(`wasm-direct-node List(t) (optimize ${optimize})`, () => {
        const plan = listPlanFor(optimize);
        const make = (host: HostImpl = listHost, pages?: number) =>
            instantiate(plan, host, pages, LIST_HOSTED);

        it('plans a List as a list-container wire vector over the nil/cons union layout', () => {
            const entry = plan.boundary.entries.find((e) => e.symbol === 'echo_ints')!;
            const wire = entry.parameters[0]!;
            expect(wire).toMatchObject({ tag: 'vector', container: 'list' });
            expect(entry.result).toMatchObject({ tag: 'vector', container: 'list' });
            const mixed = plan.boundary.entries.find((e) => e.symbol === 'echo_mixed')!;
            // `Vector(U8)` stays bytes; `List(U8)` is a list of u8 scalars.
            expect(mixed.parameters[0]).toMatchObject({
                tag: 'vector',
                container: 'list',
                element: { tag: 'bytes' },
            });
            expect(mixed.parameters[1]).toMatchObject({
                tag: 'vector',
                container: 'list',
                element: { tag: 'scalar', scalar: 'u8' },
            });
        });

        it('round-trips lists of scalars, records, unions, bytes and lists', () => {
            const loader = make();
            for (const ints of [[], [1n], intsFrom(5)])
                expect(loader.call('echo_ints', [ints])).toEqual({ status: 0, value: ints });
            const rows = listRows(4);
            expect(loader.call('echo_rows', [rows])).toEqual({ status: 0, value: rows });
            expect(loader.call('echo_rows', [[]])).toEqual({ status: 0, value: [] });
            const grid = [[1n, 2n], [], [3n], intsFrom(3)];
            expect(loader.call('echo_grid', [grid])).toEqual({ status: 0, value: grid });
            expect(loader.call('echo_grid', [[[]]])).toEqual({ status: 0, value: [[]] });
            const found: WireJsValue[] = [
                { tag: 'Found', items: [['x', 'yy', '']] },
                { tag: 'Missing' },
                { tag: 'Found', items: [[]] },
            ];
            expect(loader.call('echo_found', [found])).toEqual({ status: 0, value: found });
            const bytes = [new Uint8Array([0, 255]), new Uint8Array(0), new Uint8Array([7])];
            expect(loader.call('echo_mixed', [bytes, [1, 2, 3]])).toEqual({
                status: 0,
                value: bytes,
            });
            // Zero-width elements keep their count.
            expect(loader.call('echo_units', [[null, null, null]])).toEqual({
                status: 0,
                value: [null, null, null],
            });
        });

        it('keeps the order of a guest-built list and consumes a host list in the guest', () => {
            const loader = make();
            expect(loader.call('make_list', [4n])).toEqual({
                status: 0,
                value: [1n, 2n, 3n, 4n],
            });
            expect(loader.call('make_list', [0n])).toEqual({ status: 0, value: [] });
            expect(loader.call('sum_list', [intsFrom(100)])).toEqual({ status: 0, value: 5050n });
        });

        it('crosses a list through hosted calls in both directions', () => {
            const loader = make();
            expect(loader.call('run_rows', [3n])).toEqual({ status: 0, value: listRows(3) });
            expect(loader.call('run_rows', [0n])).toEqual({ status: 0, value: [] });
            expect(loader.call('run_total', [intsFrom(10)])).toEqual({ status: 0, value: 55n });
            expect(loader.call('run_total', [[]])).toEqual({ status: 0, value: 0n });
            const found = { tag: 'Found', items: [['a', 'b']] };
            expect(loader.call('run_found', [found])).toEqual({ status: 0, value: found });
            expect(loader.call('run_failing', [3n])).toEqual({ status: 0, value: intsFrom(3) });
            expect(loader.call('run_failing', [-1n])).toEqual({
                status: 1,
                error: { tag: 'Listed', items: [['a', 'b']] },
            });
        });

        describe('size', () => {
            const LARGE = 200_000;
            it(`round-trips a ${LARGE}-element List(Int) with no stack growth`, () => {
                const loader = make(listHost, 4096);
                const ints = intsFrom(LARGE);
                expect(loader.call('echo_ints', [ints])).toEqual({ status: 0, value: ints });
                const built = loader.call('make_list', [BigInt(LARGE)]) as unknown as {
                    value: bigint[];
                };
                expect(built.value.length).toBe(LARGE);
                expect(built.value[0]).toBe(1n);
                expect(built.value[LARGE - 1]).toBe(BigInt(LARGE));
                // Through a hosted call (the guest encodes the argument and decodes the result).
                expect(loader.call('run_total', [ints])).toEqual({
                    status: 0,
                    value: (BigInt(LARGE) * BigInt(LARGE + 1)) / 2n,
                });
                // The arena resets per entry, so repeats do not raise the peak.
                const peak = loader.pages();
                loader.call('echo_ints', [ints]);
                loader.call('run_total', [ints]);
                expect(loader.pages()).toBe(peak);
                // Measured peak: about 520 arena bytes per element with the optimizer off and 265 on.
                expect((peak * 65536) / LARGE).toBeLessThan(600);
            });

            it('exhausts a small arena with trap 1', () => {
                const loader = make(listHost, 8);
                expect(() => loader.call('echo_ints', [intsFrom(200_000)])).toThrow();
                expect(loader.lastTrap()).toBe(1);
            });
        });

        describe('corrupted frames', () => {
            const frame = (status: number, payload: number[]): HostOutcome => ({
                status: 'raw',
                bytes: new Uint8Array([payload.length, 0, 0, 0, status, 0, 0, 0, ...payload]),
            });
            const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];
            it('traps 7 when a host list claims more elements than the frame holds', () => {
                const cases: HostOutcome[] = [
                    frame(0, u32(1000)),
                    frame(0, u32(0xffffffff)),
                    // Two elements claimed, one present.
                    frame(0, [...u32(2), ...u32(1), ...u32(0), ...u32(7), ...u32(0)]),
                    // Trailing bytes after a complete list.
                    frame(0, [...u32(0), 1]),
                ];
                for (const response of cases) {
                    const loader = make(() => response);
                    expect(() => loader.call('run_rows', [1n])).toThrow();
                    expect(loader.lastTrap()).toBe(7);
                }
            });

            it('traps 7 when an entry argument list claims more elements than the frame holds', () => {
                const loader = make();
                const lies = new Uint8Array([...u32(5), ...u32(0), ...u32(0)]);
                expect(() => loader.call('echo_ints', [], lies)).toThrow();
                expect(loader.lastTrap()).toBe(7);
            });

            it('a nested list whose inner count lies is trap 7', () => {
                const loader = make();
                // One row, whose id is 1 and whose name claims 99 bytes in a 4-byte tail.
                const bytes = new Uint8Array([...u32(1), 1, 0, 0, 0, 0, 0, 0, 0, ...u32(99)]);
                expect(() => loader.call('echo_rows', [], bytes)).toThrow();
                expect(loader.lastTrap()).toBe(7);
            });
        });
    });
}

// Stage 3 phase 6 step 1: nominal records and non-recursive nominal sums. A nominal record is a
// one-case union box around its field tuple in the guest; on the wire and in JS it is a plain
// object keyed by field name (the declaration, not the layout, decides the shape). A nominal sum is
// an ordinary `{ tag, items }` union.
const NOMINAL_HOSTED = ['reflect', 'failing'] as const;
const NOMINAL_EXPORTS = [
    'echo_point',
    'echo_one',
    'echo_unit',
    'echo_shape',
    'echo_boxed',
    'echo_solo',
    'echo_pair_in_list',
    'shift',
    'make_boxed',
    'run_reflect',
    'run_failing',
];
const NOMINAL_MODULE = `alias HostError = [Bad(Lookup.Point), Plain]
type Lookup = {}
impl Lookup {
    type Point = {x: Int, y: Int}
    type One = {only: String}
    type Unit = {}
    type Shape = [Circle(Int), Rect(Point, Point), Empty]
    type Solo = [Only(Int)]
    type Boxed = {point: Point, shape: Shape, names: List(One), unit: Unit, solo: Solo}
    reflect :: (mut Boxed) => mut Boxed
    fn reflect(mut value) { value }
    failing :: (mut Int) ={HostError}> mut Point
    fn failing(mut n) { Point.{x: dup(~n), y: n} }
}

echo_point :: (mut Lookup.Point) => mut Lookup.Point
fn echo_point(mut value) { value }
echo_one :: (mut Lookup.One) => mut Lookup.One
fn echo_one(mut value) { value }
echo_unit :: (mut Lookup.Unit) => mut Lookup.Unit
fn echo_unit(mut value) { value }
echo_shape :: (mut Lookup.Shape) => mut Lookup.Shape
fn echo_shape(mut value) { value }
echo_boxed :: (mut Lookup.Boxed) => mut Lookup.Boxed
fn echo_boxed(mut value) { value }
echo_solo :: (mut Lookup.Solo) => mut Lookup.Solo
fn echo_solo(mut value) { value }
echo_pair_in_list :: (mut List(Lookup.Point)) => mut List(Lookup.Point)
fn echo_pair_in_list(mut values) { values }
shift :: (mut Lookup.Point) => mut Lookup.Point
fn shift(mut p) { Lookup.Point.{x: p.x + 1, y: p.y + 2} }
make_boxed :: (mut Int) => mut Lookup.Boxed
fn make_boxed(mut n) {
    Lookup.Boxed.{
        point: Lookup.Point.{x: dup(~n), y: 0 - dup(~n)},
        shape: Lookup.Shape.Rect(Lookup.Point.{x: 1, y: 2}, Lookup.Point.{x: 3, y: 4}),
        names: [Lookup.One.{only: "a"}, Lookup.One.{only: "b"}],
        unit: {},
        solo: Lookup.Solo.Only(n),
    }
}
run_reflect :: (mut Lookup.Boxed) => mut Lookup.Boxed
fn run_reflect(mut value) { Lookup.reflect(value) }
run_failing :: (mut Int) ={HostError}> mut Lookup.Point
fn run_failing(mut n) { Lookup.failing(n) }
`;

const nominalPlanFor = (optimize: boolean): WasmPlan =>
    planWasmBoundary(
        accepted({
            root: '/main.lm',
            modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': NOMINAL_MODULE },
            operations: NOMINAL_HOSTED.map((name) => ({
                module: '/Lookup.lm',
                name: `Lookup.${name}`,
                ownerId: 'fixture',
            })),
            exports: NOMINAL_EXPORTS.map((name) => ({ name })),
            effectAliases: boundaryEffectAliases,
        }),
        { optimization: { optimize } },
    );

const nominalBoxed = (n: bigint): WireJsValue => ({
    point: { x: n, y: -n },
    shape: {
        tag: 'Rect',
        items: [
            { x: 1n, y: 2n },
            { x: 3n, y: 4n },
        ],
    },
    names: [{ only: 'a' }, { only: 'b' }],
    unit: {},
    solo: { tag: 'Only', items: [n] },
});

const nominalHost: HostImpl = (name, values) => {
    if (name === 'failing') {
        const n = values[0] as bigint;
        if (n === -1n)
            return {
                status: 'declared-error',
                error: { tag: 'Bad', items: [{ x: 7n, y: 8n }] },
            };
        if (n === -2n) return { status: 'declared-error', error: { tag: 'Plain' } };
        return { status: 'ok', value: { x: n + 1n, y: n + 2n } };
    }
    return { status: 'ok', value: values[0] };
};

for (const optimize of [false, true]) {
    describe(`wasm-direct-node nominal records and sums (optimize ${optimize})`, () => {
        const plan = nominalPlanFor(optimize);
        const make = (host: HostImpl = nominalHost) =>
            instantiate(plan, host, undefined, NOMINAL_HOSTED);

        it('plans a nominal record as a record wire type over its one-case union box', () => {
            const point = plan.boundary.entries.find((e) => e.symbol === 'echo_point')!;
            const wire = point.parameters[0] as WasmWireRecord;
            expect(wire.tag).toBe('record');
            expect(wire.nominal).toContain('Lookup.Point');
            expect(wire.fields).toHaveLength(2);
            // A single-case *union* is still a union (`{ tag, items }`), never a record.
            const solo = plan.boundary.entries.find((e) => e.symbol === 'echo_solo')!;
            expect(solo.parameters[0]).toMatchObject({ tag: 'union' });
            expect((solo.parameters[0] as { nominal?: string }).nominal).toBeUndefined();
        });

        it('round-trips nominal records of every arity as plain objects', () => {
            const loader = make();
            const point = { x: -(2n ** 63n), y: 2n ** 63n - 1n };
            expect(loader.call('echo_point', [point])).toEqual({ status: 0, value: point });
            expect(loader.call('echo_one', [{ only: 'héllo ☃' }])).toEqual({
                status: 0,
                value: { only: 'héllo ☃' },
            });
            expect(loader.call('echo_unit', [{}])).toEqual({ status: 0, value: {} });
            expect(loader.call('echo_pair_in_list', [[point, { x: 1n, y: 2n }]])).toEqual({
                status: 0,
                value: [point, { x: 1n, y: 2n }],
            });
            expect(loader.call('echo_pair_in_list', [[]])).toEqual({ status: 0, value: [] });
        });

        it('round-trips nominal sums and a single-case union as { tag, items }', () => {
            const loader = make();
            for (const shape of [
                { tag: 'Circle', items: [5n] },
                {
                    tag: 'Rect',
                    items: [
                        { x: 1n, y: 2n },
                        { x: 3n, y: 4n },
                    ],
                },
                { tag: 'Empty' },
            ] as WireJsValue[])
                expect(loader.call('echo_shape', [shape])).toEqual({ status: 0, value: shape });
            const solo = { tag: 'Only', items: [9n] };
            expect(loader.call('echo_solo', [solo])).toEqual({ status: 0, value: solo });
        });

        it('nests nominal records inside records, unions and lists', () => {
            const loader = make();
            const value = nominalBoxed(5n);
            expect(loader.call('echo_boxed', [value])).toEqual({ status: 0, value });
        });

        it('unboxes a guest-built nominal record and reads one the guest consumed', () => {
            const loader = make();
            expect(loader.call('shift', [{ x: 1n, y: 10n }])).toEqual({
                status: 0,
                value: { x: 2n, y: 12n },
            });
            expect(loader.call('make_boxed', [4n])).toEqual({ status: 0, value: nominalBoxed(4n) });
        });

        it('crosses nominal values through hosted calls and checked-error payloads', () => {
            const loader = make();
            const value = nominalBoxed(3n);
            expect(loader.call('run_reflect', [value])).toEqual({ status: 0, value });
            expect(loader.call('run_failing', [4n])).toEqual({
                status: 0,
                value: { x: 5n, y: 6n },
            });
            expect(loader.call('run_failing', [-1n])).toEqual({
                status: 1,
                error: { tag: 'Bad', items: [{ x: 7n, y: 8n }] },
            });
            expect(loader.call('run_failing', [-2n])).toEqual({
                status: 1,
                error: { tag: 'Plain' },
            });
        });

        it('rejects a record with a missing or extra field in the host codec', () => {
            const loader = make();
            expect(() => loader.call('echo_point', [{ x: 1n }])).toThrow();
            expect(() => loader.call('echo_point', [{ x: 1n, y: 2n, z: 3n }])).toThrow();
        });
    });
}

// Stage 3 phase 6 step 2: recursive nominals are named definitions the guest codec calls by name
// with a level argument. The level cap is LM_WIRE_MAX_DEPTH (see recursive-conformance.test.ts for
// the engine measurements).
const RECURSIVE_HOSTED = ['reflect', 'failing'] as const;
const RECURSIVE_EXPORTS = [
    'echo_tree',
    'echo_chain',
    'echo_mutual',
    'echo_side',
    'echo_msg',
    'echo_view',
    'echo_rose',
    'grow',
    'make_chain',
    'make_tree',
    'run_reflect',
    'run_failing',
];
const RECURSIVE_MODULE = `alias HostError = [Broken(String), Bad(Lookup.Tree)]
type Lookup = {}
impl Lookup {
    type Tree = [Leaf(Int), Branch(List(Tree))]
    type Chain = [End, Link(Int, Chain)]
    type A = [X(Int), Y(B)]
    type B = [Z, W(A)]
    type Msg = [Add(String), Done, Remove(Int)]
    type Node(m) = [Text(String), Column(List(Node(m))), Button(String, m)]
    type Rose = {value: Int, kids: List(Rose)}
    reflect :: (mut Tree) => mut Tree
    fn reflect(mut t) { t }
    failing :: (mut Int) ={HostError}> mut Tree
    fn failing(mut n) { Leaf(n) }
}

echo_tree :: (mut Lookup.Tree) => mut Lookup.Tree
fn echo_tree(mut t) { t }
echo_chain :: (mut Lookup.Chain) => mut Lookup.Chain
fn echo_chain(mut c) { c }
echo_mutual :: (mut Lookup.A) => mut Lookup.A
fn echo_mutual(mut a) { a }
echo_side :: (mut Lookup.B) => mut Lookup.B
fn echo_side(mut b) { b }
echo_msg :: (mut Lookup.Msg) => mut Lookup.Msg
fn echo_msg(mut m) { m }
echo_view :: (mut Lookup.Node(Lookup.Msg)) => mut Lookup.Node(Lookup.Msg)
fn echo_view(mut n) { n }
echo_rose :: (mut Lookup.Rose) => mut Lookup.Rose
fn echo_rose(mut r) { r }
grow :: (mut Lookup.Chain) => mut Lookup.Chain
fn grow(mut c) { Lookup.Chain.Link(0, c) }

build_chain :: (mut Int, mut Lookup.Chain) => mut Lookup.Chain
fn build_chain(mut n, mut acc) {
    if (!n == 0) { acc } else { build_chain(!n - 1, Lookup.Chain.Link(!n, acc)) }
}
make_chain :: (mut Int) => mut Lookup.Chain
fn make_chain(mut n) { build_chain(n, Lookup.Chain.End) }
build_tree :: (mut Int, mut Lookup.Tree) => mut Lookup.Tree
fn build_tree(mut n, mut acc) {
    if (!n == 0) { acc } else { build_tree(!n - 1, Lookup.Tree.Branch([acc])) }
}
make_tree :: (mut Int) => mut Lookup.Tree
fn make_tree(mut n) { build_tree(n, Lookup.Tree.Leaf(7)) }

run_reflect :: (mut Lookup.Tree) => mut Lookup.Tree
fn run_reflect(mut t) { Lookup.reflect(t) }
run_failing :: (mut Int) ={HostError}> mut Lookup.Tree
fn run_failing(mut n) { Lookup.failing(n) }
`;

const recursivePlanFor = (optimize: boolean, maxDepth?: number): WasmPlan =>
    planWasmBoundary(
        accepted({
            root: '/main.lm',
            modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': RECURSIVE_MODULE },
            operations: RECURSIVE_HOSTED.map((name) => ({
                module: '/Lookup.lm',
                name: `Lookup.${name}`,
                ownerId: 'fixture',
            })),
            exports: RECURSIVE_EXPORTS.map((name) => ({ name })),
            effectAliases: boundaryEffectAliases,
        }),
        { optimization: { optimize }, ...(maxDepth === undefined ? {} : { maxDepth }) },
    );

const leaf = (n: bigint): WireJsValue => ({ tag: 'Leaf', items: [n] });
const branch = (kids: WireJsValue[]): WireJsValue => ({ tag: 'Branch', items: [kids] });
/** `branches` nested single-child branches around `bottom`; built in a loop, never recursively. */
const nestedBranches = (branches: number, bottom: WireJsValue): WireJsValue => {
    let tree = bottom;
    for (let n = 0; n < branches; n++) tree = branch([tree]);
    return tree;
};
const chainOf = (links: number): WireJsValue => {
    let chain: WireJsValue = { tag: 'End' };
    for (let n = links; n >= 1; n--) chain = { tag: 'Link', items: [BigInt(n), chain] };
    return chain;
};

const recursiveHost: HostImpl = (name, values) => {
    if (name === 'failing') {
        const n = values[0] as bigint;
        if (n === -1n)
            return {
                status: 'declared-error',
                error: { tag: 'Bad', items: [branch([leaf(1n), branch([])])] },
            };
        if (n === -2n)
            return { status: 'declared-error', error: { tag: 'Broken', items: ['boom'] } };
        return { status: 'ok', value: leaf(n) };
    }
    return { status: 'ok', value: values[0] };
};

for (const optimize of [false, true]) {
    describe(`wasm-direct-node recursive nominals (optimize ${optimize})`, () => {
        const plan = recursivePlanFor(optimize);
        const make = (host: HostImpl = recursiveHost) =>
            instantiate(plan, host, 4096, RECURSIVE_HOSTED);

        it('plans one definition per recursive nominal and layout, and refs everywhere else', () => {
            const tree = plan.boundary.entries.find((e) => e.symbol === 'echo_tree')!;
            expect(tree.parameters[0]!.tag).toBe('ref');
            expect(tree.result).toEqual(tree.parameters[0]!);
            expect(plan.boundary.definitions.length).toBeGreaterThanOrEqual(5);
            expect(plan.boundary.maxDepth).toBe(1000);
            for (const definition of plan.boundary.definitions)
                expect(['record', 'union']).toContain(definition.tag);
        });

        it('round-trips direct, mutual and list recursion and a recursive record', () => {
            const loader = make();
            const tree = branch([leaf(1n), branch([]), branch([leaf(2n), branch([leaf(3n)])])]);
            expect(loader.call('echo_tree', [tree])).toEqual({ status: 0, value: tree });
            expect(loader.call('echo_tree', [leaf(7n)])).toEqual({ status: 0, value: leaf(7n) });
            expect(loader.call('echo_tree', [branch([])])).toEqual({
                status: 0,
                value: branch([]),
            });
            const chain = chainOf(5);
            expect(loader.call('echo_chain', [chain])).toEqual({ status: 0, value: chain });
            const a = {
                tag: 'Y',
                items: [{ tag: 'W', items: [{ tag: 'Y', items: [{ tag: 'Z' }] }] }],
            };
            expect(loader.call('echo_mutual', [a])).toEqual({ status: 0, value: a });
            const side = { tag: 'W', items: [{ tag: 'X', items: [5n] }] };
            expect(loader.call('echo_side', [side])).toEqual({ status: 0, value: side });
            const rose = {
                value: 1n,
                kids: [
                    { value: 2n, kids: [] },
                    { value: 3n, kids: [{ value: 4n, kids: [] }] },
                ],
            };
            expect(loader.call('echo_rose', [rose])).toEqual({ status: 0, value: rose });
        });

        it('round-trips a nominal sum and the generic Node(Msg) view', () => {
            const loader = make();
            for (const msg of [
                { tag: 'Add', items: ['milk'] },
                { tag: 'Done' },
                { tag: 'Remove', items: [7n] },
            ] as WireJsValue[])
                expect(loader.call('echo_msg', [msg])).toEqual({ status: 0, value: msg });
            const view = {
                tag: 'Column',
                items: [
                    [
                        { tag: 'Text', items: ['title'] },
                        { tag: 'Button', items: ['add', { tag: 'Add', items: ['milk'] }] },
                        { tag: 'Column', items: [[{ tag: 'Text', items: ['x'] }]] },
                        { tag: 'Column', items: [[]] },
                    ],
                ],
            };
            expect(loader.call('echo_view', [view])).toEqual({ status: 0, value: view });
        });

        it('builds a recursive value in the guest and reads one the guest consumed', () => {
            const loader = make();
            expect(loader.call('make_chain', [0n])).toEqual({ status: 0, value: chainOf(0) });
            expect(loader.call('make_chain', [50n])).toEqual({ status: 0, value: chainOf(50) });
            expect(loader.call('make_tree', [3n])).toEqual({
                status: 0,
                value: nestedBranches(3, leaf(7n)),
            });
            expect(loader.call('grow', [chainOf(2)])).toEqual({
                status: 0,
                value: { tag: 'Link', items: [0n, chainOf(2)] },
            });
        });

        it('declares each recursive nominal as a named, self-referential alias that type-checks', () => {
            const files = generateWasmLoader(plan.boundary, {
                abiVersion: 1,
                targetKey: 'test',
                generatorVersion: 1,
                loweringFingerprint: 'sha256:test',
            });
            const declarations = files.declarations;
            expect(declarations).toContain('export type WireType0 =');
            expect(declarations).toContain('echo_tree(parameter0: WireType');
            // A usage file exercises the aliases: a nested tree is assignable, a bad one is not.
            const usage = `${declarations}
declare const program: Program;
export const ok = program.echo_tree({ tag: 'Branch', items: [[{ tag: 'Leaf', items: [1n] }]] });
export const chain = program.echo_chain({ tag: 'Link', items: [1n, { tag: 'End' }] });
// @ts-expect-error a Leaf carries a bigint, not a string
export const bad = program.echo_tree({ tag: 'Leaf', items: ['x'] });
`;
            const root = mkdtempSync(join(tmpdir(), 'laminar-recursive-dts-'));
            try {
                writeFileSync(join(root, 'usage.ts'), usage);
                const tsc = join(
                    dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
                    'bin',
                    'tsc',
                );
                const result = spawnSync(
                    process.execPath,
                    [
                        tsc,
                        '--noEmit',
                        '--strict',
                        '--target',
                        'ES2022',
                        '--skipLibCheck',
                        '--types',
                        '',
                        join(root, 'usage.ts'),
                    ],
                    { cwd: root, encoding: 'utf8' },
                );
                expect(result.stdout + result.stderr).toBe('');
                expect(result.status).toBe(0);
            } finally {
                rmSync(root, { recursive: true, force: true });
            }
        }, 60_000);

        describe('depth cap', () => {
            /** A raw `Chain` argument frame with `links` links, built by a loop. */
            const rawChain = (links: number): Uint8Array => {
                const bytes = new Uint8Array(links * 12 + 4);
                const view = new DataView(bytes.buffer);
                for (let n = 0; n < links; n++) {
                    view.setUint32(n * 12, 2, true);
                    view.setBigInt64(n * 12 + 4, BigInt(n + 1), true);
                }
                view.setUint32(links * 12, 1, true);
                return bytes;
            };
            it('accepts exactly 1000 levels and refuses the 1001st, host to guest', () => {
                // `Chain` with L links is L + 1 values of the recursive type: L + 1 levels.
                const loader = make();
                expect(loader.call('echo_chain', [chainOf(999)])).toEqual({
                    status: 0,
                    value: chainOf(999),
                });
                expect(() => loader.call('echo_chain', [chainOf(1000)])).toThrow(/depth/);
                expect(() => loader.call('echo_chain', [chainOf(100000)])).toThrow(/depth/);
            });
            it('the guest decoder refuses the 1001st level of a raw frame with trap 9', () => {
                const loader = make();
                expect(loader.call('echo_chain', [], rawChain(999)).status).toBe(0);
                expect(() => loader.call('echo_chain', [], rawChain(1000))).toThrow();
                expect(loader.lastTrap()).toBe(9);
                const deep = make();
                expect(() => deep.call('echo_chain', [], rawChain(50_000))).toThrow();
                expect(deep.lastTrap()).toBe(9);
            });
            it('the guest encoder refuses a value it built past the cap, with trap 9', () => {
                const loader = make();
                expect(loader.call('make_chain', [999n]).status).toBe(0);
                expect(() => loader.call('make_chain', [1000n])).toThrow();
                expect(loader.lastTrap()).toBe(9);
                const grown = make();
                expect(grown.call('grow', [chainOf(998)]).status).toBe(0);
                // 999 links in is 1000 levels, which fits; the grown value has 1001 and traps.
                const over = make();
                expect(() => over.call('grow', [chainOf(999)])).toThrow();
                expect(over.lastTrap()).toBe(9);
            });
            it('counts nested lists of a recursive nominal, not the list length', () => {
                const loader = make();
                expect(loader.call('echo_tree', [nestedBranches(999, leaf(7n))]).status).toBe(0);
                expect(() => loader.call('echo_tree', [nestedBranches(1000, leaf(7n))])).toThrow(
                    /depth/,
                );
                const wide = branch(Array.from({ length: 20000 }, (_, n) => leaf(BigInt(n))));
                const echoed = loader.call('echo_tree', [wide]);
                expect(echoed).toEqual({ status: 0, value: wide });
                // A long list of deep-ish records is not affected by the cap either.
                const many = branch(
                    Array.from({ length: 2000 }, () => nestedBranches(400, leaf(1n))),
                );
                expect(loader.call('echo_tree', [many]).status).toBe(0);
            });
            it('a host-built cyclic value is caught by the cap, not looped on', () => {
                const loader = make();
                const cyclic = { tag: 'Branch', items: [[] as unknown[]] };
                cyclic.items[0]!.push(cyclic);
                expect(() => loader.call('echo_tree', [cyclic])).toThrow(/depth/);
            });
            it('a hosted result nested past the cap is refused by the host codec', () => {
                const loader = make(() => ({
                    status: 'ok',
                    value: nestedBranches(1000, leaf(1n)),
                }));
                expect(() => loader.call('run_reflect', [leaf(1n)])).toThrow(/depth/);
                const fine = make(() => ({ status: 'ok', value: nestedBranches(999, leaf(1n)) }));
                expect(fine.call('run_reflect', [leaf(1n)]).status).toBe(0);
            });
        });

        describe('differential fuzz: guest codec against bridge.ts', () => {
            // A deterministic generator (the seed reproduces a failure) of recursive values for
            // every recursive entry, with the guest echoing each one and reading corrupted frames.
            let state = 0x6d2b79f5;
            const next = (): number => {
                state = (state + 0x6d2b79f5) >>> 0;
                let t = state;
                t = Math.imul(t ^ (t >>> 15), t | 1);
                t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
                return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
            };
            const int = (bound: number): number => Math.floor(next() * bound);
            const genTree = (fuel: number): WireJsValue =>
                fuel <= 0 || int(3) === 0
                    ? leaf(BigInt(int(100) - 50))
                    : branch(Array.from({ length: int(4) }, () => genTree(fuel - 1)));
            const genA = (fuel: number): WireJsValue =>
                fuel <= 0 || int(3) === 0
                    ? { tag: 'X', items: [BigInt(int(9))] }
                    : { tag: 'Y', items: [genB(fuel - 1)] };
            const genB = (fuel: number): WireJsValue =>
                fuel <= 0 || int(3) === 0 ? { tag: 'Z' } : { tag: 'W', items: [genA(fuel - 1)] };
            const genRose = (fuel: number): WireJsValue => ({
                kids: Array.from({ length: fuel <= 0 ? 0 : int(3) }, () => genRose(fuel - 1)),
                value: BigInt(int(1000)),
            });
            const genView = (fuel: number): WireJsValue => {
                const pick = fuel <= 0 ? int(2) + 1 : int(3);
                if (pick === 0)
                    return {
                        tag: 'Column',
                        items: [Array.from({ length: int(3) }, () => genView(fuel - 1))],
                    };
                if (pick === 1) return { tag: 'Text', items: [['', 'a', 'héllo ☃'][int(3)]!] };
                return {
                    tag: 'Button',
                    items: ['go', int(2) ? { tag: 'Done' } : { tag: 'Add', items: ['x'] }],
                };
            };
            const generators: Record<string, (fuel: number) => WireJsValue> = {
                echo_tree: genTree,
                echo_chain: (fuel) => chainOf(int(fuel * 4 + 1)),
                echo_mutual: genA,
                echo_side: genB,
                echo_view: genView,
                echo_rose: genRose,
            };
            const scope = plan.boundary;
            const corrupt = (frame: Uint8Array): Uint8Array => {
                const bytes = Uint8Array.from(frame);
                switch (int(4)) {
                    case 0:
                        return bytes.slice(0, int(bytes.length + 1));
                    case 1:
                        return Uint8Array.from([...bytes, int(256)]);
                    case 2:
                        if (bytes.length) bytes[int(bytes.length)]! ^= 1 << int(8);
                        return bytes;
                    default:
                        if (bytes.length >= 4)
                            new DataView(bytes.buffer).setUint32(
                                int(bytes.length - 3),
                                [0, 1, 2, 3, 0xffffffff, 0x80000000][int(6)]!,
                                true,
                            );
                        return bytes;
                }
            };
            it('echoes random recursive values byte-for-byte and agrees on corrupted frames', () => {
                let accepted = 0;
                let rejected = 0;
                // A small arena keeps instantiation cheap; an instance that trapped is replaced.
                const small = () => instantiate(plan, recursiveHost, 64, RECURSIVE_HOSTED);
                let shared = small();
                for (const [symbol, generate] of Object.entries(generators)) {
                    const entry = plan.boundary.entries.find((e) => e.symbol === symbol)!;
                    for (let round = 0; round < 25; round++) {
                        const value = generate(4);
                        const context = `${symbol} round ${round}`;
                        expect(shared.call(symbol, [value]), context).toEqual({
                            status: 0,
                            value,
                        });
                        const frame = writeArgumentFrame(entry.parameters, [value], scope);
                        for (let attempt = 0; attempt < 4; attempt++) {
                            const bad = corrupt(frame);
                            const reference = (() => {
                                try {
                                    const view = new DataView(bad.buffer);
                                    const read = readWireValue(
                                        entry.parameters[0]!,
                                        view,
                                        0,
                                        bad.length,
                                        scope,
                                    );
                                    return read.next === bad.length
                                        ? { ok: true as const, value: read.value }
                                        : { ok: false as const };
                                } catch {
                                    return { ok: false as const };
                                }
                            })();
                            let outcome: ReturnType<typeof shared.call> | undefined;
                            try {
                                outcome = shared.call(symbol, [], bad);
                            } catch {
                                outcome = undefined;
                                shared = small();
                            }
                            expect(outcome !== undefined, `${context} corrupted frame`).toBe(
                                reference.ok,
                            );
                            if (reference.ok && outcome && outcome.status === 0) {
                                expect(outcome.value, context).toEqual(reference.value);
                                accepted++;
                            } else rejected++;
                        }
                    }
                }
                expect(accepted).toBeGreaterThan(0);
                expect(rejected).toBeGreaterThan(20);
            }, 60_000);
        });

        it('crosses a recursive value through hosted calls and checked-error payloads', () => {
            const loader = make();
            const tree = branch([leaf(1n), branch([leaf(2n)])]);
            expect(loader.call('run_reflect', [tree])).toEqual({ status: 0, value: tree });
            expect(loader.call('run_failing', [8n])).toEqual({ status: 0, value: leaf(8n) });
            expect(loader.call('run_failing', [-1n])).toEqual({
                status: 1,
                error: { tag: 'Bad', items: [branch([leaf(1n), branch([])])] },
            });
            expect(loader.call('run_failing', [-2n])).toEqual({
                status: 1,
                error: { tag: 'Broken', items: ['boom'] },
            });
        });
    });
}

// The `maxMemoryPages` adapter assembly option, end to end: a copy of the demo-io platform whose
// direct Wasm adapter sets the knob, built and run through the normal project pipeline.
describe('maxMemoryPages adapter assembly option', () => {
    const roots: string[] = [];
    afterAll(() => {
        for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
    });
    const demoIo = join(import.meta.dir, '../../examples/platforms/demo-io');

    function roundTrip(options: { pages?: number; count: number }) {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-wasm-pages-')));
        roots.push(root);
        cpSync(demoIo, join(root, 'pf'), { recursive: true });
        if (options.pages !== undefined) {
            const manifest = join(root, 'pf/platform.json');
            const json = JSON.parse(readFileSync(manifest, 'utf8'));
            // demo-io omits every assembly default, so the field is the whole declaration.
            json.adapters['wasm-direct-node'].assembly = { maxMemoryPages: options.pages };
            writeFileSync(manifest, JSON.stringify(json));
        }
        const data = join(root, 'in.bin');
        const copy = join(root, 'out.bin');
        writeFileSync(data, new Uint8Array(options.count).fill(65));
        const file = join(root, 'script.lm');
        writeFileSync(
            file,
            `app { pf: platform "./pf" }
import pf.Console
import pf.File

fn main() {
    let mut back = dup(File.readBytes("${data}"))
    File.writeBytes("${copy}", dup(~back))
    Console.print("copied ${'$'}{Vector.size(~back)} bytes")
}
`,
        );
        const project = prepareProject({
            file,
            text: readFileSync(file, 'utf8'),
            sourceId: file,
            target: 'wasm',
            typeErrors: 'strict',
            resolveTarget: () => wasmTarget(),
        });
        const artifact = buildArtifact(project, {
            destination: join(root, 'build-out'),
            cache: { mode: 'disabled' },
        });
        const started = performance.now();
        const result = runArtifact(artifact, { args: [], stdin: '', environment: process.env });
        const ms = performance.now() - started;
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
        const wasm = readdirSync(artifact.root, { recursive: true })
            .map(String)
            .filter((name) => name.endsWith('.wasm'))
            .map((name) => readFileSync(join(artifact.root, name)));
        return {
            status: result.status,
            stdout: result.stdout ?? '',
            stderr: result.stderr ?? '',
            wasm,
            ms,
            copied: statSync(copy, { throwIfNoEntry: false })?.size,
        };
    }

    it('runs the file round trip within the default arena', () => {
        const result = roundTrip({ count: 20_000 });
        expect(result).toMatchObject({ status: 0, stdout: 'copied 20000 bytes\n', copied: 20_000 });
    });

    it('applies the knob: a small arena is a fatal exit, and the module differs', () => {
        const small = roundTrip({ pages: 8, count: 300_000 });
        // Out-of-memory is a guest trap (fatal exit 70), not an invalid-value or host failure.
        expect(small.status).toBe(70);
        expect(small.stderr).toContain('Laminar trap 1');
        const big = roundTrip({ count: 300_000 });
        expect(big).toMatchObject({ status: 0, stdout: 'copied 300000 bytes\n', copied: 300_000 });
        // The bound is part of the emitted module, hence of the artifact identity.
        expect(Buffer.concat(small.wasm).equals(Buffer.concat(big.wasm))).toBe(false);
    });

    it('rejects an out-of-range knob in the manifest', () => {
        expect(() => roundTrip({ pages: 0, count: 1 })).toThrow(/maxMemoryPages/);
    });
});
