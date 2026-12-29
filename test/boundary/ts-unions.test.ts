// Platform unions stage 5: the TypeScript profile's public union API (`laminar_generated/
// bindings.ts`), the adapters around hosted calls and exported roots, and their staging for Node
// and browser builds. A real TypeScript host (typed against the generated declarations) runs the
// same corpus as the C and Go stages: both cases through generated constructors and predicates,
// parameters and results, nesting, multi-payload cases, byte copies, malformed input in both
// directions, and a union carried inside a checked-error payload beside a real declared error.
import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
    assembleArtifact,
    emitBoundary,
    localToolchainResolver,
    memoryInputMaterializer,
    runArtifact,
    type EmittedBoundary,
} from '@/src/boundary/index.ts';
import { defaultAssemblyDrivers, defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from './fixture.ts';
import { tsTarget } from '@/src/backend/target.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = (prefix: string): string => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.push(root);
    return root;
};

const HOST_MODULE = `alias HostError = [Broken(String), Rejected([Found(String), Missing])]
type Lookup = {}
impl Lookup {
    lookup :: (String) ={HostError}> [Found(String), Missing]
    fn lookup(key) { Missing }
    bytes :: ([Bytes(Vector(U8)), Empty]) => [Bytes(Vector(U8)), Empty]
    fn bytes(value) { value }
    pair :: ([Pair(String, String, Int), None]) => [Pair(String, String, Int), None]
    fn pair(value) { value }
    record :: ({first: String, id: Int, hit: [Found(String), Missing]}) => {first: String, id: Int, hit: [Found(String), Missing]}
    fn record(value) { value }
    nested :: ([Outer([Inner(String, Int), Nothing]), Bare(String)]) => [Outer([Inner(String, Int), Nothing]), Bare(String)]
    fn nested(value) { value }
    single :: ([Only(Int)]) => [Only(Int)]
    fn single(value) { value }
    colors :: ([Red, Green, Blue]) => [Red, Green, Blue]
    fn colors(value) { value }
    type Point = {name: String, x: Int}
    wrapped :: ([Wrap(Point, Int), Zero]) => [Wrap(Point, Int), Zero]
    fn wrapped(value) { value }
    plain :: (Int) => Int
    fn plain(n) { n }
}

appLookup :: (String) => [Found(String), Missing]
fn appLookup(key) {
    try { Lookup.lookup(key) } catch {
        Broken(message) -> Found(message)
        Rejected(value) -> value
    }
}
appClassify :: (String) => {kind: String, hit: [Found(String), Missing]}
fn appClassify(key) {
    try { {kind: "ok", hit: Lookup.lookup(key)} } catch {
        Broken(message) -> {kind: "broken", hit: Found(message)}
        Rejected(value) -> {kind: "rejected", hit: value}
    }
}
appBytes :: ([Bytes(Vector(U8)), Empty]) => [Bytes(Vector(U8)), Empty]
fn appBytes(value) { Lookup.bytes(value) }
appPair :: ([Pair(String, String, Int), None]) => [Pair(String, String, Int), None]
fn appPair(value) { Lookup.pair(value) }
appRecord :: ({first: String, id: Int, hit: [Found(String), Missing]}) => {first: String, id: Int, hit: [Found(String), Missing]}
fn appRecord(value) { Lookup.record(value) }
appNested :: ([Outer([Inner(String, Int), Nothing]), Bare(String)]) => [Outer([Inner(String, Int), Nothing]), Bare(String)]
fn appNested(value) { Lookup.nested(value) }
appSingle :: ([Only(Int)]) => [Only(Int)]
fn appSingle(value) { Lookup.single(value) }
appColors :: ([Red, Green, Blue]) => [Red, Green, Blue]
fn appColors(value) { Lookup.colors(value) }
appWrapped :: ([Wrap(Lookup.Point, Int), Zero]) => [Wrap(Lookup.Point, Int), Zero]
fn appWrapped(value) { Lookup.wrapped(value) }
appPlain :: (Int) => Int
fn appPlain(n) { Lookup.plain(n) }
`;

const NAMES = [
    'lookup',
    'bytes',
    'pair',
    'record',
    'nested',
    'single',
    'colors',
    'wrapped',
    'plain',
];
const EXPORTS = [...NAMES, 'classify'];
const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

function emitCorpus(
    profile: 'ts-node' | 'ts-browser',
    optimize = true,
    modules: Record<string, string> = {},
): EmittedBoundary {
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': HOST_MODULE, ...modules },
        operations: NAMES.map((name) => ({
            module: '/Lookup.lm',
            name: `Lookup.${name}`,
            ownerId: 'fixture',
        })),
        exports: EXPORTS.map((name) => ({ name: `app${pascal(name)}` })),
        profile,
        target: tsTarget('unions', profile === 'ts-browser' ? { features: ['browser'] } : {}),
        assembly: {
            root: '/assembly',
            profile,
            declaration: { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
        },
    });
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation, n) => ({
                operation: operation.id,
                symbol: `host${pascal(NAMES[n]!)}`,
            })),
            exports: fixture.exports.map((entry, n) => ({
                definition: entry.definition,
                symbol: `app${pascal(EXPORTS[n]!)}`,
            })),
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
    return emitBoundary(checked.value, defaultBoundaryTargets, { optimization: { optimize } });
}

