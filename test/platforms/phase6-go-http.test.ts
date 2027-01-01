// Stage 5 of docs/plans/platforms-plan-phase6.md: `go-http` (examples/platforms/go-http), a
// Go-only request handler. Request and response are closed records; the application supplies
// `handle`; the Go adapter calls the exported wrapper once per request, on a fresh instance, under
// one lock (stage 5; stage 7 made the bound a flag, default 1).
//
//   1. layout and contract     toolchain-free: one adapter, the contract, the wire shapes, the
//                              rejection of every other target before any tool probe, and the
//                              application checks the contract imposes
//   2. execution               a real listener on an ephemeral loopback port, raw sockets so the
//                              bytes on the wire are exactly what the test wrote: Unicode and bytes
//                              in paths, headers and bodies, checked-error to status mapping, host
//                              refusals, unexpected failure (a trap and a host panic) answering 500
//                              without poisoning later requests, one entry at a time (the default;
//                              concurrent entries are the stage-7 opt-in, tested in
//                              phase6-concurrency.test.ts), shutdown
//
// Execution needs the Go toolchain and is skipped without it unless LAMINAR_REQUIRE_GO_HTTP=1, which
// the CI job sets; the toolchain-free parts always run.
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { connect } from 'node:net';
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
import { backendAvailable } from '../backend/backends.ts';
import { goNativeTarget } from '../boundary/helpers.ts';
import { resolvedAdapters } from './resolved-manifest.ts';

setDefaultTimeout(600_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const httpRoot = join(repoRoot, 'examples/platforms/go-http');
const platformDir = join(httpRoot, 'platform');
const appsDir = join(httpRoot, 'apps');

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tmp = (prefix: string) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    return root;
};

const hasGo = backendAvailable('go');
if (process.env.LAMINAR_REQUIRE_GO_HTTP && !hasGo)
    throw Error('LAMINAR_REQUIRE_GO_HTTP needs the Go toolchain');
const execution = hasGo ? describe : describe.skip;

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
// Workspaces: a private copy of the platform plus applications, optionally with a patched host.
// ---------------------------------------------------------------------------------------------

type Workspace = {
    root: string;
    platform: string;
    app: (name: string, text: string) => string;
    patchHost: (patch: (go: string) => string) => void;
};

function workspace(): Workspace {
    const root = tmp('laminar-phase6-go-http-ws-');
    const platform = join(root, 'platform');
    cpSync(platformDir, platform, { recursive: true });
    mkdirSync(join(root, 'apps'));
    return {
        root,
        platform,
        app: (name, text) => {
            const file = join(root, 'apps', `${name}.lm`);
            writeFileSync(file, text);
            return file;
        },
        patchHost: (patch) => {
            const path = join(platform, 'host/go/main.go');
            const before = readFileSync(path, 'utf8');
            const after = patch(before);
            if (after === before) throw Error('host patch did not change main.go');
            writeFileSync(path, after);
        },
    };
}

const HEADER = `app { pf: platform "../platform" }
import pf.Http
import pf.Log

`;

// ---------------------------------------------------------------------------------------------
// 1. Layout and contract
// ---------------------------------------------------------------------------------------------

const manifest = JSON.parse(readFileSync(join(platformDir, 'platform.json'), 'utf8'));

