// Platform unions 03 stage 5: lists and vectors across the TypeScript profile's boundary. A host
// passes and receives ordinary JavaScript arrays (`readonly T[]` for parameters, `T[]` for
// results); the program converts them to and from its internal cons chains and `Vector`s in
// generated adapters, iteratively and by copy. The corpus covers records, unions, bytes beside
// `List(U8)`, nested lists, either container behind one wire shape (including one union reached
// through both containers), checked errors with a list payload, malformed input in both
// directions, staging for Node and browsers, and the emitted declarations.
import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

const ROW = '{id: Int, name: String}';
const FOUND = '[Found(String), Missing]';
const HOST_MODULE = `alias HostError = [Broken(String), Listed(Vector(String))]
type Lookup = {}
impl Lookup {
    rows :: (List(${ROW})) => List(${ROW})
    fn rows(value) { value }
    scores :: (Vector(Float)) => [Found(List(String)), Missing]
    fn scores(value) { Missing }
    found :: (List(${FOUND})) => List(${FOUND})
    fn found(value) { value }
    failing :: (Int) ={HostError}> List(Int)
    fn failing(n) { [] }
    mixed :: (List(U8), List(Vector(U8))) => List(Vector(U8))
    fn mixed(a, b) { b }
    carry :: ([Items(List(String)), Empty]) => [Items(List(String)), Empty]
    fn carry(value) { value }
    carryVec :: ([Items(Vector(String)), Empty]) => [Items(Vector(String)), Empty]
    fn carryVec(value) { value }
    grid :: (List(List(Int))) => List(List(Int))
    fn grid(value) { value }
    ints :: (List(Int), Vector(Int)) => Vector(Int)
    fn ints(value, other) { other }
    vints :: (Vector(Int)) => List(Int)
    fn vints(value) { [] }
    plain :: (Int) => Int
    fn plain(n) { n }
}

appRows :: (List(${ROW})) => List(${ROW})
fn appRows(value) { Lookup.rows(value) }
appScores :: (Vector(Float)) => [Found(List(String)), Missing]
fn appScores(value) { Lookup.scores(value) }
appFound :: (List(${FOUND})) => List(${FOUND})
fn appFound(value) { Lookup.found(value) }
appFailing :: (Int) => [Ok(List(Int)), Broke(String), Names(Vector(String))]
fn appFailing(n) {
    try { Ok(Lookup.failing(n)) } catch {
        Broken(message) -> Broke(message)
        Listed(names) -> Names(names)
    }
}
appMixed :: (List(U8), List(Vector(U8))) => List(Vector(U8))
fn appMixed(a, b) { Lookup.mixed(a, b) }
appCarry :: ([Items(List(String)), Empty]) => [Items(List(String)), Empty]
fn appCarry(value) { Lookup.carry(value) }
appCarryVec :: ([Items(Vector(String)), Empty]) => [Items(Vector(String)), Empty]
fn appCarryVec(value) { Lookup.carryVec(value) }
appGrid :: (List(List(Int))) => List(List(Int))
fn appGrid(value) { Lookup.grid(value) }
appInts :: (List(Int), Vector(Int)) => Vector(Int)
fn appInts(value, other) { Lookup.ints(value, other) }
appVints :: (Vector(Int)) => List(Int)
fn appVints(value) { Lookup.vints(value) }
appPlain :: (Int) => Int
fn appPlain(n) { Lookup.plain(n) }
echoRows :: (List(${ROW})) => List(${ROW})
fn echoRows(value) { value }
echoScores :: (Vector(Float)) => Vector(Float)
fn echoScores(value) { value }
echoGrid :: (List(List(String))) => List(List(String))
fn echoGrid(value) { value }
`;

const NAMES = [
    'rows',
    'scores',
    'found',
    'failing',
    'mixed',
    'carry',
    'carryVec',
    'grid',
    'ints',
    'vints',
    'plain',
];
const HOSTED = NAMES;
const EXPORTS = [
    'appRows',
    'appScores',
    'appFound',
    'appFailing',
    'appMixed',
    'appCarry',
    'appCarryVec',
    'appGrid',
    'appInts',
    'appVints',
    'appPlain',
    'echoRows',
    'echoScores',
    'echoGrid',
];
const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

type Corpus = { module: string; hosted: readonly string[]; exports: readonly string[] };
const CORPUS: Corpus = { module: HOST_MODULE, hosted: HOSTED, exports: EXPORTS };

