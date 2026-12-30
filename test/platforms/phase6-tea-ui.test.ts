// Stage 6 of docs/plans/platforms-plan-phase6.md, moved to native values by stage 6 of
// docs/plans/platform-unions-04-boundary-recursive-types.md and to the reference interface (ABI 3) by
// stage 5 of docs/plans/platform-retained-value-bindings.md: `tea-ui` (examples/platforms/tea-ui), a
// model/update/view platform whose application supplies `Model` and `Msg` (with derived schemas) and
// `init`/`update`/`view`. The host builds the generated program with `createProgram({})`, holds the
// model between calls as the program's own `Model` value and hands it back with each `Msg` value; the
// view is the program's own `Node(Msg)` tree, read in place, and a click sends back the very `Msg`
// object the view holds. The derived schema serves persistence only (`platformSave`, `platformLoad`).
//
//   1. layout and contract     toolchain-free: adapters, entries, no hosted operation, the shared
//                              host file pinned identical, no Render.lm or hex path, the schema
//                              limits an application meets
//   2. renderers               the DOM-free browser renderer and the terminal text renderer, and
//                              the DOM mounting that is only type-checked
//   3. traces                  one command corpus per application, run on the terminal host (ts-node
//                              over standard input) and the browser host (ts-browser, in process):
//                              identical frames, checked against fixed expectations and, for the
//                              form, an independent TypeScript oracle; ordinary+strict and
//                              optimized+deferred builds
//   4. runtime values          what crosses: the program's own Model, view and Msg (identity, no
//                              conversion on the live path), a click holding the Msg value, a rejected
//                              message, a refused JSON message, a deep view, an old view's message
//   5. save and restore        round trips through the program, the generated JavaScript encoder and
//                              a state file shared by two terminal processes; invalid snapshots
//   6. changing Model          toolchain-free emission: field, type, default and description changes
//                              invalidate the generated codecs and build keys, a view change does
//                              not; and what an old snapshot does under each changed Model
//
// Everything runs on Node and the pinned TypeScript compiler; there is no native toolchain. Nothing
// here executes in a browser: the DOM mounting is compiled and driven against a minimal stand-in
// document (the Chromium tests in test/dev/browser.test.ts run it in a real page).
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import {
    appendFileSync,
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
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
    emitArtifact,
    emitProject,
    prepareProject,
    runProject,
    type PlatformProjectRequest,
} from '@/src/platform-project.ts';
import { runArtifact } from '@/src/boundary/index.ts';
import { BackendDiagnostic, tsTarget } from '@/src/backend/target.ts';
import { CompileError } from '@/src/frontend.ts';
import {
    counterScript,
    fatalScript,
    formBase,
    formScript,
    formUpdate,
    pressed,
    scripts,
    todo,
    todoScript,
    TODO_TITLE,
    type Cmd,
    type Model,
    type Script,
} from './tea-ui-corpus.ts';
import { resolvedAdapters } from './resolved-manifest.ts';

setDefaultTimeout(900_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const teaRoot = join(repoRoot, 'examples/platforms/tea-ui');
const platformDir = join(teaRoot, 'platform');
const appsDir = join(teaRoot, 'apps');
const app = (name: string) => join(appsDir, name, 'main.lm');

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
    ts: () => tsTarget('phase6-tea-ui'),
    'ts-browser': () => tsTarget('phase6-tea-ui', { features: ['browser'] }),
} as const;

function request(
    file: string,
    target: Target,
    extra: Partial<PlatformProjectRequest> = {},
): PlatformProjectRequest {
    return {
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: file,
        target,
        typeErrors: 'strict',
        resolveTarget: resolvers[target],
        ...extra,
    } as PlatformProjectRequest;
}

/** The first diagnostic code of a failed toolchain-free emission, or `ok`. */
function codeOf(file: string, target: Target = 'ts', extra: Partial<PlatformProjectRequest> = {}) {
    try {
        emitProject(prepareProject(request(file, target, extra)));
        return 'ok';
    } catch (error) {
        if (error instanceof CompileError) return error.diagnostics[0]!.code;
        if (error instanceof BackendDiagnostic) return error.code;
        throw error;
    }
}

// ---------------------------------------------------------------------------------------------
// Host module types, as the browser module exports them.
// ---------------------------------------------------------------------------------------------

type Frame = {
    op: string;
    status: number;
    message: string;
    snapshot: string;
    model: any;
    view: string;
};
type App = {
    command(command: Cmd): Frame;
    start(): Frame;
    restore(bytes: Uint8Array, op?: string): Frame;
    send(msg: unknown): Frame;
    sendHost(msg: unknown): Frame;
    click(index: number): Frame;
    refresh(): void;
    model(): any;
    snapshot(): Uint8Array | undefined;
    view(): any;
    actions(): { kind: string; label: string; message: any; checked?: boolean }[];
    virtual(options?: { messageText?: boolean }): any;
    html(): string;
};
type Browser = {
    createApp(options?: { trace?: boolean }): App;
    encodeModelInput(model: unknown): { ok: boolean; bytes?: Uint8Array; errors?: any[] };
    toHex(bytes: ArrayLike<number>): string;
    fromHex(text: string): Uint8Array;
    toVirtual(view: any, messageText?: (msg: any) => unknown): any;
    toHtml(node: any): string;
    findAction(root: any, index: number): { element: any; message: string } | undefined;
    viewText(view: any, messageText: (msg: any) => unknown): string;
    decodeSnapshot(bytes: Uint8Array, shape?: unknown): unknown;
    descriptor: unknown;
    /** The generated constructors of `Msg` and `Node`. */
    msgs: Record<string, (...items: any[]) => any>;
    nodes: Record<string, (...items: any[]) => any>;
};

/** The generated modules of one build, imported from the same files the browser host imports. */
type Generated = {
    createProgram(operations: object): any;
    LifecycleError: abstract new (...args: any[]) => Error;
    bindings: {
        LmList: { fromArray(items: unknown[]): unknown; toArray(list: any): any[] };
        Model: { fields(model: any): any } & Record<string, any>;
        Msg: Record<string, (...items: any[]) => any>;
        Node: Record<string, (...items: any[]) => any>;
    };
    /** The host's own view loop (view.js), for tests that give it a spying program. */
    Loop: new (program: any, options: { trace: boolean }) => any;
};

type Mode = { optimize: boolean; typeErrors: 'strict' | 'defer' };
const modeName = (mode: Mode) =>
    `${mode.optimize ? 'optimized' : 'ordinary'}+${mode.typeErrors === 'strict' ? 'strict' : 'deferred'}`;
const MODES: readonly Mode[] = [
    { optimize: false, typeErrors: 'strict' },
    { optimize: true, typeErrors: 'defer' },
];
const modesFor = (script: Script): readonly Mode[] =>
    script.defer ? MODES.map((mode) => ({ ...mode, typeErrors: 'defer' as const })) : MODES;

type Built = { artifact: ReturnType<typeof buildArtifact>; destination: string };
const buildRoot = tmp('laminar-phase6-tea-ui-build-');
let buildCounter = 0;
const builds = new Map<string, Built>();

function build(
    file: string,
    target: Target,
    mode: Mode = MODES[0]!,
    extra: Partial<PlatformProjectRequest> = {},
    cache = true,
): Built {
    const key = `${file}|${target}|${mode.optimize}|${mode.typeErrors}`;
    let built = cache ? builds.get(key) : undefined;
    if (!built) {
        const destination = join(buildRoot, String(buildCounter++));
        built = {
            destination,
            artifact: buildArtifact(
                prepareProject(
                    request(file, target, {
                        optimize: mode.optimize,
                        typeErrors: mode.typeErrors,
                        ...extra,
                    }),
                ),
                { destination, optimize: mode.optimize, cache: { mode: 'disabled' } },
            ),
        };
        if (cache) builds.set(key, built);
    }
    return built;
}

const modules = new Map<string, Promise<Browser>>();
const browserModule = (built: Built): Promise<Browser> => {
    let one = modules.get(built.destination);
    if (!one) {
        one = import(
            pathToFileURL(join(built.destination, 'dist/host/ts-browser/index.js')).href
        ) as Promise<Browser>;
        modules.set(built.destination, one);
    }
    return one;
};

const generatedModules = new Map<string, Promise<Generated>>();
const generated = (built: Built): Promise<Generated> => {
    let one = generatedModules.get(built.destination);
    if (!one) {
        const url = (path: string) => pathToFileURL(join(built.destination, 'dist', path)).href;
        one = Promise.all([
            import(url('host/ts-browser/laminar_generated/program.js')),
            import(url('host/ts-browser/laminar_generated/bindings.js')),
            import(url('host/ts-browser/view.js')),
        ]).then(([program, bindings, view]) => ({
            createProgram: program.createProgram,
            LifecycleError: program.LifecycleError,
            bindings,
            Loop: view.Loop,
        }));
        generatedModules.set(built.destination, one);
    }
    return one;
};

/** An optimized build: a shared value then passes through the program unchanged (identity). */
const OPTIMIZED: Mode = { optimize: true, typeErrors: 'strict' };

