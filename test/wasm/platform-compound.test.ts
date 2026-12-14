// Stage 2 phase 3 of the direct Wasm platform integration: the generated guest codecs
// (`bridge_size_N` / `bridge_write_N` / `bridge_read_N`) and checked errors with payloads.
// Hand-written Laminar modules run on the real emitted binary through a small test loader that
// mirrors the generated one, with optimization off and on.
import { describe, expect, it } from 'bun:test';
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

function instantiate(plan: WasmPlan, host: HostImpl) {
    const bytes = emitWasm(plan.concrete, { boundary: plan.boundary });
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
        const outcome = host(HOSTED[operationId]!, values);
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
    const call = (symbol: string, values: readonly unknown[]) => {
        const n = index(symbol);
        const entry = plan.boundary.entries[n]!;
        (instance.exports.reset as () => void)();
        const frame = writeArgumentFrame(entry.parameters, values);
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
    return { call, lastTrap: () => trapCode };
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
    });
}