/** A list-only corpus: no union anywhere, so no bindings module is generated. */
const ROWS_ONLY: Corpus = {
    module: `type Lookup = {}
impl Lookup {
    rows :: (List(${ROW})) => List(${ROW})
    fn rows(value) { value }
}
appRows :: (List(${ROW})) => List(${ROW})
fn appRows(value) { Lookup.rows(value) }
`,
    hosted: ['rows'],
    exports: ['appRows'],
};

function emitCorpus(
    profile: 'ts-node' | 'ts-browser',
    optimize = true,
    corpus: Corpus = CORPUS,
): EmittedBoundary {
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': corpus.module },
        operations: corpus.hosted.map((name) => ({
            module: '/Lookup.lm',
            name: `Lookup.${name}`,
            ownerId: 'fixture',
        })),
        exports: corpus.exports.map((name) => ({ name })),
        profile,
        target: tsTarget('lists', profile === 'ts-browser' ? { features: ['browser'] } : {}),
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
                symbol: `host${pascal(corpus.hosted[n]!)}`,
            })),
            exports: fixture.exports.map((entry, n) => ({
                definition: entry.definition,
                symbol: corpus.exports[n]!,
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

const ROW_TYPE = '{ readonly id: number; readonly name: string }';

const HOST = String.raw`
import { LaminarThrow } from './laminar_generated/program.js';

type Row = { readonly id: number; readonly name: string };
type Found = { readonly tag: 'Found'; readonly items: readonly [string] } | { readonly tag: 'Missing' };
type Items = { readonly tag: 'Items'; readonly items: readonly [string[]] } | { readonly tag: 'Empty' };

export const control = { mode: 'normal' };
export const stats = {
    calls: 0,
    rows: undefined as readonly Row[] | undefined,
    given: undefined as Row[] | undefined,
    scores: undefined as readonly number[] | undefined,
    bytes: undefined as readonly [readonly number[], readonly Uint8Array[]] | undefined,
    carried: undefined as unknown,
    reenter: undefined as (() => unknown) | undefined,
};

export function hostRows(a0: readonly Row[]): Row[] {
    stats.calls++;
    stats.rows = a0;
    if (control.mode === 'reenter') stats.reenter!();
    if (control.mode === 'notArray') return 3 as never;
    if (control.mode === 'typed') return new Uint8Array(2) as never;
    if (control.mode === 'badElement') return [{ id: 1, name: 'ok' }, { id: 2, name: 7 }] as never;
    if (control.mode === 'missingField') return [{ id: 1 }] as never;
    if (control.mode === 'sparse') {
        const sparse: Row[] = [];
        sparse.length = 2;
        return sparse;
    }
    if (control.mode === 'accessor') {
        const out: Row[] = [{ id: 1, name: 'a' }];
        Object.defineProperty(out, 0, { get: () => ({ id: 1, name: 'a' }) });
        return out;
    }
    if (control.mode === 'empty') return [];
    const out = a0.map((row) => ({ id: row.id + 1, name: row.name + '!' }));
    stats.given = out;
    return out;
}

export function hostScores(a0: readonly number[]): Found {
    stats.calls++;
    stats.scores = a0;
    if (control.mode === 'badPayload') return { tag: 'Found', items: [[1, 2] as never] };
    if (control.mode === 'badListPayload')
        return { tag: 'Found', items: [['a', 7] as never] } as never;
    if (a0.length === 0) return { tag: 'Missing' };
    return { tag: 'Found', items: [a0.map((value) => String(value * 2)) as never] } as never;
}

export function hostFound(a0: readonly Found[]): Found[] {
    stats.calls++;
    if (control.mode === 'badTag') return [{ tag: 'Nope' } as never];
    return a0.map((value) => (value.tag === 'Found' ? { tag: 'Missing' } : { tag: 'Found', items: ['filled'] })) as Found[];
}

export function hostFailing(a0: number): number[] {
    stats.calls++;
    if (control.mode === 'broken') throw new LaminarThrow({ tag: 'Broken', items: ['boom'] });
    if (control.mode === 'listed')
        throw new LaminarThrow({ tag: 'Listed', items: [['one', 'two', 'three']] });
    if (control.mode === 'listedBad')
        throw new LaminarThrow({ tag: 'Listed', items: [['fine', 7]] });
    if (control.mode === 'listedNotArray')
        throw new LaminarThrow({ tag: 'Listed', items: [new Uint8Array(1)] });
    return Array.from({ length: a0 }, (_, index) => a0 + index);
}

export function hostMixed(a0: readonly number[], a1: readonly Uint8Array[]): Uint8Array[] {
    stats.calls++;
    stats.bytes = [a0, a1];
    if (control.mode === 'badBytes') return [[1, 2] as never];
    return [...a1.map((bytes) => Uint8Array.from(bytes)), Uint8Array.from(a0), new Uint8Array(0)];
}

export function hostCarry(a0: Items): Items {
    stats.calls++;
    stats.carried = a0;
    if (a0.tag === 'Items') return { tag: 'Items', items: [[...a0.items[0], 'carry']] };
    return { tag: 'Empty' };
}

export function hostCarryVec(a0: Items): Items {
    stats.calls++;
    if (a0.tag === 'Items') return { tag: 'Items', items: [[...a0.items[0].map((s) => s + '?')]] };
    return { tag: 'Empty' };
}

export function hostGrid(a0: readonly (readonly number[])[]): number[][] {
    stats.calls++;
    if (control.mode === 'badGrid') return [[1], 2 as never] as never;
    return a0.map((row) => row.map((n) => n + 1));
}

export function hostInts(a0: readonly number[], a1: readonly number[]): number[] {
    stats.calls++;
    if (!Array.isArray(a1)) throw new Error('second argument is not an array');
    return [...a0, ...a1].reverse();
}

export function hostVints(a0: readonly number[]): number[] {
    stats.calls++;
    return a0.map((n) => n * 3);
}

export function hostPlain(n: number): number {
    stats.calls++;
    return n + 1;
}
`;

const ROWS_HOST = `
export function hostRows(a0: readonly { readonly id: number; readonly name: string }[]) {
    return a0.map((row) => ({ id: row.id + 1, name: row.name + '!' }));
}
`;

/** The artifact driver: prints one JSON summary, so a built tree can be run by Node. */
const DRIVER = String.raw`
import * as program from './laminar_generated/program.js';

declare const console: { log(text: string): void };

const out: Record<string, unknown> = {};
const rows: { id: number; name: string }[] = program.appRows([{ id: 1, name: 'a' }, { id: 2, name: 'b' }]);
out.rows = rows;
out.scores = program.appScores([1, 2]);
out.missing = program.appScores([]);
out.mixed = program.appMixed([3, 4], [Uint8Array.of(1, 2)]).map((bytes: Uint8Array) => Array.from(bytes));
out.grid = program.appGrid([[1], [2, 3], []]);
out.ints = program.appInts([1, 2, 3], [4]);
out.vints = program.appVints([1, 2, 3]);
out.echo = program.echoRows([{ id: 5, name: 'e' }]);
out.plain = program.appPlain(41);
console.log(JSON.stringify(out));
`;

const EXPECTED_DRIVER_OUTPUT = {
    rows: [
        { id: 2, name: 'a!' },
        { id: 3, name: 'b!' },
    ],
    scores: { tag: 'Found', items: [['2', '4']] },
    missing: { tag: 'Missing' },
    mixed: [[1, 2], [3, 4], []],
    grid: [[2], [3, 4], []],
    ints: [4, 3, 2, 1],
    vints: [3, 6, 9],
    echo: [{ id: 5, name: 'e' }],
    plain: 42,
};

function stage(emitted: EmittedBoundary, host = HOST): string {
    const root = temp('boundary-ts-lists-');
    const files: Record<string, string> = {
        'host/ts/host.ts': host,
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
};
type Host = {
    control: { mode: string };
    stats: {
        calls: number;
        rows?: readonly { id: number; name: string }[];
        given?: { id: number; name: string }[];
        scores?: readonly number[];
        bytes?: readonly [readonly number[], readonly Uint8Array[]];
        carried?: unknown;
        reenter?: () => unknown;
    };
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

const thrown = (call: () => unknown): Error => {
    try {
        call();
    } catch (error) {
        return error as Error;
    }
    throw Error('expected the call to throw');
};

for (const optimize of [true, false])
    describe(`ts-node lists (optimization ${optimize ? 'on' : 'off'})`, () => {
        let ctx!: Awaited<ReturnType<typeof load>>;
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
        const badResult = (mode: string, call: () => unknown, pattern: RegExp) => {
            ctx.host.control.mode = mode;
            const error = thrown(call);
            expect(error.name).toBe('LaminarTrap');
            expect((error as Error & { code?: string }).code).toBe('invalid-value');
            expect(error.message).toMatch(pattern);
            expect(error.name).not.toBe('LaminarThrow');
            reset();
            expect(ctx.program.appPlain!(1)).toBe(2);
        };

        it('loads the generated program and host', async () => {
            ctx = await load(optimize);
        });

        it('passes and returns a list of records as ordinary arrays', () => {
            reset();
            const input = [
                { id: 1, name: 'alpha ✓' },
                { id: 2, name: 'beta' },
            ];
            const result = ctx.program.appRows!(input);
            expect(result).toEqual([
                { id: 2, name: 'alpha ✓!' },
                { id: 3, name: 'beta!' },
            ]);
            expect(Array.isArray(result)).toBe(true);
            expect(Object.getPrototypeOf(result[0])).toBe(Object.prototype);
            // The host saw an array of plain records, never a cons chain or a Vector.
            const seen = ctx.host.stats.rows!;
            expect(Array.isArray(seen)).toBe(true);
            expect(seen).toEqual(input);
        });

        it('copies in both directions: neither side aliases the other', () => {
            reset();
            const input = [
                { id: 1, name: 'a' },
                { id: 2, name: 'b' },
            ];
            const result = ctx.program.appRows!(input);
            const { rows, given } = ctx.host.stats;
            expect(rows).not.toBe(input);
            expect(rows![0]).not.toBe(input[0]);
            expect(result).not.toBe(given);
            expect(result[0]).not.toBe(given![0]);
            // Later mutation on either side is invisible to the other.
            input[0]!.name = 'changed';
            input.push({ id: 9, name: 'z' });
            given![0]!.name = 'changed';
            given!.pop();
            expect(rows!.map((row) => row.name)).toEqual(['a', 'b']);
            expect(result.map((row: { name: string }) => row.name)).toEqual(['a!', 'b!']);
            // A second call is independent of the first call's result array.
            const again = ctx.program.appRows!([{ id: 7, name: 'q' }]);
            expect(again).toEqual([{ id: 8, name: 'q!' }]);
            expect(result).toHaveLength(2);
        });

        it('handles the empty list, a single element and a large list', () => {
            reset();
            expect(ctx.program.appRows!([])).toEqual([]);
            expect(ctx.program.appRows!([{ id: 0, name: '' }])).toEqual([{ id: 1, name: '!' }]);
            ctx.host.control.mode = 'empty';
            expect(ctx.program.appRows!([{ id: 1, name: 'x' }])).toEqual([]);
            reset();
            const count = 5000;
            const big = Array.from({ length: count }, (_, index) => ({
                id: index,
                name: `row-${index}`,
            }));
            const result = ctx.program.appRows!(big);
            expect(result).toHaveLength(count);
            expect(result[count - 1]).toEqual({ id: count, name: `row-${count - 1}!` });
        });

        it('adds no list-length limit of its own: the adapters are iterative', () => {
            reset();
            // Adapters only: the program's own deep copy of lists between functions is the
            // limiting factor, so use an exported echo (no copy) with a Vector, and a list
            // that only crosses into a hosted call.
            const count = 200_000;
            const big = Array.from({ length: count }, (_, index) => index * 0.5);
            const echoed = ctx.program.echoScores!(big);
            expect(echoed).toHaveLength(count);
            expect(echoed[count - 1]).toBe((count - 1) * 0.5);
            const doubled = ctx.program.appVints!(Array.from({ length: count }, (_, i) => i));
            expect(doubled).toHaveLength(count);
            expect(doubled[count - 1]).toBe((count - 1) * 3);
        });

        it('converts Vector(Float) and a list payload inside a union result', () => {
            reset();
            expect(ctx.program.appScores!([1, 2.5])).toEqual({
                tag: 'Found',
                items: [['2', '5']],
            });
            expect(ctx.host.stats.scores).toEqual([1, 2.5]);
            expect(Array.isArray(ctx.host.stats.scores)).toBe(true);
            const miss = ctx.program.appScores!([]);
            expect(miss).toEqual({ tag: 'Missing' });
            expect(Object.hasOwn(miss, 'items')).toBe(false);
            expect(ctx.program.echoScores!([1.5, 2.5])).toEqual([1.5, 2.5]);
        });

        it('converts a list of unions in both directions', () => {
            reset();
            const out = ctx.program.appFound!([
                { tag: 'Found', items: ['x'] },
                { tag: 'Missing' },
                { tag: 'Found', items: ['y'] },
            ]);
            expect(out).toEqual([
                { tag: 'Missing' },
                { tag: 'Found', items: ['filled'] },
                { tag: 'Missing' },
            ]);
            expect(ctx.program.appFound!([])).toEqual([]);
        });

        it('keeps bytes and a list of u8 apart, and lists of bytes copy', () => {
            reset();
            const bytes = Uint8Array.of(1, 2, 3);
            const result = ctx.program.appMixed!([4, 5], [bytes]);
            const [seenList, seenBytes] = ctx.host.stats.bytes!;
            // List(U8) is an array of numbers; Vector(U8) inside a list is a Uint8Array.
            expect(Array.isArray(seenList)).toBe(true);
            expect(seenList).toEqual([4, 5]);
            expect(seenBytes).toHaveLength(1);
            expect(seenBytes[0]).toBeInstanceOf(Uint8Array);
            expect(seenBytes[0]).not.toBe(bytes);
            expect(result).toHaveLength(3);
            for (const item of result) expect(item).toBeInstanceOf(Uint8Array);
            expect(result.map((item: Uint8Array) => Array.from(item))).toEqual([
                [1, 2, 3],
                [4, 5],
                [],
            ]);
            bytes[0] = 99;
            expect(Array.from(seenBytes[0]!)).toEqual([1, 2, 3]);
            invalid(
                () => ctx.program.appMixed!(Uint8Array.of(1), []),
                /parameter 0: expected an array/,
            );
            invalid(() => ctx.program.appMixed!([300], []), /parameter 0\[0\]: expected a U8/);
            invalid(
                () => ctx.program.appMixed!([], [[1, 2]]),
                /parameter 1\[0\]: expected a Uint8Array/,
            );
            badResult(
                'badBytes',
                () => ctx.program.appMixed!([], []),
                /\[0\]: expected a Uint8Array/,
            );
        });

        it('shares one union between List and Vector payloads without mixing the containers', () => {
            reset();
            expect(ctx.program.appCarry!({ tag: 'Items', items: [['a', 'b']] })).toEqual({
                tag: 'Items',
                items: [['a', 'b', 'carry']],
            });
            expect(ctx.program.appCarryVec!({ tag: 'Items', items: [['a', 'b']] })).toEqual({
                tag: 'Items',
                items: [['a?', 'b?']],
            });
            expect(ctx.program.appCarry!({ tag: 'Empty' })).toEqual({ tag: 'Empty' });
            expect(ctx.program.appCarryVec!({ tag: 'Items', items: [[]] })).toEqual({
                tag: 'Items',
                items: [[]],
            });
        });

        it('converts nested lists and each container independently', () => {
            reset();
            expect(ctx.program.appGrid!([[1], [2, 3], []])).toEqual([[2], [3, 4], []]);
            expect(ctx.program.appGrid!([])).toEqual([]);
            expect(ctx.program.appInts!([1, 2, 3], [4, 5])).toEqual([5, 4, 3, 2, 1]);
            expect(ctx.program.appVints!([1, 2, 3])).toEqual([3, 6, 9]);
            expect(ctx.program.echoGrid!([['a'], [], ['b', 'c']])).toEqual([['a'], [], ['b', 'c']]);
        });

        it('carries a list in a checked-error payload next to a real declared error', () => {
            reset();
            expect(ctx.program.appFailing!(3)).toEqual({ tag: 'Ok', items: [[3, 4, 5]] });
            ctx.host.control.mode = 'broken';
            expect(ctx.program.appFailing!(3)).toEqual({ tag: 'Broke', items: ['boom'] });
            ctx.host.control.mode = 'listed';
            expect(ctx.program.appFailing!(3)).toEqual({
                tag: 'Names',
                items: [['one', 'two', 'three']],
            });
            reset();
            for (const [mode, pattern] of [
                ['listedBad', /Listed\.items\[0\]\[1\]: expected a string/],
                ['listedNotArray', /Listed\.items\[0\]: expected an array/],
            ] as const) {
                ctx.host.control.mode = mode;
                const error = thrown(() => ctx.program.appFailing!(3));
                expect(error.name).toBe('LaminarTrap');
                expect((error as Error & { code?: string }).code).toBe('invalid-value');
                expect(error.message).toMatch(pattern);
                expect(error.message).toMatch(/^hosted hostFailing error/);
                reset();
            }
            expect(ctx.program.appPlain!(1)).toBe(2);
        });

        it('rejects malformed exported-wrapper input before the program or host runs', () => {
            reset();
            const sparse: unknown[] = [];
            sparse.length = 2;
            const accessor: unknown[] = [{ id: 1, name: 'a' }];
            Object.defineProperty(accessor, 0, { get: () => ({ id: 1, name: 'a' }) });
            const loop: unknown[] = [];
            loop.push(loop);
            invalid(() => ctx.program.appRows!(null), /parameter 0: expected an array/);
            invalid(() => ctx.program.appRows!('abc'), /expected an array/);
            invalid(() => ctx.program.appRows!({ length: 0 }), /expected an array/);
            invalid(() => ctx.program.appRows!(new Set([1])), /expected an array/);
            invalid(() => ctx.program.appRows!(new Uint8Array(2)), /expected an array/);
            invalid(() => ctx.program.appRows!(sparse), /parameter 0: missing property 0/);
            invalid(() => ctx.program.appRows!(accessor), /property 0 is an accessor/);
            invalid(
                () =>
                    ctx.program.appRows!([
                        { id: 1, name: 'a' },
                        { id: 2, name: 7 },
                    ]),
                /parameter 0\[1\]\.name: expected a string/,
            );
            invalid(
                () => ctx.program.appRows!([{ id: 1, name: 'a' }, { id: 2 }]),
                /parameter 0\[1\]: missing property name/,
            );
            invalid(() => ctx.program.appRows!([null]), /parameter 0\[0\]: expected an object/);
            invalid(
                () => ctx.program.appRows!([{ id: 1.5, name: 'a' }]),
                /parameter 0\[0\]\.id: expected a safe integer/,
            );
            invalid(
                () => ctx.program.appVints!([1, 'x']),
                /parameter 0\[1\]: expected a safe integer/,
            );
            invalid(
                () => ctx.program.appGrid!([[1], [2, 'x']]),
                /parameter 0\[1\]\[1\]: expected a safe integer/,
            );
            invalid(() => ctx.program.appGrid!([[1], 2]), /parameter 0\[1\]: expected an array/);
            // A self-referencing array ends at the first non-list element, never loops.
            invalid(() => ctx.program.appGrid!(loop), /expected a safe integer/);
            invalid(() => ctx.program.appInts!(new Int32Array(1), []), /expected an array/);
            invalid(
                () => ctx.program.appInts!([], new Int32Array(1)),
                /parameter 1: expected an array/,
            );
            invalid(
                () => ctx.program.appFound!([{ tag: 'Found', items: ['x'] }, { tag: 'Nope' }]),
                /parameter 0\[1\]: unknown case "Nope"/,
            );
            invalid(
                () => ctx.program.appCarry!({ tag: 'Items', items: [['a', 2]] }),
                /Items\.items\[0\]\[1\]: expected a string/,
            );
            invalid(
                () => ctx.program.appCarryVec!({ tag: 'Items', items: ['a'] }),
                /Items\.items\[0\]: expected an array/,
            );
        });

        it('rejects malformed hosted results as invalid-value, before use', () => {
            reset();
            const rows = [{ id: 1, name: 'a' }];
            for (const [mode, pattern] of [
                ['notArray', /^hosted hostRows result: expected an array/],
                ['typed', /^hosted hostRows result: expected an array/],
                ['badElement', /^hosted hostRows result\[1\]\.name: expected a string/],
                ['missingField', /result\[0\]: missing property name/],
                ['sparse', /result: missing property 0/],
                ['accessor', /property 0 is an accessor/],
            ] as const)
                badResult(mode, () => ctx.program.appRows!(rows), pattern);
            badResult(
                'badGrid',
                () => ctx.program.appGrid!([[1]]),
                /result\[1\]: expected an array/,
            );
            badResult(
                'badTag',
                () => ctx.program.appFound!([]),
                /result\[0\]: unknown case "Nope"/,
            );
            badResult(
                'badPayload',
                () => ctx.program.appScores!([1]),
                /result\.Found\.items\[0\]\[0\]: expected a string/,
            );
            badResult(
                'badListPayload',
                () => ctx.program.appScores!([1]),
                /result\.Found\.items\[0\]\[1\]: expected a string/,
            );
        });

        it('keeps the entry guard: a hosted call may not re-enter the program', () => {
            reset();
            ctx.host.control.mode = 'reenter';
            ctx.host.stats.reenter = () => ctx.program.appGrid!([[1]]);
            const error = thrown(() => ctx.program.appRows!([{ id: 1, name: 'a' }]));
            expect(error.name).toBe('LifecycleError');
            expect(error.message).toBe('entry is not available');
            reset();
            expect(ctx.program.appRows!([{ id: 1, name: 'a' }])).toEqual([{ id: 2, name: 'a!' }]);
        });

        it('leaves list-free operations untouched', () => {
            expect(ctx.program.appPlain!(41)).toBe(42);
        });
    });

describe('ts-node lists: generated program and staging', () => {
    const emitted = emitCorpus('ts-node');
    const program = fileText(emitted, 'host/ts/laminar_generated/program.ts');

    it('generates iterative adapters and no list namespace', () => {
        expect(program).toContain('function __lm_list(');
        expect(program).toContain('function __lm_to_array(');
        const bindings = fileText(emitted, 'host/ts/laminar_generated/bindings.ts');
        // Unions are still published; lists add no constructors, predicates or aliases of their own.
        expect(bindings).not.toMatch(/\bList\b/);
        expect(bindings).toContain('readonly [string[]]');
        expect(bindings).toContain('LmHostScoresResult');
        expect(bindings).not.toContain('LmHostRowsArg0');
    });

    it('types the exported wrappers with readonly parameters and mutable results', () => {
        expect(program).toContain(
            `export function appRows(value_0: readonly ${ROW_TYPE}[]): ${ROW_TYPE}[]`.replace(
                /value_0/,
                program.match(/export function appRows\((\w+):/)![1]!,
            ),
        );
        expect(program).toMatch(
            /export function appGrid\(\w+: readonly \(readonly number\[\]\)\[\]\): number\[\]\[\]/,
        );
        expect(program).toMatch(
            /export function appMixed\(\w+: readonly number\[\], \w+: readonly Uint8Array\[\]\): Uint8Array\[\]/,
        );
    });

    it('emits identical programs for the Node and browser profiles', () => {
        const browser = emitCorpus('ts-browser');
        expect(fileText(browser, 'host/ts/laminar_generated/program.ts')).toBe(program);
        expect(fileText(browser, 'host/ts/laminar_generated/bindings.ts')).toBe(
            fileText(emitted, 'host/ts/laminar_generated/bindings.ts'),
        );
    });

    it('changes the lowering and the recipe when a list changes', () => {
        const other = emitCorpus('ts-node', true, {
            ...CORPUS,
            module: HOST_MODULE.replaceAll('List(List(Int))', 'List(List(Float))').replace(
                /fn grid\(value\)/,
                'fn grid(value)',
            ),
        });
        expect(other.abiFingerprint).not.toBe(emitted.abiFingerprint);
        expect(other.loweringFingerprint).not.toBe(emitted.loweringFingerprint);
        expect(emitted.generatorVersion).toBe(7);
        expect(emitted.recipe.generatorVersion).toBe(7);
    });

    it('generates no bindings module for a boundary with lists but no union', () => {
        const rows = emitCorpus('ts-node', true, ROWS_ONLY);
        expect(rows.files.map((file) => file.path)).not.toContain(
            'host/ts/laminar_generated/bindings.ts',
        );
        expect(rows.recipe.generated.map((entry) => entry.path)).not.toContain(
            'host/ts/laminar_generated/bindings.ts',
        );
        const rowsProgram = fileText(rows, 'host/ts/laminar_generated/program.ts');
        expect(rowsProgram).toContain('function __lm_list(');
        expect(rowsProgram).not.toContain('bindings.js');
        expect(rowsProgram).not.toContain('__lm_pub_');
    });

    it('runs a list-only boundary', async () => {
        const root = stage(emitCorpus('ts-node', true, ROWS_ONLY), ROWS_HOST);
        const built = (await import(join(root, 'host/ts/laminar_generated/program.ts'))) as Program;
        expect(built.appRows!([{ id: 1, name: 'a' }])).toEqual([{ id: 2, name: 'a!' }]);
        expect(built.appRows!([])).toEqual([]);
    });
});

const encoder = new TextEncoder();

function assemble(profile: 'ts-node' | 'ts-browser', corpus = CORPUS) {
    const emitted = emitCorpus(profile, true, corpus);
    const inputs = memoryInputMaterializer({
        files: [
            { path: 'host/ts/host.ts', bytes: encoder.encode(HOST) },
            { path: 'host/ts/driver.ts', bytes: encoder.encode(DRIVER) },
        ],
    });
    const destination = join(temp('boundary-ts-lists-artifact-'), 'artifact');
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

describe('ts-node lists: built artifact', () => {
    it('builds, inventories the generated modules and runs under Node', () => {
        const { result } = assemble('ts-node');
        const paths = result.files.map((file) => file.path);
        expect(paths).toContain('host/ts/laminar_generated/program.ts');
        expect(paths).toContain('dist/host/ts/laminar_generated/program.js');
        expect(paths).toContain('dist/host/ts/host.js');
        const outcome = runArtifact(result, { environment: process.env });
        if (!outcome.ok) throw Error(JSON.stringify(outcome.diagnostics, null, 2));
        expect(outcome.status).toBe(0);
        expect(JSON.parse(outcome.stdout)).toEqual(EXPECTED_DRIVER_OUTPUT);
    }, 120000);
});

describe('ts-browser lists: staged build', () => {
    it('resolves host imports from staged paths and runs the built modules', async () => {
        const { result, destination } = assemble('ts-browser');
        const paths = result.files.map((file) => file.path);
        expect(paths).toContain('dist/host/ts/laminar_generated/program.js');
        expect(paths).toContain('dist/host/ts/host.js');
        const programJs = readFileSync(
            join(destination, 'dist/host/ts/laminar_generated/program.js'),
            'utf8',
        );
        expect(programJs).toContain('"../host.js"');
        expect(programJs).not.toMatch(/\bnode:/);
        const built = (await import(
            join(destination, 'dist/host/ts/laminar_generated/program.js')
        )) as Program;
        expect(built.appRows!([{ id: 1, name: 'a' }])).toEqual([{ id: 2, name: 'a!' }]);
        expect(built.appGrid!([[1], [2]])).toEqual([[2], [3]]);
        expect(built.appScores!([3])).toEqual({ tag: 'Found', items: [['6']] });
    }, 120000);

    it('runs Map and Set from the staged ES module', async () => {
        const module = HOST_MODULE.replace(
            'fn echoGrid(value) { value }',
            `fn echoGrid(value) {
                let mut names = Set.empty()
                let mut lookup = Map.empty()
                let _ = Set.insert(~names, "name")
                let _ = Map.insert(~lookup, "name", dup(~value))
                if Set.contains(~names, "name") {
                    match Map.get(~lookup, "name") {
                        Option.Some(found) -> found
                        Option.None -> []
                    }
                } else { [] }
            }`,
        );
        const { destination } = assemble('ts-browser', { ...CORPUS, module });
        const built = (await import(
            join(destination, 'dist/host/ts/laminar_generated/program.js')
        )) as Program;
        expect(built.echoGrid!([['Ada'], ['Lin']])).toEqual([['Ada'], ['Lin']]);
    }, 120000);

    it('runs StringBuilder from the staged ES module', async () => {
        const module = HOST_MODULE.replace(
            'fn echoGrid(value) { value }',
            `fn echoGrid(value) {
                let mut out = StringBuilder.empty()
                StringBuilder.append(~out, "é")
                StringBuilder.append(~out, StringBuilder.byteCount(~out))
                let mut copy = dup(~out)
                StringBuilder.append(~copy, '!')
                [[StringBuilder.take(~out), StringBuilder.take(~copy)], ...value]
            }`,
        );
        const { destination } = assemble('ts-browser', { ...CORPUS, module });
        const built = (await import(
            join(destination, 'dist/host/ts/laminar_generated/program.js')
        )) as Program;
        expect(built.echoGrid!([['Ada']])).toEqual([['é2', 'é2!'], ['Ada']]);
    }, 120000);
});

describe('ts lists: emitted declarations', () => {
    const tsc = join(
        dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
        'bin',
        'tsc',
    );
    const configure = (root: string, profile: 'ts-node' | 'ts-browser') => {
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
    };

    for (const profile of ['ts-node', 'ts-browser'] as const)
        it(`typechecks the host and driver and emits declarations for ${profile}`, () => {
            const root = stage(emitCorpus(profile));
            configure(root, profile);
            run(process.execPath, [tsc, '--project', join(root, 'tsconfig.json')], root);
            const program = readFileSync(
                join(root, 'dist/host/ts/laminar_generated/program.d.ts'),
                'utf8',
            );
            expect(program).toMatch(
                /export declare function appRows\(\w+: readonly \{\s+readonly id: number;\s+readonly name: string;\s+\}\[\]\): \{\s+readonly id: number;\s+readonly name: string;\s+\}\[\];/,
            );
            expect(program).toMatch(
                /export declare function appGrid\(\w+: readonly \(readonly number\[\]\)\[\]\): number\[\]\[\];/,
            );
            expect(program).toMatch(
                /export declare function appMixed\(\w+: readonly number\[\], \w+: readonly Uint8Array\[\]\): Uint8Array\[\];/,
            );
            expect(program).not.toContain('__lm_');
        }, 120000);

    it('rejects ill-typed callers against the generated declarations', () => {
        const root = stage(emitCorpus('ts-node'));
        writeFileSync(
            join(root, 'host/ts/bad.ts'),
            `import * as program from './laminar_generated/program.js';\n` +
                `export const a = program.appRows([{ id: '1', name: 'a' }]);\n` +
                `export const b = program.appRows(new Uint8Array(1));\n` +
                `export const c = program.appGrid([1]);\n` +
                `export const d: string[] = program.appGrid([[1]]);\n` +
                `export const e = program.appMixed([1], [[1]]);\n`,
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
        expect(result.stdout.match(/bad\.ts\(\d+,/g)?.length).toBe(5);
    }, 120000);
});
