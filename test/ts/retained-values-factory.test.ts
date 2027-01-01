// Stage 4 of docs/plans/platform-retained-value-bindings.md: the generated program is a factory.
// `createProgram(hostOperations)` allocates one runtime, one set of definition closures, one entry
// guard and one `values` per call, and binds that instance's hosted operations. Importing the module
// runs nothing, and two instances of one imported module are independent: no module-cache busting.
//
//   1. import        the module exports a factory and no entry; creating a program runs no operation
//   2. instances     two instances, two host implementations, interleaved entries
//   3. guard         the entry overlap guard is per instance; re-entry into one instance still fails
//   4. binding       operations are read once at creation, `this` is kept, a missing one is named
//   5. kept values   a compound value held across many entries, read in one field, never converted
//   6. emission      no operations module is needed; ABI 1 and 2 still require one
import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { emitBoundary, type EmittedBoundary } from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from '@/test/boundary/fixture.ts';
import { hostInterpreterSource } from '@/src/boundary-targets.ts';
import { tsTarget } from '@/src/backend/target.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const MODULE = `type Probe = {}
impl Probe {
    type Pt = {x: Int, y: Int}
    type Bag = {name: String, nums: Vector(Int), tags: List(String)}
    ping :: (Pt) => Pt
    fn ping(p) { p }
    tick :: (Int) => Int
    fn tick(n) { n }
    bumpPt :: (mut ~Pt) => ()
    fn bumpPt(mut ~p) { p.x = p.x + 1
 () }
}
viaPing :: (Probe.Pt) => Probe.Pt
fn viaPing(p) { Probe.ping(p) }
viaTick :: (Int) => Int
fn viaTick(n) { Probe.tick(n) }
keep :: (Probe.Bag) => Probe.Bag
fn keep(b) { b }
nameOf :: (Probe.Bag) => String
fn nameOf(b) { b.name }
bump :: (mut ~Probe.Pt) => ()
fn bump(mut ~p) { Probe.bumpPt(~p) }
`;
// ABI 1 and 2 cannot carry a borrowed place: their module drops the `~Pt` operation and export.
const MODULE_WITHOUT_BORROW = MODULE.replace(
    /    bumpPt :: [^\n]*\n    fn bumpPt[^\n]*\n \(\) \}\n/,
    '',
).replace(/bump :: [^\n]*\nfn bump[^\n]*\n/, '');
const HOSTED = ['ping', 'tick', 'bumpPt'];
const EXPORTS = ['viaPing', 'viaTick', 'keep', 'nameOf', 'bump'];
const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

function validated(options: { abi?: number; operations?: string | undefined } = {}) {
    const abi = options.abi ?? 3;
    // ABI 1 and 2 cannot carry a borrowed place, so they take the operations and exports without one.
    const hosted = abi === 3 ? HOSTED : HOSTED.filter((name) => name !== 'bumpPt');
    const exports = abi === 3 ? EXPORTS : EXPORTS.filter((name) => name !== 'bump');
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: {
            '/main.lm': 'import Probe\n()',
            '/Probe.lm': abi === 3 ? MODULE : MODULE_WITHOUT_BORROW,
        },
        operations: hosted.map((name) => ({
            module: '/Probe.lm',
            name: `Probe.${name}`,
            ownerId: 'fixture',
        })),
        exports: exports.map((name) => ({ name })),
        profile: 'ts-node',
        target: tsTarget('retained-factory'),
        abiVersion: abi,
        ownerId: 'fixture',
        assembly: {
            root: '/assembly',
            profile: 'ts-node',
            declaration: {
                module: 'host/ts',
                entry: 'driver.ts',
                ...(options.operations ? { operations: options.operations } : {}),
            },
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

const emit = (options: Parameters<typeof validated>[0] = {}): EmittedBoundary =>
    emitBoundary(validated(options), defaultBoundaryTargets, {
        optimization: { optimize: true },
        hostInterpreterSource,
    });

type Ops = {
    hostPing(p: unknown): unknown;
    hostTick(n: number): number;
    hostBumpPt(place: { peek(): any; replace(v: any): any }): null;
};
type Instance = Record<string, (...args: any[]) => any> & {
    values: {
        vector(items: unknown[]): any;
        borrow(value: any): any;
        finish(place: any): any;
    };
};
type Module = {
    createProgram(operations: Partial<Ops> | object): Instance;
    LifecycleError: new (message: string) => Error;
    [key: string]: unknown;
};

/** One emitted program, imported once. Every test creates its own instances from it. */
const ready = (async () => {
    const root = mkdtempSync(join(tmpdir(), 'retained-factory-'));
    roots.push(root);
    for (const file of emit().files) {
        const target = join(root, file.path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, file.text);
    }
    const module = (await import(join(root, 'host/ts/laminar_generated/program.ts'))) as Module;
    const bindings = (await import(join(root, 'host/ts/laminar_generated/bindings.ts'))) as Record<
        string,
        any
    >;
    return { module, bindings };
})();

const plain = (overrides: Partial<Ops> = {}): Ops => ({
    hostPing: (p) => p,
    hostTick: (n) => n,
    hostBumpPt: () => null,
    ...overrides,
});

// ---------------------------------------------------------------------------------------------
// 1. Import
// ---------------------------------------------------------------------------------------------

describe('importing the generated program', () => {
    it('exports the factory and runtime classes, never a wrapper, an entry or `values`', async () => {
        const { module } = await ready;
        expect(typeof module.createProgram).toBe('function');
        expect(typeof module.LifecycleError).toBe('function');
        for (const name of [...EXPORTS, 'values', 'main', 'startProgram', 'setHost', 'program'])
            expect(module[name]).toBeUndefined();
    });

    it('runs no operation and no application code, at import or when a program is created', async () => {
        const { module } = await ready;
        let calls = 0;
        const counted = plain({
            hostPing: (p) => (calls++, p),
            hostTick: (n) => (calls++, n),
        });
        const program = module.createProgram(counted);
        expect(calls).toBe(0);
        expect(Object.keys(program).sort()).toEqual(
            [...EXPORTS, 'disposalCount', 'setHost', 'values'].sort(),
        );
        expect(program.disposalCount!()).toBe(0);
    });
});

// ---------------------------------------------------------------------------------------------
// 2. Two instances
// ---------------------------------------------------------------------------------------------

describe('two instances of one module', () => {
    it('use their own host implementations, interleaved, with no module-cache busting', async () => {
        const { module } = await ready;
        const log: string[] = [];
        const a = module.createProgram(plain({ hostTick: (n) => (log.push(`a${n}`), n + 1000) }));
        const b = module.createProgram(plain({ hostTick: (n) => (log.push(`b${n}`), n + 2000) }));
        expect(a).not.toBe(b);
        expect(a.values).not.toBe(b.values);
        expect(a.viaTick!(1)).toBe(1001);
        expect(b.viaTick!(1)).toBe(2001);
        expect(a.viaTick!(2)).toBe(1002);
        expect(b.viaTick!(2)).toBe(2002);
        expect(log).toEqual(['a1', 'b1', 'a2', 'b2']);
        // The module was imported once: the factory is the same function for both.
        expect((await ready).module.createProgram).toBe(module.createProgram);
    });

    it('keep a value across entries and pass it between instances as the same object', async () => {
        const { module, bindings } = await ready;
        const a = module.createProgram(plain());
        const b = module.createProgram(plain());
        const bag = bindings.Bag.of({
            name: 'kept',
            nums: a.values.vector([1, 2, 3]),
            tags: bindings.LmList.fromArray(['x']),
        });
        // Plain data is not tied to an instance: either program returns the very object it was given.
        expect(a.keep!(bag)).toBe(bag);
        expect(b.keep!(bag)).toBe(bag);
        expect(a.nameOf!(bag)).toBe('kept');
        expect(b.nameOf!(bag)).toBe('kept');
    });

    it('lend a place to the instance that made it, and each restores its own', async () => {
        const { module, bindings } = await ready;
        const bumps: string[] = [];
        const bumper = (name: string) => ({
            hostBumpPt: (place: any) => {
                bumps.push(name);
                const fields = place.peek().items[0];
                place.replace(bindings.Pt.of({ x: fields.x + 1, y: fields.y }));
                return null;
            },
        });
        const a = module.createProgram(plain(bumper('a')));
        const b = module.createProgram(plain(bumper('b')));
        const placeA = a.values.borrow(bindings.Pt.of({ x: 0, y: 0 }));
        const placeB = b.values.borrow(bindings.Pt.of({ x: 10, y: 0 }));
        a.bump!(placeA);
        b.bump!(placeB);
        a.bump!(placeA);
        expect(a.values.finish(placeA).items[0].x).toBe(2);
        expect(b.values.finish(placeB).items[0].x).toBe(11);
        expect(bumps).toEqual(['a', 'b', 'a']);
    });
});

// ---------------------------------------------------------------------------------------------
// 3. The entry guard
// ---------------------------------------------------------------------------------------------

describe('the entry overlap guard', () => {
    it('still refuses re-entry into the same instance, and recovers', async () => {
        const { module } = await ready;
        let program!: Instance;
        let reenter = true;
        program = module.createProgram(
            plain({ hostTick: (n) => (reenter ? program.viaTick!(n) : n) }),
        );
        let error: unknown;
        try {
            program.viaTick!(1);
        } catch (caught) {
            error = caught;
        }
        expect(error).toBeInstanceOf(module.LifecycleError);
        expect((error as Error).message).toBe('entry is not available');
        reenter = false;
        expect(program.viaTick!(5)).toBe(5);
    });

    it('is per instance: one instance may call another from inside an operation', async () => {
        const { module } = await ready;
        const inner = module.createProgram(plain({ hostTick: (n) => n * 2 }));
        const outer = module.createProgram(plain({ hostTick: (n) => inner.viaTick!(n) + 1 }));
        expect(outer.viaTick!(10)).toBe(21);
        // Both released their guards.
        expect(outer.viaTick!(1)).toBe(3);
        expect(inner.viaTick!(1)).toBe(2);
    });

    it('is not shared through the module: a failure in one instance leaves another usable', async () => {
        const { module } = await ready;
        const failing = module.createProgram(
            plain({
                hostTick: () => {
                    throw new Error('host exploded');
                },
            }),
        );
        const healthy = module.createProgram(plain());
        expect(() => failing.viaTick!(1)).toThrow('host exploded');
        expect(healthy.viaTick!(7)).toBe(7);
        expect(() => failing.viaTick!(1)).toThrow('host exploded');
    });
});

// ---------------------------------------------------------------------------------------------
// 4. Binding the operations
// ---------------------------------------------------------------------------------------------

describe('binding the hosted operations', () => {
    it('reads each operation once, when the program is created, not once per entry', async () => {
        const { module } = await ready;
        const reads: string[] = [];
        const operations = new Proxy(plain(), {
            get(target, key, receiver) {
                reads.push(String(key));
                return Reflect.get(target, key, receiver);
            },
        });
        const program = module.createProgram(operations);
        expect(reads.sort()).toEqual(['hostBumpPt', 'hostPing', 'hostTick']);
        const before = reads.length;
        for (let n = 0; n < 200; n++) program.viaTick!(n);
        expect(reads.length).toBe(before);
    });

    it('is a snapshot: replacing a property afterwards changes nothing', async () => {
        const { module } = await ready;
        const operations = plain({ hostTick: (n) => n + 1 });
        const program = module.createProgram(operations);
        operations.hostTick = () => -1;
        expect(program.viaTick!(1)).toBe(2);
    });

    it('calls an operation with the operations object as `this`', async () => {
        const { module } = await ready;
        class Counting {
            calls = 0;
            hostPing(p: unknown) {
                this.calls++;
                return p;
            }
            hostTick(n: number) {
                this.calls++;
                return n;
            }
            hostBumpPt() {
                return null;
            }
        }
        const operations = new Counting();
        const program = module.createProgram(operations);
        program.viaTick!(1);
        program.viaTick!(2);
        expect(operations.calls).toBe(2);
    });

    it('names an operation that is not a function, when the program is created', async () => {
        const { module } = await ready;
        expect(() => module.createProgram({ hostPing: (p: unknown) => p })).toThrow(
            /createProgram: the hosted operation hostTick is not a function/,
        );
        expect(() => module.createProgram({ ...plain(), hostTick: 3 })).toThrow(
            /hostTick is not a function/,
        );
    });
});

// ---------------------------------------------------------------------------------------------
// 5. A value kept across entries
// ---------------------------------------------------------------------------------------------

describe('a compound value kept across repeated entries', () => {
    it('is held by the host, read in one field and passed back without translation', async () => {
        const { module, bindings } = await ready;
        const seen: unknown[] = [];
        const program = module.createProgram(plain({ hostPing: (p) => (seen.push(p), p) }));
        let held = bindings.Bag.of({
            name: 'ledger',
            nums: program.values.vector(Array.from({ length: 5000 }, (_, i) => i)),
            tags: bindings.LmList.fromArray(['a', 'b', 'c']),
        });
        const original = held;
        for (let entry = 0; entry < 1000; entry++) {
            held = program.keep!(held);
            // One field, read directly (a nominal record is a box around its fields).
            expect(held.items[0].name).toBe('ledger');
        }
        expect(held).toBe(original);
        expect(program.nameOf!(held)).toBe('ledger');
        // The vector is the host's own storage: nothing copied it on the way in or out.
        expect(held.items[0].nums.items.length).toBe(5000);
    });

    it('exercises a hosted callback with a compound value and gets the very object back', async () => {
        const { module, bindings } = await ready;
        const seen: unknown[] = [];
        const program = module.createProgram(plain({ hostPing: (p) => (seen.push(p), p) }));
        const point = bindings.Pt.of({ x: 1, y: 2 });
        expect(program.viaPing!(point)).toBe(point);
        expect(seen).toEqual([point]);
        expect(seen[0]).toBe(point);
    });
});

// ---------------------------------------------------------------------------------------------
// 6. Emission and assembly integration
// ---------------------------------------------------------------------------------------------

describe('emission without an operations module', () => {
    it('is accepted for ABI 3, whose entry code supplies the operations', () => {
        const emitted = emit();
        expect('operations' in emitted.recipe).toBe(false);
        const program = emitted.files.find(
            (f) => f.path === 'host/ts/laminar_generated/program.ts',
        )!.text;
        expect(program).not.toContain('__laminar_host');
    });

    it('still records an operations module when the manifest names one, without importing it', () => {
        const emitted = emit({ operations: 'host.ts' });
        expect((emitted.recipe as { operations?: string }).operations).toBe('host/ts/host.ts');
        const program = emitted.files.find(
            (f) => f.path === 'host/ts/laminar_generated/program.ts',
        )!.text;
        // The only value imports are the runtime's sibling files.
        expect(program.match(/^import (?!type).*$/gm)).toEqual([
            "import { LaminarThrow, LaminarTrap } from './errors.js';",
            "import { OpenTable } from './open-table.js';",
            "import { hashStructural, type StructuralHashValue } from './structural-hash.js';",
            "import { maxCollectionBytes } from './resource-limits.js';",
            "import { decodeUtf8, encodeUtf8 } from './scalars.js';",
        ]);
    });

    it('is still required for ABI 1', () => {
        expect(() => emit({ abi: 1 })).toThrow(/must declare an operations module/);
        const emitted = emit({ abi: 1, operations: 'host.ts' });
        const program = emitted.files.find(
            (f) => f.path === 'host/ts/laminar_generated/program.ts',
        )!.text;
        expect(program).toMatch(/^import \* as __laminar_host from "[^"]*host\.js";/m);
        expect(program).toMatch(/^export function viaTick\(/m);
        expect(program).not.toContain('createProgram');
    });
});
