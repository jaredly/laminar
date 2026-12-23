// Stage 3 of docs/plans/platform-retained-value-bindings.md: hosted calls and ownership on the
// TypeScript reference interface (ABI 3). Values cross unchanged (stage 2); this stage checks that
// the semantics around them are the language's own, and that the call-scoped borrow bridge
// (`~T` places) restores, cleans up and fails exactly as an ordinary Laminar call does.
//
// The oracle is the reference evaluator: the fixture module's hosted operations carry real
// Laminar bodies (a hosted declaration's body is a placeholder the host replaces), and the host
// module below implements the same behavior in TypeScript. A scenario is a Laminar expression the
// evaluator runs over the bodies, and a host-driven run of the generated program through its
// exported wrappers, which must agree.
//
//   1. parity        mutation, replacement, cleanup, hosted borrows, checked errors, compounds
//   2. ownership     owned transfer, internal copies that must stay, shared aliasing
//   3. borrow bridge `values.borrow` / `finish` / `move`, restoration, cleanup order, unwinding
//   4. errors        checked payloads by reference, an undeclared case, fatal exceptions, re-entry
//   5. rejection     the lens shapes that stay unsupported, ABI 1/2 unchanged
//   6. typecheck     host code against the declarations
import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import {
    emitBoundary,
    type EmittedBoundary,
    type ValidatedBoundary,
} from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { planReferenceBoundary } from '@/src/backends/ts/boundary-plan.ts';
import { hostInterpreterSource } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from '@/test/boundary/fixture.ts';
import { tsTarget } from '@/src/backend/target.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { checkSource } from '../backend/checked-source.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = (prefix: string): string => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.push(root);
    return root;
};

// ---------------------------------------------------------------------------------------------
// The fixture
// ---------------------------------------------------------------------------------------------

const CATCH_ALL = 'catch { Stop -> (); IndexOutOfBounds(_) -> (); InvalidSlice(_) -> () }';
const MODULE = `// laminar: dual
type Err = [Bad(Probe.Pt)]
type Probe := {}
impl Probe {
    type Pt := {x: Int, y: Int}
    type Bag := {name: String, nums: Vector(Int)}
    echoPt :: (Pt) => Pt
    fn echoPt(p) { p }
    echoBag :: (Bag) => Bag
    fn echoBag(b) { b }
    take :: (mut Bag) => Int
    fn take(mut b) { Vector.size(~b.nums) }
    boom :: (Int) ={Err}> Pt
    fn boom(n) { if n < 0 then throw Bad(Pt.{x: n, y: 0}) else Pt.{x: n, y: n + 1} }
    bump :: (mut ~Pt) => ()
    fn bump(mut ~p) { p.x := p.x + 1000
 () }
    bumpFail :: (mut ~Pt) ={Err}> ()
    fn bumpFail(mut ~p) { p.x := p.x + 1000
 throw Bad(dup(~p)) }
    touch :: (mut ~Vector(Int)) => ()
    fn touch(mut ~v) { v := [:77, 2, 3:]
 () }
    make :: (Int) => Bag
    fn make(n) { Bag.{name: "made", nums: [:dup(n), n + 1:]} }
    bumpInt :: (mut ~Int) => ()
    fn bumpInt(mut ~n) { n := n + 100
 () }
    log :: (String) => ()
    fn log(s) { () }
}
nudge :: (mut ~Probe.Pt) => ()
fn nudge(mut ~p) { p.x := p.x + 10
 () }
incr :: (mut ~Int) => ()
fn incr(mut ~n) { n := n + 1
 () }
replaceWhole :: (mut ~Probe.Pt) => ()
fn replaceWhole(mut ~p) { p := Probe.Pt.{x: 100, y: 200}
 () }
sliceUnwind :: (mut ~Vector(Int)) => ()
fn sliceUnwind(mut ~v) {
    try {let s = ~Vector.slice(1, 3, ~v)
 s[0] := 4
 throw Stop } ${CATCH_ALL}
}
viaHostBump :: (Probe.Pt) => Probe.Pt
fn viaHostBump(p) {
    let mut own = dup(p)
    Probe.bump(~own)
    own
}
viaHostFail :: (Probe.Pt) => (Probe.Pt, Option(Probe.Pt))
fn viaHostFail(p) {
    let mut own = dup(p)
    let caught = try { Probe.bumpFail(~own)
 None } catch { Bad(q) -> Some(q) }
    (own, caught)
}
viaHostVector :: (mut Vector(Int)) => mut Vector(Int)
fn viaHostVector(mut v) {
    Probe.touch(~v)
    v
}
fn temp() ~{lens x <- 7
 Probe.log("close")}
viaTemp :: () => ()
fn viaTemp() { Probe.bumpInt(~temp())
 Probe.log("after") }
ownedBag :: (mut Probe.Bag) => mut Probe.Bag
fn ownedBag(mut b) { b.name := "moved"
 b }
copyRenamed :: (Probe.Bag) => Probe.Bag
fn copyRenamed(b) {
    let mut c = dup(b)
    c.name := "copy"
    c
}
roundPt :: (Probe.Pt) => Probe.Pt
fn roundPt(p) { Probe.echoPt(p) }
roundBag :: (Probe.Bag) => Probe.Bag
fn roundBag(b) { Probe.echoBag(b) }
takeHost :: (mut Probe.Bag) => Int
fn takeHost(mut b) { Probe.take(b) }
makeViaHost :: (Int) => Probe.Bag
fn makeViaHost(n) { Probe.make(n) }
failing :: (Int) => [Ok(Probe.Pt), Bad(Probe.Pt)]
fn failing(n) { try { Ok(Probe.boom(n)) } catch { Bad(q) -> Bad(q) } }
`;
const HOSTED = [
    'echoPt',
    'echoBag',
    'take',
    'boom',
    'bump',
    'bumpFail',
    'touch',
    'make',
    'bumpInt',
    'log',
];
const EXPORTS = [
    'nudge',
    'incr',
    'replaceWhole',
    'sliceUnwind',
    'viaHostBump',
    'viaHostFail',
    'viaHostVector',
    'viaTemp',
    'ownedBag',
    'copyRenamed',
    'roundPt',
    'roundBag',
    'takeHost',
    'makeViaHost',
    'failing',
];
const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

