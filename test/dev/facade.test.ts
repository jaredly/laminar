// Generations behind a facade (docs/done/browser-dev-server.md, phase 5), without a browser. A
// page is a directory laid out as the server's URLs are, holding the emitted files with their types
// stripped, and importing the host runs it. Each page has modules of its own, as a tab does.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { tsTarget } from '@/src/backend/target.ts';
import { TS_BROWSER_COMPILER_OPTIONS } from '@/src/backends/ts/assembly.ts';
import { generateHostAdapter, needsHostAdapter } from '@/src/backends/ts/boundary-host-adapter.ts';
import { defaultBoundaryTargets, hostInterpreterSource } from '@/src/boundary-targets.ts';
import { emitBoundary, type ValidatedBoundary } from '@/src/boundary/index.ts';
import {
    emitGeneration,
    facadeFiles,
    generationPath,
    sessionFile,
    type DevFile,
} from '@/src/dev/facade.ts';
import {
    createSession,
    takeRestored,
    type DevSession,
    type Generation,
} from '@/src/dev/hot-runtime.ts';
import { swapKey } from '@/src/dev/swap-key.ts';
import { ItemCache, sessionOf } from '@/src/item-cache.ts';
import { prepareProject, schemaArtifactFiles } from '@/src/platform-project.ts';

setDefaultTimeout(60_000);

const examples = join(import.meta.dir, '../../examples/platforms');
const temporary = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-facade-')));
afterAll(() => rmSync(temporary, { recursive: true, force: true }));

const session = sessionOf(new ItemCache({ version: 'facade-test' }));

type Build = { boundary: ValidatedBoundary; schemas: DevFile[] };

function check(file: string): Build {
    const project = prepareProject({
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: file,
        target: 'ts-browser',
        typeErrors: 'strict',
        writeGeneratedSources: false,
        resolveTarget: () => tsTarget('facade', { features: ['browser'] }),
        session,
    });
    const validated = project.validate();
    if (!validated.ok) throw new Error(validated.diagnostics.map((d) => d.message).join('\n'));
    return {
        boundary: validated.value,
        schemas: schemaArtifactFiles(project.profile, project.resolvedSchemas).map((file) => ({
            ...file,
            path: `host/ts-browser/${file.path}`,
        })),
    };
}

/** Emits a build once, since the tests open many pages. */
const emissions = new WeakMap<ValidatedBoundary, ReturnType<typeof emitGeneration>>();
function emitted({ boundary }: Build) {
    if (!emissions.has(boundary)) emissions.set(boundary, emitGeneration(boundary));
    return emissions.get(boundary)!;
}

const keyOf = (build: Build) => {
    const { bindings, suspending } = emitted(build);
    return swapKey({
        boundary: build.boundary,
        suspending,
        files: [...build.schemas, { path: 'bindings', text: bindings! }],
    });
};

function write(root: string, files: readonly DevFile[]): void {
    for (const { path, text } of files) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    }
}

/** What a page's host imports from `laminar_generated/`, apart from the session. */
function generatedFiles(build: Build): DevFile[] {
    const { boundary, schemas } = build;
    return [
        ...facadeFiles().map((file) => ({ ...file, path: `host/ts-browser/${file.path}` })),
        ...schemas,
        { path: 'host/ts-browser/laminar_generated/bindings.ts', text: emitted(build).bindings! },
        ...(needsHostAdapter(boundary)
            ? [
                  {
                      path: 'host/ts-browser/laminar_generated/host-adapter.ts',
                      text: generateHostAdapter(boundary, hostInterpreterSource()),
                  },
              ]
            : []),
    ];
}

/** The host modules of a platform, at the paths a product gives them. */
const hostFiles = (platform: string): DevFile[] =>
    readdirSync(join(platform, 'host/ts-browser'), { recursive: true })
        .map((name) => join(platform, 'host/ts-browser', String(name)))
        .filter((path) => path.endsWith('.ts') && !path.split('/').includes('laminar_generated'))
        .map((path) => ({ path: relative(platform, path), text: readFileSync(path, 'utf8') }));

