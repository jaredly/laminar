// The compile session of `laminar dev` (docs/done/browser-dev-server.md, phase 2): what it
// serves, what it says when a build fails, and what it holds to be an input. test/dev/watch.test.ts
// has the events.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { cpSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
    installProject,
    lockProject,
    packDirectory,
    prepareApplication,
    serializeLockfile,
} from '@/cli/distribution/index.ts';
import { DevSession, type DevSessionOptions } from '@/src/dev/session.ts';
import { prepareProject } from '@/src/platform-project.ts';
import {
    Project,
    bad,
    good,
    programText,
    servedText,
    sharedSession,
    ledgerIn,
    ledgerMain,
    teaUiIn,
    teaUiMain,
    temporaryDirectory,
} from './helpers.ts';

setDefaultTimeout(120_000);

const temporary = temporaryDirectory();
afterAll(() => rmSync(temporary, { recursive: true, force: true }));
const cache = sharedSession();

const open = (project: Project, options: Partial<DevSessionOptions> = {}) =>
    new DevSession({ file: project.path(ledgerMain), session: cache, ...options });

const PROGRAM = 'host/ts-browser/laminar_generated/program.js';

describe('a build', () => {
    it('serves the modules of a product, with the facade as its program, at the paths of its dist/', async () => {
        const build = good(
            new DevSession({ file: teaUiIn(temporary).path(teaUiMain), session: cache }).rebuild(),
        );
        expect(build.generation).toBe(1);
        expect(build.scope).toBe('all');
        expect(build.page).toBe('host/ts-browser/index.html');
        expect(build.entry).toBe('host/ts-browser/index.js');
        expect([...build.files.keys()].sort()).toEqual([
            '@laminar/gen/1.js',
            'host/ts-browser/dom.js',
            'host/ts-browser/index.html',
            'host/ts-browser/index.js',
            'host/ts-browser/laminar_generated/bindings.js',
            'host/ts-browser/laminar_generated/dev-session.js',
            'host/ts-browser/laminar_generated/errors.js',
            'host/ts-browser/laminar_generated/hot-runtime.js',
            'host/ts-browser/laminar_generated/open-table.js',
            PROGRAM,
            'host/ts-browser/laminar_generated/resource-limits.js',
            'host/ts-browser/laminar_generated/runtime.js',
            'host/ts-browser/laminar_generated/scalars.js',
            'host/ts-browser/laminar_generated/schema/model.js',
            'host/ts-browser/laminar_generated/schema/msg.js',
            'host/ts-browser/laminar_generated/structural-hash.js',
            'host/ts-browser/vdom.js',
            'host/ts-browser/view.js',
        ]);
        expect(build.files.get(PROGRAM)!.type).toStartWith('text/javascript');

        // Every import is served, and the program runs.
        const out = new Project(join(temporary, 'served'));
        for (const path of build.files.keys()) {
            const code = servedText(build, path);
            out.write(path, code);
            if (!path.endsWith('.js')) continue;
            for (const { path: target } of new Bun.Transpiler({ loader: 'js' }).scanImports(code))
                expect([...build.files.keys()]).toContain(join(dirname(path), target));
        }
        out.write('package.json', '{"type":"module"}');
        const program = (await import(out.path(PROGRAM))).createProgram({});
        const step = program.platformStart();
        expect(JSON.stringify(step)).toContain('count: 0 (0 handled)');
        const { session } = await import(
            out.path('host/ts-browser/laminar_generated/dev-session.js')
        );
        const { swapKey } = build;
        expect(session).toMatchObject({ server: expect.any(String), generation: 1, swapKey });
    });

    it('does as little again as it can, and says whether only Laminar code changed', () => {
        const project = ledgerIn(temporary);
        const session = open(project);
        const first = good(session.rebuild());
        project.edit(ledgerMain, ' over $', ' OVER $');
        const second = good(session.rebuild());
        expect(second.generation).toBe(2);
        expect(second.scope).toBe('program');
        expect(programText(second)).toContain(' OVER ');
        expect(programText(first)).not.toContain(' OVER ');
        expect(session.last).toBe(second);

        // The platform's own Laminar code is no different, its contract included.
        project.edit('platform/entry.lm', '// Foreign startup', '// The foreign startup');
        project.edit('platform/platform.lm', '[Host, Driver]', '[Driver, Host]');
        expect(good(session.rebuild()).scope).toBe('program');
        project.write('platform/platform.json', project.read('platform/platform.json') + '\n\n');
        expect(good(session.rebuild()).scope).toBe('program');

        project.edit(
            'platform/host/ts-browser/host.ts',
            '\n',
            '\nexport const added: number = 1;\n',
        );
        const host = good(session.rebuild());
        expect(host.scope).toBe('all');
        expect(servedText(host, 'host/ts-browser/host.js')).toContain('added = 1');
        project.edit(
            'platform/platform.json',
            '"ts-browser": {',
            '"ts-browser": {\n            "assembly": { "entry": "host.ts" },',
        );
        const entry = good(session.rebuild());
        expect(entry.scope).toBe('all');
        expect(entry.entry).toBe('host/ts-browser/host.js');
    });

    it('is compared with the last good one, not with one that failed', () => {
        const project = ledgerIn(temporary);
        const session = open(project);
        good(session.rebuild());
        project.edit('platform/host/ts-browser/host.ts', '\n', '\nexport const added = 1;\n');
        project.edit(ledgerMain, ' over $', ' over ${1 + "x"} $');
        bad(session.rebuild());
        project.edit(ledgerMain, ' over ${1 + "x"} $', ' over $');
        expect(good(session.rebuild())).toMatchObject({ generation: 2, scope: 'all' });
    });
});