type Fixture = {
    abi?: number;
    optimize?: boolean;
    module?: string;
    hosted?: string[];
    exports?: string[];
    profile?: 'ts-node' | 'ts-browser';
};

function validated(options: Fixture = {}): ValidatedBoundary {
    const abi = options.abi ?? 3;
    const hosted = options.hosted ?? HOSTED;
    const exports = options.exports ?? EXPORTS;
    const profile = options.profile ?? 'ts-node';
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Probe\n()', '/Probe.lm': options.module ?? MODULE },
        mode: 'dual',
        operations: hosted.map((name) => ({
            module: '/Probe.lm',
            name: `Probe.${name}`,
            ownerId: 'fixture',
        })),
        exports: exports.map((name) => ({ name })),
        profile,
        target: tsTarget(
            'retained-calls',
            profile === 'ts-browser' ? { features: ['browser'] } : {},
        ),
        abiVersion: abi,
        ownerId: 'fixture',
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
            abiVersion: abi,
            hosted: fixture.operations.map((operation, index) => ({
                operation: operation.id,
                symbol: `host${pascal(hosted[index]!)}`,
            })),
            exports: fixture.exports.map((entry, index) => ({
                definition: entry.definition,
                symbol: exports[index]!,
            })),
        },
    };
    const result = fixture.validate();
    if (!result.ok)
        throw Error(JSON.stringify(result.diagnostics.map((d) => `${d.code}: ${d.message}`)));
    return result.value;
}

/** The validation diagnostics a fixture produces, instead of throwing them. */
function diagnosticsOf(options: Fixture): string[] {
    try {
        validated(options);
    } catch (error) {
        const text = (error as Error).message;
        try {
            return JSON.parse(text) as string[];
        } catch {
            return [text];
        }
    }
    return [];
}

const emit = (options: Fixture = {}): EmittedBoundary =>
    emitBoundary(validated(options), defaultBoundaryTargets, {
        optimization: { optimize: options.optimize !== false },
        hostInterpreterSource,
    });

const fileText = (emitted: EmittedBoundary, path: string): string =>
    emitted.files.find((file) => file.path === path)?.text ??
    (() => {
        throw Error(`No emitted file ${path}`);
    })();

/** The host's operations: the same behavior as the fixture's Laminar bodies. */
const HOST_MODULE = String.raw`
import { Pt, Bag } from '../../laminar_generated/bindings.js';
import { LaminarThrow } from '../../laminar_generated/program.js';

// The program instance owns \`values\`; the operations reach it lazily, once it exists.
export const link: { values?: any } = {};
export const control: { mode: string; reenter?: () => unknown } = { mode: 'normal' };
export const log: string[] = [];
export const seen: Record<string, any> = {};

export function hostEchoPt(p: any): any {
    seen.echoPt = p;
    if (control.mode === 'plainThrows') throw new LaminarThrow({ tag: 'Bad', items: [p] });
    return p;
}
export function hostEchoBag(b: any): any { seen.echoBag = b; return b; }
export function hostTake(b: any): number { seen.take = b; return b.items[0].nums.items.length; }
export function hostBoom(n: number): any {
    if (control.mode === 'reenter') control.reenter!();
    if (control.mode === 'unknownCase') throw new LaminarThrow({ tag: 'Nope', items: [] });
    if (control.mode === 'notACase') throw new LaminarThrow(42);
    if (control.mode === 'fatal') throw new Error('host exploded');
    if (n < 0) {
        const payload = Pt.of({ x: n, y: 0 });
        seen.thrown = payload;
        throw new LaminarThrow({ tag: 'Bad', items: [payload] });
    }
    return Pt.of({ x: n, y: n + 1 });
}
export function hostBump(place: any): null {
    log.push('bump');
    seen.bumpPlace = place;
    seen.bumpBefore = place.peek();
    const fields = place.peek().items[0];
    place.replace(Pt.of({ x: fields.x + 1000, y: fields.y }));
    return null;
}
export function hostBumpFail(place: any): null {
    log.push('bumpFail');
    const fields = place.peek().items[0];
    place.replace(Pt.of({ x: fields.x + 1000, y: fields.y }));
    const payload = place.peek();
    seen.thrown = payload;
    if (control.mode === 'fatal') throw new Error('host exploded');
    throw new LaminarThrow({ tag: 'Bad', items: [payload] });
}
export function hostTouch(place: any): null {
    log.push('touch');
    seen.touchPlace = place;
    const vector = place.peek();
    seen.touchBefore = vector;
    place.replace(link.values.vector([77, 2, 3]));
    return null;
}
export function hostMake(n: number): any {
    return Bag.of({ name: 'made', nums: link.values.vector([n, n + 1]) });
}
export function hostBumpInt(place: any): null {
    log.push('bumpInt');
    seen.int = place.peek();
    place.replace(place.peek() + 100);
    return null;
}
export function hostLog(text: string): null { log.push(text); return null; }
`;
const DRIVER = 'export {};\n';