const stripper = new Bun.Transpiler({ loader: 'ts' });
const strip = (files: readonly DevFile[]): DevFile[] =>
    files
        .filter(({ path }) => !path.endsWith('.d.ts'))
        .map(({ path, text }) => ({
            path: path.replace(/\.ts$/, '.js'),
            text: stripper.transformSync(text),
        }));

let pages = 0;

/** A page that was served with `first`. */
async function openPage(first: Build, host: readonly DevFile[] = []) {
    const root = join(temporary, `page-${++pages}`);
    const swapKey = keyOf(first);
    const load = (path: string): Promise<any> => import(join(root, path));
    const generationFile = (number: number, build: Build): DevFile => ({
        path: generationPath(number),
        text: emitted(build).program,
    });
    /** Imports a build as generation `number`. */
    const generation = (number: number, build: Build): Promise<Generation<never>> => {
        write(root, strip([generationFile(number, build)]));
        return load(`@laminar/gen/${number}.js`);
    };
    const current = sessionFile('host/ts-browser', {
        server: 'server-1',
        generation: 1,
        swapKey,
        stateKey: 'laminar-dev-state-test',
    });
    write(root, strip([...generatedFiles(first), ...host, current, generationFile(1, first)]));
    const page: DevSession = (await load('host/ts-browser/laminar_generated/dev-session.js'))
        .session;
    return {
        load,
        generation,
        session: page,
        facade: await load('host/ts-browser/laminar_generated/program.js'),
        /** What the client does with an `update`. */
        async update(number: number, build: Build) {
            expect(keyOf(build)).toBe(page.swapKey);
            return page.swap(number, await generation(number, build));
        },
    };
}

const swapped = { kind: 'swapped', listenerErrors: [] } as const;

// --- The real tea-ui host --------------------------------------------------------------------

const teaUi = join(temporary, 'tea-ui');
cpSync(join(examples, 'tea-ui'), teaUi, { recursive: true });
const counterFile = join(teaUi, 'apps/counter/main.lm');
const counterText = readFileSync(counterFile, 'utf8');

function counter(edit: (text: string) => string = (text) => text): Build {
    writeFileSync(counterFile, edit(counterText));
    return check(counterFile);
}

describe('tea-ui', () => {
    const first = counter();
    const second = counter((text) =>
        text
            .replace('"count: ${', '"COUNT: ${')
            .replace('model.count * 2', 'tripled(model.count)')
            .concat('\nfn tripled(n: Int): Int { n * 3 }\n'),
    );
    const third = counter((text) => text.replace('"count: ${', '"now ${'));

    it('keeps the model and the messages of older generations', async () => {
        const page = await openPage(first, hostFiles(join(teaUi, 'platform')));
        const { createApp } = await page.load('host/ts-browser/index.js');
        const app = createApp();
        app.start();
        app.click(2);
        app.click(2);
        expect(app.html()).toContain('count: 2 (2 handled)');

        expect(await page.update(2, second)).toEqual(swapped);
        expect(page.session.generation).toBe(2);
        // The page still shows the first generation's view, and its buttons hold its messages.
        app.click(3);
        expect(app.html()).toContain('COUNT: 6 (3 handled)');
        const frame = app.click(3);
        expect(frame.model).toEqual({ count: '18', handled: '4' });

        expect(await page.update(3, third)).toEqual(swapped);
        app.click(1);
        expect(app.html()).toContain('now 17 (5 handled)');
        // A snapshot goes through the program's vectors both ways.
        expect(app.restore(app.snapshot()).status).toBe(0);
        expect(app.html()).toContain('now 17 (5 handled)');
    });

    it('exports what a product exports', async () => {
        const page = await openPage(first);
        const product = join(temporary, 'product');
        const { files } = emitBoundary(first.boundary, defaultBoundaryTargets);
        write(product, strip(files.filter((file) => file.path.endsWith('.ts'))));
        const program = await import(join(product, 'host/ts-browser/laminar_generated/program.js'));
        expect(Object.keys(page.facade).sort()).toEqual(Object.keys(program).sort());
        expect(program.hot).toBeUndefined();
        expect(page.facade.hot).toBe(page.session.hot);
        expect(Object.keys(page.facade.createProgram({})).sort()).toEqual(
            Object.keys(program.createProgram({})).sort(),
        );
    });
});

