// Stage 2b of docs/plans/no-builtin-effects.md: the `demo-net` platform (console output, blocking
// TCP sockets, tasks, channels and sleep) and the four migrated server examples.
//
//   1. layout and contract     toolchain-free: one Go adapter, the runtime-service table and
//                              slots, the contract, the rejection of every other target before
//                              any tool probe, and that the conformance app plus the migrated
//                              servers check against the contract
//   2. execution               Go only: build the conformance app on a free port, send one raw
//                              HTTP request, assert the response and a clean exit 0
//
// Execution is skipped without the Go toolchain, as in demo-io.test.ts and phase6-go-http.test.ts.
// Go is the only adapter: src/runtime-imports.ts declares every network operation as `go` only, and
// an adapter must implement every hosted operation (see the platform Readme).
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    buildArtifact,
    emitProject,
    prepareProject,
    type PlatformProjectRequest,
} from '@/src/platform-project.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { CompileError } from '@/src/frontend.ts';
import { backendAvailable, runsAsync, whereAsync } from '../backend/backends.ts';
import { goNativeTarget } from '../boundary/helpers.ts';
import { resolvedAdapters } from './resolved-manifest.ts';

setDefaultTimeout(600_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const demoRoot = join(repoRoot, 'examples/platforms/demo-net');
const platformDir = demoRoot;
const appsDir = join(demoRoot, 'apps');
const examplesDir = join(repoRoot, 'examples');

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tmp = (prefix: string) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    return root;
};

const manifest = JSON.parse(readFileSync(join(platformDir, 'platform.json'), 'utf8'));
const contract = readFileSync(join(platformDir, 'platform.lm'), 'utf8');
const host = readFileSync(join(platformDir, 'host/go/main.go'), 'utf8');

function request(
    file: string,
    target: string,
    extra: Partial<PlatformProjectRequest> = {},
): PlatformProjectRequest {
    return {
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: file,
        target,
        typeErrors: 'strict',
        resolveTarget: () => goNativeTarget,
        ...extra,
    } as PlatformProjectRequest;
}

/** The first diagnostic of a failed toolchain-free emission, or `ok`. */
function diagnose(file: string, extra: Partial<PlatformProjectRequest> = {}) {
    try {
        emitProject(prepareProject(request(file, 'go', extra)));
        return { code: 'ok', message: '' };
    } catch (error) {
        if (error instanceof CompileError) {
            const first = error.diagnostics[0]!;
            return {
                code: /^(boundary\/[a-z-]+)/.exec(first.message)?.[1] ?? first.code,
                message: first.message,
            };
        }
        if (error instanceof BackendDiagnostic) return { code: error.code, message: error.message };
        throw error;
    }
}

// ---------------------------------------------------------------------------------------------
// 1. Layout and contract
// ---------------------------------------------------------------------------------------------