function stage(emitted: EmittedBoundary, host = HOST_MODULE): string {
    const root = temp('retained-calls-');
    const files: Record<string, string> = { 'host/ts/host.ts': host, 'host/ts/driver.ts': DRIVER };
    for (const file of emitted.files) files[file.path] = file.text;
    for (const [path, text] of Object.entries(files)) {
        const target = join(root, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text);
    }
    return root;
}

type Borrow = { peek(): any; replace(value: any): any };
type Values = {
    vector(items: unknown[]): any;
    borrow(value: any): Borrow;
    finish(place: Borrow): any;
    move(place: Borrow): any;
};
type Program = Record<string, (...args: any[]) => any> & {
    values: Values;
    LifecycleError: new (message: string) => Error;
    LaminarThrow: new (value: unknown) => Error;
    LaminarTrap: new (code: string, message?: string) => Error & { code: string };
};
type Host = {
    link: { values?: unknown };
    control: { mode: string; reenter?: () => unknown };
    log: string[];
    seen: Record<string, any>;
};
type Bindings = Record<string, any>;

async function load(options: Fixture = {}) {
    const emitted = emit(options);
    const root = stage(emitted);
    const module = (await import(join(root, 'laminar_generated/program.ts'))) as any;
    const bindings = (await import(join(root, 'laminar_generated/bindings.ts'))) as Bindings;
    const host = (await import(join(root, 'host/ts/host.ts'))) as unknown as Host;
    // The authored host entry: construct the program from the operations, then give the operations
    // the instance's \`values\`. Nothing here busts the module cache.
    const instance = module.createProgram(host);
    host.link.values = instance.values;
    const program: Program = {
        ...instance,
        LifecycleError: module.LifecycleError,
        LaminarThrow: module.LaminarThrow,
        LaminarTrap: module.LaminarTrap,
    };
    return { root, emitted, program, bindings, host, module };
}
type Ctx = Awaited<ReturnType<typeof load>>;

const run = (command: string, args: string[], cwd: string) => {
    const out = spawnSync(command, args, { cwd, encoding: 'utf8' });
    if (out.status !== 0) throw Error(`${command}: ${out.status}\n${out.stdout}\n${out.stderr}`);
    return out.stdout;
};
const thrown = (call: () => unknown): any => {
    try {
        call();
    } catch (error) {
        return error;
    }
    throw Error('expected the call to throw');
};

/** The reference evaluator over the fixture module followed by one scenario expression. */
const oracle = (scenario: string): unknown =>
    executeTypedProgram(checkSource(`${MODULE}\n${scenario}`));

// ---------------------------------------------------------------------------------------------
// Scenario helpers over the host's runtime values
// ---------------------------------------------------------------------------------------------

const point = (ctx: Ctx, x: number, y: number) => ctx.bindings.Pt.of({ x, y });
const xy = (value: any): [number, number] => [value.items[0].x, value.items[0].y];
const bag = (ctx: Ctx, name: string, nums: number[]) =>
    ctx.bindings.Bag.of({ name, nums: ctx.program.values.vector(nums) });
const reset = (ctx: Ctx) => {
    ctx.host.control.mode = 'normal';
    ctx.host.control.reenter = undefined;
    ctx.host.log.length = 0;
    for (const key of Object.keys(ctx.host.seen)) delete ctx.host.seen[key];
};

type Scenario = {
    name: string;
    laminar: string;
    host: (ctx: Ctx) => unknown;
};