type Run = { status: number | null; stdout: string[]; stderr: string };

/** Runs the terminal host: commands on standard input, one frame (trace) or screen (screen) out. */
function terminal(built: Built, commands: readonly Cmd[], args: string[] = ['trace']): Run {
    const result = runArtifact(built.artifact, {
        args,
        stdin: commands.map((c) => JSON.stringify(c)).join('\n') + '\n',
        environment: { ...process.env },
    });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    const out = result.stdout ?? '';
    return {
        status: result.status,
        stdout: out === '' ? [] : out.replace(/\n$/, '').split('\n'),
        stderr: result.stderr ?? '',
    };
}

const frames = (run: Run): Frame[] => run.stdout.map((line) => JSON.parse(line) as Frame);

// ---------------------------------------------------------------------------------------------
// 1. Layout and contract
// ---------------------------------------------------------------------------------------------

describe('the tea-ui platform: layout and contract', () => {
    const manifest = JSON.parse(readFileSync(join(platformDir, 'platform.json'), 'utf8'));
    const resolved = resolvedAdapters(join(platformDir, 'platform.json'));

    it('advertises ts-browser and ts-node, both embedded and repeatable, and binds no host operation', () => {
        expect(manifest.id).toBe('local:tea-ui');
        expect(Object.entries(resolved).map(([profile, a]) => [profile, a.product])).toEqual([
            ['ts-browser', 'embedded'],
            ['ts-node', 'embedded'],
        ]);
        // ts-browser is repeatable by its profile; ts-node declares it.
        expect(resolved['ts-node']!.entryPolicy).toBe('repeatable');
        expect(manifest.entries).toEqual([
            'platformStart',
            'platformStep',
            'platformSave',
            'platformLoad',
            'platformView',
        ]);
        for (const adapter of Object.values(resolved)) {
            expect(adapter.abiVersion).toBe(3);
            // No symbol tables: the entries are named by their Laminar names.
            expect(adapter).not.toHaveProperty('operations');
            expect(adapter).not.toHaveProperty('exports');
        }
        // No `hosted` declaration anywhere: the whole platform is Laminar code plus two host loops.
        for (const name of ['Node', 'Ui', 'Snapshot', 'Driver', 'entry', 'platform'])
            expect(readFileSync(join(platformDir, `${name}.lm`), 'utf8')).not.toMatch(
                /^\s*hosted /m,
            );
    });

    it('has no Render module and no hex or JSON view path: the view crosses as a native Node(Msg)', () => {
        expect(existsSync(join(platformDir, 'Render.lm'))).toBe(false);
        expect(manifest.modules).not.toContain('Render');
        for (const name of ['Node', 'Ui', 'Snapshot', 'Driver', 'entry', 'platform'])
            expect(readFileSync(join(platformDir, `${name}.lm`), 'utf8')).not.toMatch(
                /hexOf|Render\./,
            );
        for (const file of ['driver.ts', 'view.ts', 'index.ts', 'vdom.ts', 'dom.ts']) {
            const dir = file === 'driver.ts' ? 'ts' : 'ts-browser';
            expect(readFileSync(join(platformDir, 'host', dir, file), 'utf8')).not.toMatch(
                /parseView|JSON\.parse\(result|platformRestore/,
            );
        }
        // The entry wrappers take and return values: a Model and a Msg in, a Step with a Node out.
        const entry = readFileSync(join(platformDir, 'entry.lm'), 'utf8');
        expect(entry).toContain('fn platformStep(model: Model, msg: Msg): Driver.Step(Model, Msg)');
        expect(entry).not.toContain('~message');
    });

    it('instantiates the generated program once per host loop and keeps retained-value concepts out of src/', () => {
        const hostFile = (dir: string, file: string) =>
            readFileSync(join(platformDir, 'host', dir, file), 'utf8');
        const driver = hostFile('ts', 'driver.ts');
        const index = hostFile('ts-browser', 'index.ts');
        // The program is a factory (ABI 3): neither host imports the module as a namespace of entries.
        for (const text of [driver, index]) {
            expect(text).not.toMatch(/import \* as program/);
            expect(text).toContain('createProgram({})');
            expect(text).not.toMatch(/as unknown as Program/);
        }
        // The shared loop reads the generated declarations; it never decodes or encodes a message
        // or a model, and builds no wire object by hand.
        const view = hostFile('ts', 'view.ts');
        expect(view).toContain("from './laminar_generated/bindings.js'");
        expect(view).not.toMatch(/\.Node\.(toHost|fromHost)|\.Model\.(toHost|fromHost)/);
        // Nothing in the compiler knows this platform.
        const walk = (dir: string): string[] =>
            readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
                entry.isDirectory()
                    ? walk(join(dir, entry.name))
                    : entry.name.endsWith('.ts')
                      ? [join(dir, entry.name)]
                      : [],
            );
        const offenders = walk(join(repoRoot, 'src')).filter((file) =>
            /platformStep|platformStart|Driver\.Step|retain Model/.test(readFileSync(file, 'utf8')),
        );
        expect(offenders).toEqual([]);
    });

    it('requires application-supplied schema types and the three functions', () => {
        const contract = readFileSync(join(platformDir, 'platform.lm'), 'utf8');
        expect(contract).toContain('type Model derives schema');
        expect(contract).toContain('type Msg derives schema');
        expect(contract).toContain('init :: () ={![]}> Model');
        expect(contract).toContain('update :: (Model, Msg) ={Ui.Error, ![]}> Model');
        expect(contract).toContain('view :: (Model) ={![]}> Node(Msg)');
    });

    it('keeps the two hosts on one copy of the shared host file', () => {
        // The assembler does not follow symlinks and a manifest has no shared root, so the file is
        // copied; this is what keeps the copies from drifting.
        expect(readFileSync(join(platformDir, 'host/ts/view.ts'), 'utf8')).toBe(
            readFileSync(join(platformDir, 'host/ts-browser/view.ts'), 'utf8'),
        );
    });

    it('is an embedded product: `run` refuses it before building anything', () => {
        for (const target of ['ts', 'ts-browser'] as const) {
            const project = prepareProject(request(app('counter'), target));
            expect(project.product).toBe('embedded');
            expect(() => runProject(project)).toThrow(/embedding host/);
        }
    });

    it('checks every application, on both profiles', () => {
        for (const name of ['counter', 'form', 'fatal', 'todo'])
            for (const target of ['ts', 'ts-browser'] as const)
                expect(
                    codeOf(app(name), target, {
                        typeErrors: name === 'fatal' ? 'defer' : 'strict',
                    }),
                ).toBe('ok');
        // `fatal` contains a deliberate type error, so it only builds deferred.
        expect(codeOf(app('fatal'), 'ts', { typeErrors: 'strict' })).not.toBe('ok');
    });

    it('rejects native and Go targets with the adapter list', () => {
        for (const target of ['native', 'go']) {
            let probed = false;
            try {
                prepareProject({
                    ...request(app('counter'), 'ts'),
                    target,
                    resolveTarget: () => {
                        probed = true;
                        throw Error('probed');
                    },
                } as PlatformProjectRequest);
                throw Error('expected a rejection');
            } catch (error) {
                expect(error).toBeInstanceOf(CompileError);
                const first = (error as CompileError).diagnostics[0]!;
                expect(first.code).toBe('platform/unsupported-adapter');
                expect(first.message).toEndWith('; supported: ts-browser, ts-node');
            }
            expect(probed).toBe(false);
        }
    });

    describe('what an application cannot give the contract', () => {
        const workspace = (files: Record<string, string>) => {
            const root = tmp('laminar-phase6-tea-ui-ws-');
            cpSync(teaRoot, root, { recursive: true });
            for (const [name, text] of Object.entries(files)) {
                mkdirSync(join(root, 'apps/counter'), { recursive: true });
                writeFileSync(join(root, 'apps/counter', name), text);
            }
            return join(root, 'apps/counter/main.lm');
        };
        const modelText = readFileSync(join(appsDir, 'counter/Model.lm'), 'utf8');
        const msgText = readFileSync(join(appsDir, 'counter/Msg.lm'), 'utf8');
        const mainText = readFileSync(join(appsDir, 'counter/main.lm'), 'utf8');

        it('accepts a Model with a list field', () => {
            const file = workspace({
                'Model.lm': modelText.replace('count: Int,', 'count: Int,\n    items: List(Int),'),
                'main.lm': mainText
                    .replace(
                        'Model.{count: 0, handled: 0}',
                        'Model.{count: 0, handled: 0, items: []}',
                    )
                    .replace(
                        'Model.{count: count, handled: model.handled + 1}',
                        'Model.{count: count, handled: model.handled + 1, items: [count, ...model.items]}',
                    ),
            });
            expect(codeOf(file)).toBe('ok');
        });

        it('accepts a Msg that is a union with payloads', () => {
            const file = workspace({
                'Msg.lm': msgText.replace('    Refuse\n', '    Refuse\n    Add(Int)\n'),
                'main.lm': mainText.replace(
                    'Msg.Refuse -> throw',
                    'Msg.Add(n) -> accepted(model, model.count + n)\n        Msg.Refuse -> throw',
                ),
            });
            expect(codeOf(file)).toBe('ok');
        });

        it('accepts a recursive Msg, directly and through a list (derive schema recursion)', () => {
            const direct = workspace({
                'Msg.lm': msgText.replace('    Refuse\n', '    Refuse\n    Again(Msg)\n'),
                'main.lm': mainText.replace(
                    'Msg.Refuse -> throw',
                    'Msg.Again(_) -> model\n        Msg.Refuse -> throw',
                ),
            });
            expect(codeOf(direct)).toBe('ok');
            const throughList = workspace({
                'Msg.lm': msgText.replace('    Refuse\n', '    Refuse\n    Many(List(Msg))\n'),
                'main.lm': mainText.replace(
                    'Msg.Refuse -> throw',
                    'Msg.Many(_) -> model\n        Msg.Refuse -> throw',
                ),
            });
            expect(codeOf(throughList)).toBe('ok');
        });

        it('rejects an update that throws more than Ui.Error', () => {
            const file = workspace({
                'main.lm': mainText.replace(
                    'Msg.Double -> accepted(model, model.count * 2)',
                    'Msg.Double -> accepted(model, 100 / model.count)',
                ),
            });
            // Integer division is a checked failure the contract's row does not list.
            expect(codeOf(file)).toBe('undeclared-throw');
        });
    });
});

