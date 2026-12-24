// The host type check and the mirror of `laminar dev` (docs/plans/browser-dev-server.md, phase 8):
// the checker's runs and their results, what a page is told, and what is written into the platform
// package. The checker is tested with a stand-in `tsc` where a run must hang or start; the server
// tests use the pinned compiler on a copy of tea-ui. Waits are for a message or a file, never a time.
import { afterAll, afterEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHostChecker, type HostChecker, type HostTypeResult } from '@/src/dev/host-check.ts';
import { mirrorBuild } from '@/src/dev/mirror.ts';
import type { DevMessage } from '@/src/dev/protocol.ts';
import { startDevServer, type DevServer } from '@/src/dev/server.ts';
import { DevSession, type DevBuild, type SourceFile } from '@/src/dev/session.ts';
import { emitArtifact, emitProject, prepareProject } from '@/src/platform-project.ts';
import { sharedSession, teaUiIn, teaUiMain, temporaryDirectory } from './helpers.ts';

setDefaultTimeout(120_000);

const temporary = temporaryDirectory();
const cache = sharedSession();
const servers: DevServer[] = [];
const checkers: HostChecker[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.close();
    for (const server of servers.splice(0)) await server.close();
    for (const checker of checkers.splice(0)) await checker.close();
});
afterAll(() => rmSync(temporary, { recursive: true, force: true }));

/** Polls until `read` has a value. The condition is in this process, so no time is fixed. */
async function until<T>(read: () => T | undefined, what: string): Promise<T> {
    const deadline = Date.now() + 60_000;
    for (;;) {
        const value = read();
        if (value !== undefined) return value;
        if (Date.now() > deadline) throw new Error(`Never came: ${what}`);
        await Bun.sleep(5);
    }
}

const HOST = 'platform/host/ts-browser/index.ts';
const CLEAN_HOST = 'export const answer: number = 42;\n';
const BROKEN_HOST = "export const answer: number = 'forty-two';\n";

/** A stand-in for `tsc`. It records each run in `log` and hangs when the check has `hang.ts`. */
let fakeCount = 0;
function fakeTsc(log: string): string {
    const script = join(temporary, `fake-tsc-${fakeCount++}.mjs`);
    writeFileSync(
        script,
        `import { appendFileSync, existsSync } from 'node:fs';
appendFileSync(${JSON.stringify(log)}, process.pid + ' ' + process.cwd() + '\\n');
if (existsSync('hang.ts')) setInterval(() => {}, 1000);
`,
    );
    return script;
}

/** A build as the checker reads it: sources, a generation and the package they are in. */
function fakeBuild(root: string, generation: number, sources: SourceFile[]): DevBuild {
    return { generation, sources, project: { packageRoot: root } } as unknown as DevBuild;
}

const source = (path: string, text: string): SourceFile => ({ path, text });