const fileText = (emitted: EmittedBoundary, path: string): string =>
    emitted.files.find((file) => file.path === path)?.text ??
    (() => {
        throw Error(`No emitted file ${path}`);
    })();

/** The `LmU_<fingerprint>` name of the union declared with exactly these case names. */
function unionName(bindings: string, cases: string): string {
    for (const match of bindings.matchAll(
        /\/\*\* Wire union [0-9a-f]+: ([^*]*?)\. \*\/\nexport type (LmU_[0-9a-f]+) =/g,
    ))
        if (match[1] === cases) return match[2]!;
    throw Error(`No union with cases ${cases}`);
}

const HOST = (inner: string) => String.raw`
import { LaminarThrow } from './laminar_generated/program.js';
import {
    LmHostLookupResult,
    LmHostBytesArg0,
    LmHostBytesArg0__is,
    LmHostBytesResult,
    LmHostPairArg0,
    LmHostPairArg0__is,
    LmHostPairResult,
    LmHostNestedArg0,
    LmHostNestedArg0__is,
    LmHostNestedResult,
    LmHostSingleArg0,
    LmHostSingleResult,
    LmHostColorsArg0,
    LmHostColorsResult,
    LmHostWrappedArg0,
    LmHostWrappedArg0__is,
    LmHostWrappedResult,
    ${inner} as InnerU,
} from './laminar_generated/bindings.js';

export const hello = 'héllo ✓';
export const control = { mode: 'normal' };
export const stats = {
    calls: 0,
    received: undefined as Uint8Array | undefined,
    given: undefined as Uint8Array | undefined,
    reenter: undefined as (() => unknown) | undefined,
    argument: undefined as unknown,
};

export function hostLookup(key: string): LmHostLookupResult {
    stats.calls++;
    if (control.mode === 'reenter') stats.reenter!();
    if (control.mode === 'broken') throw new LaminarThrow({ tag: 'Broken', items: ['boom'] });
    if (control.mode === 'rejected')
        throw new LaminarThrow({ tag: 'Rejected', items: [LmHostLookupResult.Found(hello)] });
    if (control.mode === 'rejectedMissing')
        throw new LaminarThrow({ tag: 'Rejected', items: [LmHostLookupResult.Missing()] });
    if (control.mode === 'rejectedBad')
        throw new LaminarThrow({ tag: 'Rejected', items: [{ tag: 'Nope' }] });
    if (control.mode === 'rejectedArity') throw new LaminarThrow({ tag: 'Rejected', items: [] });
    if (control.mode === 'unrelated') throw new Error('host exploded');
    if (control.mode === 'badResult') return { tag: 'Nope' } as never;
    if (control.mode === 'extraItems') return { tag: 'Missing', items: [] } as never;
    if (control.mode === 'wrongPayload') return { tag: 'Found', items: [7] } as never;
    if (control.mode === 'shortItems') return { tag: 'Found', items: [] } as never;
    if (control.mode === 'notObject') return 3 as never;
    if (key === 'hit') return LmHostLookupResult.Found(hello);
    return LmHostLookupResult.Missing();
}

export function hostBytes(a0: LmHostBytesArg0): LmHostBytesResult {
    stats.calls++;
    stats.argument = a0;
    if (control.mode === 'badBytes') return { tag: 'Bytes', items: [[1, 2]] } as never;
    if (LmHostBytesArg0__is.Bytes(a0)) {
        const data = a0.items[0];
        if (!(data instanceof Uint8Array)) throw new Error('bytes are not a Uint8Array');
        stats.received = data;
        const out = new Uint8Array(data.length + 1);
        data.forEach((byte, index) => (out[index] = byte + 1));
        out[data.length] = 0x7f;
        stats.given = out;
        return LmHostBytesResult.Bytes(out);
    }
    return LmHostBytesResult.Empty();
}

export function hostPair(a0: LmHostPairArg0): LmHostPairResult {
    stats.calls++;
    if (LmHostPairArg0__is.Pair(a0)) {
        const [a, b, n] = a0.items;
        return LmHostPairResult.Pair(b, a, n + 1);
    }
    return LmHostPairResult.None();
}

export function hostRecord(a0: {
    readonly first: string;
    readonly id: number;
    readonly hit: LmHostLookupResult;
}) {
    stats.calls++;
    stats.argument = a0;
    return {
        first: a0.first,
        id: a0.id + 1,
        hit: a0.hit.tag === 'Found' ? LmHostLookupResult.Missing() : LmHostLookupResult.Found(hello),
    };
}

export function hostNested(a0: LmHostNestedArg0): LmHostNestedResult {
    stats.calls++;
    if (LmHostNestedArg0__is.Outer(a0)) {
        const inner: InnerU = a0.items[0];
        if (inner.tag === 'Inner') {
            const [text, n] = inner.items;
            return LmHostNestedResult.Outer({ tag: 'Inner', items: [text, n + 1] });
        }
        return LmHostNestedResult.Bare('was nothing');
    }
    if (a0.items[0] !== 'bare') throw new Error('unexpected Bare payload');
    return LmHostNestedResult.Outer({ tag: 'Nothing' });
}

export function hostSingle(a0: LmHostSingleArg0): LmHostSingleResult {
    stats.calls++;
    return LmHostSingleResult.Only(a0.items[0] * 2);
}

export function hostColors(a0: LmHostColorsArg0): LmHostColorsResult {
    stats.calls++;
    if (Object.hasOwn(a0, 'items')) throw new Error('a nullary case carries items');
    return a0.tag === 'Red'
        ? LmHostColorsResult.Green()
        : a0.tag === 'Green'
          ? LmHostColorsResult.Blue()
          : LmHostColorsResult.Red();
}

export function hostWrapped(a0: LmHostWrappedArg0): LmHostWrappedResult {
    stats.calls++;
    if (LmHostWrappedArg0__is.Wrap(a0)) {
        const [point, n] = a0.items;
        return LmHostWrappedResult.Wrap({ name: point.name + '!', x: point.x + 1 }, n + 1);
    }
    return LmHostWrappedResult.Zero();
}

export function hostPlain(n: number): number {
    stats.calls++;
    return n + 1;
}
`;