const SCENARIOS: Scenario[] = [
    {
        name: 'updates a borrowed place in place',
        laminar: '{let mut p = Probe.Pt.{x: 1, y: 2}\n nudge(~p)\n (p.x, p.y)}',
        host: (ctx) => {
            const place = ctx.program.values.borrow(point(ctx, 1, 2));
            ctx.program.nudge!(place);
            return xy(ctx.program.values.finish(place));
        },
    },
    {
        name: 'borrows a scalar place',
        laminar: '{let mut n = 41\n incr(~n)\n incr(~n)\n n}',
        host: (ctx) => {
            const place = ctx.program.values.borrow(41);
            ctx.program.incr!(place);
            ctx.program.incr!(place);
            return ctx.program.values.finish(place);
        },
    },
    {
        name: 'replaces a borrowed place whole',
        laminar: '{let mut p = Probe.Pt.{x: 1, y: 2}\n replaceWhole(~p)\n (p.x, p.y)}',
        host: (ctx) => {
            const place = ctx.program.values.borrow(point(ctx, 1, 2));
            ctx.program.replaceWhole!(place);
            return xy(ctx.program.values.finish(place));
        },
    },
    {
        name: 'a call can borrow the same place again after it ends',
        laminar: '{let mut p = Probe.Pt.{x: 1, y: 2}\n nudge(~p)\n nudge(~p)\n (p.x, p.y)}',
        host: (ctx) => {
            const place = ctx.program.values.borrow(point(ctx, 1, 2));
            ctx.program.nudge!(place);
            ctx.program.nudge!(place);
            return xy(ctx.program.values.finish(place));
        },
    },
    {
        name: 'restores a vector slice that unwinds from a throw',
        laminar: '{let mut v = [:1,2,3:]\n sliceUnwind(~v)\n v}',
        host: (ctx) => {
            const place = ctx.program.values.borrow(ctx.program.values.vector([1, 2, 3]));
            ctx.program.sliceUnwind!(place);
            return ctx.program.values.finish(place).items;
        },
    },
    {
        name: 'lends the program storage to a hosted operation that updates it',
        laminar: '{let q = viaHostBump(Probe.Pt.{x: 1, y: 2})\n (q.x, q.y)}',
        host: (ctx) => xy(ctx.program.viaHostBump!(point(ctx, 1, 2))),
    },
    {
        name: 'keeps the update of a hosted operation that then throws a checked error',
        laminar:
            '{let (o, c) = viaHostFail(Probe.Pt.{x: 1, y: 2})\n match c {Some(q) -> (o.x, o.y, q.x, q.y); None -> (0, 0, 0, 0)}}',
        host: (ctx) => {
            const [own, caught] = ctx.program.viaHostFail!(point(ctx, 1, 2));
            return [...xy(own), ...xy(caught.items[0])];
        },
    },
    {
        name: 'lends an owned vector to a hosted operation that replaces it',
        laminar: '{let v = viaHostVector([:1,2,3:])\n v}',
        host: (ctx) => ctx.program.viaHostVector!(ctx.program.values.vector([1, 2, 3])).items,
    },
    {
        name: 'works on an owned argument and returns it',
        laminar:
            '{let mut b = ownedBag(Probe.Bag.{name: "orig", nums: [:1,2,3:]})\n (b.name, Vector.size(~b.nums))}',
        host: (ctx) => {
            const out = ctx.program.ownedBag!(bag(ctx, 'orig', [1, 2, 3]));
            return [out.items[0].name, out.items[0].nums.items.length];
        },
    },
    {
        name: 'copies what the program asks to copy and leaves the original',
        laminar:
            '{let b = Probe.Bag.{name: "orig", nums: [:1,2,3:]}\n let mut c = dup(copyRenamed(b))\n (b.name, c.name, Vector.size(~c.nums))}',
        host: (ctx) => {
            const original = bag(ctx, 'orig', [1, 2, 3]);
            const copy = ctx.program.copyRenamed!(original);
            return [original.items[0].name, copy.items[0].name, copy.items[0].nums.items.length];
        },
    },
    {
        name: 'round-trips a compound through a hosted operation',
        laminar:
            '{let mut r = dup(roundBag(Probe.Bag.{name: "orig", nums: [:4,5:]}))\n (r.name, Vector.size(~r.nums))}',
        host: (ctx) => {
            const out = ctx.program.roundBag!(bag(ctx, 'orig', [4, 5]));
            return [out.items[0].name, out.items[0].nums.items.length];
        },
    },
    {
        name: 'gives a hosted operation an owned argument',
        laminar: 'takeHost(Probe.Bag.{name: "orig", nums: [:1,2,3,4:]})',
        host: (ctx) => ctx.program.takeHost!(bag(ctx, 'orig', [1, 2, 3, 4])),
    },
    {
        name: 'uses a compound a hosted operation builds',
        laminar: '{let mut b = dup(makeViaHost(7))\n (b.name, Vector.size(~b.nums))}',
        host: (ctx) => {
            const out = ctx.program.makeViaHost!(7);
            return [out.items[0].name, out.items[0].nums.items.length];
        },
    },
    {
        name: 'catches a checked error with its compound payload',
        laminar: 'match failing(0 - 3) {Bad(q) -> (q.x, q.y); Ok(_) -> (0, 0)}',
        host: (ctx) => {
            const out = ctx.program.failing!(-3);
            return out.tag === 'Bad' ? xy(out.items[0]) : [0, 0];
        },
    },
    {
        name: 'returns the hosted result when no error is thrown',
        laminar: 'match failing(3) {Ok(q) -> (q.x, q.y); Bad(_) -> (0, 0)}',
        host: (ctx) => {
            const out = ctx.program.failing!(3);
            return out.tag === 'Ok' ? xy(out.items[0]) : [0, 0];
        },
    },
];

// ---------------------------------------------------------------------------------------------
// 1. Parity with the reference evaluator
// ---------------------------------------------------------------------------------------------

for (const optimize of [true, false])
    describe(`reference calls match the evaluator (optimize: ${optimize})`, () => {
        let ctx!: Ctx;
        it('loads the generated program and host', async () => {
            ctx = await load({ optimize });
        });
        for (const scenario of SCENARIOS)
            it(scenario.name, () => {
                reset(ctx);
                const expected = oracle(scenario.laminar);
                expect(scenario.host(ctx)).toEqual(expected as any);
            });
    });

// ---------------------------------------------------------------------------------------------
// 2. Ownership: what transfers, what stays a copy, what aliases
// ---------------------------------------------------------------------------------------------