// ---------------------------------------------------------------------------------------------
// 2. Renderers
// ---------------------------------------------------------------------------------------------

describe('the DOM-free renderer, the terminal renderer and the DOM mounting', () => {
    it('stages the generated codecs and the host files for each profile', () => {
        const files = (target: Target) =>
            build(app('counter'), target).artifact.description.files.map(
                (f: { path: string }) => f.path,
            );
        for (const target of ['ts', 'ts-browser'] as const) {
            const module = target === 'ts' ? 'host/ts' : 'host/ts-browser';
            expect(files(target)).toContain(`${module}/laminar_generated/schema/model.ts`);
            expect(files(target)).toContain(`${module}/laminar_generated/schema/msg.ts`);
            expect(files(target)).toContain(
                `host/${target === 'ts' ? 'ts' : 'ts-browser'}/view.ts`,
            );
        }
        expect(files('ts-browser')).toContain('host/ts-browser/vdom.ts');
        expect(files('ts-browser')).toContain('host/ts-browser/dom.ts');
        expect(files('ts').filter((path: string) => path.endsWith('dom.ts'))).toEqual([]);
    });

    it('renders the counter to the same elements and the same HTML on every run', async () => {
        const browser = await browserModule(build(app('counter'), 'ts-browser'));
        const instance = browser.createApp();
        instance.start();
        expect(instance.html()).toBe(
            '<div class="tea-column"><span>count: 0 (0 handled)</span><div class="tea-row">' +
                '<button data-action="1" data-message="{&quot;tag&quot;:&quot;Decrement&quot;}">-</button>' +
                '<button data-action="2" data-message="{&quot;tag&quot;:&quot;Increment&quot;}">+</button>' +
                '<button data-action="3" data-message="{&quot;tag&quot;:&quot;Double&quot;}">x2</button>' +
                '<button data-action="4" data-message="{&quot;tag&quot;:&quot;Reset&quot;}">reset</button></div></div>',
        );
        // A click in the harness is `findAction` on the virtual tree; the app sends the Msg value the
        // view holds for that action (the data attribute is only its JSON text).
        const hit = browser.findAction(instance.virtual(), 2)!;
        expect(hit.element.tag).toBe('button');
        expect(JSON.parse(hit.message)).toEqual({ tag: 'Increment' });
        const frame = instance.click(2);
        expect(frame.model).toEqual({ count: '1', handled: '1' });
        expect(instance.html()).toContain('<span>count: 1 (1 handled)</span>');
    });

    it('renders checkboxes and escaping in the DOM-free tree from a view built with the generated constructors', async () => {
        const built = build(app('form'), 'ts-browser');
        const browser = await browserModule(built);
        const { bindings, createProgram } = await generated(built);
        const { LmList, Msg, Node } = bindings;
        const view = Node.Column(
            LmList.fromArray([
                Node.Text('<b>"&"</b>'),
                Node.Checkbox('on', true, Msg.Louder(1)),
                Node.Checkbox('off', false, Msg.Louder(2)),
            ]),
        );
        const toHost = createProgram({}).values.host.Msg.toHost;
        const tree = browser.toVirtual(view, toHost);
        expect(browser.toHtml(tree)).toBe(
            '<div class="tea-column"><span>&lt;b&gt;"&amp;"&lt;/b&gt;</span>' +
                '<label><input type="checkbox" data-action="1" data-message="{&quot;tag&quot;:&quot;Louder&quot;,&quot;items&quot;:[1]}" checked>on</label>' +
                '<label><input type="checkbox" data-action="2" data-message="{&quot;tag&quot;:&quot;Louder&quot;,&quot;items&quot;:[2]}">off</label></div>',
        );
        expect(JSON.parse(browser.findAction(tree, 2)!.message)).toEqual({
            tag: 'Louder',
            items: [2],
        });
        expect(browser.findAction(tree, 3)).toBeUndefined();
        // The live form materializes nothing: the action elements hold the very Msg objects.
        const live = browser.toVirtual(view);
        expect(browser.toHtml(live)).not.toContain('data-message');
        const checkbox = live.children[1].children[0];
        expect(checkbox.message).toBe((view.items[0].items[1].items[0] as any).items[2]);
        expect(browser.findAction(live, 2)!.message).toBe('');
        // The trace form of the same view: fixed key order, the message as a plain object.
        expect(browser.viewText(view, toHost)).toBe(
            '{"t":"column","c":[{"t":"text","s":"<b>\\"&\\"</b>"},{"t":"checkbox","s":"on","v":true,"m":{"tag":"Louder","items":[1]}},{"t":"checkbox","s":"off","v":false,"m":{"tag":"Louder","items":[2]}}]}',
        );
    });

    it('renders the same views on the terminal, with the numbering click uses', () => {
        const run = terminal(
            build(app('counter'), 'ts'),
            counterScript.steps.map((s) => s.cmd),
            ['screen'],
        );
        expect(run.status).toBe(0);
        // Each command prints its screen and a blank line.
        const screens = run.stdout
            .join('\n')
            .split('\n\n')
            .map((block) => block.split('\n'));
        let seen = 0;
        counterScript.steps.forEach((step, index) => {
            if (step.expect.screen === undefined) return;
            seen += 1;
            expect(screens[index]).toEqual(step.expect.screen);
        });
        expect(seen).toBe(5);
    });

    it('renders the task list on the terminal: a checkbox and a button per task, numbered in order', () => {
        const run = terminal(
            build(app('todo'), 'ts'),
            todoScript.steps.map((s) => s.cmd),
            ['screen'],
        );
        expect(run.status).toBe(0);
        const screens = run.stdout
            .join('\n')
            .split('\n\n')
            .map((block) => block.split('\n'));
        let seen = 0;
        todoScript.steps.forEach((step, index) => {
            if (step.expect.screen === undefined) return;
            seen += 1;
            expect(screens[index]).toEqual(step.expect.screen);
        });
        expect(seen).toBe(5);
    });

    it('type-checks the DOM mounting, which a stand-in document and the Chromium tests run', () => {
        const built = build(app('counter'), 'ts-browser');
        // dom.ts is part of the compiled product (the build ran tsc over it with the DOM library).
        expect(existsSync(join(built.destination, 'dist/host/ts-browser/dom.js'))).toBe(true);
        expect(
            readFileSync(join(built.destination, 'dist/host/ts-browser/dom.js'), 'utf8'),
        ).toContain('createElement');
        // And it is genuinely checked: the same copy builds, then fails once dom.ts has a type error.
        const root = tmp('laminar-phase6-tea-ui-dom-');
        cpSync(teaRoot, root, { recursive: true });
        const copy = join(root, 'apps/counter/main.lm');
        const attempt = (name: string) =>
            buildArtifact(prepareProject(request(copy, 'ts-browser')), {
                destination: join(root, name),
                cache: { mode: 'disabled' },
            });
        expect(attempt('out-ok').description.kind).toBe('browser-module');
        appendFileSync(
            join(root, 'platform/host/ts-browser/dom.ts'),
            '\nexport const broken: number = "not a number";\n',
        );
        expect(() => attempt('out-broken')).toThrow();
    });

    it('type-checks the DOM events against the generated Msg: a handler that sends anything else fails the build', () => {
        const root = tmp('laminar-phase6-tea-ui-dom-events-');
        cpSync(teaRoot, root, { recursive: true });
        const copy = join(root, 'apps/counter/main.lm');
        const domFile = join(root, 'platform/host/ts-browser/dom.ts');
        const attempt = (name: string) =>
            buildArtifact(prepareProject(request(copy, 'ts-browser')), {
                destination: join(root, name),
                cache: { mode: 'disabled' },
            });
        const original = readFileSync(domFile, 'utf8');
        // The listener closes over the view's own message and sends it; a message that is a string, or
        // an event handler of the wrong shape, is a type error against the generated declarations.
        expect(original).toContain('send(message);');
        expect(attempt('out-ok').description.kind).toBe('browser-module');
        writeFileSync(domFile, original.replace('send(message);', "send('Increment');"));
        expect(() => attempt('out-string')).toThrow();
        writeFileSync(
            domFile,
            original.replace('(_event: Event) =>', '(_event: KeyboardEvent, _extra: number) =>'),
        );
        expect(() => attempt('out-handler')).toThrow();
    });

    it('mounts against a stand-in document: each listener sends the very Msg the view holds', async () => {
        const built = build(app('counter'), 'ts-browser', OPTIMIZED);
        const browser = (await browserModule(built)) as Browser & {
            mount(root: any, app: App): () => void;
        };
        const { bindings } = await generated(built);
        type Fake = {
            tag: string;
            attrs: Record<string, string>;
            children: Fake[];
            listeners: Record<string, ((event: object) => void)[]>;
            text?: string;
        };
        const element = (tag: string): any => ({
            tag,
            attrs: {},
            children: [],
            listeners: {},
            setAttribute(name: string, value: string) {
                this.attrs[name] = value;
            },
            appendChild(child: Fake) {
                this.children.push(child);
                return child;
            },
            addEventListener(type: string, handler: (event: object) => void) {
                (this.listeners[type] ??= []).push(handler);
            },
            replaceChildren(...items: (Fake | string)[]) {
                this.children = items.filter((item): item is Fake => typeof item !== 'string');
            },
        });
        const document = {
            createElement: element,
            createTextNode: (text: string) => ({ tag: '#text', text, children: [], listeners: {} }),
        };
        const root = Object.assign(element('div'), { ownerDocument: document });
        const buttons = (node: Fake): Fake[] => [
            ...(node.tag === 'button' ? [node] : []),
            ...node.children.flatMap(buttons),
        ];

        const instance = browser.createApp({ trace: false });
        const sent: unknown[] = [];
        const send = instance.send.bind(instance);
        instance.send = (msg: unknown) => (sent.push(msg), send(msg));
        const stop = browser.mount(root, instance);
        const labels = () => buttons(root).map((b) => b.children[0]!.text);
        expect(labels()).toEqual(['-', '+', 'x2', 'reset']);
        // No data attribute carries a materialized message in the live tree.
        expect(buttons(root).every((b) => b.attrs['data-message'] === undefined)).toBe(true);

        const plus = buttons(root)[1]!;
        expect(plus.listeners.click!.length).toBe(1);
        const held = instance.actions()[1]!.message;
        plus.listeners.click![0]!({});
        // The handler sent the object the view held, and the tree was rebuilt from the new view.
        expect(sent).toHaveLength(1);
        expect(sent[0]).toBe(held);
        expect(sent[0]).not.toBe(bindings.Msg.Increment());
        expect(instance.model()).toEqual(
            bindings.Model.of({ count: 1, handled: 1 }) as unknown as object,
        );
        expect(buttons(root)[1]).not.toBe(plus);
        // After detaching, a listener of the last paint no longer reacts.
        stop();
        buttons(root)[1]!.listeners.click![0]!({});
        expect(sent).toHaveLength(1);
    });

    it('refresh renders the held model again with platformView: no message, the same model', async () => {
        const built = build(app('counter'), 'ts-browser', OPTIMIZED);
        const browser = (await browserModule(built)) as Browser;
        const instance = browser.createApp({ trace: false });
        // Before the first entry there is no model and nothing to render.
        instance.refresh();
        expect(instance.view()).toBeUndefined();
        instance.start();
        const model = instance.model();
        const sent: unknown[] = [];
        const send = instance.send.bind(instance);
        instance.send = (msg: unknown) => (sent.push(msg), send(msg));
        instance.refresh();
        expect(instance.model()).toBe(model);
        expect(sent).toEqual([]);
        expect(instance.actions().map((action) => action.label)).toEqual(['-', '+', 'x2', 'reset']);
    });
});

