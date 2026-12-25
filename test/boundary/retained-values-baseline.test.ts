// Stage 0 of docs/plans/platform-retained-value-bindings.md: pin what the checked signature and
// the current TypeScript lowering do at the platform boundary today (ABI 1/2), so a later ABI 3
// can be compared against executed behavior rather than recollection. Nothing here designs new
// semantics. The same fixtures back the behavior table in
// docs/plans/platform-retained-value-bindings-stage0.md.
//
//   1. ownership model   shared, owned (`mut`) and borrowed (`~Resource`) parameters, as the
//                        validator records them for exported wrappers and hosted operations
//   2. data calls        what the host and the program each see for shared and moved compound
//                        input and results: every crossing converts (a fresh object), the host's
//                        owner is never consumed or mutated, and a call-scoped lens inside the
//                        program restores before the result is converted
//   3. failures          checked error payloads from a hosted operation, a result the program
//                        refuses, a fatal host exception, a refused argument and re-entry; the
//                        entry guard is released after every one of them
//   4. borrowed resource a call-scoped `~Resource` parameter arrives as a bare handle and the
//                        program neither keeps nor releases it
//   5. rejected shapes   signatures an exported wrapper or hosted operation must keep refusing
//   6. helper operations the runtime and lowering operations generated code uses for owned
//                        projections and call-scoped lenses today
//
// Everything runs on Bun with generated TypeScript; there is no native toolchain.
import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MemoryModuleHost } from '@/src/modules.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import {
    emitBoundary,
    type EmittedBoundary,
    type ValidatedBoundary,
} from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from './fixture.ts';
import { tsTarget } from '@/src/backend/target.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------
// The data fixture: shared and owned compound values, a call-scoped lens, a checked error.
// ---------------------------------------------------------------------------------------------

const MODULE = `alias Err = [Bad(String)]
type Probe = {}
impl Probe {
    type Pt = {x: Int, y: Int}
    type Bag = {name: String, nums: Vector(Int)}
    echo :: (Pt) => Pt
    fn echo(p) { p }
    take :: (mut Bag) => Int
    fn take(mut b) { 0 }
    boom :: (Int) ={Err}> Pt
    fn boom(n) { Pt.{x: n, y: n} }
}
shared :: (Probe.Pt) => Probe.Pt
fn shared(p) { Probe.echo(p) }
moved :: (mut Probe.Bag) => mut Probe.Bag
fn moved(mut b) { b.name := "moved"
 b }
rename :: (mut ~Probe.Bag) => ()
fn rename(mut ~b) { b.name := "lens"
 () }
viaLens :: (Probe.Bag) => Probe.Bag
fn viaLens(b) {
    let mut own = dup(b)
    rename(~own)
    own
}
appTake :: (mut Probe.Bag) => Int
fn appTake(mut b) { Probe.take(b) }
failing :: (Int) => [Ok(Probe.Pt), Bad(String)]
fn failing(n) { try { Ok(Probe.boom(n)) } catch { Bad(m) -> Bad(m) } }
plain :: (Int) => Int
fn plain(n) { n + 1 }
`;
const HOSTED = ['echo', 'take', 'boom'];
const EXPORTS = ['shared', 'moved', 'viaLens', 'appTake', 'failing', 'plain'];
const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

const HOST = String.raw`
import { LaminarThrow } from '../../laminar_generated/program.js';

export const control = { mode: 'normal' };
export const seen: { calls: number; echo?: any; take?: any; reenter?: () => unknown } = {
    calls: 0,
};

export function hostEcho(p: any): any {
    seen.calls++;
    seen.echo = p;
    if (control.mode === 'reenter') seen.reenter!();
    return p;
}
export function hostTake(b: any): number {
    seen.calls++;
    seen.take = b;
    return b.nums.length;
}
export function hostBoom(n: number): any {
    seen.calls++;
    if (control.mode === 'checked') throw new LaminarThrow({ tag: 'Bad', items: ['nope'] });
    if (control.mode === 'unknownCase') throw new LaminarThrow({ tag: 'Nope', items: [] });
    if (control.mode === 'fatal') throw new Error('host exploded');
    if (control.mode === 'badResult') return { x: 'one', y: 1 };
    return { x: n, y: n + 1 };
}
`;