/** The artifact driver: prints one JSON summary, so a built tree can be run by Node. */
const DRIVER = String.raw`
import * as program from './laminar_generated/program.js';
import { LmHostLookupResult, LmHostSingleArg0 } from './laminar_generated/bindings.js';
import { control } from './host.js';

declare const console: { log(text: string): void };

const out: Record<string, unknown> = {};
out.hit = program.appLookup('hit');
out.miss = program.appLookup('miss');
out.single = program.appSingle(LmHostSingleArg0.Only(21));
const bytes = program.appBytes({ tag: 'Bytes', items: [Uint8Array.of(1, 2, 3)] });
out.bytes = bytes.tag === 'Bytes' ? Array.from(bytes.items[0]) : [];
out.colors = program.appColors({ tag: 'Blue' });
out.plain = program.appPlain(41);
control.mode = 'rejected';
out.classify = program.appClassify('x');
control.mode = 'broken';
out.broken = program.appClassify('x');
out.tags = [LmHostLookupResult.Found('x').tag, LmHostLookupResult.Missing().tag];
console.log(JSON.stringify(out));
`;

const EXPECTED_DRIVER_OUTPUT = {
    hit: { tag: 'Found', items: ['héllo ✓'] },
    miss: { tag: 'Missing' },
    single: { tag: 'Only', items: [42] },
    bytes: [2, 3, 4, 127],
    colors: { tag: 'Red' },
    plain: 42,
    classify: { kind: 'rejected', hit: { tag: 'Found', items: ['héllo ✓'] } },
    broken: { kind: 'broken', hit: { tag: 'Found', items: ['boom'] } },
    tags: ['Found', 'Missing'],
};

function stage(emitted: EmittedBoundary): string {
    const root = temp('boundary-ts-unions-');
    const bindings = fileText(emitted, 'host/ts/laminar_generated/bindings.ts');
    const files: Record<string, string> = {
        'host/ts/host.ts': HOST(unionName(bindings, 'Inner | Nothing')),
        'host/ts/driver.ts': DRIVER,
    };
    for (const file of emitted.files) files[file.path] = file.text;
    for (const [path, text] of Object.entries(files)) {
        const target = join(root, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text);
    }
    return root;
}

type Program = Record<string, (...args: unknown[]) => any> & {
    LifecycleError: new (message: string) => Error;
    LaminarTrap: new (code: string, message: string) => Error;
};
type Host = {
    control: { mode: string };
    stats: {
        calls: number;
        received?: Uint8Array;
        given?: Uint8Array;
        reenter?: () => unknown;
        argument: unknown;
    };
    hello: string;
};

async function load(optimize: boolean) {
    const root = stage(emitCorpus('ts-node', optimize));
    const program = (await import(join(root, 'host/ts/laminar_generated/program.ts'))) as Program;
    const host = (await import(join(root, 'host/ts/host.ts'))) as unknown as Host;
    return { root, program, host };
}

const run = (command: string, args: string[], cwd: string) => {
    const out = spawnSync(command, args, { cwd, encoding: 'utf8' });
    if (out.status !== 0) throw Error(`${command}: ${out.status}\n${out.stdout}\n${out.stderr}`);
    return out.stdout;
};

/** Run a call and return the thrown error (the call must throw). */
const thrown = (call: () => unknown): Error => {
    try {
        call();
    } catch (error) {
        return error as Error;
    }
    throw Error('expected the call to throw');
};