// ---------------------------------------------------------------------------------------------
// 3. Traces: identical frames on both hosts
// ---------------------------------------------------------------------------------------------

/** The application, program and cross-host facts every frame must satisfy. */
async function checkFrames(
    script: Script,
    browser: Browser,
    terminalFrames: Frame[],
    browserFrames: Frame[],
) {
    expect(terminalFrames.length).toBe(script.steps.length);
    // The headline gate: the same commands give the same model snapshots and messages on both hosts.
    expect(terminalFrames).toEqual(browserFrames);

    let current: Model | undefined;
    for (const [index, step] of script.steps.entries()) {
        const frame = browserFrames[index]!;
        const where = `${script.name} #${index} ${JSON.stringify(step.cmd)}`;
        expect([where, frame.status]).toEqual([where, step.expect.status]);
        if (step.expect.message !== undefined) {
            if (step.expect.message.endsWith(':'))
                expect(frame.message.startsWith(step.expect.message)).toBe(true);
            else expect([where, frame.message]).toEqual([where, step.expect.message]);
        }
        if (step.expect.model !== undefined)
            expect([where, frame.model]).toEqual([where, step.expect.model]);

        if (script.oracle) {
            if (step.cmd.op === 'start') current = formBase;
            const msg =
                step.cmd.op === 'send'
                    ? (step.cmd.msg as any)
                    : step.cmd.op === 'click'
                      ? pressed(Number(step.cmd.index))
                      : undefined;
            if (msg !== undefined && frame.status !== 2) {
                const outcome = formUpdate(current!, msg);
                if (outcome.kind === 'ok') {
                    expect([where, frame.status, frame.model]).toEqual([where, 0, outcome.model]);
                    current = outcome.model;
                } else if (outcome.kind === 'rejected') {
                    expect([where, frame.status, frame.message, frame.model]).toEqual([
                        where,
                        3,
                        outcome.why,
                        current,
                    ]);
                } else {
                    expect([where, frame.status, frame.snapshot]).toEqual([where, 4, '']);
                }
            } else if (step.cmd.op === 'show') {
                expect([where, frame.model]).toEqual([where, current]);
            }
        }

        if (frame.status === 0 || frame.status === 3) {
            // The program's writer and the generated JavaScript encoder agree byte for byte.
            const encoded = browser.encodeModelInput(frame.model);
            expect([where, encoded.ok]).toEqual([where, true]);
            expect([where, browser.toHex(encoded.bytes!)]).toEqual([where, frame.snapshot]);
            // The view is the host's deterministic JSON text of the native tree.
            const view = JSON.parse(frame.view);
            expect(typeof view.t).toBe('string');
        } else {
            expect(frame.snapshot).toBe('');
            expect(frame.model).toBeNull();
        }
    }
}

describe('identical model and message traces on both hosts', () => {
    for (const script of scripts) {
        for (const mode of modesFor(script)) {
            it(`${script.name}: ${script.steps.length} commands, ${modeName(mode)}`, async () => {
                const browserBuild = build(app(script.app), 'ts-browser', mode);
                const nodeBuild = build(app(script.app), 'ts', mode);
                const browser = await browserModule(browserBuild);
                const instance = browser.createApp();
                const browserFrames = script.steps.map((step) => instance.command(step.cmd));
                const run = terminal(
                    nodeBuild,
                    script.steps.map((step) => step.cmd),
                );
                expect(run.status).toBe(0);
                // An unexpected failure is reported on standard error, by the terminal host only.
                if (script.app === 'fatal') expect(run.stderr).toContain('fatal:');
                else expect(run.stderr).toBe('');
                await checkFrames(script, browser, frames(run), browserFrames);
            });
        }
    }

    it('keeps the host usable after every unexpected failure and keeps its snapshot', async () => {
        const browser = await browserModule(
            build(app('fatal'), 'ts-browser', { optimize: false, typeErrors: 'defer' }),
        );
        const instance = browser.createApp();
        instance.start();
        const before = browser.toHex(instance.snapshot()!);
        const frame = instance.command({ op: 'send', msg: { tag: 'Boom' } });
        expect([frame.status, frame.message]).toEqual([-1, 'fatal']);
        expect(browser.toHex(instance.snapshot()!)).toBe(before);
        expect(instance.command({ op: 'send', msg: { tag: 'Increment' } }).model).toEqual({
            count: '1',
        });
    });

    it('builds the fatal application only with deferred type errors', () => {
        expect(codeOf(app('fatal'), 'ts-browser', { typeErrors: 'strict' })).not.toBe('ok');
    });

    it('has no two traces alike: the corpus really moves the model', () => {
        // A guard against a vacuous equality (both hosts stuck on one frame).
        expect(formScript.steps.length).toBeGreaterThan(200);
        expect(counterScript.steps.length).toBeGreaterThan(15);
        expect(fatalScript.steps.length).toBeGreaterThan(5);
    });
});

// ---------------------------------------------------------------------------------------------
// 4. Native values across the boundary
// ---------------------------------------------------------------------------------------------