// --- image-draw, which has hosted operations -------------------------------------------------

describe('image-draw', () => {
    // Beside a copy of the platform, as the examples are.
    cpSync(join(examples, 'image-draw'), join(temporary, 'image-draw'), { recursive: true });
    cpSync(join(examples, 'hello-cli'), join(temporary, 'hello-cli'), { recursive: true });
    const file = join(temporary, 'hello-cli/draw.lm');
    const text = readFileSync(file, 'utf8');
    const app = (edit: (text: string) => string = (text) => text) => {
        writeFileSync(file, edit(text));
        return check(file);
    };
    const first = app();
    const second = app((text) => text.replace('0, {r: 255', '0, {r: 7'));

    /** What `draw` puts at (3, 3). */
    function drawn(host: any): number[] | undefined {
        const pixels = new Map<string, number[]>();
        const put = (x: number, y: number, rgba: number[]) => pixels.set(`${x},${y}`, rgba);
        const config = { width: '32', height: '24' };
        expect(host.draw({ width: 4096, height: 4096, put }, config)).toEqual({ ok: true });
        return pixels.get('3,3');
    }

    it('keeps the hosted operations bound', async () => {
        const page = await openPage(first, hostFiles(join(temporary, 'image-draw')));
        const host = await page.load('host/ts-browser/index.js');
        const { hostOperations, setTarget } = await page.load('host/ts-browser/host.js');
        const { encodeInput } = await page.load(
            'host/ts-browser/laminar_generated/schema/config.js',
        );
        expect(drawn(host)).toEqual([255, 255, 0, 255]);
        const kept = page.facade.createProgram(hostOperations);
        const run = kept.platformRunInput;

        expect(await page.update(2, second)).toEqual(swapped);
        // The host creates a program for each drawing.
        expect(drawn(host)).toEqual([7, 255, 0, 255]);
        // One that it kept from before the swap runs the new code too.
        const reds = new Set<number>();
        const put = (_x: number, _y: number, rgba: number[]) => reds.add(rgba[0]!);
        setTarget({ width: 4096, height: 4096, put });
        const { bytes } = encodeInput({ width: '32', height: '24' });
        expect(run(kept.values.copyFromUint8Array(bytes))).toBe(0);
        expect(reds).toEqual(new Set([0, 7]));
    });

    it('type-checks its host', () => typeCheck(first, join(temporary, 'image-draw')));
});

// --- What the generations of an instance share ------------------------------------------------

const probePlatform: DevFile[] = [
    {
        path: 'platform.lm',
        text: `platform "local:probe"
requires {
    type Held
    hold :: (Int) ={![]}> Held
    callHeld :: (Held, Int) ={!Channel.Transfer}> Int
    guarded :: (Int) ={!Host.Asks}> Int
    show :: (Vector(Int)) ={![]}> String
}
exposes [Host, Channel]
`,
    },
    {
        path: 'Host.lm',
        text: `type Host = {}
impl Host {
    effect Asks
    alias Refused = [Bad(Int)]
    hosted ask :: (Int) ={Refused, !Asks}> Int
}
`,
    },
    {
        path: 'Channel.lm',
        text: `type Channel = {}
impl Channel {
    effect Transfer
    hosted make :: () ={!Transfer}> Chan(a)
}
`,
    },
    {
        path: 'entry.lm',
        text: `fn platformHold(n: Int): Held { hold(n) }
fn platformCall(held: Held, x: Int): Int { callHeld(held, x) }
fn platformGuarded(n: Int): Int { guarded(n) }
fn platformShow(items: Vector(Int)): String { show(items) }
()
`,
    },
    {
        path: 'platform.json',
        text: JSON.stringify({
            schemaVersion: 2,
            id: 'local:probe',
            modules: ['Host', 'Channel'],
            entries: ['platformHold', 'platformCall', 'platformGuarded', 'platformShow'],
            adapters: {
                'ts-browser': {
                    abiVersion: 3,
                    runtimeServices: {
                        schemaVersion: 1,
                        operations: {
                            'Channel.make': {
                                service: 'channel.new',
                                version: 1,
                                effects: ['Channel.Transfer'],
                            },
                        },
                        slots: { chanNew: 'Channel.make' },
                    },
                },
            },
        }),
    },
    { path: 'host/ts-browser/index.ts', text: 'export {};\n' },
];