for (const optimize of [true, false])
    describe(`ts-node unions (optimization ${optimize ? 'on' : 'off'})`, () => {
        let ctx!: Awaited<ReturnType<typeof load>>;
        let hello = '';
        const reset = () => {
            ctx.host.control.mode = 'normal';
            ctx.host.stats.reenter = undefined;
        };
        const invalid = (call: () => unknown, pattern: RegExp) => {
            const before = ctx.host.stats.calls;
            const error = thrown(call);
            expect(error.name).toBe('LaminarTrap');
            expect((error as Error & { code?: string }).code).toBe('invalid-value');
            expect(error.message).toMatch(pattern);
            // A validation failure never reaches the host, and the entry guard is released.
            expect(ctx.host.stats.calls).toBe(before);
            expect(ctx.program.appPlain!(1)).toBe(2);
        };

        it('loads the generated program and host', async () => {
            ctx = await load(optimize);
            hello = ctx.host.hello;
        });

        it('returns both cases of a hosted union result through generated constructors', () => {
            reset();
            const hit = ctx.program.appLookup!('hit');
            expect(hit).toEqual({ tag: 'Found', items: [hello] });
            const miss = ctx.program.appLookup!('miss');
            expect(miss).toEqual({ tag: 'Missing' });
            expect(Object.hasOwn(miss, 'items')).toBe(false);
            expect(Object.getPrototypeOf(hit)).toBe(Object.prototype);
        });

        it('treats a union as ordinary data and a declared error as an error', () => {
            reset();
            // A real declared error raised beside a successful union result.
            const ok = ctx.program.appClassify!('hit');
            expect(ok).toEqual({ kind: 'ok', hit: { tag: 'Found', items: [hello] } });
            ctx.host.control.mode = 'broken';
            expect(ctx.program.appClassify!('hit')).toEqual({
                kind: 'broken',
                hit: { tag: 'Found', items: ['boom'] },
            });
            // A union carried inside a checked-error payload.
            ctx.host.control.mode = 'rejected';
            expect(ctx.program.appClassify!('hit')).toEqual({
                kind: 'rejected',
                hit: { tag: 'Found', items: [hello] },
            });
            ctx.host.control.mode = 'rejectedMissing';
            expect(ctx.program.appClassify!('hit')).toEqual({
                kind: 'rejected',
                hit: { tag: 'Missing' },
            });
            ctx.host.control.mode = 'rejected';
            expect(ctx.program.appLookup!('hit')).toEqual({ tag: 'Found', items: [hello] });
            reset();
        });

        it('rejects a malformed union inside an error payload as invalid-value', () => {
            for (const [mode, pattern] of [
                ['rejectedBad', /Rejected\.items\[0\]: unknown case "Nope"/],
                ['rejectedArity', /expected 1 payload item\(s\), got 0/],
            ] as const) {
                ctx.host.control.mode = mode;
                const error = thrown(() => ctx.program.appLookup!('hit'));
                expect(error.name).toBe('LaminarTrap');
                expect((error as Error & { code?: string }).code).toBe('invalid-value');
                expect(error.message).toMatch(pattern);
                expect(error.message).toMatch(/^hosted hostLookup error/);
                reset();
                expect(ctx.program.appPlain!(1)).toBe(2);
            }
        });

        it('lets an unrelated host exception propagate unchanged', () => {
            ctx.host.control.mode = 'unrelated';
            const error = thrown(() => ctx.program.appLookup!('hit'));
            expect(error.message).toBe('host exploded');
            reset();
            expect(ctx.program.appPlain!(1)).toBe(2);
        });

        it('leaves unions-free operations untouched', () => {
            expect(ctx.program.appPlain!(41)).toBe(42);
        });

        it('converts multi-payload, nullary, single and nested cases in both directions', () => {
            reset();
            expect(ctx.program.appPair!({ tag: 'Pair', items: ['a', 'b', 3] })).toEqual({
                tag: 'Pair',
                items: ['b', 'a', 4],
            });
            expect(ctx.program.appPair!({ tag: 'None' })).toEqual({ tag: 'None' });
            expect(ctx.program.appSingle!({ tag: 'Only', items: [21] })).toEqual({
                tag: 'Only',
                items: [42],
            });
            expect(ctx.program.appColors!({ tag: 'Red' })).toEqual({ tag: 'Green' });
            expect(ctx.program.appColors!({ tag: 'Green' })).toEqual({ tag: 'Blue' });
            expect(ctx.program.appColors!({ tag: 'Blue' })).toEqual({ tag: 'Red' });
            expect(
                ctx.program.appNested!({
                    tag: 'Outer',
                    items: [{ tag: 'Inner', items: ['deep', 6] }],
                }),
            ).toEqual({ tag: 'Outer', items: [{ tag: 'Inner', items: ['deep', 7] }] });
            expect(ctx.program.appNested!({ tag: 'Outer', items: [{ tag: 'Nothing' }] })).toEqual({
                tag: 'Bare',
                items: ['was nothing'],
            });
            expect(ctx.program.appNested!({ tag: 'Bare', items: ['bare'] })).toEqual({
                tag: 'Outer',
                items: [{ tag: 'Nothing' }],
            });
            expect(
                ctx.program.appWrapped!({
                    tag: 'Wrap',
                    items: [{ name: 'p', x: 1 }, 9],
                }),
            ).toEqual({ tag: 'Wrap', items: [{ name: 'p!', x: 2 }, 10] });
            expect(ctx.program.appWrapped!({ tag: 'Zero' })).toEqual({ tag: 'Zero' });
        });

        it('converts a union nested in a record in both directions', () => {
            reset();
            const result = ctx.program.appRecord!({
                first: 'one',
                id: 4,
                hit: { tag: 'Found', items: ['x'] },
            });
            expect(result).toEqual({ first: 'one', id: 5, hit: { tag: 'Missing' } });
            expect(
                ctx.program.appRecord!({ first: 'one', id: 4, hit: { tag: 'Missing' } }),
            ).toEqual({ first: 'one', id: 5, hit: { tag: 'Found', items: [hello] } });
        });

        it('copies byte payloads: neither side aliases the other', () => {
            reset();
            const input = Uint8Array.of(1, 2, 3);
            const result = ctx.program.appBytes!({ tag: 'Bytes', items: [input] });
            const { received, given } = ctx.host.stats;
            expect(received).toBeInstanceOf(Uint8Array);
            expect(received).not.toBe(input);
            expect(Array.from(received!)).toEqual([1, 2, 3]);
            // The result is a fresh Uint8Array, not the host's.
            const bytes = result.items[0] as Uint8Array;
            expect(bytes).toBeInstanceOf(Uint8Array);
            expect(bytes).not.toBe(given);
            expect(Array.from(bytes)).toEqual([2, 3, 4, 127]);
            // Later mutation on either side is invisible to the other.
            input[0] = 99;
            given![0] = 99;
            received![1] = 99;
            expect(Array.from(bytes)).toEqual([2, 3, 4, 127]);
            expect(ctx.program.appBytes!({ tag: 'Bytes', items: [new Uint8Array()] })).toEqual({
                tag: 'Bytes',
                items: [Uint8Array.of(127)],
            });
            expect(ctx.program.appBytes!({ tag: 'Empty' })).toEqual({ tag: 'Empty' });
        });

        it('rejects malformed hosted results as invalid-value, before use', () => {
            for (const [mode, pattern] of [
                ['badResult', /unknown case "Nope"/],
                ['extraItems', /must omit items/],
                ['wrongPayload', /expected a string/],
                ['shortItems', /expected 1 payload item\(s\), got 0/],
                ['notObject', /expected an object/],
            ] as const) {
                ctx.host.control.mode = mode;
                const error = thrown(() => ctx.program.appLookup!('hit'));
                expect(error.name).toBe('LaminarTrap');
                expect((error as Error & { code?: string }).code).toBe('invalid-value');
                expect(error.message).toMatch(pattern);
                expect(error.message).toMatch(/^hosted hostLookup result/);
                // Not an unhandled Laminar error: the program cannot catch it.
                expect(error.name).not.toBe('LaminarThrow');
                reset();
                expect(ctx.program.appPlain!(1)).toBe(2);
            }
            ctx.host.control.mode = 'badBytes';
            const error = thrown(() => ctx.program.appBytes!({ tag: 'Empty' }));
            expect(error.message).toMatch(/expected a Uint8Array/);
            reset();
        });

        it('rejects malformed exported-wrapper input before the program or host runs', () => {
            reset();
            const loop: any = { tag: 'Only' };
            loop.items = [loop];
            const sparse: unknown[] = [];
            sparse.length = 1;
            const accessorTag = {
                get tag() {
                    return 'Only';
                },
                items: [1],
            };
            const accessorItems = { tag: 'Only', items: [1] };
            Object.defineProperty(accessorItems.items, 0, { get: () => 1 });
            const accessorList = {
                tag: 'Only',
                get items() {
                    return [1];
                },
            };
            const cases: [string, unknown, RegExp][] = [
                ['unknown case', { tag: 'Nope', items: [1] }, /unknown case "Nope"/],
                ['non-string tag', { tag: 1, items: [1] }, /tag must be a string/],
                ['missing tag', { items: [1] }, /missing property tag/],
                ['null', null, /expected an object/],
                ['a number', 3, /expected an object/],
                ['a string', 'Only', /expected an object/],
                ['missing items', { tag: 'Only' }, /missing property items/],
                [
                    'non-array items',
                    { tag: 'Only', items: { 0: 1, length: 1 } },
                    /must be an array/,
                ],
                [
                    'too few items',
                    { tag: 'Only', items: [] },
                    /expected 1 payload item\(s\), got 0/,
                ],
                ['too many items', { tag: 'Only', items: [1, 2] }, /got 2/],
                ['sparse items', { tag: 'Only', items: sparse }, /missing property 0/],
                ['wrong payload type', { tag: 'Only', items: ['1'] }, /expected a safe integer/],
                ['unsafe integer', { tag: 'Only', items: [2 ** 60] }, /expected a safe integer/],
                ['fractional integer', { tag: 'Only', items: [1.5] }, /expected a safe integer/],
                ['bigint for Int', { tag: 'Only', items: [1n] }, /expected a safe integer/],
                ['accessor tag', accessorTag, /property tag is an accessor/],
                ['accessor element', accessorItems, /property 0 is an accessor/],
                ['accessor items', accessorList, /property items is an accessor/],
                ['a cycle', loop, /expected a safe integer/],
            ];
            for (const [, value, pattern] of cases)
                invalid(() => ctx.program.appSingle!(value), pattern);
            invalid(() => ctx.program.appColors!({ tag: 'Red', items: [] }), /must omit items/);
            invalid(() => ctx.program.appColors!({ tag: 'Red', items: [1] }), /must omit items/);
            invalid(
                () =>
                    ctx.program.appColors!({
                        get tag() {
                            return 'Red';
                        },
                    }),
                /property tag is an accessor/,
            );
            invalid(() => ctx.program.appBytes!({ tag: 'Bytes', items: [[1, 2]] }), /Uint8Array/);
            invalid(
                () => ctx.program.appBytes!({ tag: 'Bytes', items: [new Uint16Array(2)] }),
                /Uint8Array/,
            );
            invalid(
                () =>
                    ctx.program.appNested!({
                        tag: 'Outer',
                        items: [{ tag: 'Inner', items: ['a'] }],
                    }),
                /Outer.*Inner.*expected 2 payload item/,
            );
            invalid(
                () => ctx.program.appNested!({ tag: 'Outer', items: [{ tag: 'Wrong' }] }),
                /Outer\.items\[0\]|unknown case "Wrong"/,
            );
            invalid(() => ctx.program.appRecord!({ first: 'a', id: 1 }), /missing property hit/);
            invalid(
                () => ctx.program.appRecord!({ first: 1, id: 1, hit: { tag: 'Missing' } }),
                /\.first: expected a string/,
            );
            invalid(
                () =>
                    ctx.program.appRecord!({ first: 'a', id: 1, hit: { tag: 'Found', items: [] } }),
                /\.hit.*expected 1 payload item/,
            );
            invalid(() => ctx.program.appRecord!(null), /expected an object/);
            invalid(
                () =>
                    ctx.program.appRecord!({
                        first: 'a',
                        get id() {
                            return 1;
                        },
                        hit: { tag: 'Missing' },
                    }),
                /property id is an accessor/,
            );
            invalid(
                () => ctx.program.appPair!({ tag: 'Pair', items: ['a', 'b', 1.5] }),
                /items\[2\]: expected a safe integer/,
            );
        });

        it('keeps the entry guard: a hosted call may not re-enter the program', () => {
            reset();
            ctx.host.control.mode = 'reenter';
            ctx.host.stats.reenter = () => ctx.program.appSingle!({ tag: 'Only', items: [1] });
            const error = thrown(() => ctx.program.appLookup!('hit'));
            expect(error.name).toBe('LifecycleError');
            expect(error.message).toBe('entry is not available');
            reset();
            expect(ctx.program.appLookup!('hit')).toEqual({ tag: 'Found', items: [hello] });
        });
    });