describe('the swap key', () => {
    it('is kept by edits of code, and by nothing that a swap would leave out', () => {
        const project = ledgerIn(temporary);
        const session = open(project);
        const keyAfter = (edit: () => void): string => {
            edit();
            const { swapKey, unswappable } = good(session.rebuild());
            expect(unswappable).toBeUndefined();
            return swapKey!;
        };
        const key = keyAfter(() => {});
        expect(keyAfter(() => project.edit(ledgerMain, ' over $', ' OVER $'))).toBe(key);

        // The host, and then the host as it was.
        const host = 'platform/host/ts-browser/host.ts';
        const text = project.read(host);
        const hostKey = keyAfter(() => project.write(host, `${text}\nexport const added = 1;\n`));
        expect(hostKey).not.toBe(key);
        expect(keyAfter(() => project.edit(ledgerMain, ' OVER $', ' Over $'))).toBe(hostKey);
        expect(keyAfter(() => project.write(host, text))).toBe(key);

        // A type that the host holds.
        const state = keyAfter(() =>
            project.edit('apps/ledger/State.lm', 'State = {', 'State = { extra: Int = 5,'),
        );
        expect(state).not.toBe(key);
    });

    it('is new for every build of a program that it does not understand', () => {
        const session = open(ledgerIn(temporary), {
            prepare: (request) => {
                const project = prepareProject(request);
                const validate = () => {
                    const validated = project.validate();
                    if (!validated.ok) return validated;
                    const { program } = validated.value;
                    // The key looks for the types that a signature names; printing does not.
                    const value = {
                        ...validated.value,
                        program: { ...program, nominalTypes: [] },
                    };
                    return { ...validated, value };
                };
                return { ...project, validate };
            },
        });
        const first = good(session.rebuild());
        const second = good(session.rebuild());
        expect(first.unswappable).toContain('The layout of the type');
        expect(second.unswappable).toBe(first.unswappable);
        expect(first.swapKey).toBeString();
        expect(second.swapKey).toBeString();
        expect(second.swapKey).not.toBe(first.swapKey);
    });
});