describe('the go-http platform: layout and contract', () => {
    it('advertises exactly one adapter: an executable Go product with the default entry policy', () => {
        expect(manifest.id).toBe('local:go-http');
        expect(Object.keys(manifest.adapters)).toEqual(['go-native']);
        const adapter = manifest.adapters['go-native'];
        expect(resolvedAdapters(join(platformDir, 'platform.json'))['go-native']!.product).toBe(
            'executable',
        );
        // No `entryPolicy`: an instance serves one entry, and the host makes a new one per
        // request (see the Readme); `repeatable` is not needed. Concurrent
        // entries are a host option (`-concurrency`), not a manifest field: no compiler support.
        expect(adapter.entryPolicy).toBeUndefined();
        expect(manifest.entries).toEqual(['platformHandle']);
        expect(adapter).not.toHaveProperty('exports');
        expect(adapter).not.toHaveProperty('operations');
    });

    it('implements every bound operation in the host and exposes only Http, Log and Driver', () => {
        const host = readFileSync(join(platformDir, 'host/go/main.go'), 'utf8');
        expect(host).toContain('func (host) LogLine(');
        const contract = readFileSync(join(platformDir, 'platform.lm'), 'utf8');
        expect(contract).toContain(
            'handle :: (mut Http.Request) ={Http.Error, !Log.Write}> Http.Response',
        );
        expect(contract).toContain('exposes [Http, Log, Driver]');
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
                    request(join(appsDir, 'server.lm'), target, {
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
                `Platform local:go-http has no adapter for profile ${profile}; supported: go-native`,
            );
        });
    }

    it('accepts the application for Go with no toolchain, in strict and deferred mode', () => {
        expect(diagnose(join(appsDir, 'server.lm')).code).toBe('ok');
        expect(diagnose(join(appsDir, 'server.lm'), { typeErrors: 'defer' }).code).toBe('ok');
        // trap.lm has a deliberate type error: a build error unless type errors are deferred.
        expect(diagnose(join(appsDir, 'trap.lm'), { typeErrors: 'defer' }).code).toBe('ok');
        expect(diagnose(join(appsDir, 'trap.lm'), { typeErrors: 'strict' }).code).toBe(
            'type-mismatch',
        );
    });

    it('carries request and response as closed records on the wire (generated bindings)', () => {
        const emitted = emitProject(prepareProject(request(join(appsDir, 'server.lm'), 'go')));
        const bindings = emitted.files.find((file) => file.path.endsWith('bindings/bindings.go'));
        const text = bindings!.text;
        // body (bytes), headers, method, path, query in; body, headers, status out.
        expect(text).toMatch(/F_626f6479 \[\]byte \/\/ body/);
        expect(text).toMatch(/F_6d6574686f64 string \/\/ method/);
        expect(text).toMatch(/F_737461747573 int64 \/\/ status/);
        expect(text).toContain('func (i *Instance) PlatformHandle(args LmPlatformHandleArgs)');
        // A Go instance serves one entry and is then finished: this is why the host makes one
        // instance per request.
        expect(text).toContain('lmStateFinished');
    });

    describe('what the contract imposes on an application', () => {
        const w = workspace();
        const code = (name: string, body: string) => diagnose(w.app(name, HEADER + body));
        const ok = `handle :: (mut Http.Request) ={Http.Error, !Log.Write}> Http.Response
fn handle(mut request) { Http.text(200, "ok") }
`;

        it('accepts a minimal handler', () => {
            expect(code('ok', ok).code).toBe('ok');
        });

        it('requires handle', () => {
            expect(code('missing', 'fn other() { 1 }\n').code).not.toBe('ok');
        });

        it('requires the response type', () => {
            const result = code(
                'wrong-result',
                `handle :: (mut Http.Request) ={Http.Error, !Log.Write}> String
fn handle(mut request) { "text" }
`,
            );
            expect(result.code).not.toBe('ok');
        });

        it('accepts a handler that takes the request shared (a subset of what the wrapper may pass)', () => {
            const result = code(
                'shared-request',
                `handle :: (Http.Request) ={Http.Error, !Log.Write}> Http.Response
fn handle(request) { Http.text(200, "ok") }
`,
            );
            expect(result.code).toBe('ok');
        });

        it('rejects a checked error outside Http.Error', () => {
            const result = code(
                'foreign-error',
                `handle :: (mut Http.Request) ={Http.Error, !Log.Write}> Http.Response
fn handle(mut request) { throw Teapot("short and stout") }
`,
            );
            expect(result.code).not.toBe('ok');
        });

        it('rejects a handler that performs an effect the contract does not grant', () => {
            const result = code(
                'foreign-effect',
                `handle :: (mut Http.Request) ={Http.Error, ![]}> Http.Response
fn handle(mut request) {
    Log.line("not granted")
    Http.text(200, "ok")
}
`,
            );
            expect(result.code).not.toBe('ok');
        });

        it('keeps the authority rules: no hosted declarations, no private modules', () => {
            expect(
                code('hosted', 'type Evil = []\nimpl Evil { hosted run :: (String) => () }\n' + ok)
                    .code,
            ).toBe('platform/unauthorized-hosted');
        });
    });
});