describe('ts-node unions: generated public API and staging', () => {
    const emitted = emitCorpus('ts-node');
    const bindings = fileText(emitted, 'host/ts/laminar_generated/bindings.ts');
    const program = fileText(emitted, 'host/ts/laminar_generated/program.ts');

    it('publishes types, constructors, predicates and tags per union, and aliases', () => {
        const found = unionName(bindings, 'Found | Missing');
        expect(bindings).toContain(`export type ${found} =\n`);
        expect(bindings).toContain(`export const ${found} = {`);
        expect(bindings).toContain(`export const ${found}__is = {`);
        expect(bindings).toContain(`export const ${found}__tags = ["Found", "Missing"] as const;`);
        expect(bindings).toContain(
            '| { readonly tag: "Found"; readonly items: readonly [string] }',
        );
        expect(bindings).toContain('| { readonly tag: "Missing" }');
        // Constructor namespace keys are the original case names.
        expect(bindings).toContain('["Found"]: (v0: string)');
        expect(bindings).toContain('["Missing"]: ()');
        expect(bindings).toContain(`export type LmHostLookupResult = ${found};`);
        expect(bindings).toContain(`export const LmHostLookupResult = ${found};`);
        expect(bindings).toContain(`export const LmHostLookupResult__tags = ${found}__tags;`);
        expect(bindings).toContain('readonly [Uint8Array]');
        // The bindings module is self-contained: nothing is imported, so no import cycle.
        expect(bindings).not.toMatch(/^\s*import\b/m);
    });

    it('imports only types from the bindings module into the program', () => {
        expect(program).toMatch(
            /^import type \{ [^}]*LmU_[0-9a-f]+[^}]* \} from "\.\/bindings\.js";$/m,
        );
        expect(program).not.toMatch(/^import \{[^}]*\} from "\.\/bindings/m);
        expect(program).toContain('export function appLookup(key: string): LmU_');
    });

    it('lists the bindings module among the generated build inputs and the inventory', () => {
        const generated = emitted.recipe.generated.find(
            (entry) => entry.path === 'host/ts/laminar_generated/bindings.ts',
        );
        expect(generated?.role).toBe('binding');
        expect(generated?.sha256).toBe(
            emitted.files.find((file) => file.path === 'host/ts/laminar_generated/bindings.ts')!
                .sha256,
        );
        expect(emitted.inventory.map((entry) => entry.path)).toContain(
            'host/ts/laminar_generated/bindings.ts',
        );
        // A boundary without a union emits no bindings module at all.
        const plain = emitCorpusWithoutUnions();
        expect(plain.files.map((file) => file.path)).not.toContain(
            'host/ts/laminar_generated/bindings.ts',
        );
        expect(plain.recipe.generated.map((entry) => entry.path)).not.toContain(
            'host/ts/laminar_generated/bindings.ts',
        );
    });

    it('changes the lowering and the recipe when a union changes, and carries the generator version', () => {
        const other = emitCorpus('ts-node', true, {
            '/Lookup.lm': HOST_MODULE.replace(
                'colors :: ([Red, Green, Blue]) => [Red, Green, Blue]',
                'colors :: ([Red, Green, Violet]) => [Red, Green, Violet]',
            ).replace(
                'appColors :: ([Red, Green, Blue]) => [Red, Green, Blue]',
                'appColors :: ([Red, Green, Violet]) => [Red, Green, Violet]',
            ),
        });
        expect(other.abiFingerprint).not.toBe(emitted.abiFingerprint);
        expect(
            other.recipe.generated.find((e) => e.path === 'host/ts/laminar_generated/bindings.ts')!
                .sha256,
        ).not.toBe(
            emitted.recipe.generated.find(
                (e) => e.path === 'host/ts/laminar_generated/bindings.ts',
            )!.sha256,
        );
        expect(emitted.generatorVersion).toBe(7);
        expect(emitted.recipe.generatorVersion).toBe(7);
    });

    it('emits identical public bindings for the Node and browser profiles', () => {
        const browser = emitCorpus('ts-browser');
        expect(fileText(browser, 'host/ts/laminar_generated/bindings.ts')).toBe(bindings);
        expect(browser.recipe.profile).toBe('ts-browser');
        expect(browser.recipe.generated.map((entry) => entry.path)).toContain(
            'host/ts/laminar_generated/bindings.ts',
        );
        expect(fileText(browser, 'host/ts/laminar_generated/program.ts')).toBe(program);
    });
});

