// Stage 4 of docs/plans/platform-retained-value-bindings.md: the production assembly of an ABI 3
// platform on `ts-node` and `ts-browser`. The generated program is a module of `createProgram`,
// authored host entry code constructs it and supplies the operations, and a non-UI example keeps a
// compound value across repeated entries. Everything runs on Node and the pinned TypeScript
// compiler (the same `tsc` the assembler invokes); no native toolchain is involved.
//
//   1. assembly      the emitted inventory and recipe, with no operations module and no static host import
//   2. build + run   the keeper example built by the production assembler: ts-node driver over a
//                    child process, ts-browser module in process; two instances, one imported module
//   3. type-only     the example's host sources import the generated contract as a type and are
//                    typechecked by the assembler; a wrong host fails the build
//   4. ABI 1 and 2   a static host module still produces the module exports and static import
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    buildArtifact,
    emitProject,
    prepareProject,
    type PlatformProjectRequest,
} from '@/src/platform-project.ts';
import { tsTarget } from '@/src/backend/target.ts';
import { CompileError } from '@/src/frontend.ts';
import { resolvedAdapters } from '../platforms/resolved-manifest.ts';

setDefaultTimeout(600_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const example = join(repoRoot, 'examples/platforms/retained-values');
const ledger = join(example, 'apps/ledger/main.lm');

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tmp = (prefix: string) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    return root;
};

type Target = 'ts' | 'ts-browser';
const resolvers = {
    ts: () => tsTarget('retained-conformance'),
    'ts-browser': () => tsTarget('retained-conformance', { features: ['browser'] }),
} as const;

const request = (
    file: string,
    target: Target,
    extra: Partial<PlatformProjectRequest> = {},
): PlatformProjectRequest =>
    ({
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: file,
        target,
        typeErrors: 'strict',
        resolveTarget: resolvers[target],
        ...extra,
    }) as PlatformProjectRequest;

const text = (emitted: ReturnType<typeof emitProject>, path: string): string =>
    emitted.files.find((file) => file.path === path)?.text ??
    (() => {
        throw Error(`No emitted file ${path}`);
    })();

// ---------------------------------------------------------------------------------------------
// 1. Assembly
// ---------------------------------------------------------------------------------------------

