// The watcher of `laminar dev` (docs/plans/browser-dev-server.md, phase 2). Nothing here sleeps to
// let something happen: a test waits for the next result, or for the watcher to have looked.
import { afterAll, afterEach, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DevSession, type DevSessionOptions, type DevResult } from '@/src/dev/session.ts';
import { watch } from '@/src/dev/watch.ts';
import {
    Project,
    bad,
    good,
    servedText,
    sharedSession,
    ledgerIn,
    ledgerMain,
    temporaryDirectory,
} from './helpers.ts';

setDefaultTimeout(120_000);

const temporary = temporaryDirectory();
afterAll(() => rmSync(temporary, { recursive: true, force: true }));
const cache = sharedSession();

const open: { close(): void }[] = [];
afterEach(() => {
    for (const watcher of open.splice(0)) watcher.close();
});

/** Values as they come, for a test that waits for the next one. */
class Queue<T> {
    #values: T[] = [];
    #waiting: ((value: T) => void) | undefined;
    push(value: T): void {
        const waiting = this.#waiting;
        this.#waiting = undefined;
        if (waiting) waiting(value);
        else this.#values.push(value);
    }
    get size(): number {
        return this.#values.length;
    }
    clear(): void {
        this.#values = [];
    }
    next(what: string): Promise<T> {
        if (this.#values.length) return Promise.resolve(this.#values.shift()!);
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`No ${what} in 60 s`)), 60_000);
            this.#waiting = (value) => (clearTimeout(timer), resolve(value));
        });
    }
}

/** Tells of each time the watcher compares the inputs. */
class ObservedSession extends DevSession {
    readonly looks = new Queue<boolean>();
    builds = 0;
    duringBuild: () => void = () => {};
    override stale(): boolean {
        const stale = super.stale();
        this.looks.push(stale);
        return stale;
    }
    override rebuild(): DevResult {
        this.builds++;
        const result = super.rebuild();
        const during = this.duringBuild;
        this.duringBuild = () => {};
        during();
        return result;
    }
}

/** Watches the application, and has had its first result. */
async function start(project: Project, options: Partial<DevSessionOptions> = {}) {
    const session = new ObservedSession({
        file: project.path(ledgerMain),
        session: cache,
        ...options,
    });
    const results = new Queue<DevResult>();
    open.push(watch(session, { onResult: (result) => results.push(result), debounceMs: 30 }));
    const first = await results.next('first result');
    /** The next result, which must be of what is on disk now, and of nothing since. */
    const next = async () => {
        const result = await results.next('result');
        // One event may be seen after the build it caused, and then it causes nothing.
        expect(session.stale()).toBe(false);
        expect(results.size).toBe(0);
        return result;
    };
    return { session, first, results, next };
}

const program = (result: DevResult) => servedText(good(result), 'laminar_generated/program.js');

it('builds for the entry, a dependency, a platform module and a host file', async () => {
    const project = ledgerIn(temporary);
    const { first, next } = await start(project);
    expect(good(first).generation).toBe(1);
    project.edit(ledgerMain, ' over $', ' OVER $');
    expect(program(await next())).toContain(' OVER ');
    project.edit('apps/ledger/State.lm', 'name: String,', 'name: String, extra: Int = 5,');
    expect(program(await next())).toContain('extra');
    project.edit('platform/Driver.lm', '\n', '\n// changed\n');
    expect(good(await next()).scope).toBe('program');
    project.write('platform/host/ts-browser/deep/er/new.ts', 'export const n: number = 1;');
    const added = good(await next());
    expect(added.scope).toBe('all');
    expect(added.files.has('host/ts-browser/deep/er/new.js')).toBe(true);
    // A directory that did not exist when the watching began.
    project.write('platform/host/ts-browser/deep/er/new.ts', 'export const n: number = 2;');
    const changed = good(await next());
    expect(servedText(changed, 'host/ts-browser/deep/er/new.js')).toContain('n = 2');
    expect(changed.generation).toBe(6);
});

it('reports a broken edit, and its fix', async () => {
    const project = ledgerIn(temporary);
    const { session, next } = await start(project);
    project.edit(ledgerMain, 'state.entries + 1', 'state.entries + "one"');
    expect(bad(await next())).toContain('main.lm:');
    expect(session.last!.generation).toBe(1);
    project.edit(ledgerMain, '"one"', '1');
    expect(good(await next()).generation).toBe(2);
});

it('sees a missing import appear, in a directory that did not exist either', async () => {
    const project = ledgerIn(temporary);
    const { next } = await start(project);
    project.edit(ledgerMain, 'import ./State', 'import ./State\nimport ./more/parts/Extra');
    expect(bad(await next())).toContain('Extra');
    // One level at a time, each of which the watcher has to follow.
    mkdirSync(project.path('apps/ledger/more'));
    mkdirSync(project.path('apps/ledger/more/parts'));
    project.write('apps/ledger/more/parts/Extra.lm', 'type Extra := {}\n');
    expect(good(await next()).generation).toBe(2);
});