describe('the demo-net platform: layout and contract', () => {
    it('advertises exactly one adapter: a Go executable with the runtime-service table', () => {
        expect(manifest.id).toBe('local:demo-net');
        expect(Object.keys(manifest.adapters)).toEqual(['go-native']);
        const adapter = manifest.adapters['go-native'];
        const resolved = resolvedAdapters(join(platformDir, 'platform.json'))['go-native']!;
        expect(resolved.product).toBe('executable');
        // The Go runtime implements tasks, sleep and channels itself; the entry stays a synchronous
        // host call, so the adapter opts into the boundary scheduler capability.
        expect(adapter.scheduler).toBe(true);
        expect(manifest.entries).toEqual(['platformRun']);
        // Names come from the Laminar declarations, so the adapter states no symbol tables.
        expect(adapter).not.toHaveProperty('operations');
        expect(adapter).not.toHaveProperty('exports');
        // Foreign operations: console output and the five sockets. Channels and sleep are
        // compiler runtime services, not host calls.
        expect(adapter.runtimeServices.operations).toEqual({
            'Channel.new': { service: 'channel.new', version: 1, effects: ['Channel.Channel'] },
            'Channel.send': { service: 'channel.send', version: 1, effects: ['Channel.Channel'] },
            'Channel.recv': {
                service: 'channel.receive',
                version: 1,
                effects: ['Channel.Channel'],
            },
            'Clock.sleep': { service: 'clock.sleep', version: 1, effects: ['Clock.Sleep'] },
        });
        expect(adapter.runtimeServices.slots).toEqual({
            chanNew: 'Channel.new',
            chanSend: 'Channel.send',
            chanRecv: 'Channel.recv',
            sleep: 'Clock.sleep',
        });
        expect(resolved.assembly).toEqual({ module: 'host/go' });
    });

    it('implements every foreign operation in the Go host and exposes the modules', () => {
        for (const method of [
            'ConsolePrint',
            'NetworkListen',
            'NetworkAccept',
            'NetworkRecv',
            'NetworkSend',
            'NetworkCloseHandle',
        ])
            expect(host).toContain(`func (h *host) ${method}(`);
        expect(contract).toContain(
            'requires { main :: () ={Console.Error, Network.Error, !Console.Stdout, !Network.Network, !Channel.Channel, !Clock.Sleep, !Async}> () }',
        );
        expect(contract).toContain('exposes [Console, Network, Channel, Clock, Driver]');
    });

    for (const [target, profile] of [
        ['native', 'c-native'],
        ['ts', 'ts-node'],
    ] as const) {
        it(`rejects --target ${target} before any toolchain probe, naming the Go-only support list`, () => {
            let probed = false;
            let message = '';
            try {
                prepareProject(
                    request(join(appsDir, 'conformance.lm'), target, {
                        resolveTarget: () => {
                            probed = true;
                            return goNativeTarget;
                        },
                    }),
                );
            } catch (error) {
                if (!(error instanceof CompileError)) throw error;
                expect(error.diagnostics[0]!.code).toBe('platform/unsupported-adapter');
                message = error.diagnostics[0]!.message;
            }
            expect(probed).toBe(false);
            expect(message).toBe(
                `Platform local:demo-net has no adapter for profile ${profile}; supported: go-native`,
            );
        });
    }

    it('accepts the conformance app and every migrated server for Go, strict and deferred', () => {
        const files = [
            join(appsDir, 'conformance.lm'),
            join(examplesDir, 'servers', 'server.lm'),
            join(examplesDir, 'servers', 'server-bounded.lm'),
            join(examplesDir, 'servers', 'server-pool.lm'),
            join(examplesDir, 'servers', 'server-workers.lm'),
        ];
        const accepted = runsAsync('go') ? 'ok' : 'unsupported-async';
        for (const file of files) {
            expect([file, diagnose(file).code]).toEqual([file, accepted]);
            expect([file, diagnose(file, { typeErrors: 'defer' }).code]).toEqual([file, accepted]);
        }
    });
});

// ---------------------------------------------------------------------------------------------
// 2. Execution
// ---------------------------------------------------------------------------------------------

const execution = backendAvailable('go') ? describe : describe.skip;

type Built = ReturnType<typeof buildArtifact>;
const buildRoot = tmp('laminar-demo-net-build-');
const running: ChildProcess[] = [];
afterAll(() => {
    for (const child of running.splice(0)) child.kill('SIGKILL');
});

/** An unused loopback port. The conformance app needs an explicit port to print and bind. */
function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = createServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            const port = typeof address === 'object' && address ? address.port : 0;
            server.close(() => resolve(port));
        });
    });
}

/** A private copy of the platform, with the conformance app's port literal patched. */
function conformanceApp(port: number): string {
    const root = tmp('laminar-demo-net-ws-');
    const platform = join(root, 'platform');
    cpSync(platformDir, platform, { recursive: true });
    const file = join(platform, 'apps/conformance.lm');
    const before = readFileSync(file, 'utf8');
    const after = before.replace('fn port() { 18080 }', `fn port() { ${port} }`);
    if (after === before) throw Error('conformance app no longer has the port literal');
    writeFileSync(file, after);
    return file;
}