describe('the keeper platform assembles for the reference interface', () => {
    for (const target of ['ts', 'ts-browser'] as const)
        describe(target, () => {
            const project = prepareProject(request(ledger, target));
            const emitted = emitProject(project, { optimize: true });
            const program = text(emitted, 'laminar_generated/program.ts');
            const bindings = text(emitted, 'laminar_generated/bindings.ts');

            it('selects ABI 3 and declares no operations module', () => {
                expect(emitted.abiVersion).toBe(3);
                expect(emitted.recipe.profile).toBe(target === 'ts' ? 'ts-node' : 'ts-browser');
                expect('operations' in emitted.recipe).toBe(false);
            });

            it('emits a factory, with no static import of any host module', () => {
                expect(program).toContain(
                    'export function createProgram(hostOperations: LmPublic.LmHostOperations): LmPublic.LmProgram',
                );
                expect(program).not.toMatch(/^import (?!type)[^\n]*host/m);
                expect(program).not.toContain('__laminar_host');
                // The generated contract is imported into the program as a type, never as a value.
                expect(program).toContain('import type * as LmPublic from "./bindings.js";');
            });

            it('exports no entry, no wrapper and no helper at module level', () => {
                expect(program).toMatch(/^export function createProgram\(/m);
                for (const name of [
                    'platformStart',
                    'platformStep',
                    'values',
                    'main',
                    'setHost',
                    'startProgram',
                ])
                    expect(program).not.toMatch(
                        new RegExp(`^export (?:function\\*?|const) ${name}\\b`, 'm'),
                    );
            });

            it('declares the program instance and the operations the host implements', () => {
                expect(bindings).toContain('export interface LmProgram extends LmProgramExports');
                expect(bindings).toContain('export interface LmHostOperations {');
                expect(bindings).toMatch(/hostNote\(a0: Reading\): number;/);
                expect(bindings).toMatch(/platformStep\(a0: State, a1: number\)/);
            });

            it('allocates the runtime, the entry guard and the hosted shims once, inside the factory', () => {
                const factory = program.slice(program.indexOf('export function createProgram'));
                expect(factory.match(/createRuntime\(/g)?.length).toBe(1);
                expect(factory).toContain('let entryActive: boolean = false;');
                // The hosted-call shim is a factory-level constant, not rebuilt at each use.
                expect(factory.match(/\(\(f: any\) =>/g)?.length ?? 0).toBeLessThanOrEqual(
                    factory.match(/const __lm_host_\d+/g)?.length ?? 0,
                );
                expect(
                    program.slice(0, program.indexOf('export function createProgram')),
                ).not.toContain('let entryActive');
            });

            it('keeps no handle table', () => {
                expect(program).not.toMatch(/FinalizationRegistry|WeakRef|handleTable|handles\b/);
            });
        });

    it('generates the same declarations for both profiles', () => {
        const node = emitProject(prepareProject(request(ledger, 'ts')), { optimize: true });
        const browser = emitProject(prepareProject(request(ledger, 'ts-browser')), {
            optimize: true,
        });
        expect(text(browser, 'laminar_generated/bindings.ts')).toBe(
            text(node, 'laminar_generated/bindings.ts'),
        );
    });
});

// ---------------------------------------------------------------------------------------------
// 2. Build and run
// ---------------------------------------------------------------------------------------------

type Run = {
    summaries: string[];
    acked: number[];
    kept: boolean[];
    texts: string[];
    tags: string[][];
};
const SUMMARIES = [
    'ledger: 3 over 1 entries',
    'ledger: 3 over 1 entries',
    'ledger: 7 over 2 entries',
    'ledger: 7 over 2 entries',
    'ledger: 12 over 3 entries',
];

describe('the built keeper platform', () => {
    it('runs two instances of one imported module on ts-node, each with its own operations', () => {
        const destination = join(tmp('retained-node-'), 'artifact');
        const artifact = buildArtifact(prepareProject(request(ledger, 'ts')), {
            destination,
            optimize: true,
        });
        const run = spawnSync('node', ['dist/host/ts/driver.js'], {
            cwd: artifact.root,
            encoding: 'utf8',
        });
        expect(run.status).toBe(0);
        const { a, b } = JSON.parse(run.stdout) as { a: Run; b: Run };
        // The same program, so the same summaries; the operations differ, so the answers do.
        expect(a.summaries).toEqual(SUMMARIES);
        expect(b.summaries).toEqual(SUMMARIES);
        expect(a.acked).toEqual([30, 0, 40, 0, 50]);
        expect(b.acked).toEqual([300, 0, 400, 0, 500]);
        // The host's callback was handed the program's own value and read its fields in place.
        expect(a.texts).toEqual(SUMMARIES);
        expect(a.tags[0]).toEqual(['seen', SUMMARIES[0]!]);
        expect(b.texts).toEqual(SUMMARIES);
        // An input of zero returns the state given: the kept value came back as the same object.
        expect(a.kept).toEqual([false, true, false, true, false]);
        expect(b.kept).toEqual(a.kept);
    });

    it('runs the same loop in process on ts-browser', async () => {
        const destination = join(tmp('retained-browser-'), 'artifact');
        const artifact = buildArtifact(prepareProject(request(ledger, 'ts-browser')), {
            destination,
            optimize: true,
        });
        const module = (await import(
            pathToFileURL(join(artifact.root, 'dist/host/ts-browser/index.js')).href
        )) as { run(scale: number, inputs: number[]): Run };
        const first = module.run(10, [3, 0, 4]);
        const second = module.run(100, [3, 0, 4]);
        expect(first.summaries).toEqual(SUMMARIES.slice(0, 3));
        expect(first.acked).toEqual([30, 0, 40]);
        expect(second.acked).toEqual([300, 0, 400]);
        expect(first.kept).toEqual([false, true, false]);
        // Entering again after the first instance's entries leaves both unaffected.
        expect(module.run(10, [3, 0, 4])).toEqual(first);
    });

    it('does not run any application entry when the program module is imported', async () => {
        const destination = join(tmp('retained-import-'), 'artifact');
        const artifact = buildArtifact(prepareProject(request(ledger, 'ts')), {
            destination,
            optimize: true,
        });
        const program = (await import(
            pathToFileURL(join(artifact.root, 'dist/laminar_generated/program.js')).href
        )) as Record<string, unknown>;
        expect(typeof program.createProgram).toBe('function');
        for (const name of [
            'platformStart',
            'platformStep',
            'values',
            'main',
            'startProgram',
            'setHost',
        ])
            expect(program[name]).toBeUndefined();
    });
});

// ---------------------------------------------------------------------------------------------
// 3. Authored host code is typechecked against the generated contract
// ---------------------------------------------------------------------------------------------

describe('authored host entry code', () => {
    /** The example copied to a scratch directory, with one host file replaced. */
    function variant(host: string, file: string, source: string) {
        const root = tmp('retained-variant-');
        cpSync(example, root, { recursive: true });
        writeFileSync(join(root, 'platform/host', host, file), source);
        return join(root, 'apps/ledger/main.lm');
    }

    it('fails the build when an operation breaks the generated contract', () => {
        const app = variant(
            'ts',
            'host.ts',
            `import type { LmHostOperations } from '../../laminar_generated/bindings.js';
export type Seen = { texts: string[]; tags: string[][] };
export function createOperations(scale: number, seen: Seen): LmHostOperations {
    return { hostNote(reading) { return reading.items[0].text; } };
}
`,
        );
        const destination = join(tmp('retained-bad-'), 'artifact');
        let error: unknown;
        try {
            buildArtifact(prepareProject(request(app, 'ts')), { destination, optimize: true });
        } catch (caught) {
            error = caught;
        }
        expect(error).toBeInstanceOf(CompileError);
        expect(String((error as Error).message)).toMatch(/TypeScript build|error TS/);
    });

    it('imports the generated contract as a type only, and the program only in the entry', () => {
        for (const host of ['ts', 'ts-browser']) {
            const operations = readFileSync(
                join(example, 'platform/host', host, 'host.ts'),
                'utf8',
            );
            expect(operations).toMatch(/^import type \{ LmHostOperations \}/m);
            expect(operations).not.toMatch(/laminar_generated\/program/);
        }
        const driver = readFileSync(join(example, 'platform/host/ts/driver.ts'), 'utf8');
        expect(driver).toContain(
            "import { createProgram } from '../../laminar_generated/program.js'",
        );
    });

    it('defaults the operations module under ABI 1, and names it', () => {
        const root = tmp('retained-abi1-');
        cpSync(example, root, { recursive: true });
        const manifest = join(root, 'platform/platform.json');
        const config = JSON.parse(readFileSync(manifest, 'utf8'));
        for (const adapter of Object.values<any>(config.adapters)) adapter.abiVersion = 1;
        writeFileSync(manifest, JSON.stringify(config, null, 2));
        const prepared = prepareProject(request(join(root, 'apps/ledger/main.lm'), 'ts'));
        expect(prepared.spec.assembly?.declaration).toMatchObject({
            module: 'host/ts',
            operations: 'host.ts',
        });
    });

    it('needs no operations module under ABI 3', () => {
        for (const adapter of Object.values(
            resolvedAdapters(join(example, 'platform/platform.json')),
        )) {
            expect(adapter.abiVersion).toBe(3);
            expect(adapter.assembly).not.toHaveProperty('operations');
        }
    });
});

// ---------------------------------------------------------------------------------------------
// 4. ABI 1 and 2 are unchanged
// ---------------------------------------------------------------------------------------------

describe('ABI 1 and 2 products keep their module exports and static host import', () => {
    const walkthrough = join(repoRoot, 'examples/platforms/author-walkthrough');

    it('emits the static module for a ts-node platform with an operations module', () => {
        const app = join(walkthrough, 'apps/draws.lm');
        const emitted = emitProject(prepareProject(request(app, 'ts')), { optimize: true });
        const program = text(emitted, 'laminar_generated/program.ts');
        expect(emitted.abiVersion).toBe(1);
        expect(program).toMatch(/^import \* as __laminar_host from "[^"]*host\.js";/m);
        expect(program).toMatch(/^export function platformRun\(/m);
        expect(program).toMatch(/^export function setHost\(/m);
        expect(program).not.toContain('createProgram');
        expect(emitted.files.some((file) => file.path === 'laminar_generated/bindings.ts')).toBe(
            false,
        );
    });

    it('emits the factory for the tea-ui platform (ABI 3, no operations) on both profiles', () => {
        for (const target of ['ts-browser', 'ts'] as const) {
            const app = join(repoRoot, 'examples/platforms/tea-ui/apps/counter/main.lm');
            const emitted = emitProject(prepareProject(request(app, target)), { optimize: true });
            const program = text(emitted, 'laminar_generated/program.ts');
            expect(emitted.abiVersion).toBe(3);
            expect(program).toMatch(/^export function createProgram\(/m);
            expect(program).not.toMatch(/^export function platformStep\(/m);
            expect(program).not.toContain('__laminar_host');
            expect(
                emitted.files.some((file) => file.path === 'laminar_generated/bindings.ts'),
            ).toBe(true);
        }
    });
});

// ---------------------------------------------------------------------------------------------
// 5. Functions across the reference interface (phase 3 of docs/done/ts-boundary-functions-plan.md)
// ---------------------------------------------------------------------------------------------

const FUNCTION_ENTRIES = [
    'adder',
    'giveFn',
    'viaHost',
    'buildView',
    'bump',
    'countOf',
    'applyFn',
    'applyHandlers',
    'storeHandler',
    'applyList',
    'roundFn',
    'onceFn',
    'wrapCarrier',
    'unwrapCarrier',
    'useCarrier',
    'makeCarrier',
] as const;

const FUNCTION_APP = `app { pf: platform "../platform" }
import pf.Host

type View(s) = [
    Text(String),
    Column(List(View(s))),
    Button(String, (mut ~s) ={![]}> ()),
]
type Model = {count: Int}
type Bag = {count: Int, data: Vector(Int)}
type Handlers = {label: String, run: (Int) ={![]}> Int}
type opaque Carrier = {run: (Int) ={![]}> Int}
impl Carrier {
    make :: ((Int) ={![]}> Int) => Carrier
    fn make(f) { Carrier.{run: f} }
    unwrap :: (Carrier) => (Int) ={![]}> Int
    fn unwrap(c) { c.run }
    use :: (Carrier, Int) => Int
    fn use(c, x) { c.run(x) }
}

adder :: (Int) ={![]}> (Int) ={![]}> Int
fn adder(n) { fn (m) { m + n } }
giveFn :: (Int) ={![]}> (Int) ={![]}> Int
fn giveFn(n) { fn (m) { m * n } }
viaHost :: (Int, Int, Int) ={![]}> Int
fn viaHost(n, x, times) {
    let f = fn (m) { m + n }
    Host.repeatBack(f, x, times)
}
button :: (String, Int) ={![]}> View(Model)
fn button(label, step) { Button(label, fn (mut ~c) { c.count := c.count + step
 () }) }
buildView :: () ={![]}> View(Model)
fn buildView() { Column([Text("Count"), button("+", 1), Column([button("+5", 5), button("-", 0 - 1)])]) }
bump :: (mut ~Model) ={![]}> ()
fn bump(mut ~m) { m.count := m.count + 100
 () }
countOf :: (Model) ={![]}> Int
fn countOf(m) { m.count }
applyFn :: ((Int) ={![]}> Int, Int) ={![]}> Int
fn applyFn(f, x) { f(x) }
applyHandlers :: (Handlers, Int) ={![]}> Int
fn applyHandlers(h, x) { h.run(x) }
storeHandler :: ((Int) ={![]}> Int, String) ={![]}> Handlers
fn storeHandler(f, label) { Handlers.{label: label, run: f} }
applyList :: (List((Int) ={![]}> Int), Int) => Int
fn applyList(fs, x) {
    match fs {
        [] -> 0
        [f, ...rest] -> f(x) + applyList(rest, x)
    }
}
roundFn :: ((Int) ={![]}> Int) ={![]}> (Int) ={![]}> Int
fn roundFn(f) { f }
onceFn :: () ={![]}> once () ={![]}> Int
fn onceFn() {
    let mut r = Bag.{count: 0, data: [:0:]}
    fn () {
        let mut w = r
        w.count := w.count + 1
        w.count
    }
}
wrapCarrier :: ((Int) ={![]}> Int) => Carrier
fn wrapCarrier(f) { Carrier.make(f) }
unwrapCarrier :: (Carrier) => (Int) ={![]}> Int
fn unwrapCarrier(c) { Carrier.unwrap(c) }
useCarrier :: (Carrier, Int) => Int
fn useCarrier(c, x) { Carrier.use(c, x) }
makeCarrier :: (Int) => Carrier
fn makeCarrier(n) { Carrier.make(fn (m) { m + n }) }
`;

const FUNCTION_HOST_MODULE = `type Host = []
impl Host {
    effect Observe
    hosted repeatBack :: ((Int) ={![]}> Int, Int, Int) ={![]}> Int
}`;

type FunctionReport = {
    unusedIsFunction: boolean;
    adder: number[];
    hostRepeat: number[];
    afterHandlers: number;
    bumped: number;
    counted: number;
    applyFn: number;
    applyHandlers: number;
    applyStored: number;
    applyList: number;
    roundSame: boolean;
    roundValue: number;
    closureCalls: number[];
    storedSame: boolean;
    storedValue: number;
    onceFirst: number;
    onceSecond: { ok: number } | { trap: string };
    opaque: {
        jsCall: number;
        backSame: boolean;
        backValue: number;
        laminarBack: number[];
        laminarCall: number;
    };
};

const FUNCTION_HOST_COMMON = String.raw`
import { createProgram } from '../../laminar_generated/program.js';
import {
    Model,
    Handlers,
    LmList,
    type Carrier,
    type LmBorrow,
    type LmHostOperations,
    type LmOnce,
    type View,
} from '../../laminar_generated/bindings.js';

type Report = {
    unusedIsFunction: boolean;
    adder: number[];
    hostRepeat: number[];
    afterHandlers: number;
    bumped: number;
    counted: number;
    applyFn: number;
    applyHandlers: number;
    applyStored: number;
    applyList: number;
    roundSame: boolean;
    roundValue: number;
    closureCalls: number[];
    storedSame: boolean;
    storedValue: number;
    onceFirst: number;
    onceSecond: { ok: number } | { trap: string };
    opaque: {
        jsCall: number;
        backSame: boolean;
        backValue: number;
        laminarBack: number[];
        laminarCall: number;
    };
};

function createOperations(): LmHostOperations {
    return {
        hostRepeatBack(f, n, times) {
            let total = 0;
            for (let i = 0; i < times; i++) total += f(n + i);
            return total;
        },
    };
}

function buttonsOf(view: View): Extract<View, { readonly tag: 'Button' }>[] {
    const out: Extract<View, { readonly tag: 'Button' }>[] = [];
    const walk = (node: View): void => {
        if (node.tag === 'Button') out.push(node);
        else if (node.tag === 'Column')
            for (const child of LmList.iterate(node.items[0])) walk(child);
    };
    walk(view);
    return out;
}

function scenario(program: ReturnType<typeof createProgram>): Report {
    // A returned closure with captures, called zero, one and many times after the entry returned.
    const unused = program.adder(100);
    const once = program.adder(10);
    const many = program.adder(20);
    const adder = [once(1), many(0), many(1), many(2), many(3)];

    // A Laminar closure called by a hosted operation zero, one and many times.
    const hostRepeat = [program.viaHost(10, 1, 0), program.viaHost(10, 1, 1), program.viaHost(10, 1, 4)];

    // Handlers in a recursive view tree update a borrowed model; an exported entry runs after.
    const buttons = buttonsOf(program.buildView());
    let model: Model = Model.of({ count: 0 });
    for (const button of buttons) {
        const place: LmBorrow<Model> = program.values.borrow(model);
        button.items[1](place);
        model = program.values.finish(place);
    }
    const afterHandlers = Model.fields(model).count;
    {
        const place = program.values.borrow(model);
        program.bump(place);
        model = program.values.finish(place);
    }
    const bumped = Model.fields(model).count;
    const counted = program.countOf(model);

    // JavaScript functions passed as a parameter and carried inside data, called by Laminar.
    const js = (n: number) => n * 3;
    const applyFn = program.applyFn(js, 4);
    const applyHandlers = program.applyHandlers(
        Handlers.of({ label: 'host', run: (n: number) => n + 10 }),
        5,
    );
    const applyStored = program.applyHandlers(
        program.storeHandler((n: number) => n + 10, 'js'),
        5,
    );
    const applyList = program.applyList(
        LmList.fromArray([(n: number) => n + 1, (n: number) => n * 2]),
        3,
    );

    // Functions Laminar itself never calls: pass-through, stored host function, returned closure.
    const round = program.roundFn(js);
    const stored = program.storeHandler(js, 'unused');
    const multiplier = program.giveFn(4);

    // A once function runs once; a debug build traps a second call.
    const onceFn: LmOnce<() => number> = program.onceFn();
    const onceFirst = onceFn();
    let onceSecond: Report['onceSecond'];
    try {
        onceSecond = { ok: onceFn() };
    } catch (error) {
        onceSecond = { trap: (error as { code?: string }).code ?? String(error) };
    }

    // An opaque type carries a function there and back, in both directions.
    const carrier: Carrier = program.wrapCarrier(js);
    const jsCall = program.useCarrier(carrier, 7);
    const back = program.unwrapCarrier(carrier);
    const built: Carrier = program.makeCarrier(5);
    const handler = program.unwrapCarrier(built);

    return {
        unusedIsFunction: typeof unused === 'function',
        adder,
        hostRepeat,
        afterHandlers,
        bumped,
        counted,
        applyFn,
        applyHandlers,
        applyStored,
        applyList,
        roundSame: round === js,
        roundValue: round(7),
        closureCalls: [multiplier(3), multiplier(4)],
        storedSame: stored.items[0].run === js,
        storedValue: stored.items[0].run(9),
        onceFirst,
        onceSecond,
        opaque: {
            jsCall,
            backSame: back === js,
            backValue: back(8),
            laminarBack: [handler(4), handler(5)],
            laminarCall: program.useCarrier(built, 10),
        },
    };
}
`;

function functionHostEntry(kind: 'ts-node' | 'ts-browser'): string {
    return (
        FUNCTION_HOST_COMMON +
        (kind === 'ts-node'
            ? String.raw`
declare const process: { stdout: { write(text: string): void } };
process.stdout.write(JSON.stringify(scenario(createProgram(createOperations()))));
`
            : String.raw`
export function run(): Report {
    return scenario(createProgram(createOperations()));
}
`)
    );
}

const FUNCTION_TASK_APP =
    FUNCTION_APP.replace('import pf.Host\n', 'import pf.Host\nimport pf.Task\n') +
    `startTask :: () ={!Task.Fork}> mut ()
fn startTask() { Task.launch(fn () { () }) }
`;

const FUNCTION_TASK_MODULE = `type Task = {}
impl Task {
    effect Fork
    hosted launch :: (mut () ={!e}> mut ()) ={![Fork,e]}> mut ()
}`;

const FUNCTION_TASK_SERVICE = {
    schemaVersion: 1,
    operations: { 'Task.launch': { service: 'task.spawn', version: 1, effects: ['Task.Fork'] } },
    slots: { spawn: 'Task.launch' },
};

function functionWorkspace({ tasks = false } = {}) {
    const root = tmp('retained-functions-');
    const platform = join(root, 'platform');
    const app = join(root, 'app');
    mkdirSync(join(platform, 'host/ts'), { recursive: true });
    mkdirSync(join(platform, 'host/ts-browser'), { recursive: true });
    mkdirSync(app, { recursive: true });
    writeFileSync(
        join(platform, 'platform.lm'),
        `platform "local:functions"\nrequires {}\nexposes [${tasks ? 'Host, Task' : 'Host'}]\n`,
    );
    writeFileSync(join(platform, 'Host.lm'), FUNCTION_HOST_MODULE);
    if (tasks) writeFileSync(join(platform, 'Task.lm'), FUNCTION_TASK_MODULE);
    writeFileSync(join(platform, 'entry.lm'), '()\n');
    writeFileSync(
        join(platform, 'platform.json'),
        JSON.stringify({
            schemaVersion: 2,
            id: 'local:functions',
            modules: tasks ? ['Host', 'Task'] : ['Host'],
            entries: [...FUNCTION_ENTRIES],
            adapters: {
                'ts-node': {
                    abiVersion: 3,
                    product: 'embedded',
                    entryPolicy: 'repeatable',
                    ...(tasks ? { runtimeServices: FUNCTION_TASK_SERVICE } : {}),
                },
                'ts-browser': {
                    abiVersion: 3,
                    ...(tasks ? { runtimeServices: FUNCTION_TASK_SERVICE } : {}),
                },
            },
        }),
    );
    writeFileSync(join(platform, 'host/ts/driver.ts'), functionHostEntry('ts-node'));
    writeFileSync(join(platform, 'host/ts-browser/index.ts'), functionHostEntry('ts-browser'));
    const file = join(app, 'main.lm');
    writeFileSync(file, tasks ? FUNCTION_TASK_APP : FUNCTION_APP);
    return { root, file };
}

const expectFunctionReport = (report: FunctionReport, debug: boolean): void => {
    expect(report.unusedIsFunction).toBe(true);
    expect(report.adder).toEqual([11, 20, 21, 22, 23]);
    expect(report.hostRepeat).toEqual([0, 11, 50]);
    expect(report.afterHandlers).toBe(5);
    expect(report.bumped).toBe(105);
    expect(report.counted).toBe(105);
    expect(report.applyFn).toBe(12);
    expect(report.applyHandlers).toBe(15);
    expect(report.applyStored).toBe(15);
    expect(report.applyList).toBe(10);
    expect(report.roundSame).toBe(true);
    expect(report.roundValue).toBe(21);
    expect(report.closureCalls).toEqual([12, 16]);
    expect(report.storedSame).toBe(true);
    expect(report.storedValue).toBe(27);
    expect(report.onceFirst).toBe(1);
    // A second call breaks the `LmOnce` rule. Only debug builds check it: in an ordinary build the
    // first call has already moved the captured value out, so the outcome is unspecified.
    if (debug) expect(report.onceSecond).toEqual({ trap: 'affine-twice' });
    expect(report.opaque).toEqual({
        jsCall: 21,
        backSame: true,
        backValue: 24,
        laminarBack: [9, 10],
        laminarCall: 15,
    });
};

describe('functions across the retained-value platform', () => {
    for (const target of ['ts', 'ts-browser'] as const)
        describe(target, () => {
            const workspace = functionWorkspace();
            const emitted = emitProject(prepareProject(request(workspace.file, target)), {
                optimize: true,
            });
            const bindings = text(emitted, 'laminar_generated/bindings.ts');

            it('emits the function declarations for the host', () => {
                expect(emitted.abiVersion).toBe(3);
                expect(bindings).toContain('export type LmOnce<F> = F;');
                expect(bindings).toContain(
                    'applyFn(a0: (a0: number) => number, a1: number): number;',
                );
                expect(bindings).toContain('(a0: LmBorrow<Model>) => null');
                expect(bindings).toContain(
                    'hostRepeatBack(a0: (a0: number) => number, a1: number, a2: number): number;',
                );
                expect(bindings).toContain('onceFn(): LmOnce<() => number>;');
            });

            for (const debug of [false, true])
                for (const optimize of [false, true])
                    it(`runs the host scenarios (optimize: ${optimize}, debug: ${debug})`, async () => {
                        const destination = join(tmp('retained-functions-artifact-'), 'artifact');
                        const artifact = buildArtifact(
                            prepareProject(request(workspace.file, target)),
                            { destination, optimize, ...(debug ? { debug: true } : {}) },
                        );
                        let report: FunctionReport;
                        if (target === 'ts') {
                            const run = spawnSync('node', ['dist/host/ts/driver.js'], {
                                cwd: artifact.root,
                                encoding: 'utf8',
                            });
                            expect(run.status, run.stderr).toBe(0);
                            report = JSON.parse(run.stdout) as FunctionReport;
                        } else {
                            const module = (await import(
                                pathToFileURL(join(artifact.root, 'dist/host/ts-browser/index.js'))
                                    .href
                            )) as { run(): FunctionReport };
                            report = module.run();
                        }
                        expectFunctionReport(report, debug);
                    });
        });

    it('rejects a function type with a suspending effect on both profiles', () => {
        for (const target of ['ts', 'ts-browser'] as const) {
            const root = tmp('function-tasks-');
            const platform = join(root, 'platform');
            const app = join(root, 'app');
            mkdirSync(join(platform, 'host/ts'), { recursive: true });
            mkdirSync(join(platform, 'host/ts-browser'), { recursive: true });
            mkdirSync(app, { recursive: true });
            writeFileSync(
                join(platform, 'platform.lm'),
                'platform "local:function-tasks"\nrequires {}\nexposes [Task]\n',
            );
            writeFileSync(
                join(platform, 'Task.lm'),
                `type Task = []
impl Task {
    effect Fork
    hosted launch :: (mut () ={!e}> mut ()) ={![Fork,e]}> mut ()
}`,
            );
            writeFileSync(join(platform, 'entry.lm'), '()\n');
            writeFileSync(
                join(platform, 'platform.json'),
                JSON.stringify({
                    schemaVersion: 2,
                    id: 'local:function-tasks',
                    modules: ['Task'],
                    entries: ['apply'],
                    adapters: {
                        [target === 'ts' ? 'ts-node' : 'ts-browser']: {
                            abiVersion: 3,
                            product: 'embedded',
                            runtimeServices: {
                                schemaVersion: 1,
                                operations: {
                                    'Task.launch': {
                                        service: 'task.spawn',
                                        version: 1,
                                        effects: ['Task.Fork'],
                                    },
                                },
                                slots: {},
                            },
                        },
                    },
                }),
            );
            writeFileSync(
                join(platform, 'host/ts/driver.ts'),
                'export const placeholder = null;\n',
            );
            writeFileSync(
                join(platform, 'host/ts-browser/index.ts'),
                'export const placeholder = null;\n',
            );
            const file = join(app, 'main.lm');
            writeFileSync(
                file,
                `app { pf: platform "../platform" }
import pf.Task
apply :: ((Int) ={!Task.Fork}> Int) => Int
fn apply(f) { 1 }
fn unused() { Task.launch(fn () { () }) }
`,
            );
            const project = prepareProject(request(file, target));
            let error: unknown;
            try {
                emitProject(project, { optimize: true });
            } catch (caught) {
                error = caught;
            }
            expect(error).toBeInstanceOf(CompileError);
            expect(String((error as Error).message)).toContain('boundary/suspending');
            expect(String((error as Error).message)).toContain('Task.Fork');
            expect(String((error as Error).message)).not.toContain('tasks or channels');
        }
    });

    it('keeps the host entry sources identical between the non-task and task workspaces', () => {
        const plain = functionWorkspace();
        const withTasks = functionWorkspace({ tasks: true });
        for (const path of ['platform/host/ts/driver.ts', 'platform/host/ts-browser/index.ts'])
            expect(readFileSync(join(withTasks.root, path), 'utf8')).toBe(
                readFileSync(join(plain.root, path), 'utf8'),
            );
    });
});

describe('functions across the retained-value platform in programs that use tasks', () => {
    for (const target of ['ts', 'ts-browser'] as const)
        describe(target, () => {
            const workspace = functionWorkspace({ tasks: true });

            it('emits the same function declarations for the host', () => {
                const emitted = emitProject(prepareProject(request(workspace.file, target)), {
                    optimize: true,
                });
                const bindings = text(emitted, 'laminar_generated/bindings.ts');
                expect(emitted.abiVersion).toBe(3);
                expect(bindings).toContain('export type LmOnce<F> = F;');
                expect(bindings).toContain(
                    'applyFn(a0: (a0: number) => number, a1: number): number;',
                );
                expect(bindings).toContain(
                    'hostRepeatBack(a0: (a0: number) => number, a1: number, a2: number): number;',
                );
            });

            for (const optimize of [false, true])
                it(`runs the host scenarios (optimize: ${optimize})`, async () => {
                    const destination = join(tmp('retained-functions-tasks-artifact-'), 'artifact');
                    const artifact = buildArtifact(
                        prepareProject(request(workspace.file, target)),
                        { destination, optimize },
                    );
                    let report: FunctionReport;
                    if (target === 'ts') {
                        const run = spawnSync('node', ['dist/host/ts/driver.js'], {
                            cwd: artifact.root,
                            encoding: 'utf8',
                        });
                        expect(run.status, run.stderr).toBe(0);
                        report = JSON.parse(run.stdout) as FunctionReport;
                    } else {
                        const module = (await import(
                            pathToFileURL(join(artifact.root, 'dist/host/ts-browser/index.js')).href
                        )) as { run(): FunctionReport };
                        report = module.run();
                    }
                    expectFunctionReport(report, false);
                });
        });
});