describe('the host checker', () => {
    it('reports an error with the path it has in the platform package', async () => {
        const root = join(temporary, 'checker-real');
        mkdirSync(root, { recursive: true });
        const results: HostTypeResult[] = [];
        const checker = createHostChecker({ report: (r) => results.push(r), log: () => {} });
        checkers.push(checker);
        checker.check(fakeBuild(root, 1, [source('host/index.ts', BROKEN_HOST)]));
        const first = await until(() => results[0], 'a result');
        expect(first.generation).toBe(1);
        expect(first.diagnostics).toContain(`${join(root, 'host/index.ts')}:1:`);
        expect(first.diagnostics).toContain('error TS2322');
        expect(first.diagnostics).not.toContain('laminar-dev-check');

        checker.check(fakeBuild(root, 2, [source('host/index.ts', CLEAN_HOST)]));
        expect(await until(() => results[1], 'a second result')).toEqual({
            generation: 2,
            diagnostics: null,
        });
    });

    it('starts no run for sources it has already checked', async () => {
        const root = join(temporary, 'checker-same');
        mkdirSync(root, { recursive: true });
        const log = join(temporary, 'same.log');
        const results: HostTypeResult[] = [];
        const checker = createHostChecker({
            report: (r) => results.push(r),
            log: () => {},
            command: [process.execPath, fakeTsc(log)],
        });
        checkers.push(checker);
        const sources = [source('host/index.ts', CLEAN_HOST)];
        checker.check(fakeBuild(root, 1, sources));
        await until(() => results[0], 'the first result');
        // A build that changed only Laminar code has the same sources, and so starts nothing.
        checker.check(fakeBuild(root, 2, sources));
        expect(checker.started).toBe(1);
        checker.check(fakeBuild(root, 3, [source('host/index.ts', BROKEN_HOST)]));
        expect(checker.started).toBe(2);
        await until(() => results[1], 'the result for the changed sources');
        expect(results.map((r) => r.generation)).toEqual([1, 3]);
    });

    it('drops the result of a check that a later build superseded', async () => {
        const root = join(temporary, 'checker-supersede');
        mkdirSync(root, { recursive: true });
        const results: HostTypeResult[] = [];
        const logs: string[] = [];
        const checker = createHostChecker({
            report: (r) => results.push(r),
            log: (line) => logs.push(line),
            command: [process.execPath, fakeTsc(join(temporary, 'supersede.log'))],
        });
        checkers.push(checker);
        checker.check(
            fakeBuild(root, 1, [source('host/index.ts', CLEAN_HOST), source('hang.ts', '')]),
        );
        checker.check(fakeBuild(root, 2, [source('host/index.ts', CLEAN_HOST)]));
        expect(await until(() => results[0], 'the newer result')).toEqual({
            generation: 2,
            diagnostics: null,
        });
        // The first run was killed, which is no failure and no result.
        expect(results).toHaveLength(1);
        expect(logs).toEqual([]);
    });

    it('close kills a running check and removes its temporary directory', async () => {
        const root = join(temporary, 'checker-close');
        mkdirSync(root, { recursive: true });
        const log = join(temporary, 'close.log');
        const results: HostTypeResult[] = [];
        const checker = createHostChecker({
            report: (r) => results.push(r),
            log: () => {},
            command: [process.execPath, fakeTsc(log)],
        });
        checker.check(fakeBuild(root, 1, [source('hang.ts', '')]));
        // The stand-in writes its pid and working directory as it starts.
        const line = await until(
            () => (existsSync(log) ? readFileSync(log, 'utf8').trim() : undefined),
            'the run to start',
        );
        const [pid, directory] = [Number(line.split(' ')[0]), line.slice(line.indexOf(' ') + 1)];
        expect(() => process.kill(pid, 0)).not.toThrow();
        expect(existsSync(directory)).toBe(true);

        await checker.close();
        expect(() => process.kill(pid, 0)).toThrow();
        expect(existsSync(dirname(directory))).toBe(false);
        expect(results).toEqual([]);
    });

    it('logs once, and stays harmless, when the sources cannot be written', async () => {
        const logs: string[] = [];
        const checker = createHostChecker({
            report: () => expect.unreachable(),
            log: (line) => logs.push(line),
        });
        checkers.push(checker);
        // A file where a directory has to be.
        const sources = [source('host', ''), source('host/index.ts', CLEAN_HOST)];
        checker.check(fakeBuild(temporary, 1, sources));
        checker.check(fakeBuild(temporary, 2, sources));
        expect(logs).toHaveLength(1);
        expect(checker.started).toBe(0);
        await checker.close();
    });

    it('logs once, and stays harmless, when tsc cannot be run', async () => {
        const root = join(temporary, 'checker-missing');
        mkdirSync(root, { recursive: true });
        const logs: string[] = [];
        const results: HostTypeResult[] = [];
        const checker = createHostChecker({
            report: (r) => results.push(r),
            log: (line) => logs.push(line),
            command: ['/nonexistent/laminar-tsc'],
        });
        checkers.push(checker);
        checker.check(fakeBuild(root, 1, [source('host/index.ts', CLEAN_HOST)]));
        checker.check(fakeBuild(root, 2, [source('host/index.ts', BROKEN_HOST)]));
        await until(() => (logs.length > 0 ? true : undefined), 'a log line');
        expect(logs).toHaveLength(1);
        expect(logs[0]).toMatch(/could not run tsc|did not check the host/);
        expect(results).toEqual([]);
    });
});

/** A copy of tea-ui served by a dev server, with the first build's check awaited by the caller. */
function serve(options: { checkHosts?: boolean } = {}) {
    const project = teaUiIn(temporary);
    const logs: string[] = [];
    const session = new DevSession({ file: project.path(teaUiMain), session: cache });
    const server = startDevServer({
        session,
        port: 0,
        log: (line) => logs.push(line),
        checkHosts: options.checkHosts,
    });
    servers.push(server);
    return { project, server, session, logs };
}

/** A page's socket, whose messages are kept in order. */
function connect(port: number): { received: DevMessage[] } {
    const received: DevMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/@laminar/socket`, {
        headers: { Origin: `http://127.0.0.1:${port}` },
    } as unknown as string[]);
    ws.addEventListener('message', (event) => {
        received.push(JSON.parse(String(event.data)) as DevMessage);
    });
    sockets.push(ws);
    return { received };
}

type HostMessage = Extract<DevMessage, { kind: 'host-types' }>;
const hostTypesOf = (received: DevMessage[], generation: number) =>
    received.find((m): m is HostMessage => m.kind === 'host-types' && m.generation === generation);