function build(file: string): Built {
    return buildArtifact(prepareProject(request(file, 'go', { resolveTarget: undefined })), {
        destination: join(buildRoot, `out-${running.length}-${Date.now()}`),
        cache: { mode: 'disabled' },
    });
}

type Running = {
    port: number;
    stdout: () => string;
    stderr: () => string;
    exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
};

/** Starts the built app and waits for its `listening on ...` line. */
async function start(built: Built, port: number): Promise<Running> {
    const command = join(built.root, built.description.execution!.command);
    const child = spawn(command, [], { stdio: ['ignore', 'pipe', 'pipe'] });
    running.push(child);
    let out = '';
    let err = '';
    child.stderr!.on('data', (chunk) => (err += chunk));
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) =>
        child.on('exit', (code, signal) => done({ code, signal })),
    );
    await new Promise<void>((resolve, reject) => {
        child.stdout!.on('data', (chunk) => {
            out += chunk;
            if (out.includes(`listening on http://localhost:${port}\n`)) resolve();
        });
        void exited.then(() =>
            reject(Error(`app exited before listening (${port}): ${err || out}`)),
        );
    });
    return { port, stdout: () => out, stderr: () => err, exited };
}

/** One raw request on one connection, read to end of input. */
function raw(port: number, request: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
        const socket = connect(port, '127.0.0.1');
        const chunks: Buffer[] = [];
        socket.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        socket.on('error', reject);
        socket.on('end', () => {
            const all = Buffer.concat(chunks);
            const split = all.indexOf('\r\n\r\n');
            if (split < 0)
                return reject(Error(`no response head in ${JSON.stringify(all.toString())}`));
            const status = /^HTTP\/1\.1 (\d+)/.exec(all.subarray(0, split).toString('utf8'));
            if (!status) return reject(Error('no status line'));
            resolve({ status: Number(status[1]), body: all.subarray(split + 4).toString('utf8') });
        });
        socket.write(request);
    });
}

