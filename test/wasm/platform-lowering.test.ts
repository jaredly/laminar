// Phase 1a of the direct Wasm platform integration: boundary planning, hosted-operation
// lowering, entry thunks and the private bridge convention. The harness below mirrors the
// eventual generated loader (it is deliberately test-only); it instantiates the emitted bytes,
// services `laminar_host.host_call` through the bridge codec, and drives one entry at a time.
import { describe, expect, it } from 'bun:test';
import { planWasmBoundary } from '@/src/backends/wasm/boundary.ts';
import type { Validation, ValidatedBoundary } from '@/src/boundary/index.ts';
import { buildBoundaryFixture, type BuildBoundaryFixtureInput } from '@/test/boundary/fixture.ts';
import { wasmTarget } from '@/src/backend/target.ts';
import { emitWasm } from '@/src/backends/wasm/emit.ts';
import { encodeWasm } from '@/src/backends/wasm/encode.ts';
import { lowerWasm } from '@/src/backends/wasm/lower.ts';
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
} from '@/src/backends/wasm/bridge.ts';
import { boundaryEffectAliases } from '../boundary/helpers.ts';

type WasmPlan = {
    readonly concrete: Parameters<typeof emitWasm>[0];
    readonly boundary: WasmBoundary;
};

type HostOutcome =
    | { status: 'ok'; value: unknown }
    | { status: 'declared-error'; tag: string }
    /** A deliberately malformed frame, for the trap tests. */
    | { status: 'raw'; bytes: Uint8Array };

type HostImpl = (
    operationId: number,
    values: readonly WireJsValue[],
    frame: Uint8Array,
) => HostOutcome;

/**
 * A minimal loader. It validates the bytes, supplies the `laminar` plumbing and the bridge
 * import, checks `bridge_version`, and services one entry per call (reset before allocating the
 * argument frame, copy the outcome, reset again).
 */
function instantiate(plan: WasmPlan, host: HostImpl = () => ({ status: 'ok', value: null })) {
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
        const frame = region(argsPtr, argsLen).slice();
        const values = readArgumentFrame(
            hostPlan.parameters,
            new DataView(memory.buffer),
            argsPtr,
            argsPtr + argsLen,
        );
        const outcome = host(operationId, values, frame);
        let response: Uint8Array;
        if (outcome.status === 'ok') response = writeOutcomeFrame(hostPlan.result, outcome.value);
        else if (outcome.status === 'declared-error') {
            const error = hostPlan.errors?.cases.find((entry) => entry.name === outcome.tag);
            if (!error || !hostPlan.errors)
                throw new Error(`bridge: undeclared error ${outcome.tag}`);
            response = writeErrorOutcomeFrame(hostPlan.errors, { tag: outcome.tag });
        } else response = outcome.bytes;
        (instance.exports.scratch_reset as () => void)();
        const ptr = (instance.exports.scratch_allocate as (size: number) => number)(
            response.length,
        );
        region(ptr, response.length).set(response);
        return ptr;
    };
    const imports = {
        laminar: {
            read_line: () => string(''),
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
    const call = (index: number, values: readonly unknown[]) => {
        const entry = plan.boundary.entries[index]!;
        (instance.exports.reset as () => void)();
        const frame = writeArgumentFrame(entry.parameters, values);
        const ptr = (instance.exports.scratch_allocate as (size: number) => number)(frame.length);
        region(ptr, frame.length).set(frame);
        const outcomePtr = (instance.exports[`entry_${index}`] as (p: number, n: number) => number)(
            ptr,
            frame.length,
        );
        const outcome = readOutcomeFrame(
            entry.result,
            entry.errors,
            new DataView(memory.buffer),
            outcomePtr,
        );
        (instance.exports.reset as () => void)();
        return outcome;
    };
    const global = (name: string): number =>
        Number((instance.exports[name] as WebAssembly.Global).value) >>> 0;
    return {
        bytes,
        instance,
        exports: instance.exports,
        memory,
        allocate,
        call,
        heap: () => global('heap'),
        scratch: () => ({
            base: global('scratch_base'),
            capacity: global('scratch_capacity'),
            cursor: global('scratch_cursor'),
            highWater: global('scratch_high_water'),
        }),
        lastTrap: () => trapCode,
        clearTrap: () => {
            trapCode = undefined;
        },
    };
}

function validate(
    input: Omit<BuildBoundaryFixtureInput, 'profile' | 'target' | 'abiVersion'> & {
        abiVersion?: number;
    },
): Validation<ValidatedBoundary> {
    const fixture = buildBoundaryFixture({
        ...input,
        profile: 'wasm-direct-node',
        target: wasmTarget(),
        abiVersion: input.abiVersion ?? 1,
    });
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: fixture.spec.abiVersion,
            hosted: fixture.operations.map((operation, index) => ({
                operation: operation.id,
                symbol: `host_${index}`,
            })),
            exports: fixture.exports.map((entry, index) => ({
                definition: entry.definition,
                symbol: `app_${index}`,
            })),
        },
    };
    return fixture.validate();
}