const PROBE = `app { pf: platform "../probe" }
import pf.Host
import pf.Channel

type opaque Held = {call: (Int) ={![]}> Int}

hold :: (Int) ={![]}> Held
fn hold(n) { Held.{call: fn (x) { x + n + 1 }} }

callHeld :: (Held, Int) ={!Channel.Transfer}> Int
fn callHeld(held, x) { (held.call)(x) }

guarded :: (Int) ={!Host.Asks}> Int
fn guarded(n) { try { Host.ask(n) } catch { Bad(q) -> q + 1 } }

show :: (Vector(Int)) ={![]}> String
fn show(items) { if items == [:1, 2:] { "equal + 1" } else { "different" } }
`;

write(join(temporary, 'probe'), probePlatform);

/** The program with every 1 that marks a generation changed to `mark`. */
const marked = (text: string, mark: number) => text.replaceAll('+ 1', `+ ${mark}`);

function probe(text: string): Build {
    write(temporary, [{ path: 'probe-app/main.lm', text }]);
    return check(join(temporary, 'probe-app/main.lm'));
}

for (const [mode, source] of [
    ['a direct program', PROBE],
    [
        'a suspending program',
        PROBE.replace(
            'fn callHeld(held, x) { ',
            'fn callHeld(held, x) { unused(Channel.make())\n',
        ) + 'fn unused(channel: Chan(Int)) { () }\n',
    ],
] as const)
    describe(mode, () => {
        const suspending = mode === 'a suspending program';
        const first = probe(source);
        const second = probe(marked(source, 100));
        const hostAsk = (n: number) => n;

        it('is emitted in its mode', () => {
            const { program, suspending: detected } = emitted(first);
            expect(detected).toBe(suspending);
            expect(program).toContain(
                `runtimeOptions = {debug:false${suspending ? ',suspending:true' : ''}}`,
            );
        });

        it('calls a closure of an old generation, which runs its old code', async () => {
            const page = await openPage(first);
            const program = page.facade.createProgram({ hostAsk });
            const old = program.platformHold(10);
            expect(program.platformCall(old, 5)).toBe(16);
            expect(await page.update(2, second)).toEqual(swapped);
            expect(program.platformCall(old, 5)).toBe(16);
            expect(program.platformCall(program.platformHold(10), 5)).toBe(115);
        });

        it('knows an old Vector and an old LaminarThrow', async () => {
            const page = await openPage(first);
            const { createProgram, LaminarThrow } = page.facade;
            const error = new LaminarThrow({ tag: 'Bad', items: [40] });
            const program = createProgram({
                hostAsk: () => {
                    throw error;
                },
            });
            const { platformGuarded: guarded, platformShow: show, values } = program;
            const items = values.vector([1, 2]);
            expect([guarded(0), show(items)]).toEqual([41, 'equal + 1']);
            await page.update(2, second);
            expect([guarded(0), show(items)]).toEqual([140, 'equal + 100']);
            expect(program.values).not.toBe(values);
            expect(show(values.vector([1, 2]))).toBe('equal + 100');
        });

        it('swaps every instance, each with its own operations', async () => {
            const page = await openPage(first);
            const one = page.facade.createProgram({ hostAsk });
            const two = page.facade.createProgram({ hostAsk: (n: number) => n * 2 });
            await page.update(2, second);
            const three = page.facade.createProgram({ hostAsk: (n: number) => n * 3 });
            expect([one, two, three].map((p) => p.platformGuarded(5))).toEqual([5, 10, 15]);
            for (const p of [one, two, three])
                expect(p.platformCall(p.platformHold(0), 0)).toBe(100);
        });

        it('refuses re-entry, and a swap, while an entry runs', async () => {
            const page = await openPage(first);
            const next = await page.generation(2, second);
            const seen: any[] = [];
            const attempt = (call: () => unknown) => {
                try {
                    seen.push(call());
                } catch (error) {
                    seen.push(error);
                }
                return 0;
            };
            let during: () => unknown = () => program.platformHold(1);
            const program = page.facade.createProgram({ hostAsk: () => attempt(during) });
            const { LifecycleError } = page.facade;
            program.platformGuarded(0);
            during = () => page.session.swap(2, next);
            program.platformGuarded(0);
            expect(seen[0]).toBeInstanceOf(LifecycleError);
            expect(seen[1].kind).toBe('failed');
            expect(page.session.generation).toBe(1);

            expect(page.session.swap(2, next)).toEqual(swapped);
            during = () => program.platformHold(1);
            program.platformGuarded(0);
            expect(seen[2]).toBeInstanceOf(LifecycleError);
            // The guard is of one instance, and is lifted afterwards.
            const other = page.facade.createProgram({ hostAsk });
            during = () => other.platformGuarded(7);
            program.platformGuarded(0);
            expect(seen[3]).toBe(7);
        });
    });