// ---------------------------------------------------------------------------------------------
// 2. Execution
// ---------------------------------------------------------------------------------------------

type Built = ReturnType<typeof buildArtifact>;
type Mode = { optimize: boolean; typeErrors: 'strict' | 'defer' };
const MODES: readonly Mode[] = [
    { optimize: false, typeErrors: 'strict' },
    { optimize: true, typeErrors: 'defer' },
];
const modeName = (mode: Mode) =>
    `${mode.optimize ? 'optimized' : 'ordinary'}+${mode.typeErrors === 'strict' ? 'strict' : 'deferred'}`;

const buildRoot = tmp('laminar-phase6-go-http-build-');
let buildCounter = 0;

function build(file: string, mode: Mode): Built {
    return buildArtifact(
        prepareProject(
            request(file, 'go', {
                optimize: mode.optimize,
                typeErrors: mode.typeErrors,
                resolveTarget: undefined,
            }),
        ),
        {
            destination: join(buildRoot, String(buildCounter++)),
            optimize: mode.optimize,
            cache: { mode: 'disabled' },
        },
    );
}

type Running = {
    port: number;
    stderr: () => string;
    stdout: () => string;
    process: ChildProcess;
    exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
    stop: () => Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
};
const running: Running[] = [];
afterAll(() => {
    for (const server of running.splice(0)) server.process.kill('SIGKILL');
});

/** Starts the built server on an ephemeral loopback port and waits for its `listening` line. */
async function start(built: Built, args: string[] = []): Promise<Running> {
    const command = join(built.root, built.description.execution!.command);
    const child = spawn(command, ['-addr', '127.0.0.1:0', ...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stderr!.on('data', (chunk) => (err += chunk));
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) =>
        child.on('exit', (code, signal) => done({ code, signal })),
    );
    const port = await new Promise<number>((resolve, reject) => {
        child.stdout!.on('data', (chunk) => {
            out += chunk;
            const match = /listening http:\/\/127\.0\.0\.1:(\d+)\n/.exec(out);
            if (match) resolve(Number(match[1]));
        });
        void exited.then(() => reject(Error(`server exited before listening: ${err}`)));
    });
    const server: Running = {
        port,
        stderr: () => err,
        stdout: () => out,
        process: child,
        exited,
        stop: async () => {
            child.kill('SIGTERM');
            return exited;
        },
    };
    running.push(server);
    return server;
}

type Response = {
    status: number;
    reason: string;
    /** Header lines in order, names lower-cased. */
    headers: [string, string][];
    body: Buffer;
    header: (name: string) => string | undefined;
    all: (name: string) => string[];
    text: () => string;
};