function accepted(
    input: Omit<BuildBoundaryFixtureInput, 'profile' | 'target' | 'abiVersion'> & {
        abiVersion?: number;
    },
): ValidatedBoundary {
    const result = validate(input);
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, undefined, 2));
    return result.value;
}

const ECHO_SOURCE = `echo :: (String) => String
fn echo(value) { value }

identityInt :: (Int) => Int
fn identityInt(value) { value }

identityU64 :: (U64) => U64
fn identityU64(value) { value }

identityFloat :: (Float) => Float
fn identityFloat(value) { value }

answer :: () => Int
fn answer() { 42 }
`;

const ECHO_EXPORTS = ['echo', 'identityInt', 'identityU64', 'identityFloat', 'answer'] as const;

function echoPlan() {
    return planWasmBoundary(
        accepted({
            root: '/app/main.lm',
            modules: { '/app/main.lm': ECHO_SOURCE },
            operations: [],
            exports: ECHO_EXPORTS.map((name) => ({ name })),
        }),
    );
}

const CONSOLE_MODULE = (throws = false) => `type Console = {}
impl Console {
    ${throws ? 'alias OutputError = [OutputFailed]' : ''}
    line :: (String) ={${throws ? 'OutputError, ' : ''}!Stdout}> ()
    fn line(text) { () }
}`;

const HOSTED_RUN = `import Console
run :: () => Int
fn run() {
    Console.line("direct")
    let operation = Console.line
    operation("indirect")
    7
}
`;

function hostedPlan(source = HOSTED_RUN, throws = false) {
    return planWasmBoundary(
        accepted({
            root: '/app/main.lm',
            modules: { '/app/Console.lm': CONSOLE_MODULE(throws), '/app/main.lm': source },
            operations: [{ module: '/app/Console.lm', name: 'Console.line', ownerId: 'fixture' }],
            exports: [{ name: 'run' }],
            effectAliases: boundaryEffectAliases,
        }),
    );
}