/** The corpus with a union-free signature set (no bindings module is generated). */
function emitCorpusWithoutUnions(): EmittedBoundary {
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: {
            '/main.lm': 'import Lookup\n()',
            '/Lookup.lm': `type Lookup = {}
impl Lookup {
    plain :: (Int) => Int
    fn plain(n) { n }
}
appPlain :: (Int) => Int
fn appPlain(n) { Lookup.plain(n) }
`,
        },
        operations: [{ module: '/Lookup.lm', name: 'Lookup.plain', ownerId: 'fixture' }],
        exports: [{ name: 'appPlain' }],
        profile: 'ts-node',
        target: tsTarget('unions'),
        assembly: {
            root: '/assembly',
            profile: 'ts-node',
            declaration: { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
        },
    });
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: [{ operation: fixture.operations[0]!.id, symbol: 'hostPlain' }],
            exports: [{ definition: fixture.exports[0]!.definition, symbol: 'appPlain' }],
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
    return emitBoundary(checked.value, defaultBoundaryTargets);
}

const encoder = new TextEncoder();

function assemble(profile: 'ts-node' | 'ts-browser') {
    const emitted = emitCorpus(profile);
    const bindings = fileText(emitted, 'host/ts/laminar_generated/bindings.ts');
    const inputs = memoryInputMaterializer({
        files: [
            {
                path: 'host/ts/host.ts',
                bytes: encoder.encode(HOST(unionName(bindings, 'Inner | Nothing'))),
            },
            { path: 'host/ts/driver.ts', bytes: encoder.encode(DRIVER) },
        ],
    });
    const destination = join(temp('boundary-ts-unions-artifact-'), 'artifact');
    const result = assembleArtifact(
        emitted,
        {
            destination,
            inputs,
            resolver: localToolchainResolver,
            environment: {
                PATH: process.env.PATH ?? '',
                HOME: process.env.HOME ?? '',
                TMPDIR: process.env.TMPDIR ?? tmpdir(),
            } as NodeJS.ProcessEnv,
        },
        defaultAssemblyDrivers,
    );
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return { emitted, result: result.value, destination };
}