/** One request on one connection, written byte for byte and read to the end. */
function raw(port: number, head: string | Buffer, body: Buffer | string = ''): Promise<Response> {
    return new Promise((resolve, reject) => {
        const socket = connect(port, '127.0.0.1');
        const chunks: Buffer[] = [];
        socket.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        socket.on('error', reject);
        socket.on('end', () => {
            const all = Buffer.concat(chunks);
            const split = all.indexOf('\r\n\r\n');
            if (split < 0)
                return reject(
                    Error(`no response head in ${JSON.stringify(all.toString('latin1'))}`),
                );
            const lines = all.subarray(0, split).toString('utf8').split('\r\n');
            const status = /^HTTP\/1\.1 (\d+) (.*)$/.exec(lines[0]!);
            if (!status) return reject(Error(`bad status line ${lines[0]}`));
            const headers = lines.slice(1).map((line): [string, string] => {
                const colon = line.indexOf(':');
                return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
            });
            const payload = all.subarray(split + 4);
            resolve({
                status: Number(status[1]),
                reason: status[2]!,
                headers,
                body: payload,
                header: (name) => headers.find(([n]) => n === name)?.[1],
                all: (name) => headers.filter(([n]) => n === name).map(([, v]) => v),
                text: () => payload.toString('utf8'),
            });
        });
        socket.write(Buffer.concat([Buffer.from(head), Buffer.from(body)]));
    });
}

const CRLF = '\r\n';
/** A request with a body; `extra` is header lines (each ending in CRLF), `target` is sent as is. */
function send(
    port: number,
    method: string,
    target: string,
    options: { headers?: string | Buffer; body?: Buffer | string } = {},
) {
    const body = Buffer.from(options.body ?? '');
    const head = Buffer.concat([
        Buffer.from(`${method} ${target} HTTP/1.1${CRLF}Host: test${CRLF}Connection: close${CRLF}`),
        Buffer.from(options.headers ?? ''),
        Buffer.from(
            method === 'POST' || body.length ? `Content-Length: ${body.length}${CRLF}` : '',
        ),
        Buffer.from(CRLF),
    ]);
    return raw(port, head, body);
}
const get = (port: number, target: string, headers: string | Buffer = '') =>
    send(port, 'GET', target, { headers });