describe('wasm-direct-node: entry thunks and the bridge', () => {
    it('keeps loader-facing exports, the versioned bridge and reproducible bytes after pruning', () => {
        const plan = echoPlan();
        const module = lowerWasm(plan.concrete, { boundary: plan.boundary });
        const names = module.exports.map((entry) => entry.name);
        expect(names).toEqual(
            expect.arrayContaining([
                'memory',
                'allocate',
                'reset',
                'bridge_version',
                ...plan.boundary.entries.map((_, index) => `entry_${index}`),
            ]),
        );
        // Standalone main is replaced in boundary mode; unused runtime lens helpers are pruned.
        expect(names).not.toContain('main');
        expect(module.functions.some((fn) => fn.name === 'lens_finish')).toBe(false);
        expect(module.functions.some((fn) => fn.name === 'entry_0')).toBe(true);
        expect(module.functions.some((fn) => fn.name.startsWith('bridge_'))).toBe(true);
        const bytes = emitWasm(plan.concrete, { boundary: plan.boundary });
        expect(encodeWasm(module)).toEqual(bytes);
        expect(emitWasm(plan.concrete, { boundary: plan.boundary })).toEqual(bytes);
        expect(WebAssembly.validate(bytes)).toBe(true);
        const loader = instantiate(plan);
        expect(loader.call(4, [])).toEqual({ status: 0, value: 42n });
    });

    it('round-trips a parameterized string entry and can be reset and called again', () => {
        const plan = echoPlan();
        const loader = instantiate(plan);
        expect(plan.boundary.entries[0]!.parameters[0]!.tag).toBe('string');
        expect(plan.boundary.entries[0]!.result.tag).toBe('string');
        const first = 'héllo ☃ \u{1F600} x';
        expect(loader.call(0, [first])).toEqual({ status: 0, value: first });
        // The loader resets the arena between calls; a second entry still works.
        const second = 'again — with unicode';
        expect(loader.call(0, [second])).toEqual({ status: 0, value: second });
        // A no-argument entry returns an exact Int.
        expect(loader.call(4, [])).toEqual({ status: 0, value: 42n });
    });

    it('round-trips exact Int/U64 endpoints, a Float edge value and tricky strings', () => {
        const plan = echoPlan();
        const loader = instantiate(plan);
        const intMin = -(2n ** 63n);
        const intMax = 2n ** 63n - 1n;
        expect(loader.call(1, [intMin])).toEqual({ status: 0, value: intMin });
        expect(loader.call(1, [intMax])).toEqual({ status: 0, value: intMax });
        expect(loader.call(2, [0n])).toEqual({ status: 0, value: 0n });
        expect(loader.call(2, [2n ** 64n - 1n])).toEqual({ status: 0, value: 2n ** 64n - 1n });
        const negativeZero = loader.call(3, [-0]);
        expect(negativeZero.status).toBe(0);
        expect(Object.is((negativeZero as { value: number }).value, -0)).toBe(true);
        const tricky = '﻿nul\u0000byte\nend';
        expect(loader.call(0, [tricky])).toEqual({ status: 0, value: tricky });
    });
});

describe('wasm-direct-node: hosted operations', () => {
    it('calls a hosted operation directly and indirectly through the wrapper table', () => {
        const plan = hostedPlan();
        const calls: { operationId: number; values: readonly WireJsValue[]; frame: Uint8Array }[] =
            [];
        const loader = instantiate(plan, (operationId, values, frame) => {
            calls.push({ operationId, values, frame });
            return { status: 'ok', value: null };
        });
        expect(loader.call(0, [])).toEqual({ status: 0, value: 7n });
        expect(calls.map((entry) => entry.operationId)).toEqual([0, 0]);
        expect(calls.map((entry) => entry.values)).toEqual([['direct'], ['indirect']]);
        // The exact argument frame is the length-prefixed UTF-8 encoding of the parameter.
        const parameter = plan.boundary.hosts[0]!.parameters[0]!;
        expect(calls[0]!.frame).toEqual(writeArgumentFrame([parameter], ['direct']));
        expect(calls[1]!.frame).toEqual(writeArgumentFrame([parameter], ['indirect']));
    });

    it('maps a nullary declared error discriminator to the concrete tag by name', () => {
        const plan = hostedPlan(
            `import Console
run :: () => Int
fn run() {
    try {
        Console.line("fail")
        0
    } catch {
        OutputFailed -> 74
    }
}
`,
            true,
        );
        expect(plan.boundary.hosts[0]!.errors).toMatchObject({
            tag: 'union',
            cases: [{ name: 'OutputFailed', discriminator: 1, payload: [] }],
        });
        const loader = instantiate(plan, () => ({ status: 'declared-error', tag: 'OutputFailed' }));
        expect(loader.call(0, [])).toEqual({ status: 0, value: 74n });
    });
});