function emitData(optimize: boolean): EmittedBoundary {
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Probe\n()', '/Probe.lm': MODULE },
        operations: HOSTED.map((name) => ({
            module: '/Probe.lm',
            name: `Probe.${name}`,
            ownerId: 'fixture',
        })),
        exports: EXPORTS.map((name) => ({ name })),
        profile: 'ts-node',
        target: tsTarget('retained-baseline'),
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
            hosted: fixture.operations.map((operation, n) => ({
                operation: operation.id,
                symbol: `host${pascal(HOSTED[n]!)}`,
            })),
            exports: fixture.exports.map((entry, n) => ({
                definition: entry.definition,
                symbol: EXPORTS[n]!,
            })),
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
    ownership = checked.value;
    return emitBoundary(checked.value, defaultBoundaryTargets, { optimization: { optimize } });
}
let ownership!: ValidatedBoundary;

function stage(emitted: EmittedBoundary, extra: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'retained-baseline-'));
    roots.push(root);
    const files: Record<string, string> = { ...extra };
    for (const file of emitted.files) files[file.path] = file.text;
    for (const [path, text] of Object.entries(files)) {
        const target = join(root, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text);
    }
    return root;
}

type Program = Record<string, (...args: any[]) => any> & {
    LifecycleError: new (message: string) => Error;
};
type Host = {
    control: { mode: string };
    seen: { calls: number; echo?: any; take?: any; reenter?: () => unknown };
};

async function load(optimize: boolean) {
    const emitted = emitData(optimize);
    const root = stage(emitted, { 'host/ts/host.ts': HOST });
    const program = (await import(join(root, 'laminar_generated/program.ts'))) as Program;
    const host = (await import(join(root, 'host/ts/host.ts'))) as unknown as Host;
    const text = emitted.files.find((file) => file.path.endsWith('program.ts'))!.text;
    return { program, host, text, boundary: ownership };
}

const thrown = (call: () => unknown): Error => {
    try {
        call();
    } catch (error) {
        return error as Error;
    }
    throw Error('expected the call to throw');
};

const bag = () => ({ name: 'orig', nums: [1, 2, 3] });
const pt = () => ({ x: 1, y: 2 });