execution('go-http execution: the corpus', () => {
    for (const mode of MODES) {
        describe(modeName(mode), () => {
            let server: Running;
            beforeAll(async () => {
                server = await start(build(join(appsDir, 'server.lm'), mode));
            });
            afterAll(async () => {
                const result = await server.stop();
                expect(result.code).toBe(0);
            });

            it('serves a request: status, a default text type, the exact body', async () => {
                const reply = await get(server.port, '/');
                expect([reply.status, reply.reason]).toEqual([200, 'OK']);
                expect(reply.header('content-type')).toBe('text/plain; charset=utf-8');
                expect(reply.header('content-length')).toBe('5');
                expect(reply.text()).toBe('hello');
            });

            it('carries a percent-encoded Unicode path and the raw query', async () => {
                const reply = await get(server.port, '/greet/Zo%C3%AB%20%F0%9F%98%80');
                expect(reply.status).toBe(200);
                expect(reply.text()).toBe('héllo, Zoë 😀');
                const query = await get(server.port, '/query?a=1&b=%C3%A9&c=%F0%9F%98%80');
                expect(query.text()).toBe('a=1&b=%C3%A9&c=%F0%9F%98%80');
                // A decoded path that is not UTF-8 is refused before the program runs.
                const invalid = await get(server.port, '/greet/%FF');
                expect(invalid.status).toBe(400);
            });

            it('carries Unicode in request and response headers, as bytes', async () => {
                const seen = await get(
                    server.port,
                    '/header/x-name',
                    Buffer.from('X-Name: héllo 😀 ✓\r\n'),
                );
                expect(seen.status).toBe(200);
                expect(seen.text()).toBe('héllo 😀 ✓');
                expect(seen.header('x-seen')).toBe('héllo 😀 ✓');
                const note = await get(server.port, '/unicode-header');
                expect(note.header('x-note')).toBe('héllo 😀');
                expect(note.body.length).toBe(0);
            });

            it('lowercases and sorts request header names, one line per value', async () => {
                const reply = await get(
                    server.port,
                    '/headers',
                    'X-B: 2\r\nX-A: 1\r\nx-b: 3\r\nAccept: */*\r\n',
                );
                expect(reply.text()).toBe(
                    [
                        'accept: */*',
                        'connection: close',
                        'host: test',
                        'x-a: 1',
                        'x-b: 2',
                        'x-b: 3',
                    ].join('\n'),
                );
            });

            it('answers 400 for a header value that is not UTF-8, without running the program', async () => {
                const before = server.stderr();
                const reply = await get(
                    server.port,
                    '/log',
                    Buffer.from('X-Bin: caf\xe9\r\n', 'latin1'),
                );
                expect(reply.status).toBe(400);
                expect(reply.text()).toContain('not valid UTF-8');
                expect(server.stderr()).toBe(before);
                const after = await get(server.port, '/log');
                expect(after.status).toBe(200);
            });

            it('echoes every byte value of a request body, and the content type', async () => {
                const everyByte = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
                const reply = await send(server.port, 'POST', '/echo', {
                    headers: 'Content-Type: application/x-test\r\n',
                    body: everyByte,
                });
                expect(reply.status).toBe(200);
                expect(reply.header('content-type')).toBe('application/x-test');
                expect(reply.header('x-echo-length')).toBe('256');
                expect(reply.body.equals(everyByte)).toBe(true);
            });

            it('echoes an empty body and a large one unchanged', async () => {
                const empty = await send(server.port, 'POST', '/echo');
                expect(empty.status).toBe(200);
                expect(empty.header('content-type')).toBe('application/octet-stream');
                expect(empty.body.length).toBe(0);
                const large = Buffer.alloc(512 * 1024);
                for (let i = 0; i < large.length; i++) large[i] = (i * 31 + (i >> 8)) & 0xff;
                const reply = await send(server.port, 'POST', '/echo', { body: large });
                expect(reply.status).toBe(200);
                expect(reply.header('content-length')).toBe(String(large.length));
                expect(reply.body.equals(large)).toBe(true);
            });

            it('decodes a UTF-8 body: every width, NUL, and a four-byte character', async () => {
                const text = 'a é € 😀 \u0000 end';
                const reply = await send(server.port, 'POST', '/text', { body: text });
                expect(reply.status).toBe(200);
                expect(reply.text()).toBe(`${Array.from(text).length} chars: ${text}`);
                expect((await send(server.port, 'POST', '/text')).text()).toBe('0 chars: ');
            });

            it('keeps a byte order mark as a character', async () => {
                const reply = await send(server.port, 'POST', '/text', {
                    body: Buffer.from([0xef, 0xbb, 0xbf, 0x61]),
                });
                expect(reply.status).toBe(200);
                expect(reply.text()).toBe('2 chars: \uFEFFa');
            });

            it('answers 400 for a body that is not well-formed UTF-8', async () => {
                const bad: [string, number[]][] = [
                    ['a lone continuation byte', [0x80]],
                    ['0xFF', [0x68, 0xff]],
                    ['an overlong NUL', [0xc0, 0x80]],
                    ['an overlong slash', [0xe0, 0x80, 0xaf]],
                    ['a surrogate', [0xed, 0xa0, 0x80]],
                    ['a code point above U+10FFFF', [0xf4, 0x90, 0x80, 0x80]],
                    ['a truncated sequence', [0xe2, 0x82]],
                ];
                for (const [name, bytes] of bad) {
                    const reply = await send(server.port, 'POST', '/text', {
                        body: Buffer.from(bytes),
                    });
                    expect([name, reply.status, reply.text()]).toEqual([
                        name,
                        400,
                        'body is not valid UTF-8',
                    ]);
                }
                expect((await get(server.port, '/')).status).toBe(200);
            });

            it('maps checked errors to statuses, with the message as a plain-text body', async () => {
                const table: [string, number, string][] = [
                    ['/bad', 400, 'bad'],
                    ['/forbidden', 403, 'forbidden'],
                    ['/missing', 404, 'missing'],
                    ['/nowhere', 404, 'no route /nowhere'],
                    ['/method', 405, 'method'],
                    ['/conflict', 409, 'conflict'],
                    ['/internal', 500, 'internal'],
                    ['/header/x-absent', 404, 'no header x-absent'],
                ];
                for (const [target, status, message] of table) {
                    const reply = await get(server.port, target);
                    expect([target, reply.status, reply.text()]).toEqual([target, status, message]);
                    expect(reply.header('content-type')).toBe('text/plain; charset=utf-8');
                }
                // The method decides too: a POST to a GET route is NotFound, and unknown POST too.
                expect((await send(server.port, 'POST', '/bad')).status).toBe(404);
                // No error poisoned anything.
                expect((await get(server.port, '/')).text()).toBe('hello');
            });

            it('lets the application choose other statuses and repeated headers', async () => {
                const created = await get(server.port, '/status/201');
                expect([created.status, created.header('location'), created.body.length]).toEqual([
                    201,
                    '/made',
                    0,
                ]);
                const none = await get(server.port, '/status/204');
                expect([none.status, none.body.length]).toEqual([204, 0]);
                const teapot = await get(server.port, '/status/418');
                expect(teapot.status).toBe(418);
                const cookies = await get(server.port, '/cookies');
                expect(cookies.all('set-cookie')).toEqual(['a=1', 'b=2']);
            });

            it('answers HEAD with the headers of a GET and no body', async () => {
                const reply = await send(server.port, 'HEAD', '/');
                expect(reply.status).toBe(200);
                expect(reply.header('content-length')).toBe('5');
                expect(reply.body.length).toBe(0);
            });

            it('refuses a body over the limit with 413 before the program runs', async () => {
                const limited = await start(build(join(appsDir, 'server.lm'), mode), [
                    '-max-body',
                    '1024',
                ]);
                const under = await send(limited.port, 'POST', '/echo', {
                    body: Buffer.alloc(1024, 7),
                });
                expect(under.status).toBe(200);
                const over = await send(limited.port, 'POST', '/echo', {
                    body: Buffer.alloc(1025, 7),
                });
                expect(over.status).toBe(413);
                expect((await get(limited.port, '/')).status).toBe(200);
                expect((await limited.stop()).code).toBe(0);
            });

            it('turns a response the host cannot represent into 500 and goes on', async () => {
                for (const target of ['/bad-status', '/bad-header']) {
                    const reply = await get(server.port, target);
                    expect([target, reply.status, reply.text()]).toEqual([
                        target,
                        500,
                        'internal error\n',
                    ]);
                }
                expect(server.stderr()).toContain('bad response: status 42 is outside 200..599');
                expect(server.stderr()).toContain('bad response: header line without a colon');
                expect((await get(server.port, '/greet/x')).status).toBe(200);
            });

            it('logs a handler line to the host stderr, Unicode intact', async () => {
                const reply = await get(server.port, '/log');
                expect(reply.text()).toBe('logged');
                expect(server.stderr()).toContain('log: héllo from handle\n');
            });

            it('serves concurrent clients (one entry at a time by default), all correctly', async () => {
                const targets = ['/', '/greet/a', '/missing', '/query?x=1', '/status/418', '/log'];
                const replies = await Promise.all(
                    Array.from({ length: 48 }, (_, i) =>
                        get(server.port, targets[i % targets.length]!),
                    ),
                );
                const expected = [200, 200, 404, 200, 418, 200];
                replies.forEach((reply, i) =>
                    expect(reply.status).toBe(expected[i % expected.length]!),
                );
                expect(replies[1]!.text()).toBe('héllo, a');
            });
        });
    }
});

