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
import { join } from 'node:path';
import { buildArtifact, prepareProject } from '../../src/platform-project.ts';
import { runArtifact } from '../../src/boundary/index.ts';
import {
    buildBoundaryFixture,
    planWasmBoundary,
    type BuildBoundaryFixtureInput,
    type ValidatedBoundary,
} from '../../src/boundary/index.ts';
import { wasmTarget } from '../../src/backend/target.ts';
import { emitWasm } from '../../src/backends/wasm/emit.ts';
import {
    BRIDGE_VERSION,
    MAX_BRIDGE_FRAME_BYTES,
    readArgumentFrame,
    readOutcomeFrame,
    writeArgumentFrame,
    writeErrorOutcomeFrame,
    writeOutcomeFrame,
    type WasmBoundary,
    type WasmWireRecord,
    type WireJsValue,
} from '../../src/backends/wasm/bridge.ts';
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

const HOSTED = ['echoRow', 'ints', 'sum', 'pick', 'pair', 'bytes', 'failing'] as const;

function instantiate(
    plan: WasmPlan,
    host: HostImpl,
    maxMemoryPages?: number,
    hosted: readonly string[] = HOSTED,
) {
    const bytes = emitWasm(plan.concrete, { boundary: plan.boundary, maxMemoryPages });
    const module = new WebAssembly.Module(bytes);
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
        );
        const outcome = host(hosted[operationId]!, values);
        let response: Uint8Array;
        if (outcome.status === 'ok') response = writeOutcomeFrame(hostPlan.result, outcome.value);
        else if (outcome.status === 'declared-error')
            response = writeErrorOutcomeFrame(hostPlan.errors!, outcome.error);
        else response = outcome.bytes;
        const ptr = allocate(Math.max(response.length, 1));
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
        const frame = rawFrame ?? writeArgumentFrame(entry.parameters, values);
        const ptr = allocate(Math.max(frame.length, 1));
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
        );
        // The error global must be clear after every entry, declared error or not.
        (instance.exports.reset as () => void)();
        return outcome;
    };
    // Linear memory never shrinks, so the current size is the peak.
    const pages = (): number => memory.buffer.byteLength / 65536;
    return { call, lastTrap: () => trapCode, pages };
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

const HOST_MODULE = `type HostError = [Broken(String), Listed(Vector(String)), Plain]
type Lookup := {}
impl Lookup {
    echoRow :: (${ROW}) => ${ROW}
    fn echoRow(value) { value }
    ints :: (Int) => Vector(Int)
    fn ints(n) { [::] }
    sum :: (Vector(Int)) => Int
    fn sum(values) { 0 }
    pick :: (${PICK}) => ${PICK}
    fn pick(value) { value }
    pair :: (${PAIR}) => ${PAIR}
    fn pair(value) { value }
    bytes :: (Vector(U8)) => Vector(U8)
    fn bytes(value) { value }
    failing :: (Int) ={HostError}> Int
    fn failing(n) { n }
}

echo_row :: (${ROW}) => ${ROW}
fn echo_row(value) { value }
echo_pick :: (${PICK}) => ${PICK}
fn echo_pick(value) { value }
echo_pair :: (${PAIR}) => ${PAIR}
fn echo_pair(value) { value }
echo_bytes :: (Vector(U8)) => Vector(U8)
fn echo_bytes(value) { value }
echo_ints :: (Vector(Int)) => Vector(Int)
fn echo_ints(value) { value }

make_bytes :: (Int) => Vector(U8)
fn make_bytes(n) { Vector.array(n, U8.fromInteger(7)) }
make_ints :: (Int) => Vector(Int)
fn make_ints(n) { Vector.array(n, 1) }

run_row :: (${ROW}) => ${ROW}
fn run_row(value) { Lookup.echoRow(value) }
run_ints :: (Int) => Int
fn run_ints(n) {
    let values = Lookup.ints(n)
    Vector.size(~values)
}
run_sum :: (Vector(Int)) => Int
fn run_sum(values) { Lookup.sum(values) }
run_pick :: (${PICK}) => ${PICK}
fn run_pick(value) { Lookup.pick(value) }
run_pair :: (${PAIR}) => ${PAIR}
fn run_pair(value) { Lookup.pair(value) }
run_bytes :: (Vector(U8)) => Vector(U8)
fn run_bytes(value) { Lookup.bytes(value) }
run_indirect :: (Int) ={HostError}> Int
fn run_indirect(n) {
    let operation = Lookup.failing
    operation(n)
}
run_caught :: (Int) => String
fn run_caught(n) {
    try {
        let value = Lookup.failing(n)
        "fine"
    } catch {
        Broken(message) -> message
        Listed(_) -> "listed"
        Plain -> "plain"
    }
}
run_propagate :: (Int) ={HostError}> Int
fn run_propagate(n) { Lookup.failing(n) }
bump :: (~Int) ={HostError}> ()
fn bump(~x) {
    let next = Lookup.failing(dup(~x))
    x := next
    ()
}
run_cleanup :: (Int) => Int
fn run_cleanup(n) {
    let first = try {
        let m = n
        bump(~m)
        m
    } catch { _ -> 0 - 1 }
    let second = try { Lookup.failing(10) } catch { _ -> 0 - 2 }
    first + second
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
            // About 22 arena bytes per payload byte through an entry and about 44 through a hosted
            // call (measured), so the 16 MiB default holds well under 1 MiB; the larger cases
            // raise `maxMemoryPages`.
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

            it('exhausts the default arena on a 1 MiB payload (trap 1)', () => {
                const loader = make();
                const bytes = new Uint8Array(1024 * 1024);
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

const LIST_MODULE = `type HostError = [Broken(String), Listed(Vector(String))]
type Lookup := {}
impl Lookup {
    rows :: (Int) => List(${LIST_ROW})
    fn rows(n) { [] }
    total :: (List(Int)) => Int
    fn total(values) { 0 }
    found :: (${LIST_FOUND}) => ${LIST_FOUND}
    fn found(value) { value }
    failing :: (Int) ={HostError}> List(Int)
    fn failing(n) { [] }
}