describe("what crosses: the program's own values", () => {
    it("holds the model as the program's own value: direct reads give Int as a number and U64 as a bigint", async () => {
        const built = build(app('form'), 'ts-browser');
        const browser = await browserModule(built);
        const { bindings, createProgram } = await generated(built);
        const { Msg, Model } = bindings;
        const toHost = createProgram({}).values.host.Model.toHost;
        const instance = browser.createApp();
        instance.start();
        // The model is the nominal box the program holds; its fields are read in place.
        const fields = () => Model.fields(instance.model());
        expect(fields().big).toBe(1n);
        expect(typeof fields().volume).toBe('number');
        expect(fields().ticks).toBe(0);
        expect(fields().ratio).toBe(1.5);
        expect(fields().note).toEqual({ tag: 'None', items: [] });
        // Explicit materialization is a copy in plain host shapes.
        expect(toHost(instance.model())).toMatchObject({
            note: { tag: 'None' },
            spot: { x: 0, y: 0 },
        });
        instance.send(Msg.Annotate('né'));
        instance.send(Msg.Mark());
        // `note` and `marker` are `Option` values: an ordinary nominal sum, held in the program's own
        // layout and read back in the tagged public form (ts-options.test.ts covers the ABI 1 form).
        expect(fields().note).toEqual({ tag: 'Some', items: ['né'] });
        expect(toHost(instance.model()).marker).toEqual({
            tag: 'Some',
            items: [{ x: 0, y: 0 }],
        });
        // The 64-bit value keeps its precision past 2^53 (a number could not).
        for (let i = 0; i < 62; i++) instance.send(Msg.Shift());
        expect(fields().big).toBe(1n << 62n);
    });

    it('reads the view in place: list cells, nominal tags and the Msg objects a click delivers', async () => {
        const built = build(app('counter'), 'ts-browser');
        const browser = await browserModule(built);
        const { bindings, createProgram } = await generated(built);
        const instance = browser.createApp();
        instance.start();
        const view = instance.view() as any;
        expect(view.tag).toBe('Column');
        // A column holds the program's list: cons cells, not an array.
        expect(view.items[0].tag).toBe('cons');
        const [text, row] = bindings.LmList.toArray(view.items[0]);
        expect(text).toEqual({ tag: 'Text', items: ['count: 0 (0 handled)'] });
        expect(row.tag).toBe('Row');
        const buttons = bindings.LmList.toArray(row.items[0]);
        expect(buttons.map((b: any) => [b.tag, b.items[0], b.items[1].tag])).toEqual([
            ['Button', '-', 'Decrement'],
            ['Button', '+', 'Increment'],
            ['Button', 'x2', 'Double'],
            ['Button', 'reset', 'Reset'],
        ]);
        const actions = instance.actions();
        expect(actions.map((a) => [a.kind, a.label, a.message.tag])).toEqual([
            ['button', '-', 'Decrement'],
            ['button', '+', 'Increment'],
            ['button', 'x2', 'Double'],
            ['button', 'reset', 'Reset'],
        ]);
        // An action's message is the object inside the view.
        expect(actions[1]!.message as unknown).toBe(buttons[1].items[1]);
        // As a plain object (explicit materialization) it is the JSON form.
        const toHost = createProgram({}).values.host.Msg.toHost;
        expect(toHost(actions[1]!.message as any)).toEqual({ tag: 'Increment' });
        expect(instance.click(2).model).toEqual({ count: '1', handled: '1' });
        expect(bindings.Model.fields(instance.model())).toEqual({ count: 1, handled: 1 });
    });

    it('returns the unchanged model and an equal view for a rejected message', async () => {
        const built = build(app('counter'), 'ts-browser');
        const browser = await browserModule(built);
        const { bindings } = await generated(built);
        const instance = browser.createApp();
        instance.start();
        instance.send(bindings.Msg.Increment());
        const before = {
            model: instance.model(),
            view: instance.view(),
            snapshot: browser.toHex(instance.snapshot()!),
        };
        const frame = instance.send(bindings.Msg.Refuse());
        expect([frame.status, frame.message]).toEqual([3, 'refused']);
        expect(instance.model()).toEqual(before.model);
        expect(instance.view()).toEqual(before.view);
        expect(frame.snapshot).toBe(before.snapshot);
    });

    it('passes the same model and the same message object through: identity both ways, a rejection returns the model given', async () => {
        const built = build(app('counter'), 'ts-browser', OPTIMIZED);
        const { createProgram, bindings, Loop } = await generated(built);
        const program = createProgram({});
        const calls: { model: unknown; msg: unknown; result: any }[] = [];
        const spy = {
            ...program,
            platformStep(model: unknown, msg: unknown) {
                const result = program.platformStep(model, msg);
                calls.push({ model, msg, result });
                return result;
            },
        };
        const loop = new Loop(spy, { trace: false });
        loop.start();
        const started = loop.model();
        const held = loop.actions()[1].message;
        expect(loop.click(2).status).toBe(0);
        // The host handed back the model it held and the message object the view held, unchanged.
        expect(calls[0]!.model).toBe(started);
        expect(calls[0]!.msg).toBe(held);
        // What it holds now is the Step's own model; nothing was rebuilt in between.
        expect(loop.model()).toBe(calls[0]!.result.model);
        expect(loop.view()).toBe(calls[0]!.result.view);
        expect(bindings.Model.fields(loop.model())).toEqual({ count: 1, handled: 1 });
        // A rejection returns the very model it was given.
        const held2 = loop.model();
        expect(loop.send(bindings.Msg.Refuse()).status).toBe(3);
        expect(calls[1]!.model).toBe(held2);
        expect(loop.model()).toBe(held2);
        // A constructed message goes in as is as well.
        const built2 = bindings.Msg.Increment();
        loop.send(built2);
        expect(calls[2]!.msg).toBe(built2);
        // The model a call returns is a plain value: it stays usable after later steps.
        expect(bindings.Model.fields(held2)).toEqual({ count: 1, handled: 1 });
    });

    it('does no whole-tree conversion on the live path: no toHost, no fromHost, no persistence', async () => {
        const built = build(app('todo'), 'ts-browser', OPTIMIZED);
        const { createProgram, bindings, Loop } = await generated(built);
        const program = createProgram({});
        const used: string[] = [];
        const names = ['Item', 'Model', 'Msg', 'Node'] as const;
        const host = Object.fromEntries(
            names.map((name) => [
                name,
                {
                    toHost: (value: unknown) => (
                        used.push(`${name}.toHost`),
                        (program.values.host as any)[name].toHost(value)
                    ),
                    fromHost: (value: unknown) => (
                        used.push(`${name}.fromHost`),
                        (program.values.host as any)[name].fromHost(value)
                    ),
                },
            ]),
        );
        const entries: string[] = [];
        const spy = new Proxy(
            { ...program, values: { ...program.values, host } },
            {
                get(target: any, key) {
                    const value = target[key];
                    return typeof key === 'string' && key.startsWith('platform')
                        ? (...args: unknown[]) => (entries.push(key), value(...args))
                        : value;
                },
            },
        );
        const loop = new Loop(spy, { trace: false });
        loop.start();
        const { Msg } = bindings;
        for (const msg of [Msg.Add('a'), Msg.Add('b'), Msg.Toggle(1), Msg.Remove(2), Msg.Add('c')])
            expect(loop.send(msg).status).toBe(0);
        // Buttons and checkboxes of the live view, found by reading cells in place.
        expect(loop.actions().length).toBeGreaterThan(3);
        expect(loop.click(1).status).toBe(0);
        expect(loop.click(3).status).toBe(0);
        expect(used).toEqual([]);
        expect(entries).toEqual(
            Array(entries.length).fill('platformStart').fill('platformStep', 1),
        );
        // Only the explicit forms materialize: a JSON command builds one Msg, the trace writes
        // snapshots and message text.
        loop.sendHost({ tag: 'Add', items: ['d'] });
        expect(used).toEqual(['Msg.fromHost']);
        expect(entries.at(-1)).toBe('platformStep');
        const traced = new Loop(spy, { trace: true });
        traced.start();
        expect(entries.slice(-2)).toEqual(['platformStart', 'platformSave']);
        expect(used).toContain('Msg.toHost');
        expect(used.filter((name) => name.startsWith('Model') || name.startsWith('Node'))).toEqual(
            [],
        );
    });

    it('keeps an old view and its messages valid: nothing invalidates a frame', async () => {
        const built = build(app('todo'), 'ts-browser', OPTIMIZED);
        const { createProgram, bindings, Loop } = await generated(built);
        const loop = new Loop(createProgram({}), { trace: false });
        loop.start();
        const firstActions = loop.actions();
        const add = firstActions.find((a: any) => a.label === 'add')!;
        const firstView = loop.view();
        const firstModel = loop.model();
        for (let i = 0; i < 5; i++) expect(loop.send(add.message).status).toBe(0);
        expect(loop.model()).not.toBe(firstModel);
        // The message from the very first view still works; so does the model of that first frame.
        const tasks = (model: any) => bindings.LmList.toArray(bindings.Model.fields(model).items);
        expect(tasks(loop.model()).length).toBe(5);
        expect(tasks(firstModel).length).toBe(0);
        expect(loop.view()).not.toBe(firstView);
        expect(loop.send(add.message).status).toBe(0);
        expect(tasks(loop.model()).length).toBe(6);
        // The old model is still a legal input: a second branch from it, independent of the first.
        const branch = createProgram({}).platformStep(firstModel, add.message);
        expect(tasks(branch.model).length).toBe(1);
        expect(tasks(loop.model()).length).toBe(6);
    });

    it('builds a message from generated constructors and from JSON, and both give the same frames', async () => {
        const built = build(app('todo'), 'ts-browser');
        const browser = await browserModule(built);
        const { bindings } = await generated(built);
        const byConstructor = browser.createApp();
        const byJson = browser.createApp();
        byConstructor.start();
        byJson.start();
        const pairs: [any, any][] = [
            [bindings.Msg.Add('milk'), { tag: 'Add', items: ['milk'] }],
            [bindings.Msg.Add('é😀'), { tag: 'Add', items: ['é😀'] }],
            [bindings.Msg.Toggle(1), { tag: 'Toggle', items: [1] }],
            [bindings.Msg.Rename(2, 'x'), { tag: 'Rename', items: [2, 'x'] }],
            [bindings.Msg.ClearDone(), { tag: 'ClearDone' }],
            [bindings.Msg.Remove(9), { tag: 'Remove', items: [9] }],
        ];
        for (const [msg, json] of pairs) {
            const a = byConstructor.send(msg);
            const b = byJson.sendHost(json);
            expect([a.status, a.message, a.snapshot, a.view]).toEqual([
                b.status,
                b.message,
                b.snapshot,
                b.view,
            ]);
        }
        expect(byConstructor.model()).toEqual(byJson.model());
    });

    it('refuses a JSON message that is not a valid Msg, names the path, keeps the model and stays usable', async () => {
        const browser = await browserModule(build(app('todo'), 'ts-browser'));
        const instance = browser.createApp();
        instance.start();
        instance.sendHost({ tag: 'Add', items: ['one'] });
        const before = instance.model();
        const cases: [unknown, string][] = [
            [{ tag: 'Add', items: [1] }, 'Msg.Add.items[0]: expected a string'],
            [{ tag: 'Toggle', items: [1.5] }, 'Msg.Toggle.items[0]: expected a safe integer'],
            [{ tag: 'Toggle', items: ['1'] }, 'Msg.Toggle.items[0]: expected a safe integer'],
            [{ tag: 'Nope' }, 'Msg: unknown case "Nope"'],
            [{ tag: 'Add', items: [] }, 'Msg.Add: expected 1 payload item(s), got 0'],
            [null, 'Msg: expected an object'],
            ['Add', 'Msg: expected an object'],
        ];
        for (const [msg, message] of cases) {
            const frame = instance.sendHost(msg);
            expect([JSON.stringify(msg), frame.status, frame.message]).toEqual([
                JSON.stringify(msg),
                2,
                message,
            ]);
            expect(instance.model()).toBe(before);
        }
        expect(instance.sendHost({ tag: 'Toggle', items: [1] }).status).toBe(0);
    });

    it('costs the program call alone without the trace: no save, no snapshot, the same model', async () => {
        const browser = await browserModule(build(app('todo'), 'ts-browser'));
        const quick = browser.createApp({ trace: false });
        const traced = browser.createApp();
        for (const step of todoScript.steps.slice(0, 8)) {
            const a = quick.command(step.cmd);
            const b = traced.command(step.cmd);
            expect(a.status).toBe(b.status);
            expect(a.message).toBe(b.message);
            expect([a.snapshot, a.model, a.view]).toEqual(['', null, '']);
            expect(quick.model()).toEqual(traced.model());
        }
        expect(quick.snapshot()).toBeUndefined();
        expect(traced.snapshot()).toBeDefined();
    });

    describe('a deeply nested view', () => {
        const root = tmp('laminar-phase6-tea-ui-deep-');
        cpSync(teaRoot, root, { recursive: true });
        const original = readFileSync(join(appsDir, 'counter/main.lm'), 'utf8');
        const deepApp = (levels: number) => {
            const file = join(root, `apps/counter/main-${levels}.lm`);
            writeFileSync(
                file,
                original.slice(0, original.indexOf('view :: (Model)')) +
                    `fn nest(depth: Int, inner: Node(Msg)): Node(Msg) {
    if depth == 0 { inner } else { nest(depth - 1, Node.Column([inner])) }
}

view :: (Model) ={![]}> Node(Msg)
fn view(model) { nest(${levels}, Node.Button("+", Msg.Increment)) }
`,
            );
            return file;
        };
        const depthOf = (view: any): number => {
            let depth = 1;
            for (let node = view; node.tag === 'Column'; node = node.items[0].items[0]) depth += 1;
            return depth;
        };

        // The structural boundary capped a nested value at 1000 levels. A value passed as it is has no
        // such cap: the deepest view is limited by the host's own traversal, not by the boundary.
        for (const levels of [999, 1000, 2500]) {
            it(`renders ${levels + 1} levels of Node and the click inside it still works`, async () => {
                const built = build(deepApp(levels), 'ts-browser', MODES[0]!, {}, false);
                const browser = await browserModule(built);
                const { bindings } = await generated(built);
                const instance = browser.createApp({ trace: false });
                expect(instance.start().status).toBe(0);
                expect(depthOf(instance.view())).toBe(levels + 1);
                expect(
                    instance.html().startsWith('<div class="tea-column"><div class="tea-column">'),
                ).toBe(true);
                expect(instance.actions().length).toBe(1);
                expect(instance.click(1).status).toBe(0);
                expect(bindings.Model.fields(instance.model())).toEqual({ count: 1, handled: 1 });
            });
        }
    });
});