execution('go-http execution: an unexpected failure', () => {
    // A deferred type error is a trap when reached: no `try` catches it and no cleanup runs, so the
    // entry ends as an unexpected failure. The host answers 500 and nothing else.
    const mode: Mode = { optimize: false, typeErrors: 'defer' };
    let server: Running;
    beforeAll(async () => {
        server = await start(build(join(appsDir, 'trap.lm'), mode));
    });
    afterAll(async () => {
        expect((await server.stop()).code).toBe(0);
    });

    it('answers 500 without the cause, and later requests are served normally', async () => {
        const order = ['/', '/trap', '/', '/trap', '/trap', '/missing', '/', '/trap', '/'];
        const statuses: number[] = [];
        for (const target of order) {
            const reply = await get(server.port, target);
            statuses.push(reply.status);
            if (target === '/trap') {
                expect(reply.text()).toBe('internal error\n');
                expect(reply.text()).not.toContain('type');
            }
            if (target === '/') expect(reply.text()).toBe('ok');
        }
        expect(statuses).toEqual([200, 500, 200, 500, 500, 404, 200, 500, 200]);
        const log = server.stderr();
        expect(log.match(/fatal: deferred-type-error: /g)).toHaveLength(4);
    });

    it('survives the same failures arriving concurrently', async () => {
        const targets = Array.from({ length: 40 }, (_, i) => (i % 3 === 0 ? '/trap' : '/'));
        const replies = await Promise.all(targets.map((target) => get(server.port, target)));
        replies.forEach((reply, i) =>
            expect(reply.status).toBe(targets[i] === '/trap' ? 500 : 200),
        );
        expect((await get(server.port, '/')).text()).toBe('ok');
    });
});