describe('ts-node unions: built artifact', () => {
    it('builds, inventories the generated modules and runs under Node', () => {
        const { result, emitted } = assemble('ts-node');
        const paths = result.files.map((file) => file.path);
        expect(paths).toContain('host/ts/laminar_generated/bindings.ts');
        expect(paths).toContain('host/ts/laminar_generated/program.ts');
        expect(paths).toContain('dist/host/ts/laminar_generated/bindings.js');
        expect(paths).toContain('dist/host/ts/laminar_generated/program.js');
        expect(paths).toContain('dist/host/ts/host.js');
        expect(
            result.files.find((file) => file.path === 'host/ts/laminar_generated/bindings.ts')!
                .sha256,
        ).toBe(
            emitted.files.find((file) => file.path === 'host/ts/laminar_generated/bindings.ts')!
                .sha256,
        );
        const outcome = runArtifact(result, { environment: process.env });
        if (!outcome.ok) throw Error(JSON.stringify(outcome.diagnostics, null, 2));
        expect(outcome.status).toBe(0);
        expect(JSON.parse(outcome.stdout)).toEqual(EXPECTED_DRIVER_OUTPUT);
    }, 120000);
});

describe('ts-browser unions: staged build', () => {
    it('stages the bindings module, resolves host imports and runs the built modules', async () => {
        const { result, destination } = assemble('ts-browser');
        const paths = result.files.map((file) => file.path);
        expect(paths).toContain('host/ts/laminar_generated/bindings.ts');
        expect(paths).toContain('dist/host/ts/laminar_generated/bindings.js');
        expect(paths).toContain('dist/host/ts/host.js');
        // Browser output: ES modules whose relative imports keep their staged paths.
        const host = readFileSync(join(destination, 'dist/host/ts/host.js'), 'utf8');
        expect(host).toContain("from './laminar_generated/bindings.js'");
        expect(host).toContain("from './laminar_generated/program.js'");
        const programJs = readFileSync(
            join(destination, 'dist/host/ts/laminar_generated/program.js'),
            'utf8',
        );
        expect(programJs).toContain('"../host.js"');
        expect(programJs).not.toContain('bindings.js');
        expect(programJs).not.toMatch(/\bnode:/);
        const built = (await import(
            join(destination, 'dist/host/ts/laminar_generated/program.js')
        )) as Program;
        expect(built.appLookup!('hit')).toEqual({ tag: 'Found', items: ['héllo ✓'] });
        expect(built.appLookup!('miss')).toEqual({ tag: 'Missing' });
        expect(built.appColors!({ tag: 'Blue' })).toEqual({ tag: 'Red' });
        expect(existsSync(join(destination, 'dist/host/ts/laminar_generated/bindings.js'))).toBe(
            true,
        );
    }, 120000);
});