// ---------------------------------------------------------------------------------------------
// 5. Save and restore
// ---------------------------------------------------------------------------------------------

describe('schema-derived save and restore', () => {
    it('restores every snapshot of the form trace to the same snapshot, model and view', async () => {
        const browser = await browserModule(build(app('form'), 'ts-browser'));
        const instance = browser.createApp();
        const fresh = browser.createApp();
        let restored = 0;
        for (const step of formScript.steps) {
            const frame = instance.command(step.cmd);
            if (frame.status !== 0) continue;
            const again = fresh.restore(browser.fromHex(frame.snapshot));
            expect(again.status).toBe(0);
            expect(again.snapshot).toBe(frame.snapshot);
            expect(again.model).toEqual(frame.model);
            expect(again.view).toBe(frame.view);
            restored += 1;
        }
        expect(restored).toBeGreaterThan(150);
    });

    it('transports snapshots only as explicit copies: platformSave bytes copied out, platformLoad bytes copied in', async () => {
        const built = build(app('todo'), 'ts-browser', OPTIMIZED);
        const { createProgram, bindings } = await generated(built);
        const program = createProgram({});
        const { Msg } = bindings;
        let model = program.platformStart().model;
        for (const msg of [Msg.Add('milk'), Msg.Add('é😀'), Msg.Toggle(1)])
            model = program.platformStep(model, msg).model;
        // `platformSave` returns the program's byte vector; the host copies it out for the file.
        const saved = program.platformSave(model);
        expect(saved.status).toBe(0);
        expect(saved.bytes.items).toBeInstanceOf(Array);
        const bytes: Uint8Array = program.values.copyToUint8Array(saved.bytes);
        expect(bytes).toBeInstanceOf(Uint8Array);
        expect(bytes.length).toBe(saved.bytes.items.length);
        // The copy does not alias the program's storage, in either direction.
        const before = Uint8Array.from(bytes);
        bytes[0] = 0xff;
        expect(Array.from(saved.bytes.items)).toEqual(Array.from(before));
        bytes.set(before);
        // The same file bytes load any number of times: each load copies them into its own vector.
        const vector = program.values.copyFromUint8Array(bytes);
        expect(vector.items).not.toBe(bytes);
        for (let i = 0; i < 3; i++) {
            const loaded = program.platformLoad(program.values.copyFromUint8Array(bytes));
            expect([loaded.status, loaded.message]).toEqual([0, '']);
            expect(program.values.host.Model.toHost(loaded.model)).toEqual(
                program.values.host.Model.toHost(model),
            );
            // Saving the restored model gives the very bytes back.
            expect(
                Array.from(
                    program.values.copyToUint8Array(program.platformSave(loaded.model).bytes),
                ),
            ).toEqual(Array.from(before));
        }
        // Malformed bytes are data (status 1, the model is `init()`), never a throw.
        const bad = program.platformLoad(program.values.copyFromUint8Array(before.slice(0, 7)));
        expect(bad.status).toBe(1);
        expect(bad.message).toStartWith('transport-truncated:');
    });

    it('restores a model written as JSON by the generated encoder, and gets the same bytes back', async () => {
        const browser = await browserModule(build(app('form'), 'ts-browser'));
        const instance = browser.createApp();
        instance.start();
        const frame = instance.command({ op: 'send', msg: { tag: 'Rename', items: ['é😀'] } });
        const viaJson = browser.createApp().command({ op: 'restoreModel', model: frame.model });
        expect(viaJson.status).toBe(0);
        expect(viaJson.snapshot).toBe(frame.snapshot);
        // The same model with a field the schema forbids is refused before the program runs.
        const bad = browser
            .createApp()
            .command({ op: 'restoreModel', model: { ...frame.model, extra: 1 } });
        expect([bad.status, bad.message]).toEqual([1, 'unknown:extra']);
    });

    it('restores every snapshot of the todo trace (lists and payload unions) to the same snapshot, model and view', async () => {
        const browser = await browserModule(build(app('todo'), 'ts-browser'));
        const instance = browser.createApp();
        const fresh = browser.createApp();
        let restored = 0;
        for (const step of todoScript.steps) {
            const frame = instance.command(step.cmd);
            if (frame.status !== 0) continue;
            const again = fresh.restore(browser.fromHex(frame.snapshot));
            expect(again.status).toBe(0);
            expect(again.snapshot).toBe(frame.snapshot);
            expect(again.model).toEqual(frame.model);
            expect(again.view).toBe(frame.view);
            restored += 1;
        }
        expect(restored).toBeGreaterThan(20);
    });

    it('writes the same bytes from the program and the generated encoder for lists and unions', async () => {
        const browser = await browserModule(build(app('todo'), 'ts-browser'));
        // Model: a list of records, in the generated JSON form; the program restores and re-saves it.
        const model = todo(
            [
                { id: '1', title: TODO_TITLE, done: true },
                { id: '9007199254740991', title: '', done: false },
                { id: '-3', title: 'x', done: false },
            ],
            4,
        );
        const encoded = browser.encodeModelInput(model);
        expect(encoded.ok).toBe(true);
        const viaProgram = browser.createApp().restore(encoded.bytes!);
        expect(viaProgram.status).toBe(0);
        expect(viaProgram.snapshot).toBe(browser.toHex(encoded.bytes!));
        expect(viaProgram.model).toEqual(model);
        // A message is the plain object the program takes: `Int` is a number. Task 2 does not exist,
        // so the program rejects the message and the model is unchanged.
        const instance = browser.createApp();
        instance.restore(encoded.bytes!);
        const renamed = instance.sendHost({ tag: 'Rename', items: [2, 'é'] });
        expect(renamed.status).toBe(3);
        expect(renamed.message).toBe('no task 2');
        expect(renamed.model).toEqual(model);
        const changed = instance.sendHost({ tag: 'Rename', items: [-3, 'é'] });
        expect(changed.status).toBe(0);
        expect((changed.model as typeof model).items[2]!.title).toBe('é');
    });

    it('keeps a model across processes through a state file on the terminal host', () => {
        const built = build(app('counter'), 'ts');
        const state = join(tmp('laminar-phase6-tea-ui-state-'), 'model.hex');
        const first = frames(
            terminal(
                built,
                [
                    { op: 'send', msg: { tag: 'Increment' } },
                    { op: 'send', msg: { tag: 'Double' } },
                    { op: 'send', msg: { tag: 'Increment' } },
                ],
                ['trace', '--state', state],
            ),
        );
        // The first frame is the implicit start (no file yet), then the three messages.
        expect(first.map((f) => f.op)).toEqual(['start', 'send', 'send', 'send']);
        expect(first[3]!.model).toEqual({ count: '3', handled: '3' });
        expect(readFileSync(state, 'utf8')).toBe(first[3]!.snapshot);

        const second = frames(
            terminal(
                built,
                [
                    { op: 'send', msg: { tag: 'Increment' } },
                    { op: 'send', msg: { tag: 'Reset' } },
                ],
                ['trace', '--state', state],
            ),
        );
        // A new process resumes from the file: same snapshot, same view, then it continues.
        expect(second[0]!.op).toBe('resume');
        expect(second[0]!.snapshot).toBe(first[3]!.snapshot);
        expect(second[0]!.view).toBe(first[3]!.view);
        expect(second[1]!.model).toEqual({ count: '4', handled: '4' });
        expect(second[2]!.model).toEqual({ count: '0', handled: '5' });
        expect(readFileSync(state, 'utf8')).toBe(second[2]!.snapshot);
    });

    it('rejects invalid snapshots with structured schema errors and leaves the host where it was', async () => {
        const browser = await browserModule(build(app('counter'), 'ts-browser'));
        const instance = browser.createApp();
        instance.start();
        const good = browser.toHex(instance.snapshot()!);
        const cases: [string, string, string][] = [
            ['empty', '', 'transport-truncated:'],
            ['an unknown tag', 'ff', 'transport-tag:'],
            ['truncated', good.slice(0, good.length - 4), 'transport-truncated:'],
            ['trailing bytes', `${good}00`, 'transport-trailing:'],
            ['the wrong shape', '0101', 'shape:'],
            // A record whose entry carries an enum where an integer belongs.
            ['the wrong field type', '050100000005000000636f756e74060100000030', 'type:count'],
        ];
        for (const [name, hex, message] of cases) {
            const frame = instance.restore(browser.fromHex(hex));
            expect([name, frame.status]).toEqual([name, 1]);
            expect([name, frame.message.startsWith(message)]).toEqual([name, true]);
            expect(frame.snapshot).toBe('');
        }
        expect(browser.toHex(instance.snapshot()!)).toBe(good);
    });

    it('lets a snapshot from one application be refused by another', async () => {
        const counter = await browserModule(build(app('counter'), 'ts-browser'));
        const form = await browserModule(build(app('form'), 'ts-browser'));
        const one = counter.createApp();
        one.start();
        const frame = form.createApp().restore(one.snapshot()!);
        expect(frame.status).toBe(1);
        expect(frame.message).toContain('unknown:count');
        expect(frame.message).toContain('missing:name');
    });
});