execution('go-http execution: a host that fails or overlaps', () => {
    const mode: Mode = { optimize: false, typeErrors: 'strict' };

    it('a host operation that panics is an unexpected failure: 500, and the next request runs', async () => {
        const w = workspace();
        w.patchHost((go) =>
            go.replace(
                '\tlogf("log: %s", text)\n',
                '\tif text != "" {\n\t\tpanic("host boom")\n\t}\n\tlogf("log: %s", text)\n',
            ),
        );
        const server = await start(build(copyApp(w, 'server.lm'), mode));
        for (const round of [1, 2, 3]) {
            const failed = await get(server.port, '/log');
            expect([round, failed.status, failed.text()]).toEqual([round, 500, 'internal error\n']);
            const fine = await get(server.port, '/greet/ok');
            expect([round, fine.status]).toEqual([round, 200]);
        }
        expect(server.stderr()).toMatch(/fatal: panic: host or runtime panic/);
        expect((await server.stop()).code).toBe(0);
    });

    // Probe: the patched LogLine holds 50 ms inside the entry and reports any second entry that is
    // inside at the same time. By default (-concurrency 1) there is never one. That overlap does
    // happen once a host opts in (-concurrency N) is proved deterministically, with a barrier, in
    // phase6-concurrency.test.ts (stage 7).
    // (`sync/atomic` is imported by the host since stage 7.)
    const probe = (go: string) =>
        go.replace(
            'func (host) LogLine(text string) bindings.LmLogLineOutcome {\n',
            'var inflight int32\n\nfunc (host) LogLine(text string) bindings.LmLogLineOutcome {\n\tif atomic.AddInt32(&inflight, 1) > 1 {\n\t\tlogf("OVERLAP")\n\t}\n\ttime.Sleep(50 * time.Millisecond)\n\tatomic.AddInt32(&inflight, -1)\n',
        );

    it('never runs two entries at once by default (-concurrency 1), and no request fails for it', async () => {
        const w = workspace();
        w.patchHost(probe);
        const server = await start(build(copyApp(w, 'server.lm'), mode));
        const replies = await Promise.all(
            Array.from({ length: 12 }, () => get(server.port, '/log')),
        );
        expect(replies.map((reply) => reply.status)).toEqual(Array(12).fill(200));
        expect(server.stderr()).not.toContain('OVERLAP');
        expect(server.stderr().match(/log: /g)).toHaveLength(12);
        expect((await server.stop()).code).toBe(0);
    });

    it('shutdown waits for the request in flight, then exits 0', async () => {
        const w = workspace();
        w.patchHost((go) => probe(go).replace('50 * time.Millisecond', '600 * time.Millisecond'));
        const server = await start(build(copyApp(w, 'server.lm'), mode));
        const slow = get(server.port, '/log');
        await new Promise((resolve) => setTimeout(resolve, 150));
        const stopped = server.stop();
        const reply = await slow;
        expect([reply.status, reply.text()]).toEqual([200, 'logged']);
        const result = await stopped;
        expect(result).toEqual({ code: 0, signal: null });
        // The listener is closed: a new connection is refused.
        await expect(get(server.port, '/')).rejects.toThrow();
    });
});