echo_ints :: (List(Int)) => List(Int)
fn echo_ints(values) { values }
echo_rows :: (List(${LIST_ROW})) => List(${LIST_ROW})
fn echo_rows(values) { values }
echo_grid :: (List(List(Int))) => List(List(Int))
fn echo_grid(values) { values }
echo_found :: (List(${LIST_FOUND})) => List(${LIST_FOUND})
fn echo_found(values) { values }
echo_mixed :: (List(Vector(U8)), List(U8)) => List(Vector(U8))
fn echo_mixed(a, b) { a }
echo_units :: (List(())) => List(())
fn echo_units(values) { values }

build :: (Int, List(Int)) => List(Int)
fn build(n, acc) {
    if (!n == 0) { acc } else { build(!n - 1, [!n, ...acc]) }
}
make_list :: (Int) => List(Int)
fn make_list(n) { build(n, []) }
sum_acc :: (List(Int), Int) => Int
fn sum_acc(xs, acc) {
    match xs {
        [] -> acc
        [head, ...tail] -> sum_acc(tail, acc + head)
    }
}
sum_list :: (List(Int)) => Int
fn sum_list(values) { sum_acc(values, 0) }

run_rows :: (Int) => List(${LIST_ROW})
fn run_rows(n) { Lookup.rows(n) }
run_total :: (List(Int)) => Int
fn run_total(values) { Lookup.total(values) }
run_found :: (${LIST_FOUND}) => ${LIST_FOUND}
fn run_found(value) { Lookup.found(value) }
run_failing :: (Int) ={HostError}> List(Int)
fn run_failing(n) { Lookup.failing(n) }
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
const NOMINAL_MODULE = `type HostError = [Bad(Lookup.Point), Plain]
type Lookup := {}
impl Lookup {
    type Point := {x: Int, y: Int}
    type One := {only: String}
    type Unit := {}
    type Shape := [Circle(Int), Rect(Point, Point), Empty]
    type Solo := [Only(Int)]
    type Boxed := {point: Point, shape: Shape, names: List(One), unit: Unit, solo: Solo}
    reflect :: (Boxed) => Boxed
    fn reflect(value) { value }
    failing :: (Int) ={HostError}> Point
    fn failing(n) { Point.{x: dup(~n), y: n} }
}

echo_point :: (Lookup.Point) => Lookup.Point
fn echo_point(value) { value }
echo_one :: (Lookup.One) => Lookup.One
fn echo_one(value) { value }
echo_unit :: (Lookup.Unit) => Lookup.Unit
fn echo_unit(value) { value }
echo_shape :: (Lookup.Shape) => Lookup.Shape
fn echo_shape(value) { value }
echo_boxed :: (Lookup.Boxed) => Lookup.Boxed
fn echo_boxed(value) { value }
echo_solo :: (Lookup.Solo) => Lookup.Solo
fn echo_solo(value) { value }
echo_pair_in_list :: (List(Lookup.Point)) => List(Lookup.Point)
fn echo_pair_in_list(values) { values }
shift :: (Lookup.Point) => Lookup.Point
fn shift(p) { Lookup.Point.{x: p.x + 1, y: p.y + 2} }
make_boxed :: (Int) => Lookup.Boxed
fn make_boxed(n) {
    Lookup.Boxed.{
        point: Lookup.Point.{x: dup(~n), y: 0 - dup(~n)},
        shape: Lookup.Shape.Rect(Lookup.Point.{x: 1, y: 2}, Lookup.Point.{x: 3, y: 4}),
        names: [Lookup.One.{only: "a"}, Lookup.One.{only: "b"}],
        unit: {},
        solo: Lookup.Solo.Only(n),
    }
}
run_reflect :: (Lookup.Boxed) => Lookup.Boxed
fn run_reflect(value) { Lookup.reflect(value) }
run_failing :: (Int) ={HostError}> Lookup.Point
fn run_failing(n) { Lookup.failing(n) }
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
            const adapter = json.adapters.find((a: any) => a.profile === 'wasm-direct-node');
            adapter.assembly.maxMemoryPages = options.pages;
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
            mode: 'dual',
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
        const small = roundTrip({ pages: 8, count: 100_000 });
        // Out-of-memory is a guest trap (fatal exit 70), not an invalid-value or host failure.
        expect(small.status).toBe(70);
        expect(small.stderr).toContain('Laminar trap 1');
        const big = roundTrip({ count: 100_000 });
        expect(big).toMatchObject({ status: 0, stdout: 'copied 100000 bytes\n', copied: 100_000 });
        // The bound is part of the emitted module, hence of the artifact identity.
        expect(Buffer.concat(small.wasm).equals(Buffer.concat(big.wasm))).toBe(false);
    });

    it('rejects an out-of-range knob in the manifest', () => {
        expect(() => roundTrip({ pages: 0, count: 1 })).toThrow(/maxMemoryPages/);
    });
});