describe('wasm-direct-node: bridge scratch frames', () => {
    it('reuses scratch across many host calls in one entry without moving the arena', () => {
        const source = `import Console
run :: (Int, String) => Int
fn run(n, text) {
    let operation = Console.line
    for i in 0..n {
        operation(text)
    }
    n - n
}
`;
        const plan = planWasmBoundary(
            accepted({
                root: '/app/main.lm',
                modules: { '/app/Console.lm': CONSOLE_MODULE(), '/app/main.lm': source },
                operations: [
                    { module: '/app/Console.lm', name: 'Console.line', ownerId: 'fixture' },
                ],
                exports: [{ name: 'run' }],
                effectAliases: boundaryEffectAliases,
            }),
        );
        let loader!: ReturnType<typeof instantiate>;
        const heaps: number[] = [];
        let calls = 0;
        loader = instantiate(plan, () => {
            calls++;
            heaps.push(loader.heap());
            return { status: 'ok', value: null };
        });
        const text = '0123456789abcdef0123456789abcdef';
        expect(loader.call(0, [2000n, text])).toEqual({ status: 0, value: 0n });
        expect(calls).toBe(2000);
        expect(new Set(heaps).size).toBe(1);
        const host = plan.boundary.hosts[0]!;
        const entry = plan.boundary.entries[0]!;
        const frames = [
            writeArgumentFrame(entry.parameters, [2000n, text]).length,
            writeOutcomeFrame(entry.result, 0n).length,
            writeArgumentFrame(host.parameters, [text]).length,
            writeOutcomeFrame(host.result, null).length,
        ];
        const scratch = loader.scratch();
        expect(scratch.highWater).toBe(Math.max(...frames));
        expect(scratch.capacity).toBeGreaterThanOrEqual(scratch.highWater);
        expect(scratch.cursor).toBe(scratch.base);
    });

    it('decodes large host responses into live values before resetting scratch', () => {
        const module = `type Console = {}
impl Console {
    fetch :: (Int) => String
    fn fetch(n) { "" }
}`;
        const source = `import Console
run :: (Int) => Bool
fn run(n) {
    let a = Console.fetch(n)
    let b = Console.fetch(n)
    a == b
}
`;
        const plan = planWasmBoundary(
            accepted({
                root: '/app/main.lm',
                modules: { '/app/Console.lm': module, '/app/main.lm': source },
                operations: [
                    { module: '/app/Console.lm', name: 'Console.fetch', ownerId: 'fixture' },
                ],
                exports: [{ name: 'run' }],
                effectAliases: boundaryEffectAliases,
            }),
        );
        const text = 'z'.repeat(50_000);
        const loader = instantiate(plan, () => ({ status: 'ok', value: text }));
        expect(loader.call(0, [50_000n])).toEqual({ status: 0, value: true });
        const host = plan.boundary.hosts[0]!;
        const entry = plan.boundary.entries[0]!;
        const response = writeOutcomeFrame(host.result, text);
        const scratch = loader.scratch();
        expect(scratch.highWater).toBe(
            Math.max(
                writeArgumentFrame(entry.parameters, [50_000n]).length,
                writeOutcomeFrame(entry.result, true).length,
                writeArgumentFrame(host.parameters, [50_000n]).length,
                response.length,
            ),
        );
    });

    it('resets scratch on caught declared errors and keeps serving the same entry', () => {
        const source = `import Console
run :: () => Int
fn run() {
    let mut value = try {
        Console.line("fail")
        0
    } catch { OutputFailed -> 10 }
    Console.line("ok")
    value + 1
}
`;
        const plan = hostedPlan(source, true);
        let calls = 0;
        const loader = instantiate(plan, (_operationId, values) => {
            calls++;
            return values[0] === 'fail'
                ? { status: 'declared-error', tag: 'OutputFailed' }
                : { status: 'ok', value: null };
        });
        expect(loader.call(0, [])).toEqual({ status: 0, value: 11n });
        expect(calls).toBe(2);
        expect(loader.scratch().cursor).toBe(loader.scratch().base);
        expect(loader.call(0, [])).toEqual({ status: 0, value: 11n });
        const host = plan.boundary.hosts[0]!;
        const entry = plan.boundary.entries[0]!;
        const scratch = loader.scratch();
        expect(scratch.highWater).toBe(
            Math.max(
                writeOutcomeFrame(entry.result, 11n).length,
                writeArgumentFrame(host.parameters, ['fail']).length,
                writeOutcomeFrame(host.result, null).length,
                writeErrorOutcomeFrame(host.errors!, { tag: 'OutputFailed' }).length,
            ),
        );
    });

    it('traps 8 on a host response frame over the cap', () => {
        const plan = hostedPlan();
        const header = new Uint8Array(8);
        new DataView(header.buffer).setUint32(0, MAX_BRIDGE_FRAME_BYTES + 1, true);
        const loader = instantiate(plan, () => ({ status: 'raw', bytes: header }));
        expect(() => loader.call(0, [])).toThrow();
        expect(loader.lastTrap()).toBe(8);
    });
});