describe('a build that fails', () => {
    it('reports a type error as plain text and keeps the last good build', () => {
        const project = ledgerIn(temporary);
        const session = open(project);
        const build = good(session.rebuild());
        project.edit(ledgerMain, 'state.entries + 1', 'state.entries + "one"');
        const diagnostics = bad(session.rebuild());
        expect(diagnostics).toContain('main.lm:');
        expect(diagnostics).toContain('"one"');
        expect(diagnostics).not.toContain('\x1b');
        expect(session.last).toBe(build);
        project.edit(ledgerMain, '"one"', '2');
        expect(good(session.rebuild()).generation).toBe(2);
    });

    it('still knows every input of the build before it', () => {
        const project = ledgerIn(temporary);
        const session = open(project);
        good(session.rebuild());
        const before = session.inputs.map((input) => input.path);
        project.write(ledgerMain, 'app { pf: platform');
        bad(session.rebuild());
        const after = session.inputs.map((input) => input.path);
        expect(after).toEqual(expect.arrayContaining(before));
        // An input this build never reached, changed since: one build sees it, and is enough.
        expect(session.stale()).toBe(false);
        project.edit('platform/host/ts-browser/host.ts', '\n', '\n// changed\n');
        expect(session.stale()).toBe(true);
        bad(session.rebuild());
        expect(session.stale()).toBe(false);
    });

    it('waits for the file of a failed import', () => {
        const project = ledgerIn(temporary);
        const session = open(project);
        project.edit(ledgerMain, 'import ./State', 'import ./State\nimport ./parts/Extra');
        expect(bad(session.rebuild())).toContain('parts/Extra');
        expect(session.stale()).toBe(false);
        project.write('apps/ledger/parts/Extra.lm', 'type Extra = {}\n');
        expect(session.stale()).toBe(true);
        expect(good(session.rebuild()).generation).toBe(1);
        // It is an input like any other from now on.
        project.write('apps/ledger/parts/Extra.lm', 'type Extra = {}\n// more\n');
        expect(session.stale()).toBe(true);
    });

    it('says where the syntax of a host module is wrong', () => {
        const project = ledgerIn(temporary);
        const session = open(project);
        const view = 'platform/host/ts-browser/host.ts';
        project.write(view, `${project.read(view)}\nconst é = "é"; let x = ;\n`);
        const diagnostics = bad(session.rebuild());
        expect(diagnostics).toContain('host/ts-browser/host.ts:');
        expect(diagnostics).toContain('let x = ;');
        project.edit(view, 'let x = ;', 'let x = 1;');
        good(session.rebuild());
    });

    it('names a declared module that is not there', () => {
        const project = ledgerIn(temporary);
        const [entry, other] = ['index.ts', 'other.ts'].map((name) =>
            project.path(`platform/host/ts-browser/${name}`),
        ) as [string, string];
        renameSync(entry, other);
        const session = open(project);
        expect(bad(session.rebuild())).toContain('host/ts-browser/index.ts not found');
        expect(session.stale()).toBe(false);
        renameSync(other, entry);
        expect(session.stale()).toBe(true);
        good(session.rebuild());
        // The same, where the manifest names the module.
        project.edit(
            'platform/platform.json',
            '"ts-browser": {',
            '"ts-browser": {\n            "assembly": { "entry": "main.ts" },',
        );
        expect(bad(session.rebuild())).toContain(
            'TypeScript entry "host/ts-browser/main.ts" is not in the declared host module',
        );
    });

    it('refuses a platform with no browser adapter', () => {
        const project = ledgerIn(temporary);
        const manifest = JSON.parse(project.read('platform/platform.json'));
        delete manifest.adapters['ts-browser'];
        project.write('platform/platform.json', JSON.stringify(manifest));
        const diagnostics = bad(open(project).rebuild());
        expect(diagnostics).toContain('ts-browser');
        expect(diagnostics).toContain('adapter');
    });

    it('is a result too where the application or its platform is not there', () => {
        const project = ledgerIn(temporary);
        const session = open(project);
        renameSync(project.path('platform'), project.path('elsewhere'));
        expect(bad(session.rebuild())).toContain('Platform directory ../../platform');
        renameSync(project.path('elsewhere'), project.path('platform'));
        expect(session.stale()).toBe(true);
        good(session.rebuild());
        const main = project.read(ledgerMain);
        rmSync(project.path(ledgerMain));
        expect(bad(session.rebuild())).toContain('Cannot read application');
        project.write(ledgerMain, main);
        expect(session.stale()).toBe(true);
        good(session.rebuild());
    });
});