describe('ts unions: emitted declarations', () => {
    const tsc = join(
        dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
        'bin',
        'tsc',
    );

    for (const profile of ['ts-node', 'ts-browser'] as const)
        it(`typechecks the host and emits declarations for ${profile}`, () => {
            const emitted = emitCorpus(profile);
            const root = stage(emitted);
            writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
            writeFileSync(
                join(root, 'tsconfig.json'),
                JSON.stringify({
                    compilerOptions: {
                        target: 'ES2022',
                        module: profile === 'ts-browser' ? 'ES2022' : 'NodeNext',
                        moduleResolution: profile === 'ts-browser' ? 'Bundler' : 'NodeNext',
                        ...(profile === 'ts-browser' ? { lib: ['ES2022', 'DOM'] } : {}),
                        strict: true,
                        noImplicitReturns: true,
                        skipLibCheck: true,
                        declaration: true,
                        outDir: 'dist',
                        rootDir: '.',
                        types: [],
                    },
                    include: ['host/ts'],
                }),
            );
            run(process.execPath, [tsc, '--project', join(root, 'tsconfig.json')], root);
            const bindings = readFileSync(
                join(root, 'dist/host/ts/laminar_generated/bindings.d.ts'),
                'utf8',
            );
            const program = readFileSync(
                join(root, 'dist/host/ts/laminar_generated/program.d.ts'),
                'utf8',
            );
            const found = unionName(
                fileText(emitted, 'host/ts/laminar_generated/bindings.ts'),
                'Found | Missing',
            );
            expect(bindings).toContain(`export type ${found} =`);
            expect(bindings).toContain(`export declare const ${found}: {`);
            expect(bindings).toContain(
                `export declare const ${found}__tags: readonly ["Found", "Missing"];`,
            );
            expect(bindings).toContain('readonly items: readonly [Uint8Array]');
            expect(bindings).not.toMatch(/\bimport\b/);
            // Exported wrappers are typed with the public unions, not the internal row types.
            expect(program).toContain(`export declare function appLookup(key: string): ${found};`);
            expect(program).toMatch(
                /export declare function appRecord\(value_2: \{\s+readonly first: string;\s+readonly hit: LmU_[0-9a-f]+;\s+readonly id: number;\s+\}\): \{/,
            );
            expect(program).toMatch(/^import type \{[^}]*\} from "\.\/bindings\.js";$/m);
            expect(program).not.toContain('__lm_');
        }, 120000);

    it('rejects ill-typed hosts against the generated declarations', () => {
        const emitted = emitCorpus('ts-node');
        const root = stage(emitted);
        const bindings = fileText(emitted, 'host/ts/laminar_generated/bindings.ts');
        const found = unionName(bindings, 'Found | Missing');
        writeFileSync(
            join(root, 'host/ts/bad.ts'),
            `import { ${found} as U } from './laminar_generated/bindings.js';\n` +
                `export const a: U = { tag: 'Found', items: [1] };\n` +
                `export const b: U = { tag: 'Missing', items: [] };\n` +
                `export const c: U = { tag: 'Nope' };\n` +
                `export const d = U.Found(3);\n`,
        );
        writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
        const result = spawnSync(
            process.execPath,
            [
                tsc,
                '--noEmit',
                '--strict',
                '--module',
                'NodeNext',
                '--moduleResolution',
                'NodeNext',
                '--target',
                'ES2022',
                '--skipLibCheck',
                '--types',
                '',
                join(root, 'host/ts/bad.ts'),
            ],
            { cwd: root, encoding: 'utf8' },
        );
        expect(result.status).not.toBe(0);
        expect(result.stdout.match(/bad\.ts\(\d+,/g)?.length).toBe(4);
    }, 120000);
});