describe('wasm-direct-node: validation rejections', () => {
    it('validates the wasm-direct-node assembly declaration and tolerates its absence', () => {
        const withDeclaration = accepted({
            root: '/app/main.lm',
            modules: { '/app/main.lm': ECHO_SOURCE },
            operations: [],
            exports: [{ name: 'echo' }],
            assembly: {
                root: '/assembly',
                profile: 'wasm-direct-node',
                declaration: {
                    module: 'host/wasm-direct-node',
                    entry: 'index.mjs',
                    operations: 'operations.mjs',
                },
                bindings: 'host/wasm-direct-node/bindings.json',
            },
        });
        const assembly = withDeclaration.assemblySection;
        expect(assembly?.profile).toBe('wasm-direct-node');
        if (assembly?.profile === 'wasm-direct-node') {
            expect(assembly.section.module).toBe('host/wasm-direct-node');
            expect(assembly.section.entry).toBe('index.mjs');
            expect(assembly.section.operations).toBe('operations.mjs');
            expect(assembly.section.bindings).toBe('host/wasm-direct-node/bindings.json');
        }
        // The accepted fixtures used above omit `spec.assembly` entirely; that is valid.
        expect(echoPlan().boundary.entries).toHaveLength(ECHO_EXPORTS.length);
    });

    const mixedSource = `type Console = {}
impl Console {
    type Tree = {value: Int, kids: List(Tree)}
    putRecord :: ({a: Int}) => ()
    fn putRecord(value) { () }
    putList :: (List(Int)) => ()
    fn putList(value) { () }
    putBytes :: (Vector(U8)) => ()
    fn putBytes(value) { () }
    putTree :: (Tree) => ()
    fn putTree(value) { () }
}`;
    it('accepts record, bytes, List and recursive nominal wire shapes, including unused declarations', () => {
        const result = validate({
            root: '/app/main.lm',
            modules: { '/app/Console.lm': mixedSource, '/app/main.lm': 'import Console\n()' },
            operations: [
                { module: '/app/Console.lm', name: 'Console.putRecord', ownerId: 'fixture' },
                { module: '/app/Console.lm', name: 'Console.putList', ownerId: 'fixture' },
                { module: '/app/Console.lm', name: 'Console.putBytes', ownerId: 'fixture' },
                { module: '/app/Console.lm', name: 'Console.putTree', ownerId: 'fixture' },
            ],
            exports: [],
        });
        // Stage 3 carries `List(t)` and recursive nominals (named definitions with a depth cap).
        expect(result.ok).toBe(true);
    });

    it('accepts an exported entry with a checked error', () => {
        const result = validate({
            root: '/app/main.lm',
            modules: {
                '/app/main.lm': `alias Failure = [Boom]
run :: () ={Failure}> ()
fn run() { throw Boom }
`,
            },
            operations: [],
            exports: [{ name: 'run' }],
        });
        // Stage 2 carries checked errors out of a public entry as a value, not a rejection.
        expect(result.ok).toBe(true);
    });

    it('accepts a checked error case with a payload', () => {
        const result = validate({
            root: '/app/main.lm',
            modules: {
                '/app/Console.lm': `alias Failure = [Boom(String)]
type Console = {}
impl Console {
    line :: () ={Failure}> ()
    fn line() { () }
}`,
                '/app/main.lm': 'import Console\n()',
            },
            operations: [{ module: '/app/Console.lm', name: 'Console.line', ownerId: 'fixture' }],
            exports: [],
        });
        // Error payloads travel in the error row's union, like any other union case.
        expect(result.ok).toBe(true);
    });

    it('refuses ABI 2/3 and an entry that waits', () => {
        const abi2 = validate({
            root: '/app/main.lm',
            modules: { '/app/main.lm': ECHO_SOURCE },
            operations: [],
            exports: [{ name: 'echo' }],
            abiVersion: 2,
        });
        expect(abi2.ok).toBe(false);
        if (!abi2.ok)
            expect(abi2.diagnostics.map((entry) => entry.code)).toContain(
                'boundary/unsupported-abi',
            );
        const abi3 = validate({
            root: '/app/main.lm',
            modules: { '/app/main.lm': ECHO_SOURCE },
            operations: [],
            exports: [{ name: 'echo' }],
            abiVersion: 3,
        });
        expect(abi3.ok).toBe(false);
        if (!abi3.ok)
            expect(abi3.diagnostics.map((entry) => entry.code)).toContain(
                'boundary/unsupported-abi',
            );
        // The operation may be declared, as for every adapter, but nothing here can perform it.
        const waiting = (main: string) => {
            const result = validate({
                root: '/app/main.lm',
                modules: {
                    '/app/Console.lm': CONSOLE_MODULE().replace('!Stdout', '!Stdout, !Async'),
                    '/app/main.lm': `import Console\nfn run() { ${main} }\n()`,
                },
                operations: [
                    { module: '/app/Console.lm', name: 'Console.line', ownerId: 'fixture' },
                ],
                exports: [{ name: 'run' }],
                effectAliases: boundaryEffectAliases,
            });
            return result.ok ? [] : result.diagnostics.map((entry) => entry.code);
        };
        expect(waiting('1')).toEqual([]);
        expect(waiting('Console.line("a")')).toEqual(['boundary/no-scheduler']);
    });
});