it('sees a file replaced by a rename', async () => {
    const project = ledgerIn(temporary);
    const { next } = await start(project);
    for (const text of [' above ', ' under ']) {
        const changed = project.read(ledgerMain).replace(/ \w+ (?=\$\{state.entries)/, text);
        project.write('apps/ledger/.main.lm.tmp', changed);
        renameSync(project.path('apps/ledger/.main.lm.tmp'), project.path(ledgerMain));
        expect(program(await next())).toContain(text);
    }
});

it('sees a directory replaced by another of the same name', async () => {
    const project = ledgerIn(temporary);
    const { next } = await start(project);
    const main = project.read(ledgerMain);
    const state = project.read('apps/ledger/State.lm');
    // As a checkout of another branch does. Both the old and the new one are complete.
    project.write('incoming/main.lm', main.replace(' over ', ' moved '));
    project.write('incoming/State.lm', state);
    renameSync(project.path('apps/ledger'), project.path('outgoing'));
    renameSync(project.path('incoming'), project.path('apps/ledger'));
    expect(program(await next())).toContain(' moved ');
    project.edit(ledgerMain, ' moved ', ' edited ');
    expect(program(await next())).toContain(' edited ');
    rmSync(project.path('apps/ledger'), { recursive: true });
    expect(bad(await next())).toContain('Cannot read application');
    project.write('apps/ledger/State.lm', state);
    project.write(ledgerMain, main);
    good(await next());
});

it('makes one build of a burst of edits, and one of all the edits during a build', async () => {
    const project = ledgerIn(temporary);
    const { session, next, results } = await start(project);
    const label = (n: number) =>
        project.write(ledgerMain, project.read(ledgerMain).replace(/ over\d* /, ` over${n} `));
    for (let n = 1; n <= 10; n++) label(n);
    session.duringBuild = () => {
        for (let n = 11; n <= 20; n++) label(n);
    };
    expect(program(await results.next('result'))).toContain(' over10 ');
    expect(program(await next())).toContain(' over20 ');
    expect(session.builds).toBe(3);
});

it('does not build for a save that changes nothing, or for what a build writes', async () => {
    const project = ledgerIn(temporary);
    const { session, next } = await start(project);
    // The first result is given after the watcher has looked for the last time.
    session.looks.clear();
    project.write('platform/laminar_generated/program.ts', 'export {};');
    project.write('platform/host/ts-browser/.host.ts.swp', 'x');
    project.write(ledgerMain, project.read(ledgerMain));
    expect(await session.looks.next('look')).toBe(false);
    expect(session.builds).toBe(1);
    project.edit(ledgerMain, ' over $', ' OVER $');
    expect(good(await next()).generation).toBe(2);
});

it('watches a page from elsewhere, and through a symlink to the project', async () => {
    const project = ledgerIn(temporary);
    const elsewhere = new Project(join(temporaryIn('page'), 'pages'));
    elsewhere.write('mine.html', '<p>1</p>');
    const link = join(temporaryIn('link'), 'project');
    symlinkSync(project.root, link);
    const { next } = await start(project, {
        file: join(link, ledgerMain),
        page: elsewhere.path('mine.html'),
    });
    elsewhere.write('mine.html', '<p>2</p>');
    const build = good(await next());
    expect(build.scope).toBe('all');
    expect(servedText(build, build.page!)).toBe('<p>2</p>');
    project.edit(ledgerMain, ' over $', ' OVER $');
    expect(program(await next())).toContain(' OVER ');
});

function temporaryIn(name: string): string {
    const directory = join(temporary, name);
    mkdirSync(directory, { recursive: true });
    return directory;
}

it('is silent once closed, and keeps no process alive', async () => {
    const project = new Project(join(temporary, 'closing'));
    project.write('hello.lm', '"hello"\n');
    const module = (name: string) => JSON.stringify(join(import.meta.dir, '../../src/dev', name));
    // It closes in the middle of an edit's debounce, so a pending timer would show too.
    writeFileSync(
        project.path('script.ts'),
        `import { writeFileSync } from 'node:fs';
import { DevSession } from ${module('session.ts')};
import { watch } from ${module('watch.ts')};
const file = ${JSON.stringify(project.path('hello.lm'))};
const watcher = watch(new DevSession({ file }), {
    onResult(result) {
        console.log(result.ok);
        writeFileSync(file, '"edited"');
        setImmediate(() => watcher.close());
    },
});
`,
    );
    const child = Bun.spawn([process.execPath, project.path('script.ts')], {
        cwd: join(import.meta.dir, '../..'),
        stderr: 'inherit',
        timeout: 60_000,
    });
    expect(await new Response(child.stdout).text()).toBe('true\n');
    expect(await child.exited).toBe(0);
    expect(child.signalCode).toBeNull();
});
