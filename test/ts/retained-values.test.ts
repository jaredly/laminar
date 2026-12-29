// Stage 2 of docs/plans/platform-retained-value-bindings.md: runtime value declarations and
// optional helpers for the TypeScript reference interface (ABI 3). The program's own runtime values
// cross the boundary unchanged; the generated bindings module declares their exact layouts and the
// program module exports runtime-bound helpers (`values`). Executed against both profiles, with
// optimization on and off, and typechecked with the production TypeScript compiler.
//
//   1. emission        files, imports, no adapters, no implicit conversion
//   2. pass-through    identity in both directions, no hidden walk (spied), owned transfer
//   3. projection      direct reads of records, tuples, unions, lists, Option, vectors and bytes
//   4. helpers         constructors, guards, list and vector helpers, byte copies, roundtrips
//   5. conversion      explicit `toHost` / `fromHost`, validation and the depth cap
//   6. opaque          visibility preserved in declarations and in the conversion table
//   7. naming          deterministic names, instantiations, collisions
//   8. exact ints      the scalar representation decision
//   9. typecheck       host code against the declarations, narrowing, negative cases
import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
    emitBoundary,
    type EmittedBoundary,
    type ValidatedBoundary,
} from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { planReferenceBoundary } from '@/src/backends/ts/boundary-plan.ts';
import { hostInterpreterSource } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from '@/test/boundary/fixture.ts';
import { nominalBaseName, referenceNames } from '@/src/backend/boundary-reference.ts';
import type { ReferenceDeclarationPlan } from '@/src/backend/boundary-plan.ts';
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

// ---------------------------------------------------------------------------------------------
// The fixture: a tea-ui shaped value graph. `Types` declares data, `Host` the hosted operations
// (a hosted module holds nothing else), `Probe` the program's own functions and wrappers.
// ---------------------------------------------------------------------------------------------

const TYPES = `type Types = {}
impl Types {
    type Msg = [Add(String), Done, Remove(Int)]
    type Node(m) = [Text(String), Column(List(Node(m))), Button(String, m)]
    type Model = {count: Int, items: Vector(Int), tags: List(String), note: Option(String), pair: (Int, String), raw: Vector(U8)}
    type Step = {status: Int, model: Model, view: Node(Msg)}
    type Id = {n: Int}
    type Tag = {n: Int}
    fn mkModel(n) { Model.{count: n, items: [:1, 2, 3:], tags: ["a", "b"], note: Some("hi"), pair: (n, "p"), raw: [:7, 8:]} }
    fn mkStep(m) { Step.{status: 0, model: m, view: Column([Text("x"), Button("go", Done)])} }
    fn mkView(msg: Msg): Node(Msg) { Column([Text("hello"), Button("ok", msg), Column([Text("deep")])]) }
}
`;
const TOKEN = `type opaque Token = String
impl Token {
    fn make(text) { Token.(text) }
    fn read(Token.(text)) { text }
}
`;
const HOST = `import Types
type Host = {}
impl Host {
    bounce :: (Types.Model) => Types.Model
    fn bounce(m) { m }
    keep :: (mut Types.Model) => Int
    fn keep(mut m) { 0 }
    showView :: (Types.Node(Types.Msg)) => Types.Node(Types.Msg)
    fn showView(n) { n }
}
`;
const PROBE = `import Types
import Token
import Host
type Probe = {}
build :: (Int) => Types.Model
fn build(n) { Types.mkModel(n) }
echo :: (Types.Model) => Types.Model
fn echo(m) { m }
stepOf :: (Types.Model, Types.Msg) => Types.Step
fn stepOf(m, g) { Types.mkStep(m) }
countOf :: (Types.Model) => Int
fn countOf(m) { m.count }
noteOf :: (Types.Model) => Option(String)
fn noteOf(m) { m.note }
viewOf :: (Types.Msg) => Types.Node(Types.Msg)
fn viewOf(msg) { Types.mkView(msg) }
echoView :: (Types.Node(Types.Msg)) => Types.Node(Types.Msg)
fn echoView(n) { n }
tokenOf :: (String) => Token
fn tokenOf(s) { Token.make(s) }
tokenText :: (Token) => String
fn tokenText(t) { Token.read(t) }
echoToken :: (Token) => Token
fn echoToken(t) { t }
retag :: (Types.Id) => Types.Tag
fn retag(i) { Types.Tag.{n: i.n} }
maybeInt :: (Option(Int)) => Option(String)
fn maybeInt(o) { None }
pairOf :: ((Int, String)) => (Int, String)
fn pairOf(p) { p }
bytesOf :: (Vector(U8)) => Vector(U8)
fn bytesOf(b) { b }
viaHost :: (Types.Model) => Types.Model
fn viaHost(m) { Host.bounce(m) }
viewViaHost :: (Types.Node(Types.Msg)) => Types.Node(Types.Msg)
fn viewViaHost(n) { Host.showView(n) }
takeHost :: (mut Types.Model) => Int
fn takeHost(mut m) { Host.keep(m) }
`;
const HOSTED = ['bounce', 'keep', 'showView'];
const EXPORTS = [
    'build',
    'echo',
    'stepOf',
    'countOf',
    'noteOf',
    'viewOf',
    'echoView',
    'tokenOf',
    'tokenText',
    'echoToken',
    'retag',
    'maybeInt',
    'pairOf',
    'bytesOf',
    'viaHost',
    'viewViaHost',
    'takeHost',
];
const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