for (const optimize of [true, false])
    describe(`ownership across hosted calls (optimize: ${optimize})`, () => {
        let ctx!: Ctx;
        it('loads', async () => {
            ctx = await load({ optimize });
        });

        it('hands a hosted operation the very object for a shared argument and for its result', () => {
            reset(ctx);
            const input = bag(ctx, 'orig', [1, 2]);
            const out = ctx.program.roundBag!(input);
            // The host sees the caller's own object, never a converted one.
            if (optimize) {
                expect(ctx.host.seen.echoBag).toBe(input);
                expect(out).toBe(input);
            } else {
                // Without optimization the program reads a shared value into the call through a
                // copy it makes itself (semantic, not a boundary conversion); equal, not identical.
                expect(ctx.host.seen.echoBag).toEqual(input);
            }
            // Whatever the host returns is what the program returns, field for field.
            expect(out.items[0].name).toBe('orig');
        });

        it('transfers an owned argument to a hosted operation as the program owner itself', () => {
            reset(ctx);
            const input = bag(ctx, 'orig', [1, 2, 3]);
            expect(ctx.program.takeHost!(input)).toBe(3);
            // The program passes its owner, not a converted copy: the same nominal box and vector.
            expect(ctx.host.seen.take).toBe(input);
            expect(ctx.host.seen.take.items[0].nums).toBe(input.items[0].nums);
        });

        it('works on an owned argument without copying the vector', () => {
            reset(ctx);
            const input = bag(ctx, 'orig', [1, 2, 3]);
            const out = ctx.program.ownedBag!(input);
            expect(out.items[0].name).toBe('moved');
            // The unchanged vector crosses by reference: nothing walked or rebuilt it.
            expect(out.items[0].nums).toBe(input.items[0].nums);
        });

        it('keeps the copy a Laminar program asks for', () => {
            reset(ctx);
            const original = bag(ctx, 'orig', [1, 2, 3]);
            const copy = ctx.program.copyRenamed!(original);
            expect(copy).not.toBe(original);
            // `dup` is deep: independent storage, so the copy may be mutated freely.
            expect(copy.items[0].nums).not.toBe(original.items[0].nums);
            expect(copy.items[0].nums.items).toEqual([1, 2, 3]);
            expect(original.items[0].name).toBe('orig');
            expect(copy.items[0].name).toBe('copy');
        });

        it('keeps the copy inside a program that borrows what it was given', () => {
            reset(ctx);
            const input = point(ctx, 1, 2);
            const out = ctx.program.viaHostBump!(input);
            expect(xy(out)).toEqual([1001, 2]);
            // `dup(p)` is a real copy: the caller's value is untouched by the hosted update.
            expect(xy(input)).toEqual([1, 2]);
            expect(out).not.toBe(input);
            expect(ctx.host.seen.bumpBefore).not.toBe(input);
        });

        it('restores the lender of a shared view without disturbing aliases', () => {
            reset(ctx);
            const input = point(ctx, 5, 6);
            const alias = input;
            const place = ctx.program.values.borrow(input);
            ctx.program.nudge!(place);
            const owner = ctx.program.values.finish(place);
            expect(xy(owner)).toEqual([15, 6]);
            // Updating a record rebuilds the path; the value the host lent is not mutated.
            expect(xy(alias)).toEqual([5, 6]);
        });
    });

// ---------------------------------------------------------------------------------------------
// 2b. Audit of the copies a program makes of its own
// ---------------------------------------------------------------------------------------------

/** The generated body of one program function, from its declaration to the next. */
const bodyOf = (program: string, name: string): string => {
    const start = program.indexOf(`function ${name}_2(`);
    if (start < 0) throw Error(`No function ${name}`);
    const next = program.indexOf('\nfunction ', start + 1);
    return program.slice(start, next < 0 ? undefined : next);
};