// ---------------------------------------------------------------------------------------------
// 6. Changing Model invalidates the generated codecs
// ---------------------------------------------------------------------------------------------

const COUNTER_MODEL = readFileSync(join(appsDir, 'counter/Model.lm'), 'utf8');
const COUNTER_MSG = readFileSync(join(appsDir, 'counter/Msg.lm'), 'utf8');
const COUNTER_MAIN = readFileSync(join(appsDir, 'counter/main.lm'), 'utf8');

/** A counter whose Model text varies. `extra` is what `init` must also provide. */
type Variant = {
    name: string;
    model: string;
    /** The `init` body and the `accepted` helper, which are the only places a field is named. */
    main?: string;
    msg?: string;
};

const initLine = 'fn init() { Model.{count: 0, handled: 0} }';
const acceptedBody = 'Model.{count: count, handled: model.handled + 1}';
const variantMain = (init: string, accepted: string) =>
    COUNTER_MAIN.replace(initLine, `fn init() { ${init} }`).replace(acceptedBody, accepted);

const variants: Variant[] = [
    {
        name: 'a field with a default added',
        model: COUNTER_MODEL.replace(
            'handled: Int = 0,',
            'handled: Int = 0,\n    /// A label.\n    label: String = "n",',
        ),
        main: variantMain(
            'Model.{count: 0, handled: 0, label: "n"}',
            'Model.{count: count, handled: model.handled + 1, label: model.label}',
        ),
    },
    {
        name: 'a field without a default added',
        model: COUNTER_MODEL.replace(
            'handled: Int = 0,',
            'handled: Int = 0,\n    /// Required.\n    extra: Int,',
        ),
        main: variantMain(
            'Model.{count: 0, handled: 0, extra: 1}',
            'Model.{count: count, handled: model.handled + 1, extra: model.extra}',
        ),
    },
    {
        name: 'a field renamed',
        model: COUNTER_MODEL.replace('handled: Int = 0,', 'accepted: Int = 0,'),
        main: variantMain(
            'Model.{count: 0, accepted: 0}',
            'Model.{count: count, accepted: model.accepted + 1}',
        ).replace('${model.handled} handled', '${model.accepted} handled'),
    },
    {
        name: 'a field removed',
        model: COUNTER_MODEL.replace(
            /    \/\/\/ How many messages[^\n]*\n    handled: Int = 0,\n/,
            '',
        ),
        main: variantMain('Model.{count: 0}', 'Model.{count: count}').replace(
            ' (${model.handled} handled)',
            '',
        ),
    },
    {
        name: 'a field type changed',
        model: COUNTER_MODEL.replace('count: Int,', 'count: Bool,'),
        main: variantMain(
            'Model.{count: false, handled: 0}',
            'Model.{count: model.count, handled: model.handled + 1}',
        )
            .replace(
                'Msg.Increment -> accepted(model, model.count + 1)',
                'Msg.Increment -> accepted(model, true)',
            )
            .replace('if model.count == 0 {', 'if false {')
            .replace('accepted(model, model.count - 1)', 'accepted(model, false)')
            .replace(
                'Msg.Double -> accepted(model, model.count * 2)',
                'Msg.Double -> accepted(model, true)',
            )
            .replace('Msg.Reset -> accepted(model, 0)', 'Msg.Reset -> accepted(model, false)')
            .replace('count: ${model.count} (', 'count: (')
            .replace(
                'fn accepted(model: Model, count: Int)',
                'fn accepted(model: Model, count: Bool)',
            ),
    },
    {
        name: 'a default changed',
        model: COUNTER_MODEL.replace('handled: Int = 0,', 'handled: Int = 5,'),
    },
    {
        name: 'a description changed',
        model: COUNTER_MODEL.replace('The current count.', 'The count right now.'),
    },
];