it('has no generations for a copying ABI', () => {
    const { boundary } = probe(PROBE);
    expect(() => emitGeneration({ ...boundary, abiVersion: 2 })).toThrow('ABI 2');
});

it('does not let a program export `hot`', () => {
    const { boundary } = probe(PROBE);
    const roots = boundary.roots.map((root, k) =>
        k ? root : { ...root, binding: { ...root.binding, symbol: 'hot' } },
    );
    expect(() => emitGeneration({ ...boundary, roots })).toThrow('already taken');
});

// --- The session alone, over generations written by hand --------------------------------------

describe('a session', () => {
    /** A generation whose programs say its name, and the operations it was instantiated with. */
    function generation(name: string, fails: (hostOperations: any) => boolean = () => false) {
        const made: any[] = [];
        const module: Generation<object> = {
            runtimeOptions: { name },
            createProgram(hostOperations: any) {
                if (fails(hostOperations)) throw new Error(`${name} fails`);
                made.push(hostOperations);
                return { name: () => name, wait: (given: unknown) => given, values: { name } };
            },
        };
        return { made, module };
    }
    const open = (first = generation('one').module) => {
        const runtimes: object[] = [];
        const session = createSession<object>({
            server: 'server-1',
            swapKey: 'key',
            generation: 5,
            module: first,
            createRuntime: (options) => (runtimes.push(options), options),
        });
        const create = (operations = {}) => session.createProgram(operations) as any;
        return { session, runtimes, create };
    };

    it('creates one runtime for each instance', () => {
        const { session, runtimes, create } = open();
        create();
        create();
        session.swap(6, generation('two').module);
        expect(runtimes).toEqual([{ name: 'one' }, { name: 'one' }]);
    });

    it('swaps no instance if one fails', () => {
        const { session, create } = open();
        const programs = [create({ id: 1 }), create({ id: 2 })];
        let heard = 0;
        session.hot.onSwap(() => heard++);
        const bad = generation('two', ({ id }) => id === 2);
        const result = session.swap(6, bad.module);
        expect(result).toEqual({ kind: 'failed', error: new Error('two fails') });
        expect(bad.made).toHaveLength(1);
        expect(programs.map((p) => p.name())).toEqual(['one', 'one']);
        expect([session.generation, heard]).toEqual([5, 0]);
        expect(create({ id: 3 }).name()).toBe('one');
        expect(session.swap(7, generation('three').module)).toEqual(swapped);
        expect(programs.map((p) => p.name())).toEqual(['three', 'three']);
    });

    it('does not swap a program while an entry of it waits', async () => {
        const { session, create } = open();
        const program = create();
        let answer = () => {};
        const waiting = program.wait(new Promise<void>((done) => (answer = done)));
        const two = generation('two').module;
        expect(session.swap(6, two).kind).toBe('failed');
        answer();
        await waiting;
        expect(session.swap(6, two)).toEqual(swapped);
        await program.wait(Promise.reject(Error('no'))).catch(() => {});
        expect(session.swap(7, generation('three').module)).toEqual(swapped);
    });

    it('prepares a swap by waiting for a host to finish its entry', async () => {
        const { session, create } = open();
        const program = create();
        const entry = Promise.withResolvers<void>();
        const unwind = Promise.withResolvers<void>();
        const running = program.wait(entry.promise);
        const off = session.hot.beforeSwap(async () => {
            await unwind.promise;
            entry.resolve();
            await running;
        });
        const ready = session.prepareSwap();
        const two = generation('two').module;
        expect(session.swap(6, two).kind).toBe('failed');
        unwind.resolve();
        await ready;
        expect(session.swap(6, two)).toEqual(swapped);
        off();
    });

    it('drops a generation that arrives after a newer one', () => {
        const { session, create } = open();
        const program = create();
        expect(session.swap(8, generation('eight').module)).toEqual(swapped);
        for (const number of [7, 8])
            expect(session.swap(number, generation('late').module)).toEqual({ kind: 'stale' });
        expect(program.name()).toBe('eight');
        expect(session.generation).toBe(8);
    });

    it('forwards what a host saved or copied', () => {
        const { session, create } = open();
        const program = create();
        const { name } = program;
        const copy = { ...program };
        session.swap(6, generation('two').module);
        expect([name(), copy.name(), program.values.name]).toEqual(['two', 'two', 'two']);
    });

    it('tells every listener after the swap, and reports what they throw', () => {
        const { session, create } = open();
        const program = create();
        const heard: string[] = [];
        const listener = () => void heard.push(program.name());
        const error = new Error('no');
        const off = session.hot.onSwap(listener);
        session.hot.onSwap(() => {
            throw error;
        });
        session.hot.onSwap(listener);
        const two = session.swap(6, generation('two').module);
        expect(two).toEqual({ kind: 'swapped', listenerErrors: [error] });
        expect(heard).toEqual(['two', 'two']);
        off();
        off();
        session.swap(7, generation('three').module);
        expect(heard).toEqual(['two', 'two', 'three']);
    });

    it('does not keep an instance that the host dropped', async () => {
        const { session, create } = open();
        const kept = create({ id: 'kept' });
        // The method alone keeps its instance.
        const method = create({ id: 'method' }).name;
        (() => {
            for (let k = 0; k < 1000; k++) create({ id: k });
        })();
        await Bun.sleep(1);
        Bun.gc(true);
        await Bun.sleep(1);
        const two = generation('two');
        session.swap(6, two.module);
        // A conservative collector may keep a few.
        expect(two.made.length).toBeLessThan(100);
        expect(two.made.map(({ id }) => id)).toContain('method');
        expect([kept.name(), method()]).toEqual(['two', 'two']);
    });

    it('carries the text of the last `preserve` over a reload', () => {
        const { session } = open();
        const { hot } = session;
        expect(session.save()).toEqual({ text: undefined });
        hot.preserve(() => 'first');
        hot.preserve(() => 'second');
        expect(session.save()).toEqual({ text: 'second' });
        const error = new Error('cannot save');
        hot.preserve(() => {
            throw error;
        });
        expect(session.save()).toEqual({ error });

        const next = open().session;
        expect(next.hot.restored).toBeUndefined();
        next.restore('second');
        expect(next.hot.restored).toBe('second');
    });

    it('keeps the text it was restored with through a reload before the host saves', () => {
        const first = open().session;
        first.restore('kept');
        // A second reload before the host has run: the text it was restored with goes on.
        const second = open().session;
        second.restore(first.save().text);
        expect(second.hot.restored).toBe('kept');
        expect(second.save()).toEqual({ text: 'kept' });
        // Once the host registers its saver, that text is what a reload keeps, even if it is undefined.
        second.hot.preserve(() => undefined);
        expect(second.save()).toEqual({ text: undefined });
    });
});