describe('inputs', () => {
    const inputs = [
        ledgerMain,
        'apps/ledger/State.lm',
        'platform/Driver.lm',
        'platform/entry.lm',
        'platform/platform.lm',
        'platform/platform.json',
        'platform/host/ts-browser/index.ts',
        'platform/host/ts-browser/new/file.ts',
    ];
    it('are all that a build reads, and by content', () => {
        const project = ledgerIn(temporary);
        const session = open(project);
        expect(session.stale()).toBe(true);
        good(session.rebuild());
        for (const input of inputs) {
            expect(session.stale(), input).toBe(false);
            const text = input.includes('/new/') ? undefined : project.read(input);
            project.write(input, `${text} `);
            expect(session.stale(), input).toBe(true);
            if (text === undefined) rmSync(dirname(project.path(input)), { recursive: true });
            else project.write(input, text);
        }
        expect(session.stale()).toBe(false);
    });

    it('do not include what a build or an editor writes beside them', () => {
        const project = ledgerIn(temporary);
        const session = open(project);
        good(session.rebuild());
        project.write('platform/laminar_generated/program.ts', 'export {};');
        project.write('platform/host/ts-browser/laminar_generated/program.ts', 'export {};');
        const nestedMirror = 'platform/host/ts-browser/nested/laminar_generated';
        project.write(`${nestedMirror}/program.ts`, 'This is not a host input.');
        symlinkSync('missing', project.path(`${nestedMirror}/unused.ts`));
        for (const name of ['.host.ts.swp', 'host.ts~', '4913', 'host.ts.12.0.tmp'])
            project.write(`platform/host/ts-browser/${name}`, 'x');
        // As Emacs locks a file: a link to nowhere, which a tree otherwise may not have.
        symlinkSync('nobody@nowhere:1', project.path('platform/host/ts-browser/.#host.ts'));
        expect(session.stale()).toBe(false);
        expect(good(session.rebuild()).scope).toBe('program');
    });

    it('are those the build saw, if one is edited while it runs', () => {
        const project = ledgerIn(temporary);
        let during = () => project.edit(ledgerMain, ' over $', ' OVER $');
        const session = open(project, {
            prepare: (request) => {
                const prepared = prepareProject(request);
                during();
                return prepared;
            },
        });
        const build = good(session.rebuild());
        expect(programText(build)).not.toContain(' OVER ');
        expect(session.stale()).toBe(true);
        during = () => {};
        expect(programText(good(session.rebuild()))).toContain(' OVER ');
        expect(session.stale()).toBe(false);
    });
});

describe('the page', () => {
    const PAGE = 'host/ts-browser/start.html';
    const declare = (project: Project) =>
        project.edit(
            'platform/platform.json',
            '"ts-browser": {',
            '"ts-browser": {\n            "assembly": { "page": "start.html" },',
        );

    it('is the one the platform declares', () => {
        const project = ledgerIn(temporary);
        declare(project);
        const session = open(project);
        expect(bad(session.rebuild())).toContain(`TypeScript page "${PAGE}" is not in`);
        project.write(`platform/${PAGE}`, '<!doctype html><p>platform</p>');
        const build = good(session.rebuild());
        expect(build.page).toBe(PAGE);
        expect(build.files.get(PAGE)!.type).toStartWith('text/html');
        expect(servedText(build, PAGE)).toContain('platform');
        project.write(`platform/${PAGE}`, '<!doctype html><p>changed</p>');
        expect(session.stale()).toBe(true);
        expect(good(session.rebuild()).scope).toBe('all');
    });

    it('may be replaced by a file from anywhere, at the same path', () => {
        const project = ledgerIn(temporary);
        const page = project.path('pages/mine.html');
        const session = open(project, { page });
        expect(bad(session.rebuild())).toContain(`Cannot read page ${page}`);
        project.write('pages/mine.html', '<p>mine</p>');
        expect(session.stale()).toBe(true);
        const build = good(session.rebuild());
        expect(build.page).toBe('host/ts-browser/mine.html');
        expect(servedText(build, build.page!)).toBe('<p>mine</p>');
        declare(project);
        expect(good(session.rebuild()).page).toBe(PAGE);
        project.write('pages/mine.html', '<p>ours</p>');
        expect(session.stale()).toBe(true);
        const changed = good(session.rebuild());
        expect(changed.scope).toBe('all');
        expect(servedText(changed, PAGE)).toBe('<p>ours</p>');
    });
});