for (const optimize of [true, false])
    describe(`ABI 1 data calls on ts-node (optimization ${optimize ? 'on' : 'off'})`, () => {
        let ctx!: Awaited<ReturnType<typeof load>>;
        const reset = () => {
            ctx.host.control.mode = 'normal';
            ctx.host.seen.reenter = undefined;
        };

        it('loads the generated program and host', async () => {
            ctx = await load(optimize);
        });

        it('records the ownership the validator derives from each checked signature', () => {
            const table = Object.fromEntries(
                [...ctx.boundary.roots].map((root) => [
                    root.binding.symbol,
                    { parameters: root.ownership.parameters, result: root.ownership.result },
                ]),
            );
            expect(table).toEqual({
                shared: { parameters: ['shared'], result: 'shared' },
                moved: { parameters: ['owned'], result: 'owned' },
                viaLens: { parameters: ['shared'], result: 'shared' },
                appTake: { parameters: ['owned'], result: 'shared' },
                failing: { parameters: ['shared'], result: 'shared' },
                plain: { parameters: ['shared'], result: 'shared' },
            });
            const hosted = Object.fromEntries(
                [...ctx.boundary.operations].map((operation) => [
                    operation.binding.symbol,
                    {
                        parameters: operation.ownership.parameters,
                        result: operation.ownership.result,
                    },
                ]),
            );
            expect(hosted).toEqual({
                hostEcho: { parameters: ['shared'], result: 'shared' },
                hostTake: { parameters: ['owned'], result: 'shared' },
                hostBoom: { parameters: ['shared'], result: 'shared' },
            });
        });

        it('copies shared compound input and result in both directions', () => {
            reset();
            const input = pt();
            const out = ctx.program.shared!(input);
            expect(out).toEqual({ x: 1, y: 2 });
            // The program converts the host's object on entry and again on the way out, and the
            // host operation sees yet another object: no crossing preserves identity.
            expect(out).not.toBe(input);
            expect(ctx.host.seen.echo).not.toBe(input);
            expect(ctx.host.seen.echo).toEqual({ x: 1, y: 2 });
            expect(out).not.toBe(ctx.host.seen.echo);
            // The host's owner is untouched and reusable.
            expect(input).toEqual({ x: 1, y: 2 });
        });

        it('leaves the host owner of a moved argument intact: the program works on a copy', () => {
            reset();
            const input = bag();
            const out = ctx.program.moved!(input);
            expect(out.name).toBe('moved');
            expect(out.nums).toEqual([1, 2, 3]);
            // The program mutated its own converted value; the host object (and its array) is
            // unchanged, so today's "owned" crossing does not transfer anything to the host.
            expect(input.name).toBe('orig');
            expect(out).not.toBe(input);
            expect(out.nums).not.toBe(input.nums);
            const again = ctx.program.moved!(input);
            expect(again.name).toBe('moved');
        });

        it('gives a hosted operation an owned argument as a fresh public value', () => {
            reset();
            const input = bag();
            expect(ctx.program.appTake!(input)).toBe(3);
            expect(ctx.host.seen.take).toEqual(bag());
            expect(ctx.host.seen.take).not.toBe(input);
            expect(ctx.host.seen.take.nums).not.toBe(input.nums);
            expect(input).toEqual(bag());
        });

        it('restores a call-scoped lens inside the program before the result is converted', () => {
            reset();
            const input = bag();
            const out = ctx.program.viaLens!(input);
            expect(out).toEqual({ name: 'lens', nums: [1, 2, 3] });
            expect(input).toEqual(bag());
        });

        it('returns a hosted checked error as data the program catches', () => {
            reset();
            expect(ctx.program.failing!(4)).toEqual({ tag: 'Ok', items: [{ x: 4, y: 5 }] });
            ctx.host.control.mode = 'checked';
            expect(ctx.program.failing!(4)).toEqual({ tag: 'Bad', items: ['nope'] });
            // An exported wrapper never throws a program-level outcome; it stays usable.
            reset();
            expect(ctx.program.plain!(1)).toBe(2);
        });

        it('does not diagnose an undeclared error case: the catch falls through', () => {
            reset();
            ctx.host.control.mode = 'unknownCase';
            // The hosted error row is not validated by tag, so no catch arm matches and the
            // function returns nothing; converting that result is a plain JavaScript TypeError.
            // It is neither a LaminarThrow nor a LaminarTrap. Pinned as observed, not as intent.
            const error = thrown(() => ctx.program.failing!(1));
            expect(error.name).toBe('TypeError');
            reset();
            expect(ctx.program.plain!(1)).toBe(2);
        });

        it('turns a result the program refuses into an invalid-value trap', () => {
            reset();
            ctx.host.control.mode = 'badResult';
            const error = thrown(() => ctx.program.failing!(1));
            expect(error.name).toBe('LaminarTrap');
            expect((error as Error & { code?: string }).code).toBe('invalid-value');
            reset();
            expect(ctx.program.plain!(1)).toBe(2);
        });

        it('propagates a fatal host exception unchanged and releases the entry guard', () => {
            reset();
            ctx.host.control.mode = 'fatal';
            const error = thrown(() => ctx.program.failing!(1));
            expect(error.message).toBe('host exploded');
            expect(error.name).toBe('Error');
            reset();
            // No poisoning, rollback or snapshot: the next entry simply runs.
            expect(ctx.program.plain!(1)).toBe(2);
            expect(ctx.program.shared!(pt())).toEqual({ x: 1, y: 2 });
        });

        it('refuses a malformed argument before the program or host runs', () => {
            reset();
            const before = ctx.host.seen.calls;
            const error = thrown(() => ctx.program.shared!({ x: 'a', y: 1 }));
            expect(error.name).toBe('LaminarTrap');
            expect((error as Error & { code?: string }).code).toBe('invalid-value');
            expect(ctx.host.seen.calls).toBe(before);
            expect(ctx.program.plain!(1)).toBe(2);
        });

        it('keeps the entry overlap guard: re-entry from a hosted operation is refused', () => {
            reset();
            ctx.host.control.mode = 'reenter';
            ctx.host.seen.reenter = () => ctx.program.plain!(1);
            const error = thrown(() => ctx.program.shared!(pt()));
            expect(error.name).toBe('LifecycleError');
            reset();
            expect(ctx.program.plain!(1)).toBe(2);
        });

        it('names the helper operations generated code uses for projections and lenses', () => {
            // Only the unoptimized program keeps the one-to-one lowering of each operation.
            if (optimize) return;
            // An owned projection points into the object of a local owner, through the nominal box.
            expect(ctx.text).toMatch(
                /rt\.slot\(rt\.getPath\(\w+,\["items",0\]\),"name"\)\.replace\(/,
            );
            // A write through a lens asks the lens for its part. Nobody uses the old value here, so
            // neither write makes a swap.
            expect(ctx.text).toMatch(/rt\.part\(\w+,\["items",0,"name"\]\)\.replace\(/);
            // A call-scoped lens argument is a `rt.ref` over a local; the callee passes it on as it is.
            expect(ctx.text).toMatch(/rt\.ref<[^(]*>\(\(\)=>own as /);
            expect(ctx.text).not.toMatch(/\brt\.(borrow|project|setPath)\b/);
            // Reading an owned value out of a place copies, moving it out empties the place.
            expect(ctx.text).toContain('rt.copy(rt.read(');
            expect(ctx.text).toMatch(/const value=own as [^;]*;own=EMPTY;return value;/);
        });
    });

// ---------------------------------------------------------------------------------------------
// A borrowed resource parameter, the one lens convention a wrapper accepts (ABI 2).
// ---------------------------------------------------------------------------------------------

const PACKAGE = '/app/pf';
const CANVAS = `type resource Canvas

impl Canvas {
    hosted create   :: (Int) => mut Canvas
    hosted read     :: (mut ~Canvas) => Int
    hosted release  :: (mut Canvas) => ()
}
`;
const RESOURCE_APP = `import pf.Canvas

look :: (mut ~Canvas) => Int
fn look(mut ~c) { Canvas.read(~c) }

fn main() {
    let mut canvas = Canvas.create(7)
    let seen = Canvas.read(~canvas)
    Canvas.release(canvas)
    seen
}

fn platformRun() { main() }
`;

function emitResource(app: string, exports: readonly string[]): EmittedBoundary {
    const prepared = preparePlatformProject({
        root: {
            id: '/app/main.lm',
            path: '/app/main.lm',
            text: `app { pf: platform "./pf" }\n${app}`,
        },
        contract: {
            id: `${PACKAGE}/platform.lm`,
            path: `${PACKAGE}/platform.lm`,
            text: `platform "local:resources"\nrequires {\n    main :: () => Int\n}\nexposes [Canvas]\n`,
        },
        config: {
            id: `${PACKAGE}/platform.json`,
            path: `${PACKAGE}/platform.json`,
            text: JSON.stringify({
                schemaVersion: 1,
                id: 'local:resources',
                root: '.',
                adapters: [
                    {
                        id: 'local:resources/ts-node',
                        profile: 'ts-node',
                        abiVersion: 2,
                        operations: {
                            'Canvas.create': 'create',
                            'Canvas.read': 'read',
                            'Canvas.release': 'release',
                        },
                        exports: Object.fromEntries(exports.map((name) => [name, name])),
                        assembly: {
                            module: 'host/ts',
                            entry: 'driver.ts',
                            operations: 'host.ts',
                        },
                    },
                ],
            }),
        },
        host: new MemoryModuleHost({ [`${PACKAGE}/Canvas.lm`]: CANVAS }),
        modules: ['Canvas'],
        exports: [...exports],
        profile: 'ts-node',
        target: tsTarget('retained-baseline-resource'),
        typeErrors: 'strict',
        assembly: {
            root: PACKAGE,
            profile: 'ts-node',
            declaration: { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
        },
    });
    const boundary = prepared.validate();
    if (!boundary.ok) throw Error(JSON.stringify(boundary.diagnostics));
    resourceBoundary = boundary.value;
    return emitBoundary(boundary.value, defaultBoundaryTargets);
}
let resourceBoundary!: ValidatedBoundary;

const RESOURCE_HOST = `export const stats = { reads: 0, releases: 0, handles: [] };
export function create(n) { return 41n; }
export function read(handle) { stats.reads += 1; stats.handles.push(handle); return Number(handle) + 1; }
export function release(handle) { stats.releases += 1; }
`;

describe('ABI 2 borrowed resource parameter on ts-node', () => {
    it('passes a call-scoped borrow as a bare handle the program neither keeps nor releases', async () => {
        const emitted = emitResource(RESOURCE_APP, ['look', 'platformRun']);
        const look = resourceBoundary.roots.find((root) => root.binding.symbol === 'look')!;
        expect(look.ownership).toEqual({ parameters: ['borrowed'], result: 'shared' });
        const root = stage(emitted, { 'host/ts/host.js': RESOURCE_HOST });
        const program = (await import(join(root, 'laminar_generated/program.ts'))) as Program;
        const host = (await import(join(root, 'host/ts/host.js'))) as {
            stats: { reads: number; releases: number; handles: unknown[] };
        };
        // The host keeps its handle; `look` reads it once and releases nothing.
        expect(program.look!(99n)).toBe(100);
        expect(host.stats).toEqual({ reads: 1, releases: 0, handles: [99n] });
        // The host can lend the same handle again: the call restored it.
        expect(program.look!(99n)).toBe(100);
        expect(host.stats.releases).toBe(0);
        // The program's own create/read/release is a separate, balanced lifecycle.
        expect(program.platformRun!()).toBe(42);
        expect(host.stats.releases).toBe(1);
    });

    it('refuses an owned resource at an exported wrapper', () => {
        const app = RESOURCE_APP.replace(
            'fn platformRun()',
            'drop :: (mut Canvas) => ()\nfn drop(mut c) { Canvas.release(c) }\n\nfn platformRun()',
        );
        let error: unknown;
        try {
            emitResource(app, ['drop', 'platformRun']);
        } catch (caught) {
            error = caught;
        }
        expect(String((error as Error)?.message)).toContain('boundary/resource');
    });
});

// ---------------------------------------------------------------------------------------------
// Signatures that must keep being rejected (they have no faithful reference bridge yet).
// ---------------------------------------------------------------------------------------------

const PRELUDE = `type Pt = {x: Int, y: Int}
type Bag = {name: String, nums: Vector(Int)}
`;

/**
 * What an exported wrapper (or hosted operation) with this source does today: every validator
 * diagnostic code, the backend diagnostic code when emission refuses it, or `ok`.
 */
const indent = (text: string) => text.replace(/^(?=.)/gm, '    ') + '\n';

function wrapperOutcome(source: string, hosted = false): string[] {
    const inside = hosted ? `${indent(PRELUDE)}${indent(source)}` : '';
    const outside = hosted ? 'viaHost :: (Int) => Int\nfn viaHost(n) { n }\n' : source;
    const hostedModule = `type Probe = {}\nimpl Probe {\n${inside}}\n${hosted ? '' : PRELUDE}${outside}`;
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Probe\n()', '/Probe.lm': hostedModule },
        operations: hosted ? [{ module: '/Probe.lm', name: 'Probe.f', ownerId: 'fixture' }] : [],
        exports: [{ name: hosted ? 'viaHost' : 'f' }],
        profile: 'ts-node',
        target: tsTarget('retained-baseline-negative'),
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
            hosted: fixture.operations.map((operation) => ({
                operation: operation.id,
                symbol: 'hostF',
            })),
            exports: fixture.exports.map((entry) => ({
                definition: entry.definition,
                symbol: hosted ? 'viaHost' : 'f',
            })),
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) return [...new Set(checked.diagnostics.map((entry) => entry.code))];
    try {
        emitBoundary(checked.value, defaultBoundaryTargets);
    } catch (error) {
        return [(error as { code?: string }).code ?? 'throw'];
    }
    return ['ok'];
}

describe('signatures the boundary keeps rejecting', () => {
    const wrappers: [string, string, string][] = [
        [
            'a borrowed lens parameter',
            'f :: (mut ~Pt) => ()\nfn f(mut ~p) { p.x := 1\n () }',
            'boundary/lens',
        ],
        ['an owned lens parameter', 'f :: (own ~Pt) => ()\nfn f(own ~p) { () }', 'boundary/lens'],
        [
            'an escaping lens result',
            'f :: (mut ~Bag) => mut ~String\nfn f(mut ~b) { ~b.name }',
            'boundary/lens',
        ],
        [
            'a function-valued parameter',
            'f :: ((Int) ={![]}> Int) => Int\nfn f(g) { g(1) }',
            'boundary/function-field',
        ],
        [
            'a closure result',
            'f :: (Int) ={![]}> (Int) ={![]}> Int\nfn f(n) { fn (m) { m + n } }',
            'boundary/function-field',
        ],
        ['an unresolved generic', 'f :: (a) => a\nfn f(x) { x }', 'boundary/unresolved-parameter'],
        [
            'a dependency row',
            'f :: (Int) => Int\nfn f(n) { n + #base }',
            'boundary/unresolved-parameter',
        ],
        [
            'a wrapper that can throw a checked error',
            'f :: (Int) => Int\nfn f(n) { 10 / n }',
            'ts-export',
        ],
        ['a tuple', 'f :: ((Int, Int)) => Int\nfn f(t) { 1 }', 'boundary/unsupported-tuple'],
        ['a Char', 'f :: (Char) => Int\nfn f(c) { 1 }', 'boundary/unsupported-type'],
        ['a plain record', 'f :: (Pt) => Pt\nfn f(p) { p }', 'ok'],
    ];
    for (const [name, source, code] of wrappers)
        it(`exported wrapper: ${name} -> ${code}`, () => {
            expect(wrapperOutcome(source)).toContain(code);
        });

    it('hosted operation: a borrowed lens parameter -> boundary/lens', () => {
        expect(
            wrapperOutcome('f :: (mut ~Pt) => ()\nfn f(mut ~p) { p.x := 1\n () }', true),
        ).toContain('boundary/lens');
    });
    it('hosted operation: a borrowed lens result -> boundary/lens', () => {
        expect(
            wrapperOutcome('f :: (mut ~Bag) => mut ~String\nfn f(mut ~b) { ~b.name }', true),
        ).toContain('boundary/lens');
    });
});