describe('takeRestored', () => {
    /** Runs `run` with `storage` as `sessionStorage`, and with none after it. */
    function withStorage(storage: unknown, run: () => void) {
        const before = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
        Object.defineProperty(globalThis, 'sessionStorage', {
            value: storage,
            configurable: true,
            writable: true,
        });
        try {
            run();
        } finally {
            if (before) Object.defineProperty(globalThis, 'sessionStorage', before);
            else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
        }
    }
    const memory = () => {
        const items = new Map<string, string>();
        return {
            items,
            storage: {
                getItem: (key: string) => items.get(key) ?? null,
                setItem: (key: string, value: string) => void items.set(key, value),
                removeItem: (key: string) => void items.delete(key),
            },
        };
    };

    it('gives the text once, and removes it', () => {
        const { items, storage } = memory();
        withStorage(storage, () => {
            items.set('key', 'state');
            expect(takeRestored('key')).toBe('state');
            expect(items.has('key')).toBe(false);
            expect(takeRestored('key')).toBeUndefined();
        });
    });

    it('gives undefined when storage has no text, throws, or is missing', () => {
        const { storage } = memory();
        withStorage(storage, () => expect(takeRestored('key')).toBeUndefined());
        const broken = {
            getItem() {
                throw new Error('denied');
            },
        };
        withStorage(broken, () => expect(takeRestored('key')).toBeUndefined());
        expect(takeRestored('key')).toBeUndefined();
    });

    it('gives undefined and keeps nothing when storage cannot remove the text', () => {
        const { items, storage } = memory();
        items.set('key', 'state');
        withStorage(
            {
                ...storage,
                removeItem() {
                    throw new Error('read-only');
                },
            },
            () => expect(takeRestored('key')).toBeUndefined(),
        );
    });
});

