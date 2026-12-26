// Stage 7 of docs/plans/platforms-plan-phase6.md: concurrency and async callbacks, built on the
// written contract (docs/plans/platforms-phase6-concurrency-contract.md): concurrency is one entry
// per instance across several instances, and host wakeups are events, not suspended operations.
//
//   1. layout and contract     toolchain-free: `worker-queue` manifest, operations implemented by both
//                              hosts, no resource anywhere (so no host can retain a borrow), the
//                              rejection of other targets, application checks
//   2. go-http, opt-in         `-concurrency N` (default 1): overlap proved with a barrier (it can only
//                              complete if N entries are inside the program at once), the cap, failure
//                              cleanup with every instance destroyed, shutdown with entries in flight,
//                              an entry that never returns (abandoned, exit 71), enter and destroy
//                              while an instance is running (LifecycleError)
//   3. worker-queue corpus     one script of protocol lines per case, identical transcripts on the Go and
//                              ts-node adapters (virtual clock: nothing here waits for time)
//   4. worker-queue, real      OS signals and the wall clock on both adapters; Go only: `-workers N`
//                              with shared counters, latches, shutdown with outstanding entries,
//                              cancellation, re-entry while suspended, failure cleanup under
//                              concurrency; ts-node refuses `-workers n > 1` and says why
//
// Synchronization never sleeps: tests wait for a line on the child's output (or a refused
// connection) with a deadline, and the hosts' latches hold entries in flight. Execution needs the Go
// toolchain (and Node, always present) and is skipped without Go unless LAMINAR_REQUIRE_CONCURRENCY=1,
// which the CI job sets; the toolchain-free parts always run.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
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
import { BackendDiagnostic, tsTarget } from '@/src/backend/target.ts';
import { CompileError } from '@/src/frontend.ts';
import { backendAvailable } from '../backend/backends.ts';
import { goNativeTarget } from '../boundary/helpers.ts';
import { CASES } from './worker-queue-corpus.ts';
import { resolvedAdapters } from './resolved-manifest.ts';