type Profile = 'ts-node' | 'ts-browser';

type Emit = { abi?: number; optimize?: boolean; ints?: 'exact'; profile?: Profile };

function validated(options: Emit = {}): ValidatedBoundary {
    const abi = options.abi ?? 3;
    const profile = options.profile ?? 'ts-node';
    const pragma = options.ints ? `// laminar: ints ${options.ints}\n` : '';
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: {
            '/main.lm': `${pragma}import Probe\n()`,
            '/Types.lm': `${pragma}${TYPES}`,
            '/Token.lm': `${pragma}${TOKEN}`,
            '/Host.lm': `${pragma}${HOST}`,
            '/Probe.lm': `${pragma}${PROBE}`,
        },
        operations: HOSTED.map((name) => ({
            module: '/Host.lm',
            name: `Host.${name}`,
            ownerId: 'fixture',
        })),
        exports: EXPORTS.map((name) => ({ name })),
        profile,
        target: tsTarget(
            'retained-values',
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
                symbol: `host${pascal(HOSTED[index]!)}`,
            })),
            exports: fixture.exports.map((entry, index) => ({
                definition: entry.definition,
                symbol: EXPORTS[index]!,
            })),
        },
    };
    const result = fixture.validate();
    if (!result.ok)
        throw Error(JSON.stringify(result.diagnostics.map((d) => `${d.code}: ${d.message}`)));
    return result.value;
}

const emit = (options: Emit = {}): EmittedBoundary =>
    emitBoundary(validated(options), defaultBoundaryTargets, {
        optimization: { optimize: options.optimize !== false },
        hostInterpreterSource,
    });

const fileText = (emitted: EmittedBoundary, path: string): string =>
    emitted.files.find((file) => file.path === path)?.text ??
    (() => {
        throw Error(`No emitted file ${path}`);
    })();

/** The host operations module. It records what it was handed so tests can compare identities. */
const HOST_MODULE = String.raw`
export const seen: { bounce?: unknown; keep?: unknown; view?: unknown; calls: number } = { calls: 0 };

export function hostBounce(model: unknown): unknown {
    seen.calls++;
    seen.bounce = model;
    return model;
}
export function hostKeep(model: unknown): number {
    seen.calls++;
    seen.keep = model;
    return 7;
}
export function hostShowView(view: unknown): unknown {
    seen.calls++;
    seen.view = view;
    return view;
}
`;
const DRIVER = `export {};\n`;

function stage(emitted: EmittedBoundary, host = HOST_MODULE, extra: Record<string, string> = {}) {
    const root = temp('retained-values-');
    const files: Record<string, string> = {
        'host/ts/host.ts': host,
        'host/ts/driver.ts': DRIVER,
        ...extra,
    };
    for (const file of emitted.files) files[file.path] = file.text;
    for (const [path, text] of Object.entries(files)) {
        const target = join(root, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text);
    }
    return root;
}

type Program = Record<string, (...args: any[]) => any> & {
    values: {
        vector(items: unknown[]): any;
        copyFromUint8Array(bytes: Uint8Array): any;
        copyToUint8Array(bytes: any): Uint8Array;
        host: Record<string, { toHost(value: any): any; fromHost(host: any): any }>;
    };
    LifecycleError: new (message: string) => Error;
};
type Bindings = Record<string, any>;
type Host = { seen: { bounce?: unknown; keep?: unknown; view?: unknown; calls: number } };

async function load(options: Emit = {}) {
    const root = stage(emit(options));
    const module = (await import(join(root, 'host/ts/laminar_generated/program.ts'))) as any;
    const bindings = (await import(
        join(root, 'host/ts/laminar_generated/bindings.ts')
    )) as Bindings;
    const host = (await import(join(root, 'host/ts/host.ts'))) as unknown as Host;
    // The authored entry: construct the program from the host's operations (its module namespace).
    const program: Program = {
        ...module.createProgram(host),
        LifecycleError: module.LifecycleError,
    };
    return { root, program, bindings, host };
}