// --- What a host is checked against -----------------------------------------------------------

const tsc = join(
    dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
    'bin/tsc',
);

/** Checks a build's page as the browser product's compiler does, one file at a time. */
function typeCheck(build: Build, platform: string, extra: readonly DevFile[] = []): void {
    const root = join(temporary, `types-${++pages}`);
    write(root, [...generatedFiles(build), ...hostFiles(platform), ...extra]);
    const compilerOptions = {
        ...TS_BROWSER_COMPILER_OPTIONS,
        noEmit: true,
        isolatedModules: true,
    };
    writeFileSync(
        join(root, 'tsconfig.json'),
        JSON.stringify({ compilerOptions, include: ['host', '@laminar'] }),
    );
    const { status, stdout } = spawnSync(process.execPath, [tsc, '-p', root], { encoding: 'utf8' });
    expect(stdout).toBe('');
    expect(status).toBe(0);
}

describe('types', () => {
    const use = {
        path: 'host/ts-browser/use.ts',
        text: `import { createProgram, hot, LaminarThrow, LifecycleError, Vector, type Lens } from './laminar_generated/program.js';
const program = createProgram({});
const off: (() => void) | undefined = hot?.onSwap(() => {});
hot?.preserve(() => hot?.restored);
export const step: number = program.platformStart().status;
export const uses: unknown = [off, LaminarThrow, LifecycleError, Vector, null as Lens<number> | null];
// @ts-expect-error the program has no such export
program.nothing();
`,
    };

    it('accept the tea-ui host', () => typeCheck(counter(), join(teaUi, 'platform'), [use]));

    it('hold inside the session and a generation', () => {
        const build = counter();
        typeCheck(build, join(teaUi, 'platform'), [
            sessionFile('host/ts-browser', {
                server: 's',
                generation: 1,
                swapKey: 'k',
                stateKey: 'laminar-dev-state-test',
            }),
            { path: generationPath(1), text: emitted(build).program },
            // A generation imports only types from here, so the server has no such file.
            {
                path: '@laminar/gen/bindings.ts',
                text: `export * from '../../host/ts-browser/laminar_generated/bindings.js';`,
            },
        ]);
    });
});