execution('go-http execution: the header helpers', () => {
    it('uses String.split and String.stripPrefix, including trailing empty lines', async () => {
        const w = workspace();
        const file = w.app(
            'headers',
            `app { pf: platform "../platform" }
import pf.Http
import pf.Log

fn show(option: Option(String)): String {
    match option {
        Option.Some(value) -> "Some(\${value})"
        Option.None -> "None"
    }
}

handle :: (mut Http.Request) ={Http.Error, !Log.Write}> Http.Response
fn handle(mut request) {
    let body = "\${show(Http.stripPrefix("", ""))}|\${show(Http.stripPrefix("abc", ""))}|\${show(Http.stripPrefix("abc", "a"))}|\${show(Http.stripPrefix("abc", "z"))}|\${show(Http.header("a: 1\\nb: 2\\n", "b"))}|\${show(Http.header("a: 1\\n", "x"))}|\${show(Http.header("", "a"))}|\${show(Http.header("a: 1\\n\\n", "a"))}"
    Http.text(200, body)
}`,
        );
        const server = await start(build(file, { optimize: false, typeErrors: 'strict' }));
        const reply = await get(server.port, '/');
        expect([reply.status, reply.text()]).toEqual([
            200,
            'Some()|Some(abc)|Some(bc)|None|Some(2)|None|None|Some(1)',
        ]);
        expect((await server.stop()).code).toBe(0);
    });
});

/** Copies the shipped application into a patched workspace and returns its path. */
function copyApp(w: Workspace, name: string): string {
    return w.app(name.replace(/\.lm$/, ''), readFileSync(join(appsDir, name), 'utf8'));
}

execution('go-http execution: cost and exit codes', () => {
    it('a request costs well under a millisecond of instance setup (a fresh instance each)', async () => {
        const server = await start(
            build(join(appsDir, 'server.lm'), { optimize: true, typeErrors: 'defer' }),
        );
        const count = 300;
        const started = performance.now();
        for (let i = 0; i < count; i++) expect((await get(server.port, '/')).status).toBe(200);
        const perRequest = (performance.now() - started) / count;
        // A generous bound; the figure is recorded in the plan. It includes a TCP connection.
        expect(perRequest).toBeLessThan(25);
        expect((await server.stop()).code).toBe(0);
    });

    it('usage errors exit 64 and name the problem', async () => {
        const built = build(join(appsDir, 'server.lm'), { optimize: false, typeErrors: 'strict' });
        const command = join(built.root, built.description.execution!.command);
        const outcome = (args: string[]) =>
            new Promise<{ code: number | null; stderr: string }>((done) => {
                const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] });
                let stderr = '';
                child.stderr!.on('data', (chunk) => (stderr += chunk));
                child.on('exit', (code) => done({ code, stderr }));
            });
        const extra = await outcome(['unexpected']);
        expect(extra.code).toBe(64);
        expect(extra.stderr).toContain('usage: go-http');
        const bad = await outcome(['-addr', '256.0.0.1:99999']);
        expect(bad.code).toBe(64);
        expect(bad.stderr).toContain('listen:');
    });
});