it('builds a program of the default platform, which has a page', () => {
    const project = new Project(join(temporary, 'headerless'));
    project.write('hello.lm', 'import ./Greeting\nConsole.print(Greeting.text())\n');
    project.write(
        'Greeting.lm',
        'type Greeting = {}\nimpl Greeting { fn text() { "hi there" } }\n',
    );
    const session = new DevSession({ file: project.path('hello.lm'), session: cache });
    const build = good(session.rebuild());
    expect(build.page).toBe('host/ts-browser/index.html');
    expect(build.files.has(build.entry)).toBe(true);
    // It is of ABI 1, which has no generations.
    expect(build.swapKey).toBeUndefined();
    expect([...build.files.keys()].filter((path) => /@laminar|dev-session/.test(path))).toEqual([]);
    expect(programText(build)).toContain('hi there');
    project.edit('Greeting.lm', 'hi there', 'goodbye');
    expect(session.stale()).toBe(true);
    const next = good(session.rebuild());
    expect(next.scope).toBe('program');
    expect(programText(next)).toContain('goodbye');
});

it('takes the packages a platform uses as inputs, whether or not they are there', () => {
    const project = ledgerIn(temporary);
    const session = open(project);
    good(session.rebuild());
    const contract = project.read('platform/platform.lm');
    const uses = 'uses {\n    words: "../words" [Words]\n}\nrequires {';
    project.write('platform/platform.lm', contract.replace('requires {', uses));
    bad(session.rebuild());
    expect(session.stale()).toBe(false);

    project.write('words/platform.lm', 'platform "local:words"\nrequires {}\nexposes [Words]\n');
    project.write(
        'words/platform.json',
        JSON.stringify({
            schemaVersion: 2,
            id: 'local:words',
            modules: ['Words'],
            adapters: {},
        }),
    );
    project.write('words/Words.lm', 'type Words = {}\nimpl Words { fn total() { "total" } }\n');
    expect(session.stale()).toBe(true);
    good(session.rebuild());
    for (const file of ['platform.lm', 'platform.json', 'Words.lm']) {
        expect(session.stale()).toBe(false);
        project.write(`words/${file}`, `${project.read(`words/${file}`)}\n`);
        expect(session.stale()).toBe(true);
        good(session.rebuild());
    }
});

it('builds an application whose packages a lockfile mounts', async () => {
    const project = ledgerIn(temporary);
    // The platform and a library as bundles, and an application that has nothing else.
    const bundle = (source: string, manifest: object) => {
        project.write(`${source}/laminar-package.json`, JSON.stringify(manifest));
        writeFileSync(project.path(`${source}.lmb`), packDirectory(project.path(source)));
    };
    const platform = { id: 'local:keeper', version: '1.0.0' };
    const library = { id: 'acme/words', version: '1.0.0' };
    bundle('platform', { schemaVersion: 1, ...platform, kind: 'platform' });
    project.write('words/Words.lm', 'type Words = {}\nimpl Words { fn total() { "total" } }\n');
    bundle('words', { schemaVersion: 1, ...library, kind: 'library' });
    mkdirSync(project.path('locked'));
    cpSync(project.path('apps/ledger'), project.path('locked'), { recursive: true });
    project.edit('locked/main.lm', '../../platform', './laminar_modules/platform');
    project.edit('locked/main.lm', 'import ./State', 'import ./State\nimport deps/words/Words');
    project.edit('locked/main.lm', '} over $', '} ${Words.total()} $');
    const session = new DevSession({
        file: project.path('locked/main.lm'),
        session: cache,
        prepare: prepareApplication,
    });
    bad(session.rebuild());

    project.write(
        'locked/laminar.json',
        JSON.stringify({
            schemaVersion: 1,
            platform,
            dependencies: { words: library },
            sources: {
                'local:keeper@1.0.0': project.path('platform.lmb'),
                'acme/words@1.0.0': project.path('words.lmb'),
            },
        }),
    );
    const options = { cacheDirectory: project.path('blobs') };
    const { lock } = await lockProject(project.path('locked'), options);
    project.write('locked/laminar.lock.json', serializeLockfile(lock));
    expect(session.stale()).toBe(true);
    // Locked and not yet installed.
    expect(bad(session.rebuild())).toContain('distribution/');
    await installProject(project.path('locked'), options);
    expect(session.stale()).toBe(true);
    const build = good(session.rebuild());
    expect(programText(build)).toContain('total');
    expect(build.files.has(build.entry)).toBe(true);
    project.edit('locked/main.lm', '{state.name}: $', '{state.name} = $');
    expect(session.stale()).toBe(true);
    expect(good(session.rebuild()).scope).toBe('program');
});