describe('the host check in a dev server', () => {
    it('reports a host type error with its file, then clears it once fixed', async () => {
        const { project, server } = serve();
        const page = connect(server.port);
        const first = await until(() => hostTypesOf(page.received, 1), 'the first check');
        expect(first.diagnostics).toBeNull();

        const file = join(project.root, 'platform', HOST.slice('platform/'.length));
        project.write(HOST, `${readFileSync(file, 'utf8')}\n${BROKEN_HOST}`);
        // A host edit reloads the page. The page is not blocked by the check, so the reload comes first.
        await until(
            () => page.received.find((m) => m.kind === 'reload' && m.reason.includes('host')),
            'the reload',
        );
        const broken = await until(() => hostTypesOf(page.received, 2), 'the host error');
        expect(broken.diagnostics).toContain(`${file}:`);
        expect(broken.diagnostics).toContain('error TS2322');

        project.write(HOST, readFileSync(file, 'utf8').replace(`\n${BROKEN_HOST}`, ''));
        const cleared = await until(() => hostTypesOf(page.received, 3), 'the cleared check');
        expect(cleared.diagnostics).toBeNull();
    });

    it('tells a page that connects after a check the state of the last check', async () => {
        const { project, server } = serve();
        const early = connect(server.port);
        await until(() => hostTypesOf(early.received, 1), 'the first check');
        const file = join(project.root, 'platform', HOST.slice('platform/'.length));
        project.write(HOST, `${readFileSync(file, 'utf8')}\n${BROKEN_HOST}`);
        await until(() => hostTypesOf(early.received, 2)?.diagnostics ?? undefined, 'the error');

        const late = connect(server.port);
        const hello = await until(() => late.received.find((m) => m.kind === 'hello'), 'the hello');
        expect(hello).toBeDefined();
        const replay = await until(
            () => late.received.find((m): m is HostMessage => m.kind === 'host-types'),
            'the replayed check',
        );
        expect(replay).toEqual({
            kind: 'host-types',
            generation: 2,
            diagnostics: expect.stringContaining('error TS2322'),
        });
    });
});

describe('the mirror', () => {
    const mirrored = (project: { root: string }, path: string) =>
        readFileSync(join(project.root, 'platform', 'laminar_generated', path), 'utf8');

    it('writes the facade, its imports and the declarations, and nothing per build', async () => {
        const { project, server, session } = serve({ checkHosts: false });
        const build = session.last!;
        expect(server.port).toBeGreaterThan(0);
        for (const { path, text } of build.sources) {
            if (!path.startsWith('laminar_generated/')) continue;
            expect(mirrored(project, path.slice('laminar_generated/'.length))).toBe(text);
        }
        expect(mirrored(project, 'program.ts')).toContain("from './dev-session.js'");
        expect(existsSync(join(project.root, 'platform/laminar_generated/dev-session.d.ts'))).toBe(
            true,
        );
        expect(existsSync(join(project.root, 'platform/laminar_generated/dev-session.ts'))).toBe(
            false,
        );
        expect(existsSync(join(project.root, 'platform/laminar_generated/@laminar'))).toBe(false);
    });

    it('is not an input, so writing it starts no build', async () => {
        const { session, project } = serve({ checkHosts: false });
        const build = session.last!;
        mirrorBuild(build);
        expect(session.stale()).toBe(false);
        expect(session.inputs.some((input) => input.path.includes('laminar_generated'))).toBe(
            false,
        );
        // The files were written in place, so the package now holds them.
        expect(mirrored(project, 'bindings.ts')).toBe(
            build.sources.find((s) => s.path === 'laminar_generated/bindings.ts')!.text,
        );
    });

    it('writes nothing for a package that the build does not own', async () => {
        const project = teaUiIn(temporary);
        const session = new DevSession({
            file: project.path(teaUiMain),
            session: cache,
            prepare: (request) => prepareProject({ ...request, writeGeneratedSources: false }),
        });
        const server = startDevServer({ session, port: 0, log: () => {}, checkHosts: false });
        servers.push(server);
        expect(session.last?.project.generatedSourceRoot).toBeUndefined();
        expect(existsSync(join(project.root, 'platform/laminar_generated'))).toBe(false);
    });

    it('logs a write that fails once, and keeps serving', async () => {
        const project = teaUiIn(temporary);
        // A file where the mirror needs a directory.
        writeFileSync(join(project.root, 'platform', 'laminar_generated'), 'in the way');
        const logs: string[] = [];
        const session = new DevSession({ file: project.path(teaUiMain), session: cache });
        const server = startDevServer({
            session,
            port: 0,
            log: (line) => logs.push(line),
            checkHosts: false,
        });
        servers.push(server);
        expect(session.last).toBeDefined();
        expect(logs.filter((line) => line.includes('not mirrored'))).toHaveLength(1);
        expect(server.port).toBeGreaterThan(0);
    });

    it('is restored by a build, which emits its own program over the facade', async () => {
        const { project, session } = serve({ checkHosts: false });
        const build = session.last!;
        expect(mirrored(project, 'program.ts')).toContain("from './dev-session.js'");
        emitArtifact(build.project, { destination: join(temporary, 'artifact') });
        const emitted = emitProject(build.project);
        const text = (path: string) => emitted.files.find((f) => f.path === path)!.text;
        expect(mirrored(project, 'program.ts')).toBe(text('laminar_generated/program.ts'));
        expect(mirrored(project, 'bindings.ts')).toBe(text('laminar_generated/bindings.ts'));
    });
});