execution('demo-net execution: one connection, tasks and a clean shutdown', () => {
    it('serves one request and exits 0', () =>
        whereAsync('go', async () => {
            const port = await freePort();
            const server = await start(build(conformanceApp(port)), port);
            const reply = await raw(
                port,
                'GET /hello HTTP/1.1\r\nHost: test\r\nConnection: close\r\n\r\n',
            );
            expect(reply).toEqual({ status: 200, body: 'hello from demo-net: /hello\n' });
            // The spawned task slept, sent on the channel, and main received it before accepting.
            expect(server.stdout()).toBe(
                `channel says task\nlistening on http://localhost:${port}\n`,
            );
            expect(server.stderr()).toBe('');
            expect(await server.exited).toEqual({ code: 0, signal: null });
        }));

    it('serves the connections of `server.lm` beside each other', async () => {
        const port = await freePort();
        const root = tmp('laminar-server-ws-');
        cpSync(platformDir, join(root, 'platforms/demo-net'), { recursive: true });
        const file = join(root, 'servers', 'server.lm');
        mkdirSync(join(root, 'servers'));
        const text = readFileSync(join(examplesDir, 'servers', 'server.lm'), 'utf8');
        writeFileSync(file, text.replaceAll('8080', String(port)));
        const server = await start(build(file), port);
        const get = (path: string) => raw(port, `GET ${path} HTTP/1.1\r\nHost: test\r\n\r\n`);
        // The task of this connection waits for a request until the others have been answered.
        const silent = connect(port, '127.0.0.1');
        await new Promise((done) => silent.once('connect', done));
        const counts = await Promise.all(Array.from({ length: 20 }, () => get('/count')));
        expect(counts.map(({ body }) => body).sort()).toEqual(
            Array.from({ length: 20 }, (_, n) => `request number ${n + 1}\n`).sort(),
        );
        const [mandelbrot, missing] = await Promise.all([get('/mandelbrot'), get('/nothing')]);
        expect(mandelbrot.body.split('\n')).toHaveLength(25);
        expect(missing).toEqual({ status: 404, body: 'no page at /nothing\n' });
        const late = new Promise<string>((done) =>
            silent.once('data', (chunk) => done(String(chunk))),
        );
        silent.write('GET / HTTP/1.1\r\n\r\n');
        expect(await late).toStartWith('HTTP/1.1 200 OK');
        silent.destroy();
        expect(server.stderr()).toBe('');
        running.at(-1)!.kill();
        await server.exited;
    });

    it('interrupts `accept` and `recv` when their task is cancelled', async () => {
        const port = await freePort();
        const file = conformanceApp(port);
        writeFileSync(
            file,
            `app { pf: platform "../" }
import pf.Console
import pf.Network
import pf.Clock

fn receive(conn) { "read \${Network.recv(conn)}" }
fn main() {
    let listener = Network.listen(${port})
    Console.print("listening on http://localhost:${port}")
    // Both wait on one listener, and only one of them is interrupted.
    let first = ~async Network.accept(listener)
    let second = ~async Network.accept(listener)
    Clock.sleep(20)
    Task.cancel(~first)
    Console.print("first cancelled")
    let conn = Task.await(~second)
    let reading = ~async receive(conn)
    Clock.sleep(20)
    Task.cancel(~reading)
    Console.print("reading cancelled")
    // The connection is as good as before.
    Console.print(receive(conn))
    Network.closeHandle(conn)
    Network.closeHandle(listener)
}
`,
        );
        const server = await start(build(file), port);
        const said = async (line: string) => {
            while (!server.stdout().includes(line)) await Bun.sleep(5);
        };
        await said('first cancelled');
        const client = connect(port, '127.0.0.1');
        await said('reading cancelled');
        client.write('hello');
        expect(await server.exited).toEqual({ code: 0, signal: null });
        client.destroy();
        expect(server.stdout().split('\n').slice(1)).toEqual([
            'first cancelled',
            'reading cancelled',
            'read hello',
            '',
        ]);
        expect(server.stderr()).toBe('');
    });

    it('does not perform an operation declared `!Async` for a cancelled task, except in a cleanup', async () => {
        const file = conformanceApp(await freePort());
        const network = join(file, '../../Network.lm');
        const operation = /(hosted closeHandle .*)!Network}>/;
        const before = readFileSync(network, 'utf8');
        expect(before).toMatch(operation);
        writeFileSync(network, before.replace(operation, '$1!Network, !Async}>'));
        const main = join(file, '../../host/go/main.go');
        const method = 'NetworkCloseHandle(';
        const text = readFileSync(main, 'utf8');
        expect(text).toContain(method);
        writeFileSync(main, text.replace(method, `${method}ctx context.Context, `));
        // The task has no other wait, so only that operation can stop it.
        writeFileSync(
            file,
            `app { pf: platform "../" }
import pf.Console
import pf.Channel
import pf.Network

fn say(text) { try { Console.print(text) } catch { IoError(_) -> () } }
fn close(handle) { try { Network.closeHandle(handle) } catch { _ -> say("failed") } }
fn open(mut name: String) ~{
    lens held <- name
    close(0 - 2)
    say("close \${held}")
}
fn spin() { close(0 - 1)
    spin() }
fn work(ready) {
    let x = ~open("x")
    Channel.send(ready, 1)
    spin()
}
fn main() {
    let ready = Channel.new()
    let t = ~async work(ready)
    say("ready \${Channel.recv(ready)}")
    Task.cancel(~t)
    say("after")
}
`,
        );
        const built = build(file);
        const command = join(built.root, built.description.execution!.command);
        const child = spawnSync(command, [], { encoding: 'utf8', timeout: 20_000 });
        expect({ code: child.status, out: child.stdout, err: child.stderr }).toEqual({
            code: 0,
            out: 'ready 1\nclose x\nafter\n',
            err: '',
        });
    });
});