describe('program-internal copies', () => {
    const optimized = fileText(emit({ optimize: true }), 'laminar_generated/program.ts');
    const plain = fileText(emit({ optimize: false }), 'laminar_generated/program.ts');

    it('keeps exactly the copies the source asks for (`dup`) in optimized code', () => {
        for (const name of ['viaHostBump', 'viaHostFail', 'copyRenamed'])
            expect(bodyOf(optimized, name)).toContain('rt.copy(');
        // Everything else crosses, and is read, without one.
        for (const name of [
            'roundPt',
            'roundBag',
            'ownedBag',
            'takeHost',
            'failing',
            'nudge',
            'replaceWhole',
            'sliceUnwind',
            'viaHostVector',
            'makeViaHost',
        ])
            expect(bodyOf(optimized, name)).not.toContain('rt.copy(');
        expect(optimized.match(/rt\.copy\(/g)?.length).toBe(3);
    });

    it('never adds a copy at an exported wrapper or a hosted call', () => {
        for (const text of [optimized, plain]) {
            // The wrappers (from the first one to `values`) and the hoisted hosted-call shims
            // (from the host record to the first definition) add no copy.
            const wrappers = text.slice(text.indexOf('\nfunction nudge('));
            const exported = wrappers.slice(0, wrappers.indexOf('\nconst values'));
            expect(exported).not.toContain('rt.copy');
            const shims = text.slice(
                text.indexOf('const __lm_ops'),
                text.indexOf('function nudge_2('),
            );
            expect(shims).toContain('__lm_host_0');
            expect(shims).not.toContain('rt.copy');
        }
    });

    it("keeps the unoptimized program's own copy of a shared value it reads into a call", () => {
        // The program, not the boundary, copies here (`rt.copy(rt.read(lens))`): semantics, kept.
        expect(bodyOf(plain, 'roundPt')).toContain('rt.copy(rt.read(');
    });
});

// ---------------------------------------------------------------------------------------------
// 3. The call-scoped borrow bridge
// ---------------------------------------------------------------------------------------------

describe('call-scoped borrows', () => {
    let ctx!: Ctx;
    it('loads', async () => {
        ctx = await load();
    });

    it('lends the host value itself and returns a place the callee reads and writes', () => {
        reset(ctx);
        const input = point(ctx, 1, 2);
        const place = ctx.program.values.borrow(input);
        expect(place.peek()).toBe(input);
        ctx.program.nudge!(place);
        expect(xy(place.peek())).toEqual([11, 2]);
        expect(ctx.program.values.finish(place)).toBe(place.peek());
    });

    it('moves a value out of a place and leaves it empty', () => {
        reset(ctx);
        const input = point(ctx, 1, 2);
        const place = ctx.program.values.borrow(input);
        expect(ctx.program.values.move(place)).toBe(input);
        // The place is empty afterwards: finishing a moved-out place is a misuse the debug
        // runtime reports (`empty-place`); release builds just read the empty sentinel.
        expect(place.peek()).not.toBe(input);
    });

    it('hands a hosted operation a place, not a copy, and the program restores it', () => {
        reset(ctx);
        const out = ctx.program.viaHostBump!(point(ctx, 1, 2));
        const place = ctx.host.seen.bumpPlace;
        expect(typeof place.peek).toBe('function');
        expect(typeof place.replace).toBe('function');
        expect(xy(out)).toEqual([1001, 2]);
        expect(ctx.host.log).toEqual(['bump']);
    });

    it('runs cleanup of a borrowed lens after the hosted call, in order', () => {
        reset(ctx);
        ctx.program.viaTemp!();
        // The lens `temp` produced was lent to the host, which updated it; its close runs when the
        // call ends, before anything after the call.
        expect(ctx.host.seen.int).toBe(7);
        expect(ctx.host.log).toEqual(['bumpInt', 'close', 'after']);
    });

    it('restores a lent vector the host replaced', () => {
        reset(ctx);
        const input = ctx.program.values.vector([1, 2, 3]);
        const out = ctx.program.viaHostVector!(input);
        expect(out.items).toEqual([77, 2, 3]);
        // The host replaced the whole vector; the lender sees the replacement, not the original.
        expect(out).not.toBe(input);
        expect(input.items).toEqual([1, 2, 3]);
        expect(ctx.host.log).toEqual(['touch']);
    });

    it('restores a lent place after a checked error the program catches', () => {
        reset(ctx);
        const [own, caught] = ctx.program.viaHostFail!(point(ctx, 1, 2));
        // The host updated the place before throwing; the unwind restored it, so the update stays.
        expect(xy(own)).toEqual([1001, 2]);
        expect(xy(caught.items[0])).toEqual([1001, 2]);
        expect(caught.tag).toBe('Some');
    });

    it('leaves the entry usable after every borrow', () => {
        reset(ctx);
        const place = ctx.program.values.borrow(point(ctx, 0, 0));
        for (let n = 0; n < 5; n++) ctx.program.nudge!(place);
        expect(xy(ctx.program.values.finish(place))).toEqual([50, 0]);
    });
});

// ---------------------------------------------------------------------------------------------
// 4. Errors
// ---------------------------------------------------------------------------------------------

describe('hosted checked errors and failures', () => {
    let ctx!: Ctx;
    it('loads', async () => {
        ctx = await load();
    });

    it('passes a checked error payload to the program by reference', () => {
        reset(ctx);
        const out = ctx.program.failing!(-1);
        expect(out.tag).toBe('Bad');
        // The very object the host put in the thrown value, not a converted copy.
        expect(out.items[0]).toBe(ctx.host.seen.thrown);
    });

    it('keeps exported wrappers that cannot throw data-returning', () => {
        reset(ctx);
        // A checked failure the program handles is ordinary result data; nothing is thrown.
        expect(() => ctx.program.failing!(-1)).not.toThrow();
        expect(() => ctx.program.failing!(2)).not.toThrow();
    });

    it('fails with a named trap for a case the signature does not declare', () => {
        reset(ctx);
        ctx.host.control.mode = 'unknownCase';
        const error = thrown(() => ctx.program.failing!(1));
        expect(error).toBeInstanceOf(ctx.program.LaminarTrap);
        expect(error.code).toBe('invalid-value');
        expect(error.message).toContain('hosted hostBoom threw the undeclared error case "Nope"');
        expect(error.message).toContain('declared: Bad');
        // Not the plain TypeError the missing catch arm used to produce, and the entry is free.
        expect(error).not.toBeInstanceOf(TypeError);
        ctx.host.control.mode = 'normal';
        expect(ctx.program.failing!(3).tag).toBe('Ok');
    });

    it('fails the same way for a thrown value that is not an error case', () => {
        reset(ctx);
        ctx.host.control.mode = 'notACase';
        const error = thrown(() => ctx.program.failing!(1));
        expect(error.code).toBe('invalid-value');
        expect(error.message).toContain('not an error case');
    });

    it('lets a throw from an operation that declares no errors escape as the host exception', () => {
        reset(ctx);
        // `echoPt` declares no checked error, so nothing in the program could catch this: the call
        // stays a direct host call and the LaminarThrow leaves the entry untouched.
        ctx.host.control.mode = 'plainThrows';
        const error = thrown(() => ctx.program.roundPt!(point(ctx, 1, 2)));
        expect(error).toBeInstanceOf(ctx.program.LaminarThrow);
        expect(error.value.tag).toBe('Bad');
        const program = fileText(ctx.emitted, 'laminar_generated/program.ts');
        expect(program).toContain('__lm_hosted_error(error, ["Bad"]');
        expect(program).not.toContain('__lm_hosted_error(error, []');
        ctx.host.control.mode = 'normal';
        expect(xy(ctx.program.roundPt!(point(ctx, 1, 2)))).toEqual([1, 2]);
    });

    it('propagates a fatal host exception unchanged and releases the entry', () => {
        reset(ctx);
        ctx.host.control.mode = 'fatal';
        const error = thrown(() => ctx.program.failing!(1));
        expect(error.message).toBe('host exploded');
        expect(error).not.toBeInstanceOf(ctx.program.LaminarTrap);
        ctx.host.control.mode = 'normal';
        expect(ctx.program.failing!(3).tag).toBe('Ok');
    });

    it('does not roll back a borrowed place when the host fails fatally', () => {
        reset(ctx);
        ctx.host.control.mode = 'fatal';
        const error = thrown(() => ctx.program.viaHostFail!(point(ctx, 1, 2)));
        expect(error.message).toBe('host exploded');
        ctx.host.control.mode = 'normal';
        // No poisoning: the next entry runs.
        expect(xy(ctx.program.viaHostBump!(point(ctx, 1, 2)))).toEqual([1001, 2]);
    });

    it('keeps the entry guard for a hosted operation that re-enters the program', () => {
        reset(ctx);
        ctx.host.control.mode = 'reenter';
        ctx.host.control.reenter = () => ctx.program.failing!(2);
        const error = thrown(() => ctx.program.failing!(1));
        expect(error).toBeInstanceOf(ctx.program.LifecycleError);
        expect(error.message).toBe('entry is not available');
        ctx.host.control.mode = 'normal';
        expect(ctx.program.failing!(3).tag).toBe('Ok');
    });
});

// ---------------------------------------------------------------------------------------------
// 5. What stays rejected, and ABI 1/2 unchanged
// ---------------------------------------------------------------------------------------------

/** A small module for signatures the boundary must refuse (the full fixture declares more). */
const SMALL = `type Probe := {}
impl Probe {
    type Pt := {x: Int, y: Int}
    bump :: (mut ~Pt) => ()
    fn bump(mut ~p) { p.x := p.x + 1000
 () }
}
nudge :: (mut ~Probe.Pt) => ()
fn nudge(mut ~p) { p.x := p.x + 10
 () }
`;
const WITH = (extra: string) => `${SMALL}${extra}\n`;
const reasons = (options: Fixture) => diagnosticsOf(options).join('\n');

describe('lens shapes that stay unsupported', () => {
    it('accepts a call-scoped borrow of storage on ts-node and ts-browser', () => {
        for (const profile of ['ts-node', 'ts-browser'] as const) {
            const boundary = validated({ profile });
            const table = Object.fromEntries(
                [...boundary.roots].map((root) => [root.binding.symbol, root.ownership]),
            );
            expect(table.nudge).toEqual({ parameters: ['borrowed'], result: 'shared' });
            expect(table.sliceUnwind).toEqual({ parameters: ['borrowed'], result: 'shared' });
            expect(table.ownedBag).toEqual({ parameters: ['owned'], result: 'owned' });
            const hosted = Object.fromEntries(
                [...boundary.operations].map((entry) => [entry.binding.symbol, entry.ownership]),
            );
            expect(hosted.hostBump).toEqual({ parameters: ['borrowed'], result: 'shared' });
            expect(hosted.hostTake).toEqual({ parameters: ['owned'], result: 'shared' });
        }
    });

    it('plans a borrow as a borrowed mode over the type of the place, deterministically', () => {
        const plan = planReferenceBoundary(validated());
        const nudge = plan.exports.find((entry) => entry.symbol === 'nudge')!;
        expect(nudge.signature.parameters.map((parameter) => parameter.mode)).toEqual(['borrowed']);
        expect(nudge.signature.parameters[0]!.plan.kind).toBe('named');
        const bump = plan.hosts.find((entry) => entry.symbol === 'hostBump')!;
        expect(bump.signature.parameters.map((parameter) => parameter.mode)).toEqual(['borrowed']);
        expect(planReferenceBoundary(validated())).toEqual(plan);
    });

    it('still rejects a borrow of storage under ABI 1 and ABI 2', () => {
        for (const abi of [1, 2]) {
            const module = SMALL;
            expect(reasons({ abi, module, hosted: ['bump'], exports: ['nudge'] })).toContain(
                'boundary/lens',
            );
        }
    });

    it('rejects an owned lens naming the owned value as the alternative', () => {
        const module = WITH('ownedLens :: (own ~Probe.Pt) => ()\nfn ownedLens(own ~p) { () }');
        const out = reasons({ module, hosted: ['bump'], exports: ['ownedLens'] });
        expect(out).toContain('boundary/lens');
        expect(out).toContain('owned lens');
        expect(out).toContain('pass the owned value');
    });

    it('rejects a lens result', () => {
        const module = WITH(
            'firstOf :: (mut ~(Int, Int)) => mut ~Int\nfn firstOf(mut ~(x, y)) ~{x}',
        );
        const out = reasons({ module, hosted: ['bump'], exports: ['firstOf'] });
        expect(out).toContain('boundary/lens');
        expect(out).toContain('would outlive the call');
    });

    it('rejects an owned lens at a hosted operation', () => {
        const module = SMALL.replace(
            '    bump :: (mut ~Pt) => ()',
            '    held :: (own ~Pt) => ()\n    fn held(own ~p) { () }\n    bump :: (mut ~Pt) => ()',
        );
        const out = reasons({ module, hosted: ['held', 'bump'], exports: ['nudge'] });
        expect(out).toContain('boundary/lens');
        expect(out).toContain('owned lens');
    });

    it('rejects a function value that closes over a borrow', () => {
        const module = WITH('applyTo :: ((mut ~Int) => ()) => ()\nfn applyTo(f) { () }');
        const out = reasons({ module, hosted: ['bump'], exports: ['applyTo'] });
        expect(out).toMatch(/boundary\/(function-field|lens)/);
    });

    it('still rejects an unresolved or generic borrow', () => {
        const module = WITH('genericBorrow :: (mut ~a) => ()\nfn genericBorrow(mut ~x) { () }');
        const out = reasons({ module, hosted: ['bump'], exports: ['genericBorrow'] });
        expect(out).toContain('boundary/unresolved-parameter');
    });
});

// ---------------------------------------------------------------------------------------------
// 6. The emitted program and declarations
// ---------------------------------------------------------------------------------------------

describe('emitted borrow bridge', () => {
    const emitted = emit();
    const program = fileText(emitted, 'laminar_generated/program.ts');
    const bindings = fileText(emitted, 'laminar_generated/bindings.ts');

    it('hands the host lens to the program without wrapping, copying or finishing it', () => {
        const wrapper = program.slice(
            program.indexOf('function nudge('),
            program.indexOf('\n', program.indexOf('function nudge(')),
        );
        expect(wrapper).not.toMatch(/__lm_|rt\.copy|rt\.cell|\.finish\(/);
        expect(wrapper).toContain('p as unknown as Lens<');
    });

    it('declares the borrow and the helpers that make and end one', () => {
        expect(bindings).toContain('export interface LmBorrow<T>');
        expect(bindings).toContain('nudge(a0: LmBorrow<Pt>): null;');
        expect(bindings).toContain('hostBump(a0: LmBorrow<Pt>): null;');
        expect(bindings).toContain('borrow<T>(value: T): LmBorrow<T>;');
        expect(bindings).toContain('finish<T>(place: LmBorrow<T>): T;');
        expect(bindings).toContain('move<T>(place: LmBorrow<T>): T;');
        expect(bindings).toContain('borrowed: a call-scoped place (`~T`)');
    });

    it('keeps the helpers out of every call path', () => {
        const outside = program.replace(/const values[^\n]*= \{[\s\S]*?\n\};\n/, '');
        expect(outside).not.toContain('values.borrow');
        for (const name of ['nudge', 'viaHostBump', 'failing'])
            expect(program).not.toMatch(
                new RegExp(`function ${name}\\([^\\n]*(__lm_ref_|rt\\.cell)`),
            );
    });

    it('is identical for ts-node and ts-browser', () => {
        const browser = emit({ profile: 'ts-browser' });
        expect(fileText(browser, 'laminar_generated/bindings.ts')).toBe(bindings);
        expect(fileText(browser, 'laminar_generated/program.ts')).toContain('function nudge(');
    });
});

const READER = String.raw`
import { Pt, type Bag, type LmBorrow, type LmHostOperations, type LmProgramExports, type LmValues } from '../../laminar_generated/bindings.js';
import { createProgram } from '../../laminar_generated/program.js';

declare const hostOperations: LmHostOperations;
const program = createProgram(hostOperations);

// The program's wrappers satisfy the declared interface, borrow parameters included.
export const nudgeCheck: LmProgramExports['nudge'] = program.nudge;
export const sliceCheck: LmProgramExports['sliceUnwind'] = program.sliceUnwind;
const values: LmValues = program.values;

export function lend(): number {
    const place: LmBorrow<Pt> = values.borrow(Pt.of({ x: 1, y: 2 }));
    program.nudge(place);
    const owner: Pt = values.finish(place);
    return owner.items[0].x;
}
export function lendVector(): number {
    const place = values.borrow(values.vector([1, 2, 3]));
    program.sliceUnwind(place);
    return values.finish(place).items.length;
}
export function moveOut(): Pt {
    return values.move(values.borrow(Pt.of({ x: 1, y: 2 })));
}
export const operations: Pick<LmHostOperations, 'hostBump' | 'hostBumpInt' | 'hostTouch' | 'hostBumpFail'> = {
    hostBump(place) {
        const fields = place.peek().items[0];
        place.replace(Pt.of({ x: fields.x + 1, y: fields.y }));
        return null;
    },
    hostBumpFail(place) {
        throw place.peek();
    },
    hostBumpInt(place) {
        place.replace(place.peek() + 1);
        return null;
    },
    hostTouch(place) {
        const length: number = place.peek().items.length;
        return length > 0 ? null : null;
    },
};
export type _Unused = Bag;
`;

const NEGATIVE = String.raw`
import { Pt, type Bag, type LmBorrow } from '../../laminar_generated/bindings.js';
import { createProgram } from '../../laminar_generated/program.js';
import type { LmHostOperations } from '../../laminar_generated/bindings.js';
declare const hostOperations: LmHostOperations;
const program = createProgram(hostOperations);
declare const pt: Pt;
declare const bag: Bag;
export const a = program.nudge(pt);                                  // a value is not a place
export const b: LmBorrow<Bag> = program.values.borrow(pt);          // a place of Pt is not a place of Bag
export const c = program.sliceUnwind({ peek: () => program.values.vector([1]), replace: (v) => v }); // a plain object is not a place
export const d = program.nudge(program.values.borrow(bag));         // nor is a borrow of another type
export const e: number = program.values.borrow(pt).peek();          // the borrowed value is a Pt
`;

describe('declarations typecheck the borrow bridge', () => {
    const tsc = join(
        dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
        'bin',
        'tsc',
    );
    for (const profile of ['ts-node', 'ts-browser'] as const)
        it(`typechecks a host that lends, moves and implements borrowed operations (${profile})`, () => {
            const root = stage(emit({ profile }), HOST_MODULE);
            writeFileSync(join(root, 'host/ts/read.ts'), READER);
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
                        noEmit: true,
                        types: [],
                    },
                    include: ['host/ts', 'laminar_generated'],
                }),
            );
            run(process.execPath, [tsc, '--project', join(root, 'tsconfig.json')], root);
        }, 120000);

    it('rejects a value passed as a place and a place of the wrong type', () => {
        const root = stage(emit(), HOST_MODULE);
        writeFileSync(join(root, 'host/ts/bad.ts'), NEGATIVE);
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