const unrelated: Variant = {
    name: 'a change to view only',
    model: COUNTER_MODEL,
    main: COUNTER_MAIN.replace('Node.Button("reset", Msg.Reset)', 'Node.Button("zero", Msg.Reset)'),
};
const msgChange: Variant = {
    name: 'a Msg case added',
    model: COUNTER_MODEL,
    msg: COUNTER_MSG.replace('    Refuse\n', '    Refuse\n    /// New.\n    Triple\n'),
    main: COUNTER_MAIN.replace(
        'Msg.Refuse -> throw Rejected("refused")',
        'Msg.Triple -> accepted(model, model.count * 3)\n        Msg.Refuse -> throw Rejected("refused")',
    ),
};

const ws = tmp('laminar-phase6-tea-ui-cache-');
cpSync(teaRoot, ws, { recursive: true });
const wsFile = join(ws, 'apps/counter/main.lm');
let emission = 0;

type Emitted = {
    key: string;
    files: Map<string, string>;
    fingerprint: string;
    shapes: Record<string, string>;
};

// Generated output embeds source locations, so build keys are compared within one workspace root:
// the sources are rewritten in place, emitted, and restored.
function emit(target: Target): Emitted {
    const project = prepareProject(request(wsFile, target));
    const artifact = emitArtifact(project, {
        destination: join(ws, `emit-${emission++}`),
        cache: { mode: 'disabled' },
    });
    return {
        key: artifact.assemblyFingerprint,
        files: new Map(artifact.description.files.map((f) => [f.path, f.sha256])),
        fingerprint: project.fingerprints.find((f) => f.id === 'platform-schema')!.fingerprint,
        shapes: Object.fromEntries(project.resolvedSchemas.map((s) => [s.written, s.fingerprint])),
    };
}

function emitWith(variant: Variant, target: Target = 'ts-browser'): Emitted {
    const write = (model: string, main: string, msg: string) => {
        writeFileSync(join(ws, 'apps/counter/Model.lm'), model);
        writeFileSync(join(ws, 'apps/counter/main.lm'), main);
        writeFileSync(join(ws, 'apps/counter/Msg.lm'), msg);
    };
    write(variant.model, variant.main ?? COUNTER_MAIN, variant.msg ?? COUNTER_MSG);
    try {
        return emit(target);
    } finally {
        write(COUNTER_MODEL, COUNTER_MAIN, COUNTER_MSG);
    }
}

const MODEL_FILE = 'host/ts-browser/laminar_generated/schema/model.ts';
const MSG_FILE = 'host/ts-browser/laminar_generated/schema/msg.ts';
const PROGRAM_FILE = 'host/ts-browser/laminar_generated/program.ts';

describe('changing Model invalidates the generated codecs', () => {
    const base = emit('ts-browser');
    const changed = (after: Emitted, path: string) =>
        after.files.get(path) !== base.files.get(path);

    it('resolves a schema for each of Model and Msg, one fingerprint for both', () => {
        expect(Object.keys(base.shapes).sort()).toEqual(['Model', 'Msg']);
        expect(base.fingerprint).toMatch(/^sha256:|^[0-9a-f]+$/);
        expect(base.files.has(MODEL_FILE)).toBe(true);
        expect(base.files.has(MSG_FILE)).toBe(true);
    });

    for (const variant of variants) {
        it(`${variant.name} regenerates the Model codec, the fingerprints and the build key`, () => {
            const after = emitWith(variant);
            expect(after.key).not.toBe(base.key);
            expect(after.fingerprint).not.toBe(base.fingerprint);
            expect(after.shapes.Model).not.toBe(base.shapes.Model);
            expect(changed(after, MODEL_FILE)).toBe(true);
            // Msg did not change: its codec and shape are untouched.
            expect(after.shapes.Msg).toBe(base.shapes.Msg);
            expect(changed(after, MSG_FILE)).toBe(false);
        });
    }

    it('regenerates the lowered program when a field is added (the codec lives in it too)', () => {
        expect(changed(emitWith(variants[0]!), PROGRAM_FILE)).toBe(true);
    });

    it('keeps the Model codec when only the view changes, but not the build key', () => {
        const after = emitWith(unrelated);
        expect(after.shapes).toEqual(base.shapes);
        expect(after.fingerprint).toBe(base.fingerprint);
        expect(changed(after, MODEL_FILE)).toBe(false);
        expect(changed(after, MSG_FILE)).toBe(false);
        expect(changed(after, PROGRAM_FILE)).toBe(true);
        expect(after.key).not.toBe(base.key);
    });

    it('regenerates only the Msg codec when Msg changes', () => {
        const after = emitWith(msgChange);
        expect(after.shapes.Msg).not.toBe(base.shapes.Msg);
        expect(after.shapes.Model).toBe(base.shapes.Model);
        expect(changed(after, MSG_FILE)).toBe(true);
        expect(changed(after, MODEL_FILE)).toBe(false);
        expect(after.fingerprint).not.toBe(base.fingerprint);
    });

    it('invalidates the ts-node build too', () => {
        const before = emit('ts');
        const after = emitWith(variants[0]!, 'ts');
        expect(after.key).not.toBe(before.key);
        const model = 'host/ts/laminar_generated/schema/model.ts';
        expect(before.files.has(model)).toBe(true);
        expect(after.files.get(model)).not.toBe(before.files.get(model));
    });

    it('invalidates linked builds when a host source changes but Laminar output does not', () => {
        const before = emit('ts-browser');
        const host = join(ws, 'platform/host/ts-browser/vdom.ts');
        const original = readFileSync(host, 'utf8');
        appendFileSync(host, '\n// host edit\n');
        try {
            const after = emit('ts-browser');
            expect(after.key).not.toBe(before.key);
            expect(after.fingerprint).toBe(before.fingerprint);
            expect(after.files.get(PROGRAM_FILE)).toBe(before.files.get(PROGRAM_FILE));
        } finally {
            writeFileSync(host, original);
        }
    });
});

describe('what an old snapshot does under a changed Model', () => {
    // The snapshot of {count: 5, handled: 2} written by the unchanged counter.
    const OLD = async () => {
        const browser = await browserModule(build(app('counter'), 'ts-browser'));
        const instance = browser.createApp();
        instance.start();
        for (const tag of ['Increment', 'Increment', 'Double', 'Increment'])
            instance.command({ op: 'send', msg: { tag } });
        // count 5, handled 4
        return { browser, snapshot: instance.snapshot()!, model: { count: '5', handled: '4' } };
    };

    const open = async (variant: Variant) => {
        const root = tmp('laminar-phase6-tea-ui-variant-');
        cpSync(teaRoot, root, { recursive: true });
        writeFileSync(join(root, 'apps/counter/Model.lm'), variant.model);
        writeFileSync(join(root, 'apps/counter/main.lm'), variant.main ?? COUNTER_MAIN);
        const built = build(join(root, 'apps/counter/main.lm'), 'ts-browser', MODES[0]!, {}, false);
        return browserModule(built);
    };
    const byName = (name: string) => variants.find((v) => v.name === name)!;

    it('migrates when the new field has a default, and writes the current shape back', async () => {
        const { snapshot, model } = await OLD();
        const next = await open(byName('a field with a default added'));
        const frame = next.createApp().restore(snapshot);
        expect(frame.status).toBe(0);
        expect(frame.model).toEqual({ ...model, label: 'n' });
        // The re-encoded snapshot is the new canonical one: it carries the new field.
        expect(frame.snapshot.length).toBeGreaterThan(next.toHex(snapshot).length);
    });

    it('refuses a new field without a default, a rename, a removal and a type change', async () => {
        const { snapshot } = await OLD();
        const expected: [string, string[]][] = [
            ['a field without a default added', ['missing:extra']],
            ['a field renamed', ['unknown:handled']],
            ['a field removed', ['unknown:handled']],
            ['a field type changed', ['type:count']],
        ];
        for (const [name, parts] of expected) {
            const next = await open(byName(name));
            const app = next.createApp();
            const frame = app.restore(snapshot);
            expect([name, frame.status]).toEqual([name, 1]);
            for (const part of parts)
                expect([name, frame.message]).toEqual([name, expect.stringContaining(part)]);
            expect(app.snapshot()).toBeUndefined();
        }
    });

    it('applies a changed default only to snapshots that omit the field', async () => {
        const { snapshot } = await OLD();
        const next = await open(byName('a default changed'));
        // The saved snapshot has the field, so its own value wins over the new default.
        expect(next.createApp().restore(snapshot).model).toEqual({ count: '5', handled: '4' });
        // A model given without the field takes the new default.
        expect(
            next.createApp().command({ op: 'restoreModel', model: { count: '1' } }).model,
        ).toEqual({ count: '1', handled: '5' });
    });
});