/** The declaration name of one of the program's nominals, by readable base name. */
const declared = (bindings: Bindings, name: string) => bindings[name];

const run = (command: string, args: string[], cwd: string) => {
    const out = spawnSync(command, args, { cwd, encoding: 'utf8' });
    if (out.status !== 0) throw Error(`${command}: ${out.status}\n${out.stdout}\n${out.stderr}`);
    return out.stdout;
};

// ---------------------------------------------------------------------------------------------
// 1. Emission
// ---------------------------------------------------------------------------------------------

describe('reference interface emission', () => {
    const emitted = emit();
    const program = fileText(emitted, 'host/ts/laminar_generated/program.ts');
    const bindings = fileText(emitted, 'host/ts/laminar_generated/bindings.ts');

    it('emits a bindings module of types and pure constants that imports nothing', () => {
        expect(emitted.abiVersion).toBe(3);
        expect(emitted.inventory.map((entry) => entry.path)).toContain(
            'host/ts/laminar_generated/bindings.ts',
        );
        // No import or export-from of any kind: importing the declarations can never create an
        // initialization cycle with the program or with a host module.
        expect(bindings).not.toMatch(/^\s*import\b/m);
        expect(bindings).not.toMatch(/\bfrom\s+['"]/);
        expect(bindings).toContain('export const LM_REFERENCE_LAYOUT_VERSION = 1;');
        expect(bindings).toContain('export const LM_REFERENCE_HELPER_API_VERSION = 3;');
    });

    it('imports the declarations into the program as types only, under a namespace', () => {
        expect(program).toContain('import type * as LmPublic from "./bindings.js";');
        expect(program).not.toMatch(/^import (?!type)[^\n]*bindings/m);
        // The factory is the module's only runtime export; `values` lives inside it.
        expect(program).toContain(
            'export function createProgram(hostOperations: LmPublic.LmHostOperations): LmPublic.LmProgram',
        );
        expect(program).toContain('const values: LmPublic.LmValues');
        expect(program).not.toMatch(/^export const values/m);
    });

    it('generates wrappers with no adapter, conversion or copy of their own', () => {
        // The wire adapters of ABI 1/2 (`__lm_pub_*`, `__lm_int_*`) are never emitted or called.
        expect(program).not.toMatch(/__lm_pub_|__lm_int_[0-9a-f]{8}/);
        const wrapper = (name: string) =>
            program.slice(
                program.indexOf(`\nfunction ${name}(`),
                program.indexOf('\n', program.indexOf(`\nfunction ${name}(`) + 1),
            );
        for (const name of ['echo', 'stepOf', 'echoView', 'tokenText'])
            expect(wrapper(name)).not.toMatch(/__lm_|rt\.copy|Vector|\.map\(/);
        // Only the explicit helpers mention the materializers.
        const outside = program.replace(/const values[^\n]*= \{[\s\S]*?\n\};\n/, '');
        expect(outside.replace(/function __lm_ref_[\s\S]*?\n}\n/g, '')).not.toContain(
            '__lm_ref_to(',
        );
    });

    it('states the trusted-host and owned-transfer contract in the declarations', () => {
        expect(bindings).toContain('OWNED arguments TRANSFER');
        expect(bindings).toContain('ownership TRANSFERS to the callee');
        // Every owned parameter of the typed signatures carries that comment.
        const take = bindings.slice(
            bindings.indexOf('takeHost(') - 600,
            bindings.indexOf('takeHost('),
        );
        expect(take).toContain('@param a0 owned: ownership TRANSFERS');
        expect(bindings).toContain('Garbage collection does not run resource or lens cleanup');
    });

    it('is identical for ts-node and ts-browser and deterministic across runs', () => {
        const again = fileText(emit(), 'host/ts/laminar_generated/bindings.ts');
        expect(again).toBe(bindings);
        const browser = fileText(
            emit({ profile: 'ts-browser' }),
            'host/ts/laminar_generated/bindings.ts',
        );
        expect(browser).toBe(bindings);
    });

    it('types the exports and hosted operations with the runtime layouts', () => {
        expect(bindings).toContain('export interface LmProgramExports {');
        expect(bindings).toContain('export interface LmHostOperations {');
        expect(bindings).toMatch(/stepOf\(a0: Model, a1: Msg\): Step;/);
        expect(bindings).toMatch(/hostBounce\(a0: Model\): Model;/);
        expect(bindings).toMatch(/countOf\(a0: Model\): number;/);
        // A union is `{tag, items}`; a nominal record is boxed.
        expect(bindings).toMatch(
            /export type Model = \{ readonly tag: "[^"]*Types\.Model"; readonly items: readonly \[ModelFields\] \};/,
        );
    });
});

// ---------------------------------------------------------------------------------------------
// 2-6. Executed behaviour, for both optimization settings
// ---------------------------------------------------------------------------------------------

// The boundary adds no copy in either mode. With the optimizer off, the program's own `dup`-style
// reads of a shared value still copy it (the semantic copy is the program's, and stage 3 owns it),
// so identity is asserted only for the optimized build and equality for both.
for (const optimize of [true, false])
    describe(`reference values executed (optimize: ${optimize})`, () => {
        const ready = load({ optimize });
        const same = (received: unknown, expected: unknown): void => {
            if (optimize) expect(received).toBe(expected);
            else expect(received).toEqual(expected);
        };

        it('passes a compound value through in O(1) and in both directions', async () => {
            const { program } = await ready;
            const model = program.build!(5);
            // Identity: the program returned the very object it was given, wrapped nowhere.
            same(program.echo!(model), model);
            const step = program.stepOf!(model, { tag: 'Done', items: [] });
            same(step.items[0].model, model);
        });

        it('does not read or walk the value it passes (a spy sees no field access)', async () => {
            if (!optimize) return;
            const { program } = await ready;
            const model = program.build!(5);
            const reads: string[] = [];
            const spy = (value: object, name: string): any =>
                new Proxy(value, {
                    get(target, key, receiver) {
                        reads.push(`${name}.${String(key)}`);
                        return Reflect.get(target, key, receiver);
                    },
                });
            // Spy the whole tree, so that any traversal at all would show up.
            const fields = { ...model.items[0] };
            for (const key of Object.keys(fields))
                if (typeof fields[key] === 'object' && fields[key] !== null)
                    fields[key] = spy(fields[key], key);
            const spied = spy({ tag: model.tag, items: [fields] }, 'model');
            reads.length = 0;
            const result = program.echo!(spied);
            expect(result).toBe(spied);
            // At most the box itself is touched; nothing below it is.
            expect(reads.filter((read) => !read.startsWith('model.'))).toEqual([]);
        });

        it('reads one field of a model directly, with no accessor or conversion', async () => {
            const { program } = await ready;
            const model = program.build!(5);
            // Direct projection: plain property reads on the program's own objects.
            const fields = model.items[0];
            expect(fields.count).toBe(5);
            expect(fields.pair).toEqual([5, 'p']);
            expect(fields.items.items).toEqual([1, 2, 3]);
            expect(fields.raw.items).toEqual([7, 8]);
            expect(fields.note).toEqual({ tag: 'Some', items: ['hi'] });
            expect(program.countOf!(model)).toBe(5);
            same(program.noteOf!(model), fields.note);
            // The list is the program's cons chain, read cell by cell.
            const tags: string[] = [];
            for (let cell = fields.tags; cell.tag === 'cons'; cell = cell.items[1])
                tags.push(cell.items[0]);
            expect(tags).toEqual(['a', 'b']);
        });

        it('keeps a child reachable and shared after its parent is dropped', async () => {
            const { program } = await ready;
            const step = program.stepOf!(program.build!(1), { tag: 'Done', items: [] });
            const view = step.items[0].view;
            expect(view.tag).toBe('Column');
            const kids: string[] = [];
            for (let cell = view.items[0]; cell.tag === 'cons'; cell = cell.items[1])
                kids.push(cell.items[0].tag);
            expect(kids).toEqual(['Text', 'Button']);
            // The host reuses a child as the same reference; a second read is the same object.
            expect(step.items[0].view).toBe(view);
            expect(step.items[0].model).toBe(step.items[0].model);
        });

        it('hands a view built from a message to the program and back unchanged', async () => {
            const { program, bindings } = await ready;
            const Msg = declared(bindings, 'Msg');
            const msg = Msg.Add('typed');
            const view = program.viewOf!(msg);
            // The message the program stored is the object the host built.
            const button = view.items[0].items[1].items[0];
            expect(button.tag).toBe('Button');
            same(button.items[1], msg);
            same(program.echoView!(view), view);
        });

        it('passes a value through a hosted operation untouched, owned arguments included', async () => {
            const { program, host } = await ready;
            const model = program.build!(2);
            same(program.viaHost!(model), model);
            same(host.seen.bounce, model);
            const owned = program.build!(3);
            expect(program.takeHost!(owned)).toBe(7);
            // Ownership transfers: the host holds the caller's own object, not a copy of it.
            expect(host.seen.keep).toBe(owned);
            const view = program.viewOf!({ tag: 'Done', items: [] });
            same(program.viewViaHost!(view), view);
            same(host.seen.view, view);
        });

        it('keeps nominal identity: distinct types with one layout stay distinct boxes', async () => {
            const { program, bindings } = await ready;
            const Id = declared(bindings, 'Id');
            const Tag = declared(bindings, 'Tag');
            expect(Id.tag).not.toBe(Tag.tag);
            const out = program.retag!(Id.of({ n: 4 }));
            expect(out.tag).toBe(Tag.tag);
            expect(Tag.fields(out)).toEqual({ n: 4 });
        });

        it('keeps the entry overlap guard of the wrappers', async () => {
            const { program } = await ready;
            expect(typeof program.LifecycleError).toBe('function');
        });
    });

// ---------------------------------------------------------------------------------------------
// 4. Helpers: constructors, guards, lists, vectors, bytes
// ---------------------------------------------------------------------------------------------

describe('generated helpers', () => {
    const ready = load();

    it('builds a union with constructors and recognises it with guards and tag lists', async () => {
        const { bindings } = await ready;
        const Node = declared(bindings, 'Node');
        const Msg = declared(bindings, 'Msg');
        const leaf = Node.Text('a');
        expect(leaf).toEqual({ tag: 'Text', items: ['a'] });
        expect(Msg.Done()).toEqual({ tag: 'Done', items: [] });
        const tree = Node.Column(
            bindings.LmList.fromArray([leaf, Node.Button('b', Msg.Remove(2))]),
        );
        expect(declared(bindings, 'Node__is').Column(tree)).toBe(true);
        expect(declared(bindings, 'Node__is').Text(tree)).toBe(false);
        expect(declared(bindings, 'Node__tags')).toEqual(['Button', 'Column', 'Text']);
    });

    it('boxes and unboxes a nominal record without copying its fields', async () => {
        const { bindings, program } = await ready;
        const Model = declared(bindings, 'Model');
        const fields = Model.fields(program.build!(9));
        expect(Model.of(fields).items[0]).toBe(fields);
        expect(Model.fields(Model.of(fields))).toBe(fields);
        expect(Model.of(fields).tag).toBe(Model.tag);
    });

    it('round trips a program-built value through constructors into the program', async () => {
        const { bindings, program } = await ready;
        const Model = declared(bindings, 'Model');
        // Two instantiations of Option share one layout; either's constructors build the value.
        const Option = declared(
            bindings,
            Object.keys(bindings).find((key) => /^Option_[0-9a-f]{8}$/.test(key))!,
        );
        const { LmList } = bindings;
        const model = Model.of({
            count: 11,
            items: program.values.vector([4, 5]),
            tags: LmList.fromArray(['x', 'y', 'z']),
            note: Option.None(),
            pair: [1, 'q'],
            raw: program.values.copyFromUint8Array(new Uint8Array([9, 8, 7])),
        });
        expect(program.countOf!(model)).toBe(11);
        expect(program.echo!(model)).toBe(model);
        expect(program.noteOf!(model)).toEqual({ tag: 'None', items: [] });
        expect(LmList.toArray(Model.fields(model).tags)).toEqual(['x', 'y', 'z']);
        expect([...LmList.iterate(Model.fields(model).tags)]).toEqual(['x', 'y', 'z']);
    });

    it('builds and reads vectors and copies bytes only when asked', async () => {
        const { program } = await ready;
        const vector = program.values.vector([1, 2, 3]);
        expect(vector.items).toEqual([1, 2, 3]);
        const bytes = program.values.copyFromUint8Array(new Uint8Array([1, 2, 255]));
        expect(program.bytesOf!(bytes)).toBe(bytes);
        const copy = program.values.copyToUint8Array(bytes);
        expect(copy).toEqual(new Uint8Array([1, 2, 255]));
        copy[0] = 9;
        expect(bytes.items[0]).toBe(1);
        // `vector` adopts its array: there is no hidden copy.
        const items = [1];
        expect(program.values.vector(items).items).toBe(items);
    });

    it('lists build, test and traverse in both directions', async () => {
        const { bindings } = await ready;
        const { LmList } = bindings;
        const nil = LmList.nil();
        expect(LmList.isNil(nil)).toBe(true);
        const list = LmList.cons(1, LmList.cons(2, nil));
        expect(LmList.isCons(list)).toBe(true);
        expect(LmList.toArray(list)).toEqual([1, 2]);
        expect(LmList.toArray(LmList.fromArray([]))).toEqual([]);
        // Linear in the length, and no recursion: a long list is fine.
        const long = Array.from({ length: 50000 }, (_, i) => i);
        expect(LmList.toArray(LmList.fromArray(long)).length).toBe(50000);
    });

    it("passes tuples, Option instantiations and bytes through as the program's values", async () => {
        const { bindings, program } = await ready;
        const pair = [3, 'three'] as const;
        expect(program.pairOf!(pair)).toBe(pair);
        const optionNames = Object.keys(bindings).filter((key) => /^Option_[0-9a-f]+$/.test(key));
        expect(optionNames.length).toBe(2);
        const [first, second] = optionNames.map((name) => bindings[name]);
        expect(first.Some).toBeDefined();
        expect(second.None).toBeDefined();
    });
});

// ---------------------------------------------------------------------------------------------
// 5. Explicit conversion
// ---------------------------------------------------------------------------------------------

describe('explicit conversion', () => {
    const ready = load();

    it('materializes a model into plain host shapes only when asked', async () => {
        const { program } = await ready;
        const model = program.build!(5);
        const plain = program.values.host.Model!.toHost(model);
        expect(plain).toEqual({
            count: 5,
            items: [1, 2, 3],
            tags: ['a', 'b'],
            note: { tag: 'Some', items: ['hi'] },
            pair: [5, 'p'],
            raw: new Uint8Array([7, 8]),
        });
        // A copy: nothing in it is the program's storage.
        expect(plain.items).not.toBe(model.items[0].items.items);
        // And the model is untouched.
        expect(program.countOf!(model)).toBe(5);
    });

    it("builds the program's own value back from a host shape", async () => {
        const { program } = await ready;
        const model = program.values.host.Model!.fromHost({
            count: 2,
            items: [9],
            tags: ['t'],
            note: { tag: 'None' },
            pair: [0, 'z'],
            raw: new Uint8Array([1]),
        });
        expect(program.countOf!(model)).toBe(2);
        expect(model.items[0].note).toEqual({ tag: 'None', items: [] });
        expect(model.items[0].items.items).toEqual([9]);
        expect(program.values.host.Model!.toHost(program.echo!(model)).tags).toEqual(['t']);
    });

    it('round trips a recursive view and an Option', async () => {
        const { program } = await ready;
        const view = program.viewOf!({ tag: 'Add', items: ['m'] });
        const plain = program.values.host.Node!.toHost(view);
        expect(plain).toEqual({
            tag: 'Column',
            items: [
                [
                    { tag: 'Text', items: ['hello'] },
                    { tag: 'Button', items: ['ok', { tag: 'Add', items: ['m'] }] },
                    { tag: 'Column', items: [[{ tag: 'Text', items: ['deep'] }]] },
                ],
            ],
        });
        const back = program.values.host.Node!.fromHost(plain);
        expect(program.values.host.Node!.toHost(program.echoView!(back))).toEqual(plain);
        // Nullary cases omit `items` on the host side and carry empty `items` in the program.
        expect(program.values.host.Msg!.toHost({ tag: 'Done', items: [] })).toEqual({
            tag: 'Done',
        });
        expect(program.values.host.Msg!.fromHost({ tag: 'Done' })).toEqual({
            tag: 'Done',
            items: [],
        });
    });

    it('rejects a malformed host value with an invalid-value trap naming the path', async () => {
        const { program } = await ready;
        const fail = (value: unknown): Error => {
            try {
                program.values.host.Msg!.fromHost(value);
            } catch (error) {
                return error as Error;
            }
            throw Error('expected a trap');
        };
        expect(fail({ tag: 'Nope' }).message).toContain('unknown case');
        expect(fail({ tag: 'Remove', items: ['one'] }).message).toContain('safe integer');
        expect(fail({ tag: 'Add' }).message).toContain('items');
        expect((fail(null) as { code?: string }).code).toBe('invalid-value');
    });

    it('bounds nesting, so a cyclic host object fails instead of looping', async () => {
        const { program } = await ready;
        const cyclic: any = { tag: 'Column', items: [[]] };
        cyclic.items[0].push(cyclic);
        expect(() => program.values.host.Node!.fromHost(cyclic)).toThrow(/nesting is deeper than/);
        let deep: any = { tag: 'Text', items: ['x'] };
        for (let i = 0; i < 999; i++) deep = { tag: 'Column', items: [[deep]] };
        expect(() => program.values.host.Node!.fromHost(deep)).not.toThrow();
        deep = { tag: 'Column', items: [[deep]] };
        expect(() => program.values.host.Node!.fromHost(deep)).toThrow(/nesting is deeper than/);
    });

    it('converts a long list without recursing', async () => {
        const { program } = await ready;
        const tags = Array.from({ length: 30000 }, (_, i) => `t${i}`);
        const model = program.values.host.Model!.fromHost({
            count: 0,
            items: [],
            tags,
            note: { tag: 'None' },
            pair: [0, ''],
            raw: new Uint8Array(),
        });
        expect(program.values.host.Model!.toHost(model).tags.length).toBe(30000);
    });
});

// ---------------------------------------------------------------------------------------------
// 6. Opaque nominals
// ---------------------------------------------------------------------------------------------

describe('opaque nominals', () => {
    const emitted = emit();
    const bindings = fileText(emitted, 'host/ts/laminar_generated/bindings.ts');

    it('is carried and passed back without any published layout or conversion', async () => {
        const { program } = await load();
        const token = program.tokenOf!('secret');
        expect(program.echoToken!(token)).toBe(token);
        expect(program.tokenText!(token)).toBe('secret');
        expect(program.values.host.Token).toBeUndefined();
    });

    it('declares the type as an opaque brand with no fields, cases or constructors', () => {
        expect(bindings).toMatch(/export type Token = LmOpaque<"Token">;/);
        const section = bindings.slice(bindings.indexOf('export type Token'));
        const line = section.slice(0, section.indexOf('\n'));
        expect(line).not.toMatch(/items|tag|string/);
        expect(bindings).not.toMatch(/export const Token\b/);
        expect(bindings).not.toContain('TokenFields');
        expect(bindings).not.toContain('TokenHost');
    });
});

// ---------------------------------------------------------------------------------------------
// 7. Naming
// ---------------------------------------------------------------------------------------------

describe('declaration names', () => {
    const plan = planReferenceBoundary(validated());
    const names = referenceNames(plan.declarations);
    const nameOfNominal = (suffix: string) =>
        plan.declarations
            .filter((entry) => entry.nominal.endsWith(suffix))
            .map((entry) => names.get(entry.fingerprint)!.name);

    it('uses the readable name of a unique nominal', () => {
        expect(nameOfNominal('Types.Model')).toEqual(['Model']);
        expect(nameOfNominal('Types.Node')).toEqual(['Node']);
        expect(nameOfNominal('Types.Step')).toEqual(['Step']);
        expect(nameOfNominal('Token]')).toEqual([]);
        expect(
            plan.declarations
                .filter((entry) => entry.kind === 'opaque')
                .map((entry) => names.get(entry.fingerprint)!.name),
        ).toEqual(['Token']);
    });

    it('names the instantiations of one generic nominal from their fingerprints', () => {
        const options = plan.declarations.filter((entry) => entry.nominal === 'Option');
        expect(options.length).toBe(2);
        const given = options.map((entry) => names.get(entry.fingerprint)!.name);
        expect(given[0]).toMatch(/^Option_[0-9a-f]{8}$/);
        expect(given[0]).not.toBe(given[1]);
        for (let i = 0; i < 2; i++)
            expect(given[i]).toBe(`Option_${options[i]!.fingerprint.slice(0, 8)}`);
    });

    it('does not depend on declaration order', () => {
        const reversed = referenceNames([...plan.declarations].reverse());
        for (const [fingerprint, value] of names) expect(reversed.get(fingerprint)).toEqual(value);
    });

    it("never reuses a reserved export or another declaration's derived spelling", () => {
        const decl = (nominal: string, fingerprint: string): ReferenceDeclarationPlan => ({
            kind: 'opaque',
            fingerprint,
            nominal,
        });
        const crowded = referenceNames([
            decl('@m@A.LmList', 'a'.repeat(64)),
            decl('@m@A.Model', 'b'.repeat(64)),
            decl('@m@A.ModelHost', 'c'.repeat(64)),
            decl('@n@B.Model', 'd'.repeat(64)),
        ]);
        const spellings = [...crowded.values()].flatMap((entry) => [
            entry.name,
            entry.fields,
            entry.host,
            entry.is,
            entry.tags,
        ]);
        expect(new Set(spellings).size).toBe(spellings.length);
        expect(crowded.get('a'.repeat(64))!.name).not.toBe('LmList');
        expect(crowded.get('b'.repeat(64))!.name).toMatch(/^Model_/);
        expect(crowded.get('d'.repeat(64))!.name).toMatch(/^Model_/);
        // `ModelHost` is taken by the derived spelling of the unique `Model`-free name.
        expect(nominalBaseName('@m@A.ModelHost')).toBe('ModelHost');
    });

    it('reads the base name of an opaque type key', () => {
        expect(nominalBaseName('["con","@%2FProbe%2Elm@Probe.Token",[]]')).toBe('Token');
        expect(nominalBaseName('Option')).toBe('Option');
        expect(nominalBaseName('@%2FX%2Elm@X.1Odd')).toBe('_1Odd');
    });
});

// ---------------------------------------------------------------------------------------------
// 8. Exact integers
// ---------------------------------------------------------------------------------------------

describe('scalar representation under exact integers', () => {
    it('declares Int as bigint when the program uses exact integers, and the values agree', async () => {
        const emitted = emit({ ints: 'exact' });
        const bindings = fileText(emitted, 'host/ts/laminar_generated/bindings.ts');
        expect(bindings).toContain('Int is bigint (this program uses exact integers)');
        expect(bindings).toMatch(/readonly count: bigint/);
        expect(bindings).toMatch(/countOf\(a0: Model\): bigint;/);
        const { program } = await load({ ints: 'exact' });
        const model = program.build!(5n);
        expect(model.items[0].count).toBe(5n);
        expect(model.items[0].pair).toEqual([5n, 'p']);
        expect(program.countOf!(model)).toBe(5n);
        const plain = program.values.host.Model!.toHost(model);
        expect(plain.count).toBe(5n);
        // `fromHost` validates the exact representation, not a safe integer.
        expect(() => program.values.host.Model!.fromHost({ ...plain, count: 5 })).toThrow(
            /Int bigint/,
        );
        expect(program.countOf!(program.values.host.Model!.fromHost(plain))).toBe(5n);
    });

    it('declares Int as number by default', () => {
        const bindings = fileText(emit(), 'host/ts/laminar_generated/bindings.ts');
        expect(bindings).toContain('Int is number (a safe integer)');
        expect(bindings).toMatch(/readonly count: number/);
    });
});

// ---------------------------------------------------------------------------------------------
// 9. The generated declarations typecheck a real host
// ---------------------------------------------------------------------------------------------

describe('declarations typecheck host code', () => {
    const tsc = join(
        dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
        'bin',
        'tsc',
    );
    const configure = (root: string, profile: Profile) => {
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

    const READER = `import { Msg, Node, LmList, type Step, type Token, type LmProgramExports, type LmHostOperations } from './laminar_generated/bindings.js';
import { createProgram } from './laminar_generated/program.js';

declare const hostOperations: LmHostOperations;
const program = createProgram(hostOperations);

// The program's wrappers satisfy the declared interface (a drift in either direction fails here).
const exportsCheck: LmProgramExports['countOf'] = program.countOf;
void exportsCheck;

// Direct reads and narrowing of the real layout: no accessor, no conversion.
export function summary(step: Step): string {
    const model = step.items[0].model;
    const fields = model.items[0];
    const parts: string[] = [String(step.items[0].status), String(fields.count), fields.pair[1]];
    for (let cell = fields.tags; cell.tag === 'cons'; cell = cell.items[1]) parts.push(cell.items[0]);
    if (fields.note.tag === 'Some') parts.push(fields.note.items[0]);
    parts.push(String(fields.items.items.length), String(fields.raw.items[0]));
    return parts.join(',');
}
export function texts(node: Node, out: string[] = []): string[] {
    switch (node.tag) {
        case 'Text': out.push(node.items[0]); break;
        case 'Button': out.push(node.items[0]); break;
        case 'Column': for (const kid of LmList.iterate(node.items[0])) texts(kid, out); break;
    }
    return out;
}
export const press: Msg = Msg.Add('x');
export const made: Node = Node.Button('go', press);
export function counted(step: ReturnType<typeof program.stepOf>): number {
    return program.countOf(step.items[0].model);
}
export const tok = (value: string): Token => program.tokenOf(value);
export const viaValues = (bytes: Uint8Array) => program.values.copyFromUint8Array(bytes).items.length;
export const host = program.values.host.Model.toHost(program.build(1)).tags.length;
export const impl: LmHostOperations = {
    hostBounce: (model) => model,
    hostKeep: (model) => model.items[0].count > 0 ? 1 : 0,
    hostShowView: (view) => view,
};
`;

    for (const profile of ['ts-node', 'ts-browser'] as const)
        it(`typechecks a host reading the runtime layout directly (${profile})`, () => {
            const emitted = emit({ profile });
            const root = stage(emitted, HOST_MODULE, { 'host/ts/read.ts': READER });
            configure(root, profile);
            run(process.execPath, [tsc, '--project', join(root, 'tsconfig.json')], root);
        }, 120000);

    it('rejects code that breaks the declared layout, ownership-blind misuse of opaque values and wrong tags', () => {
        const root = stage(emit(), HOST_MODULE, {
            'host/ts/bad.ts': `import { Msg, Node, type Token, type Step, type Model } from './laminar_generated/bindings.js';
import { createProgram } from './laminar_generated/program.js';
import type { LmHostOperations } from './laminar_generated/bindings.js';
declare const hostOperations: LmHostOperations;
const program = createProgram(hostOperations);
declare const token: Token;
declare const step: Step;
export const a: string = token;                       // an opaque value is not its representation
export const b = token.items;                         // nor does it have fields
export const c: number = step.items[0].view;          // wrong field type
export const d = Msg.Remove('one');                   // wrong payload type
export const e = step.items[0].nope;                  // no such field
export const f: Node = { tag: 'Text', items: [1] };   // wrong payload
export const g = program.countOf(step);               // a Step is not a Model
export const h: Model = step.items[0].model.items[0]; // a record's fields are not the boxed record
`,
        });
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
        expect(result.stdout.match(/bad\.ts\(\d+,/g)?.length).toBe(8);
    }, 120000);
});