describe('wasm-direct-node: malformed frames', () => {
    it('traps 7 on a truncated argument frame instead of decoding past it', () => {
        const plan = echoPlan();
        const loader = instantiate(plan);
        loader.clearTrap();
        (loader.exports.reset as () => void)();
        const ptr = (loader.exports.scratch_allocate as (size: number) => number)(8);
        expect(() =>
            (loader.exports.entry_0 as (p: number, n: number) => number)(ptr, 0),
        ).toThrow();
        expect(loader.lastTrap()).toBe(7);
    });

    it('traps 7 on an unknown response status and an unknown error discriminator', () => {
        const plan = hostedPlan();
        const badStatus = instantiate(plan, () => ({
            status: 'raw',
            bytes: new Uint8Array([0, 0, 0, 0, 9, 0, 0, 0]),
        }));
        badStatus.clearTrap();
        expect(() => badStatus.call(0, [])).toThrow();
        expect(badStatus.lastTrap()).toBe(7);

        const badDiscriminator = instantiate(plan, () => ({
            status: 'raw',
            bytes: new Uint8Array([4, 0, 0, 0, 1, 0, 0, 0, 99, 0, 0, 0]),
        }));
        badDiscriminator.clearTrap();
        expect(() => badDiscriminator.call(0, [])).toThrow();
        expect(badDiscriminator.lastTrap()).toBe(7);
    });
});