setDefaultTimeout(900_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const examples = join(repoRoot, 'examples/platforms');
const httpPlatform = join(examples, 'go-http/platform');
const httpApps = join(examples, 'go-http/apps');
const queueRoot = join(examples, 'worker-queue');
const queuePlatform = join(queueRoot, 'platform');
const queueApps = join(queueRoot, 'apps');

const roots: string[] = [];
const children: ChildProcess[] = [];
afterAll(() => {
    for (const child of children.splice(0)) child.kill('SIGKILL');
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tmp = (prefix: string) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    return root;
};

const hasGo = backendAvailable('go');
if (process.env.LAMINAR_REQUIRE_CONCURRENCY && !hasGo)
    throw Error('LAMINAR_REQUIRE_CONCURRENCY needs the Go toolchain');
const execution = hasGo ? describe : describe.skip;

type Adapter = 'go' | 'ts';
function request(
    file: string,
    adapter: Adapter,
    extra: Partial<PlatformProjectRequest> = {},
): PlatformProjectRequest {
    return {
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: file,
        target: adapter,
        typeErrors: 'strict',
        resolveTarget:
            adapter === 'go' ? () => goNativeTarget : () => tsTarget('phase6-concurrency'),
        ...extra,
    } as PlatformProjectRequest;
}

/** The first diagnostic of a failed toolchain-free emission, or `ok`. */
function diagnose(
    file: string,
    adapter: Adapter = 'go',
    extra: Partial<PlatformProjectRequest> = {},
) {
    try {
        emitProject(prepareProject(request(file, adapter, extra)));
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
// Builds, and a handle on a running child
// ---------------------------------------------------------------------------------------------

type Built = ReturnType<typeof buildArtifact>;
type Mode = { optimize: boolean; typeErrors: 'strict' | 'defer' };
const MODES: readonly Mode[] = [
    { optimize: false, typeErrors: 'strict' },
    { optimize: true, typeErrors: 'defer' },
];
const modeName = (mode: Mode) =>
    `${mode.optimize ? 'optimized' : 'ordinary'}+${mode.typeErrors === 'strict' ? 'strict' : 'deferred'}`;
const ORDINARY: Mode = MODES[0]!;
const DEFERRED: Mode = { optimize: false, typeErrors: 'defer' };

const buildRoot = tmp('laminar-phase6-concurrency-build-');
let buildCounter = 0;
const builds = new Map<string, Built>();

function build(file: string, adapter: Adapter, mode: Mode): Built {
    const key = `${file}|${adapter}|${mode.optimize}|${mode.typeErrors}`;
    let built = builds.get(key);
    if (!built) {
        built = buildArtifact(
            prepareProject(
                request(file, adapter, {
                    optimize: mode.optimize,
                    typeErrors: mode.typeErrors,
                    resolveTarget:
                        adapter === 'ts' ? () => tsTarget('phase6-concurrency') : undefined,
                }),
            ),
            {
                destination: join(buildRoot, String(buildCounter++)),
                optimize: mode.optimize,
                cache: { mode: 'disabled' },
            },
        );
        builds.set(key, built);
    }
    return built;
}

/** A build of an application in a private, possibly patched, copy of a platform. */
function buildPrivate(file: string, mode: Mode): Built {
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

type Exit = { code: number | null; signal: NodeJS.Signals | null };
const DEADLINE = 60_000;

type Session = {
    child: ChildProcess;
    /** Complete stdout lines so far. */
    out: () => string[];
    err: () => string;
    send: (text: string) => void;
    end: () => void;
    kill: (signal: NodeJS.Signals) => void;
    /** Resolves when `predicate` holds for the lines so far; fails with the transcript at the deadline. */
    waitFor: (predicate: (lines: string[]) => boolean, what: string) => Promise<void>;
    waitForErr: (predicate: (text: string) => boolean, what: string) => Promise<void>;
    exited: Promise<Exit>;
};

function launch(built: Built, args: string[] = [], env: Record<string, string> = {}): Session {
    const command = join(built.root, built.description.execution!.command);
    const child = spawn(command, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, ...env },
    });
    children.push(child);
    let stdout = '';
    let stderr = '';
    const watchers = new Set<() => void>();
    const notify = () => watchers.forEach((watcher) => watcher());
    child.stdout!.on('data', (chunk) => {
        stdout += chunk;
        notify();
    });
    child.stderr!.on('data', (chunk) => {
        stderr += chunk;
        notify();
    });
    child.stdin!.on('error', () => {});
    let done = false;
    // Waiting for an exit has a deadline too: a host that does not end is a failure, not a hang.
    const exited = new Promise<Exit>((resolve, reject) => {
        const timer = setTimeout(
            () => reject(Error(`did not exit\n${stdout}\n--- stderr\n${stderr}`)),
            DEADLINE,
        );
        child.on('exit', (code, signal) => {
            done = true;
            clearTimeout(timer);
            notify();
            resolve({ code, signal });
        });
    });
    const lines = () => {
        const all = stdout.split('\n');
        all.pop();
        return all;
    };
    const wait = (holds: () => boolean, what: string) =>
        new Promise<void>((resolve, reject) => {
            const check = () => {
                if (holds()) {
                    watchers.delete(check);
                    clearTimeout(timer);
                    resolve(undefined);
                } else if (done) {
                    watchers.delete(check);
                    clearTimeout(timer);
                    reject(
                        Error(`exited while waiting for ${what}\n${stdout}\n--- stderr\n${stderr}`),
                    );
                }
            };
            const timer = setTimeout(() => {
                watchers.delete(check);
                reject(Error(`timed out waiting for ${what}\n${stdout}\n--- stderr\n${stderr}`));
            }, DEADLINE);
            watchers.add(check);
            check();
        });
    return {
        child,
        out: lines,
        err: () => stderr,
        send: (text) => void child.stdin!.write(text.endsWith('\n') ? text : `${text}\n`),
        end: () => void child.stdin!.end(),
        kill: (signal) => void child.kill(signal),
        waitFor: (predicate, what) => wait(() => predicate(lines()), what),
        waitForErr: (predicate, what) => wait(() => predicate(stderr), what),
        exited,
    };
}

const has = (line: string) => (lines: string[]) => lines.includes(line);
const count = (prefix: string, n: number) => (lines: string[]) =>
    lines.filter((line) => line.startsWith(prefix)).length >= n;

/** Runs a whole script: every line, then end of input; resolves when the process has exited. */
async function script(built: Built, lines: readonly string[], args: string[] = []) {
    const session = launch(built, args);
    if (lines.length) session.send(lines.join('\n'));
    session.end();
    const exit = await session.exited;
    return { ...exit, stdout: session.out(), stderr: session.err() };
}

/** What differs by design between adapters is replaced (see the corpus header). */
const normalize = (lines: readonly string[]) =>
    lines.map((line) =>
        line.startsWith('instances: ')
            ? 'instances'
            : line.replace(/destroy=(lifecycle|none)/, 'destroy=*'),
    );

// ---------------------------------------------------------------------------------------------
// 1. Layout and contract
// ---------------------------------------------------------------------------------------------

const manifest = JSON.parse(readFileSync(join(queuePlatform, 'platform.json'), 'utf8'));
const httpManifest = JSON.parse(readFileSync(join(httpPlatform, 'platform.json'), 'utf8'));
const resolved = resolvedAdapters(join(queuePlatform, 'platform.json'));
const OPERATIONS: Record<string, [string, string]> = {
    // contract name: [Go method, ts export], both derived from the contract name
    'Worker.cancelled': ['WorkerCancelled', 'workerCancelled'],
    'Worker.shutdown': ['WorkerShutdown', 'workerShutdown'],
    'Worker.pause': ['WorkerPause', 'workerPause'],
    'Log.line': ['LogLine', 'logLine'],
    'Queue.publish': ['QueuePublish', 'queuePublish'],
    'Timer.after': ['TimerAfter', 'timerAfter'],
    'Timer.cancel': ['TimerCancel', 'timerCancel'],
    'Stats.incr': ['StatsIncr', 'statsIncr'],
    'Stats.get': ['StatsGet', 'statsGet'],
};

describe('worker-queue: layout and contract', () => {
    const { 'go-native': go, 'ts-node': ts } = manifest.adapters;

    it('advertises a Go executable and a ts-node embedded repeatable adapter, and nothing else', () => {
        expect(manifest.id).toBe('local:worker-queue');
        expect(Object.keys(manifest.adapters)).toEqual(['go-native', 'ts-node']);
        expect([resolved['go-native']!.product, go.entryPolicy]).toEqual(['executable', undefined]);
        expect([resolved['ts-node']!.product, ts.entryPolicy]).toEqual(['embedded', 'repeatable']);
        expect(manifest.entries).toEqual(['platformMessage', 'platformTimer', 'platformSignal']);
    });

    it('binds every operation in both manifests, and both hosts implement every binding', () => {
        expect(go).not.toHaveProperty('operations');
        expect(ts).not.toHaveProperty('operations');
        const goHost = readFileSync(join(queuePlatform, 'host/go/main.go'), 'utf8');
        const tsHost = readFileSync(join(queuePlatform, 'host/ts/host.ts'), 'utf8');
        for (const [goName, tsName] of Object.values(OPERATIONS)) {
            expect(goHost).toContain(`func (h *host) ${goName}(`);
            // A missing ts-node export is not caught at build time (stage 0, F5): pin it here.
            expect(tsHost).toContain(`export function ${tsName}(`);
        }
    });

    it('declares no resource: nothing a host lends, nothing it can retain, no handle table', () => {
        for (const file of [
            'Worker',
            'Log',
            'Queue',
            'Timer',
            'Stats',
            'Driver',
            'platform',
            'entry',
        ])
            expect(readFileSync(join(queuePlatform, `${file}.lm`), 'utf8')).not.toMatch(
                /type resource|~[A-Z]|\bmut [A-Z]/,
            );
        const emitted = emitProject(prepareProject(request(join(queueApps, 'jobs.lm'), 'go')));
        const bindings = emitted.files.find((file) =>
            file.path.endsWith('bindings/bindings.go'),
        )!.text;
        // Three wrappers, each taking one closed record of strings and integers; no handle type.
        expect(bindings.match(/^type LmPlatform(Message|Timer|Signal)Args struct/gm)).toHaveLength(
            3,
        );
        expect(bindings).not.toContain('uint64');
        expect(bindings).toContain('lmStateFinished'); // a Go instance serves one entry: an instance per event
    });

    it('rejects every other target before any toolchain probe, naming both adapters', () => {
        let probed = false;
        let message = '';
        try {
            prepareProject(
                request(join(queueApps, 'jobs.lm'), 'go', {
                    target: 'native',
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
        expect(message).toContain(
            'Platform local:worker-queue has no adapter for profile c-native',
        );
        expect(message).toEndWith('; supported: go-native, ts-node');
    });

    it('go-http gained concurrency by a host option only: no manifest field, no entry policy', () => {
        expect(Object.keys(httpManifest.adapters)).toEqual(['go-native']);
        expect(httpManifest.adapters['go-native'].entryPolicy).toBeUndefined();
        const host = readFileSync(join(httpPlatform, 'host/go/main.go'), 'utf8');
        expect(host).toContain('"concurrency"');
        expect(host).not.toContain('s.lock');
    });

    describe('what the contract imposes on an application', () => {
        const root = tmp('laminar-phase6-concurrency-ws-');
        const platform = join(root, 'platform');
        cpSync(queuePlatform, platform, { recursive: true });
        mkdirSync(join(root, 'apps'));
        const HEADER = `app { pf: platform "../platform" }
import pf.Log
import pf.Queue
import pf.Stats
import pf.Timer
import pf.Worker

`;
        const ROW =
            '={Worker.Error, !Log.Write, !Queue.Publish, !Timer.Schedule, !Worker.Control, !Stats.Count}>';
        const handlers = {
            onMessage: `onMessage :: (Queue.Message) ${ROW} ()\nfn onMessage(message) { () }\n`,
            onTimer: `onTimer :: (Timer.Tick) ${ROW} ()\nfn onTimer(tick) { () }\n`,
            onSignal: `onSignal :: (Worker.Signal) ${ROW} ()\nfn onSignal(signal) { () }\n`,
        };
        const app = (name: string, body: string) => {
            const file = join(root, 'apps', `${name}.lm`);
            writeFileSync(file, HEADER + body);
            return file;
        };
        const all = Object.values(handlers).join('\n');

        it('accepts the shipped applications for both adapters (the trap needs deferred errors)', () => {
            for (const adapter of ['go', 'ts'] as const) {
                expect(diagnose(join(queueApps, 'jobs.lm'), adapter).code).toBe('ok');
                expect(
                    diagnose(join(queueApps, 'jobs.lm'), adapter, { typeErrors: 'defer' }).code,
                ).toBe('ok');
                expect(
                    diagnose(join(queueApps, 'trap.lm'), adapter, { typeErrors: 'defer' }).code,
                ).toBe('ok');
            }
            expect(diagnose(join(queueApps, 'trap.lm'), 'go', { typeErrors: 'strict' }).code).toBe(
                'type-mismatch',
            );
        });

        it('accepts a minimal application and requires all three handlers', () => {
            expect(diagnose(app('minimal', all)).code).toBe('ok');
            for (const missing of Object.keys(handlers)) {
                const rest = Object.entries(handlers)
                    .filter(([name]) => name !== missing)
                    .map(([, text]) => text)
                    .join('\n');
                expect([missing, diagnose(app(`no-${missing}`, rest)).code === 'ok']).toEqual([
                    missing,
                    false,
                ]);
            }
        });

        it('rejects a checked error outside Worker.Error and an effect the contract does not grant', () => {
            const foreign = `onMessage :: (Queue.Message) ${ROW} ()\nfn onMessage(message) { throw Teapot("short and stout") }\n`;
            expect(
                diagnose(
                    app(
                        'foreign-error',
                        foreign + [handlers.onTimer, handlers.onSignal].join('\n'),
                    ),
                ).code,
            ).not.toBe('ok');
            const narrow = `onMessage :: (Queue.Message) ={Worker.Error, ![]}> ()\nfn onMessage(message) { Log.line("not granted") }\n`;
            expect(
                diagnose(
                    app(
                        'foreign-effect',
                        narrow + [handlers.onTimer, handlers.onSignal].join('\n'),
                    ),
                ).code,
            ).not.toBe('ok');
        });

        it('keeps the authority rules: no hosted declarations in an application', () => {
            expect(
                diagnose(
                    app(
                        'hosted',
                        'type Evil = []\nimpl Evil { hosted run :: (String) => () }\n' + all,
                    ),
                ).code,
            ).toBe('platform/unauthorized-hosted');
        });
    });
});

// ---------------------------------------------------------------------------------------------
// 2. go-http: the opt-in to concurrent entries
// ---------------------------------------------------------------------------------------------

const CRLF = '\r\n';

/** One request on one connection, written byte for byte and read to the end. */
function http(port: number, target: string): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
        const socket = connect(port, '127.0.0.1');
        const chunks: Buffer[] = [];
        socket.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        socket.on('error', reject);
        socket.on('end', () => {
            const all = Buffer.concat(chunks).toString('utf8');
            const status = /^HTTP\/1\.1 (\d+) /.exec(all);
            if (!status) return reject(Error(`no response in ${JSON.stringify(all)}`));
            resolve({ status: Number(status[1]), text: all.slice(all.indexOf(CRLF + CRLF) + 4) });
        });
        socket.write(
            `GET ${target} HTTP/1.1${CRLF}Host: test${CRLF}Connection: close${CRLF}${CRLF}`,
        );
    });
}

/** Resolves when a connection to the port is refused (the listener has closed). */
async function refused(port: number): Promise<void> {
    const deadline = Date.now() + DEADLINE;
    for (;;) {
        const gone = await new Promise<boolean>((resolve) => {
            const socket = connect(port, '127.0.0.1');
            socket.on('connect', () => {
                socket.destroy();
                resolve(false);
            });
            socket.on('error', () => resolve(true));
        });
        if (gone) return;
        if (Date.now() > deadline) throw Error('the listener never closed');
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

async function serve(built: Built, args: string[] = [], env: Record<string, string> = {}) {
    const session = launch(built, ['-addr', '127.0.0.1:0', ...args], env);
    await session.waitFor(
        (lines) => lines.some((line) => /^listening http:\/\/127\.0\.0\.1:\d+$/.test(line)),
        'the listening line',
    );
    const port = Number(
        /:(\d+)$/.exec(session.out().find((line) => line.startsWith('listening'))!)![1],
    );
    return { ...session, port };
}

const HTTP_HEADER = `app { pf: platform "../platform" }
import pf.Http
import pf.Log

`;
/** `/probe/<name>` writes the name to the log (the hook the patched host acts on) and answers 200. */
const PROBE_APP = `${HTTP_HEADER}handle :: (mut Http.Request) ={Http.Error, !Log.Write}> Http.Response
fn handle(mut request) {
    let path = dup(~request.path)
    match Http.stripPrefix(path, "/probe/") {
        Option.Some(name) -> {
            Log.line(name)
            Http.text(200, "ok \${name}")
        }
        Option.None -> throw NotFound("no route")
    }
}
`;

/** A private go-http with test probes in its LogLine operation, built for a given application. */
function probed(appText: string): Built {
    const root = tmp('laminar-phase6-concurrency-http-');
    const platform = join(root, 'platform');
    cpSync(httpPlatform, platform, { recursive: true });
    mkdirSync(join(root, 'apps'));
    const path = join(platform, 'host/go/main.go');
    let go = readFileSync(path, 'utf8');
    const edits: [string, string][] = [
        ['type host struct{}', 'type host struct{ self *bindings.Instance }'],
        [
            'func (host) LogLine(text string) bindings.LmLogLineOutcome {\n\tlogf("log: %s", text)\n',
            'func (h *host) LogLine(text string) bindings.LmLogLineOutcome {\n\tlogf("log: %s", text)\n\tprobe(h, text)\n',
        ],
        [
            'instance, fatal := bindings.New(host{})',
            'h := &host{}\n\tinstance, fatal := bindings.New(h)\n\th.self = instance',
        ],
    ];
    for (const [from, to] of edits) {
        if (!go.includes(from)) throw Error(`go-http host changed: ${from}`);
        go = go.replace(from, to);
    }
    go += `
var (
	barrierMu      sync.Mutex
	barrierArrived int
	barrierCh      = make(chan struct{})
	gateCh         = make(chan struct{})
	inflightNow    int32
)

func init() {
	// A byte on standard input opens the gate (and so does closing it).
	go func() {
		var b [1]byte
		_, _ = os.Stdin.Read(b[:])
		close(gateCh)
	}()
}

func code(f *bindings.Fatal) string {
	if f == nil {
		return "none"
	}
	return f.Code
}

// probe is what the tests hang on the program's Log.line: hold entries inside the host, or touch
// the instance that is running.
func probe(h *host, text string) {
	switch text {
	case "barrier": // completes only when BARRIER entries are inside Line at once
		n, _ := strconv.Atoi(os.Getenv("BARRIER"))
		barrierMu.Lock()
		barrierArrived++
		if barrierArrived == n {
			close(barrierCh)
		}
		barrierMu.Unlock()
		select {
		case <-barrierCh:
		case <-time.After(30 * time.Second):
			logf("BARRIER TIMEOUT")
		}
	case "gate":
		<-gateCh
	case "hang":
		select {}
	case "count":
		logf("inflight=%d", atomic.AddInt32(&inflightNow, 1))
		time.Sleep(30 * time.Millisecond)
		atomic.AddInt32(&inflightNow, -1)
	case "reenter": // a nested entry and a Destroy on the instance that is running
		out := h.self.PlatformHandle(bindings.LmPlatformHandleArgs{})
		destroyed := h.self.Destroy()
		logf("reenter entry=%d destroy=%s", out.Status, code(destroyed))
	case "poke": // the same from another goroutine, while this entry is suspended waiting for it
		done := make(chan struct{})
		go func() {
			out := h.self.PlatformHandle(bindings.LmPlatformHandleArgs{})
			destroyed := h.self.Destroy()
			logf("poke entry=%d destroy=%s", out.Status, code(destroyed))
			close(done)
		}()
		<-done
	case "panic":
		panic("host boom")
	}
}
`;
    writeFileSync(path, go);
    const file = join(root, 'apps', 'probe.lm');
    writeFileSync(file, appText);
    return buildPrivate(file, ORDINARY);
}

execution('go-http concurrency: the opt-in', () => {
    it('refuses nonsense options with the usage line', async () => {
        const built = build(join(httpApps, 'server.lm'), 'go', ORDINARY);
        for (const args of [
            ['-concurrency', '0'],
            ['-grace', '-1s'],
        ]) {
            const session = launch(built, ['-addr', '127.0.0.1:0', ...args]);
            session.end();
            expect((await session.exited).code).toBe(64);
            expect(session.err()).toContain('usage: go-http');
            expect(session.err()).toContain('[-concurrency n]');
        }
    });

    it('overlaps entries only when asked: a barrier of 4 completes with -concurrency 4', async () => {
        const built = probed(PROBE_APP);
        const server = await serve(built, ['-concurrency', '4'], { BARRIER: '4' });
        // The barrier completes only if four entries are inside the program at the same time.
        const replies = await Promise.all(
            Array.from({ length: 4 }, () => http(server.port, '/probe/barrier')),
        );
        expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200, 200]);
        expect(server.err()).not.toContain('BARRIER TIMEOUT');
        server.kill('SIGTERM');
        expect((await server.exited).code).toBe(0);
        expect(server.err()).toMatch(/shutdown: instances created=4 destroyed=4 live=0/);
    });

    for (const cap of [1, 3]) {
        it(`never exceeds -concurrency ${cap}, and every request is answered`, async () => {
            const built = probed(PROBE_APP);
            const server = await serve(built, cap === 1 ? [] : ['-concurrency', String(cap)]);
            const replies = await Promise.all(
                Array.from({ length: 15 }, () => http(server.port, '/probe/count')),
            );
            expect(replies.map((reply) => reply.status)).toEqual(Array(15).fill(200));
            const seen = [...server.err().matchAll(/inflight=(\d+)/g)].map((match) =>
                Number(match[1]),
            );
            expect(seen).toHaveLength(15);
            expect(Math.max(...seen)).toBeLessThanOrEqual(cap);
            server.kill('SIGTERM');
            expect((await server.exited).code).toBe(0);
        });
    }

    it('answers a nested entry and a Destroy on a running instance with LifecycleError, from inside and from another goroutine', async () => {
        const built = probed(PROBE_APP);
        const server = await serve(built, ['-concurrency', '2']);
        for (const name of ['reenter', 'poke']) {
            const reply = await http(server.port, `/probe/${name}`);
            // The entry that was touched completes normally.
            expect([name, reply.status]).toEqual([name, 200]);
            expect(server.err()).toContain(`${name} entry=3 destroy=lifecycle`);
        }
        expect((await http(server.port, '/probe/fine')).status).toBe(200);
        server.kill('SIGTERM');
        expect((await server.exited).code).toBe(0);
    });

    it('a trap or a host panic ends one entry; the rest are served and every instance is destroyed', async () => {
        const built = probed(PROBE_APP);
        const server = await serve(built, ['-concurrency', '4']);
        const targets = Array.from({ length: 40 }, (_, i) =>
            i % 4 === 0 ? '/probe/panic' : '/probe/ok',
        );
        const replies = await Promise.all(targets.map((target) => http(server.port, target)));
        replies.forEach((reply, i) => {
            expect(reply.status).toBe(i % 4 === 0 ? 500 : 200);
            if (i % 4 === 0) expect(reply.text).toBe('internal error\n');
        });
        server.kill('SIGTERM');
        expect((await server.exited).code).toBe(0);
        expect(server.err().match(/fatal: panic: host or runtime panic/g)).toHaveLength(10);
        expect(server.err()).toMatch(/shutdown: instances created=40 destroyed=40 live=0/);
    });

    for (const mode of MODES) {
        describe(`the shipped host, ${modeName(mode)}`, () => {
            it('serves concurrent requests the way a sequential run does, with intact log lines', async () => {
                const server = await serve(build(join(httpApps, 'server.lm'), 'go', mode), [
                    '-concurrency',
                    '8',
                ]);
                const targets = ['/', '/greet/a', '/missing', '/query?x=1', '/status/418', '/log'];
                const expected = [200, 200, 404, 200, 418, 200];
                const replies = await Promise.all(
                    Array.from({ length: 96 }, (_, i) =>
                        http(server.port, targets[i % targets.length]!),
                    ),
                );
                replies.forEach((reply, i) =>
                    expect(reply.status).toBe(expected[i % expected.length]!),
                );
                expect(replies[1]!.text).toBe('héllo, a');
                // Log.line is the one host resource instances share (synchronized): 16 intact lines.
                await server.waitForErr(
                    (text) => (text.match(/^log: héllo from handle$/gm) ?? []).length === 16,
                    'sixteen log lines',
                );
                expect(
                    server
                        .err()
                        .split('\n')
                        .filter((line) => line.startsWith('log: '))
                        .every((line) => line === 'log: héllo from handle'),
                ).toBe(true);
                server.kill('SIGTERM');
                expect((await server.exited).code).toBe(0);
                expect(server.err()).toMatch(/shutdown: instances created=96 destroyed=96 live=0/);
            });

            it('survives traps arriving concurrently, one failed entry at a time', async () => {
                const trapMode: Mode = { optimize: mode.optimize, typeErrors: 'defer' };
                const server = await serve(build(join(httpApps, 'trap.lm'), 'go', trapMode), [
                    '-concurrency',
                    '8',
                ]);
                const targets = Array.from({ length: 60 }, (_, i) =>
                    i % 3 === 0 ? '/trap' : i % 3 === 1 ? '/' : '/missing',
                );
                const replies = await Promise.all(
                    targets.map((target) => http(server.port, target)),
                );
                replies.forEach((reply, i) => expect(reply.status).toBe([500, 200, 404][i % 3]!));
                expect((await http(server.port, '/')).text).toBe('ok');
                server.kill('SIGTERM');
                expect((await server.exited).code).toBe(0);
                expect(server.err().match(/fatal: deferred-type-error: /g)).toHaveLength(20);
                expect(server.err()).toMatch(/shutdown: instances created=61 destroyed=61 live=0/);
            });
        });
    }

    it('shutdown with entries in flight: the listener closes at once, every started entry completes, exit 0', async () => {
        const built = probed(PROBE_APP);
        const server = await serve(built, ['-concurrency', '4']);
        const flying = Array.from({ length: 4 }, () => http(server.port, '/probe/gate'));
        await server.waitForErr(
            (text) => (text.match(/^log: gate$/gm) ?? []).length === 4,
            'four entries at the gate',
        );
        server.kill('SIGTERM');
        await refused(server.port); // no new request is accepted while the four are still inside
        server.send('open'); // a byte on stdin opens the gate
        const replies = await Promise.all(flying);
        expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200, 200]);
        expect((await server.exited).code).toBe(0);
        expect(server.err()).toMatch(/shutdown: instances created=4 destroyed=4 live=0/);
    });

    it('an entry that never returns is reported at shutdown and abandoned: exit 71, one live instance', async () => {
        const built = probed(PROBE_APP);
        const server = await serve(built, ['-concurrency', '2', '-grace', '300ms']);
        const stuck = http(server.port, '/probe/hang').catch(() => ({ status: 0, text: '' }));
        await server.waitForErr((text) => text.includes('log: hang'), 'the entry that hangs');
        expect((await http(server.port, '/probe/fine')).status).toBe(200); // another instance is unaffected
        server.kill('SIGTERM');
        const exit = await server.exited;
        expect(exit.code).toBe(71);
        expect(server.err()).toMatch(/shutdown: instances created=2 destroyed=1 live=1/);
        expect(server.err()).toContain('shutdown: 1 entry abandoned');
        expect((await stuck).status).toBe(0);
    });
});

// ---------------------------------------------------------------------------------------------
// 3. worker-queue: the sequential corpus on both adapters
// ---------------------------------------------------------------------------------------------

const jobs = join(queueApps, 'jobs.lm');
const trap = join(queueApps, 'trap.lm');
const adapters: readonly Adapter[] = ['go', 'ts'];

execution('worker-queue: the corpus is the same on both adapters', () => {
    for (const adapter of adapters) {
        for (const mode of MODES) {
            describe(`${adapter}, ${modeName(mode)}`, () => {
                for (const testCase of CASES) {
                    it(`${testCase.name}: ${testCase.note}`, async () => {
                        const built = build(testCase.app === 'jobs' ? jobs : trap, adapter, {
                            ...mode,
                            typeErrors: testCase.app === 'trap' ? 'defer' : mode.typeErrors,
                        });
                        const result = await script(built, testCase.script);
                        expect(normalize(result.stdout)).toEqual(testCase.expected);
                        expect(result.code).toBe(0);
                        if (testCase.app === 'trap') {
                            expect(result.stderr.match(/^fatal: /gm)).toHaveLength(3);
                            expect(result.stderr).not.toContain('leaks:');
                        }
                    });
                }
            });
        }
    }

    it('the nested-entry line is exact per adapter: Go also tries Destroy, ts-node has none', async () => {
        const nested = CASES.find((entry) => entry.name === 'nested-entry')!;
        const go = await script(build(jobs, 'go', ORDINARY), nested.script);
        const ts = await script(build(jobs, 'ts', ORDINARY), nested.script);
        expect(go.stdout).toContain('nested entry=lifecycle destroy=lifecycle');
        expect(ts.stdout).toContain('nested entry=lifecycle destroy=none');
    });

    for (const adapter of adapters) {
        describe(`${adapter}: end of input is shutdown`, () => {
            it('reports what was never delivered and exits 0', async () => {
                const result = await script(build(jobs, adapter, ORDINARY), [
                    'push echo a',
                    'push echo b',
                    'signal HUP',
                    'push later t',
                ]);
                expect(result.code).toBe(0);
                expect(
                    result.stdout.filter(
                        (line) => line.startsWith('shutdown:') || line.startsWith('pending'),
                    ),
                ).toEqual([
                    'shutdown: delivered=0 abandoned=0 dead=0 pending-messages=3 pending-ticks=0 pending-timers=0 pending-signals=1 unfinished=0',
                    'pending message m1 echo',
                    'pending message m2 echo',
                    'pending message m3 later',
                    'pending signal s1 HUP',
                ]);
            });

            it('a bad command is an error line, not a failure', async () => {
                const result = await script(build(jobs, adapter, ORDINARY), [
                    'frobnicate',
                    'push',
                    'advance x',
                    'signal',
                    'status',
                ]);
                expect(result.code).toBe(0);
                expect(result.stdout.slice(1, 6)).toEqual([
                    'error unknown command frobnicate',
                    'error empty topic',
                    'error advance needs a number of milliseconds',
                    'error signal needs a name',
                    'status ready=0 timers=0 inflight=0 now=0 dead=0',
                ]);
            });
        });
    }
});

// ---------------------------------------------------------------------------------------------
// 4. worker-queue: real signals and clock on both adapters; concurrency on Go; ts-node refuses
// ---------------------------------------------------------------------------------------------

execution('worker-queue: operating system signals and the wall clock', () => {
    for (const adapter of adapters) {
        describe(adapter, () => {
            it('delivers SIGHUP and SIGUSR2 as events and treats SIGTERM as shutdown', async () => {
                const session = launch(build(jobs, adapter, ORDINARY));
                await session.waitFor(has('ready workers=1 clock=virtual auto=false'), 'ready');
                session.kill('SIGHUP');
                await session.waitFor(has('queued s1 HUP'), 'the HUP event');
                session.kill('SIGUSR2');
                await session.waitFor(has('queued s2 USR2'), 'the USR2 event');
                session.send('drain');
                await session.waitFor(has('drained delivered=3'), 'the drain'); // HUP, USR2 and its echo
                session.send('push later pending');
                session.send('drain');
                await session.waitFor(count('drained', 2), 'the second drain');
                session.kill('SIGTERM');
                const exit = await session.exited;
                expect(exit.code).toBe(0);
                const lines = session.out();
                expect(lines).toContain('log signal HUP (1)');
                expect(lines).toContain('log signal USR2 (1)');
                expect(lines).toContain('log echo from-usr2 (attempt 1)');
                expect(lines).toContain('shutdown requested (signal)');
                expect(lines).toContain('pending timer pending due=100');
            });

            it('with -clock real -auto a timer fires by itself once the wall clock reaches it', async () => {
                const session = launch(build(jobs, adapter, ORDINARY), ['-clock', 'real', '-auto']);
                await session.waitFor(has('ready workers=1 clock=real auto=true'), 'ready');
                session.send('push later wall'); // due 100 ms after the clock reading at delivery
                await session.waitFor(
                    (lines) => lines.some((line) => /^log timer wall due=\d+ now=\d+$/.test(line)),
                    'the timer',
                );
                const [, due, now] = /^log timer wall due=(\d+) now=(\d+)$/.exec(
                    session.out().find((line) => line.startsWith('log timer wall'))!,
                )!;
                expect(Number(due)).toBeGreaterThanOrEqual(100);
                expect(Number(now)).toBeGreaterThanOrEqual(Number(due));
                session.send('shutdown');
                expect((await session.exited).code).toBe(0);
            });
        });
    }
});

describe('worker-queue: the ts-node adapter does not opt in to concurrency', () => {
    it('refuses -workers n > 1 with the reason, and a latch command has nothing to hold', async () => {
        const built = build(jobs, 'ts', ORDINARY);
        const refusal = await script(built, [], ['-workers', '4']);
        expect(refusal.code).toBe(64);
        expect(refusal.stderr).toContain('does not run entries concurrently');
        expect(refusal.stderr).toContain('LifecycleError');
        for (const args of [['-workers', '0'], ['-nonsense'], ['-clock', 'sundial']]) {
            const bad = await script(built, [], args);
            expect([args, bad.code]).toEqual([args, 64]);
        }
        const latch = await script(built, ['!latch g 2', 'status']);
        expect(latch.stdout[1]).toBe(
            'error !latch needs concurrent entries (this adapter has one thread)',
        );
    });
});

execution('worker-queue on Go: concurrent entries', () => {
    const built = () => build(jobs, 'go', ORDINARY);

    it('refuses -workers 0 and unknown clocks with the usage line', async () => {
        for (const args of [['-workers', '0'], ['-clock', 'sundial'], ['stray']]) {
            const result = await script(built(), [], args);
            expect([args, result.code]).toEqual([args, 64]);
            expect(result.stderr).toContain('usage: worker-queue');
        }
    });

    it('shared counters are synchronized: 200 entries on 8 workers see each value exactly once', async () => {
        const lines = Array.from({ length: 200 }, () => 'push count c');
        const result = await script(built(), [...lines, 'drain'], ['-workers', '8']);
        expect(result.code).toBe(0);
        const values = result.stdout
            .map((line) => /^log count c=(\d+)$/.exec(line)?.[1])
            .filter((value): value is string => value !== undefined)
            .map(Number)
            .sort((a, b) => a - b);
        expect(values).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
        expect(result.stdout).toContain('drained delivered=200');
        expect(result.stdout).toContain('instances: created=200 live=0');
    });

    it('overlaps inside the worker: a latch of 4 is released only when 4 entries are in flight', async () => {
        const session = launch(built(), ['-workers', '4']);
        session.send('!latch g 4');
        for (let i = 0; i < 4; i++) session.send('push wait g');
        session.send('drain');
        await session.waitFor(has('drained delivered=4'), 'the drain');
        session.end();
        expect((await session.exited).code).toBe(0);
        expect(session.out().filter((line) => line === 'log wait:g')).toHaveLength(4);
        expect(session.out().some((line) => line.startsWith('latch-timeout'))).toBe(false);
    });

    it('gives the results of a sequential run, in any order (workers 1 versus 6)', async () => {
        const batch = [
            ...Array.from({ length: 30 }, (_, i) => `push echo e${i}`),
            ...Array.from({ length: 6 }, (_, i) => `push reject r${i}`),
            'push flaky f1',
            'push flaky f2',
            'push nothing',
            'drain',
        ];
        const run = async (workers: number) =>
            (await script(built(), batch, ['-workers', String(workers)])).stdout
                .filter((line) => !line.startsWith('ready ') && !line.startsWith('instances:'))
                .sort();
        const sequential = await run(1);
        expect(sequential.filter((line) => line.startsWith('done m')).length).toBe(
            30 + 6 + 1 + 2 * 3,
        ); // echoes, rejects, one unknown topic, two flaky x 3 deliveries
        expect(await run(6)).toEqual(sequential);
    });

    it('caps the entries in flight at -workers, and starts nothing more once shutdown begins', async () => {
        const session = launch(built(), ['-workers', '3', '-grace', '30s']);
        session.send('!hold h');
        for (let i = 0; i < 5; i++) session.send('push wait h');
        session.send('drain');
        await session.waitFor(count('log wait:h', 3), 'three entries held');
        session.send('!status');
        await session.waitFor(count('status', 1), 'the status');
        expect(session.out().find((line) => line.startsWith('status'))).toBe(
            'status ready=2 timers=0 inflight=3 now=0 dead=0',
        );
        session.send('!stop');
        await session.waitFor(has('shutdown requested (stop)'), 'the stop');
        // The three entries in flight are not interrupted and nothing else starts.
        session.send('!release h');
        const exit = await session.exited;
        expect(exit.code).toBe(0);
        const lines = session.out();
        expect(lines.filter((line) => line.startsWith('done m'))).toHaveLength(3);
        expect(lines).toContain(
            'shutdown: delivered=3 abandoned=0 dead=0 pending-messages=2 pending-ticks=0 pending-timers=0 pending-signals=0 unfinished=0',
        );
        expect(lines).toContain('instances: created=3 live=0');
        expect(lines.filter((line) => line.startsWith('log wait:h'))).toHaveLength(3);
    });

    it('cancels cooperatively: a handler that polls sees an external stop and returns', async () => {
        const session = launch(built(), ['-workers', '2']);
        session.send('push spin x');
        session.send('push echo waiting');
        session.send('drain');
        await session.waitFor(has('log spinning'), 'the spinning handler');
        await session.waitFor(
            has('done m2 message echo ack'),
            'the other handler, on its own instance',
        );
        session.send('!stop');
        const exit = await session.exited;
        expect(exit.code).toBe(0);
        const lines = session.out();
        expect(lines).toContain('log cancelled');
        expect(lines).toContain('done m1 message spin ack');
        expect(lines.some((line) => line.startsWith('abandoned'))).toBe(false);
    });

    it('an entry that never returns is abandoned: reported, exit 71, one live instance', async () => {
        const session = launch(built(), ['-workers', '2', '-grace', '300ms']);
        session.send('!hold never');
        session.send('push wait never');
        session.send('push echo next');
        session.send('drain');
        await session.waitFor(has('log wait:never'), 'the entry that hangs');
        await session.waitFor(has('done m2 message echo ack'), 'the entry on the other instance');
        session.send('!stop');
        const exit = await session.exited;
        expect(exit.code).toBe(71);
        const lines = session.out();
        expect(lines).toContain(
            'shutdown: delivered=1 abandoned=1 dead=0 pending-messages=0 pending-ticks=0 pending-timers=0 pending-signals=0 unfinished=0',
        );
        expect(lines).toContain('instances: created=2 live=1');
        expect(lines).toContain('abandoned m1 wait');
        expect(session.err()).toContain('leaks: abandoned=1');
    });

    it('re-entry and Destroy while an entry is suspended are LifecycleError; other instances run meanwhile', async () => {
        const session = launch(built(), ['-workers', '2']);
        session.send('!hold h');
        session.send('push wait h');
        session.send('push echo meanwhile');
        session.send('drain');
        await session.waitFor(has('log wait:h'), 'the suspended entry');
        await session.waitFor(
            has('done m2 message echo ack'),
            'an entry on another instance while one is suspended',
        );
        // The entry logs just before it is recorded as suspended, so an early poke can find none.
        const pokes = () => session.out().filter((line) => /^poked \d+$/.test(line));
        for (let sent = 1; !pokes().includes('poked 1') && sent <= 100; sent++) {
            session.send('!poke');
            await session.waitFor(() => pokes().length === sent, 'the poke');
        }
        expect(pokes().at(-1)).toBe('poked 1');
        expect(session.out()).toContain('poked entry=lifecycle destroy=lifecycle');
        session.send('!release h');
        await session.waitFor(has('done m1 message wait ack'), 'the suspended entry completing');
        await session.waitFor(has('drained delivered=2'), 'the drain');
        session.end();
        expect((await session.exited).code).toBe(0);
    });

    it('unexpected failures under concurrency end one entry each; every instance is destroyed', async () => {
        const trapped = build(trap, 'go', DEFERRED);
        const events = [
            ...Array.from({ length: 20 }, () => 'push trap x'),
            ...Array.from({ length: 30 }, (_, i) => `push ok o${i}`),
            ...Array.from({ length: 10 }, () => 'signal HUP'),
            ...Array.from({ length: 10 }, () => 'signal USR2'),
        ];
        const result = await script(trapped, [...events, 'drain'], ['-workers', '6']);
        expect(result.code).toBe(0);
        expect(result.stdout).toContain('drained delivered=70');
        expect(result.stdout.filter((line) => /^done \S+ \w+ \S+ fatal$/.test(line))).toHaveLength(
            30,
        );
        expect(result.stdout.filter((line) => / ack$/.test(line))).toHaveLength(40);
        expect(result.stdout).toContain('instances: created=70 live=0');
        expect(result.stderr.match(/^fatal: /gm)).toHaveLength(30);
    });
});
