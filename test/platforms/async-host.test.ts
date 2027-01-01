/**
 * Operations of a host that are declared `!Async` (docs/done/async-plan.md, phase 6): one waits
 * while other tasks run, and is interrupted when its task is cancelled. Every program here has a
 * host in TypeScript and one in Go. The requests go to a server of this file's own.
 */
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawn } from 'node:child_process';
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRuntime } from '@/src/backends/ts/runtime.ts';
import { executeTypedProgram, type ForeignOperation } from '@/src/eval-typed.ts';
import { buildArtifact, emitProject, prepareProject } from '@/src/platform-project.ts';
import { contractCheckTarget } from '@/src/platform-target.ts';
import { construct } from '@/src/runtime-values.ts';
import { backendAvailable } from '../backend/backends.ts';

setDefaultTimeout(120_000);

const examples = join(import.meta.dir, '../../examples/platforms');
const roots: string[] = [];
const closing: (() => void)[] = [];
afterAll(() => {
    for (const close of closing) close();
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const temporary = (): string => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-async-host-')));
    roots.push(root);
    return root;
};
const write = (root: string, files: Record<string, string>): void => {
    for (const [name, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, name)), { recursive: true });
        writeFileSync(join(root, name), text);
    }
};
const prepare = (file: string, target: string, check = false) =>
    prepareProject({
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: file,
        target,
        typeErrors: 'strict',
        ...(check ? { resolveTarget: contractCheckTarget } : {}),
    });

/** Builds a program, and runs it beside this process, which may have to serve it. */
async function run(file: string, target: string, serve: () => Promise<unknown> = async () => {}) {
    const built = buildArtifact(prepare(file, target), {
        destination: join(dirname(file), `out-${target}`),
        cache: { mode: 'disabled' },
    });
    const child = spawn(join(built.root, built.description.execution!.command), []);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const stuck = setTimeout(() => child.kill('SIGKILL'), 20_000);
    const ended = new Promise<number | null>((done) => child.on('close', done));
    // What it does not ask for by its end, it never does.
    await Promise.race([ended, serve()]);
    const status = await ended;
    clearTimeout(stuck);
    return { status, stdout, stderr };
}

const targets = ['ts', 'go'] as const;
const when = (target: string) => (target === 'ts' || backendAvailable('go') ? it : it.skip);

/** A program of the `async-cli` platform. */
const asyncCli = (body: string): string => {
    const root = temporary();
    cpSync(join(examples, 'async-cli'), join(root, 'pf'), {
        recursive: true,
        filter: (path) => !path.endsWith('laminar_generated'),
    });
    write(root, { 'main.lm': `app { pf: platform "./pf" }\n${body}` });
    return join(root, 'main.lm');
};

/**
 * A server that answers no request until the test says so. `asked` waits until a path has been
 * asked for, and `over` until its request is answered, or given up.
 */
async function server() {
    const requests = new Map<string, ServerResponse>();
    const over = new Map<string, string>();
    let waiting: (() => void)[] = [];
    const changed = () => {
        const all = waiting;
        waiting = [];
        for (const next of all) next();
    };
    const until = async (done: () => boolean) => {
        while (!done()) await new Promise<void>((next) => waiting.push(next));
    };
    const listening = createServer((request, response) => {
        const path = request.url!;
        requests.set(path, response);
        response.on('close', () => {
            over.set(path, response.writableFinished ? 'answered' : 'aborted');
            changed();
        });
        changed();
    });
    await new Promise<void>((done) => listening.listen(0, '127.0.0.1', done));
    closing.push(() => {
        listening.closeAllConnections();
        listening.close();
    });
    return {
        url: `http://127.0.0.1:${(listening.address() as AddressInfo).port}`,
        asked: (path: string) => until(() => requests.has(path)),
        answer: (path: string, status: number, text: string) =>
            void requests.get(path)!.writeHead(status).end(text),
        async over(path: string) {
            await until(() => over.has(path));
            return over.get(path);
        },
    };
}

const both = (url: string) => `
fn loadBoth(a, b) {
    let left = ~async Http.fetch("${url}\${a}")
    let right = ~async Http.fetch("${url}\${b}")
    (Task.await(~left), Task.await(~right))
}
`;

describe('two requests', () => {
    for (const target of targets) {
        when(target)(`are under way at the same time: ${target}`, async () => {
            const { url, asked, answer } = await server();
            const file = asyncCli(`${both(url)}
fn main() {
    let (a, b) = loadBoth("/a", "/b")
    Console.line("\${a} \${b}")
}`);
            const ran = await run(file, target, async () => {
                // Neither is answered before both have been asked for.
                await Promise.all([asked('/a'), asked('/b')]);
                answer('/b', 200, 'second');
                answer('/a', 200, 'first');
            });
            expect(ran).toEqual({ status: 0, stdout: 'first second\n', stderr: '' });
        });

        when(target)(`end together if the first fails: ${target}`, async () => {
            const { url, asked, answer, over } = await server();
            const file = asyncCli(`${both(url)}
fn main() {
    try {
        loadBoth("/a", "/b")
        Console.line("not reached")
    } catch { FetchFailed(why) -> Console.line("failed: \${why}") }
    // The program goes on, so it was not its end that aborted the other request.
    Console.line(Http.fetch("${url}/after"))
}`);
            const ran = await run(file, target, async () => {
                await Promise.all([asked('/a'), asked('/b')]);
                answer('/a', 503, 'busy');
                expect(await over('/b')).toBe('aborted');
                await asked('/after');
                answer('/after', 200, 'after');
            });
            expect(ran).toEqual({
                status: 0,
                stdout: `failed: ${url}/a: 503\nafter\n`,
                stderr: '',
            });
        });

        when(target)(`beside a detached one, which ends with the program: ${target}`, async () => {
            const { url, asked, answer, over } = await server();
            const file = asyncCli(`
fn forget() { try { Http.fetch("${url}/detached")
    () } catch { FetchFailed(_) -> () } }
fn main() {
    Task.detach(~async forget())
    Console.line(Http.fetch("${url}/main"))
}`);
            const ran = await run(file, target, async () => {
                await Promise.all([asked('/detached'), asked('/main')]);
                answer('/main', 200, 'done');
            });
            expect(ran).toEqual({ status: 0, stdout: 'done\n', stderr: '' });
            expect(await over('/detached')).toBe('aborted');
        });
    }
});

describe('a group of requests', () => {
    const group = (url: string) => `
fn startAll(paths) ~{
    match paths {
        [] -> []
        [path, ...rest] -> [async Http.fetch("${url}\${path}"), ...startAll(rest)]
    }
}
fn timeout(milliseconds) {
    sleep(milliseconds)
    throw Timeout
}
`;
    for (const target of targets) {
        when(target)(`gives every page, in order: ${target}`, async () => {
            const { url, asked, answer } = await server();
            const file = asyncCli(`${group(url)}
fn main() {
    match Task.all(~startAll(["/a", "/b", "/c"])) {
        [a, b, c] -> Console.line("\${a} \${b} \${c}")
        _ -> Console.line("not reached")
    }
}`);
            const ran = await run(file, target, async () => {
                await Promise.all([asked('/a'), asked('/b'), asked('/c')]);
                for (const path of ['/c', '/a', '/b']) answer(path, 200, `page${path}`);
            });
            expect(ran).toEqual({ status: 0, stdout: 'page/a page/b page/c\n', stderr: '' });
        });

        when(target)(`ends if one fails, wherever it is in the list: ${target}`, async () => {
            const { url, asked, answer, over } = await server();
            const file = asyncCli(`${group(url)}
fn main() {
    try {
        Task.all(~startAll(["/a", "/b", "/c"]))
        Console.line("not reached")
    } catch { FetchFailed(why) -> Console.line("failed: \${why}") }
    Console.line(Http.fetch("${url}/after"))
}`);
            const ran = await run(file, target, async () => {
                await Promise.all([asked('/a'), asked('/b'), asked('/c')]);
                answer('/b', 503, 'busy');
                expect([await over('/a'), await over('/c')]).toEqual(['aborted', 'aborted']);
                await asked('/after');
                answer('/after', 200, 'after');
            });
            expect(ran).toEqual({
                status: 0,
                stdout: `failed: ${url}/b: 503\nafter\n`,
                stderr: '',
            });
        });

        when(target)(`gives the first page, and gives up the others: ${target}`, async () => {
            const { url, asked, answer, over } = await server();
            const file = asyncCli(`${group(url)}
fn main() {
    Console.line(Task.race(~startAll(["/a", "/b", "/c"])))
    Console.line(Http.fetch("${url}/after"))
}`);
            const ran = await run(file, target, async () => {
                await Promise.all([asked('/a'), asked('/b'), asked('/c')]);
                answer('/b', 200, 'second');
                expect([await over('/a'), await over('/c')]).toEqual(['aborted', 'aborted']);
                await asked('/after');
                answer('/after', 200, 'after');
            });
            expect(ran).toEqual({ status: 0, stdout: 'second\nafter\n', stderr: '' });
        });

        // The server never answers `/slow`, and the time for `/quick` is longer than a test may take.
        when(target)(`times out by racing a sleep: ${target}`, async () => {
            const { url, asked, answer, over } = await server();
            const file = asyncCli(`${group(url)}
fn within(milliseconds, path) {
    Task.race(~[async timeout(milliseconds), ...startAll([path])])
}
fn load(milliseconds, path) {
    try { Console.line(within(milliseconds, path)) } catch {
        Timeout -> Console.line("too slow")
        FetchFailed(why) -> Console.line("failed: \${why}")
    }
}
fn main() {
    load(300, "/slow")
    load(1000000, "/quick")
}`);
            const ran = await run(file, target, async () => {
                await asked('/slow');
                expect(await over('/slow')).toBe('aborted');
                await asked('/quick');
                answer('/quick', 200, 'quick');
            });
            expect(ran).toEqual({ status: 0, stdout: 'too slow\nquick\n', stderr: '' });
        });
    }
});

describe('a host that is given the values of the program (ABI 3)', () => {
    const line = "(text: string) => { process.stdout.write(text + '\\n'); return null; }";
    // `signal` has the type that the bindings give it.
    const fetching = `async (url, signal) => {
    const response = await fetch(url, { signal }).catch((error) => {
        throw signal.aborted ? signal.reason : error;
    });
    if (response.ok) return response.text();
    throw new LaminarThrow({ tag: 'FetchFailed', items: [String(response.status)] });
}`;
    const plain = fetching.replace('(url, signal)', '(url: string, signal: AbortSignal)');
    const drivers = {
        'typed by the bindings': `import type { LmHostOperations } from './laminar_generated/bindings.js';
const operations: LmHostOperations = { consoleLine: ${line}, httpFetch: ${fetching} };`,
        'over plain values': `import { createHostOperations } from './laminar_generated/host-adapter.js';
const operations = createHostOperations({ 'Console.line': ${line}, 'Http.fetch': ${plain} });`,
    };
    for (const [name, operations] of Object.entries(drivers))
        it(`waits, and is interrupted: ${name}`, async () => {
            const { url, asked, answer, over } = await server();
            const file = asyncCli(`${both(url)}
fn main() {
    let (a, b) = loadBoth("/a", "/b")
    Console.line("\${a} \${b}")
    try {
        loadBoth("/c", "/d")
        ()
    } catch { FetchFailed(why) -> Console.line("failed: \${why}") }
    Console.line(Http.fetch("${url}/after"))
}`);
            const config = join(dirname(file), 'pf/platform.json');
            const platform = JSON.parse(readFileSync(config, 'utf8'));
            platform.adapters['ts-node'].abiVersion = 3;
            write(dirname(file), {
                'pf/platform.json': JSON.stringify(platform),
                'pf/host/ts/driver.ts': `import { createProgram, LaminarThrow } from './laminar_generated/program.js';
${operations}
declare const process: { stdout: { write(text: string): void }; exitCode: number };
const program = createProgram(operations);
const running: Promise<number> = program.platformRun();
// One entry at a time, also while it waits.
const second = await program.platformRun().then(() => 'ran', (error: Error) => error.name);
process.stdout.write(second + '\\n');
process.exitCode = await running;
`,
            });
            const ran = await run(file, 'ts', async () => {
                await Promise.all([asked('/a'), asked('/b')]);
                answer('/b', 200, 'second');
                answer('/a', 200, 'first');
                await Promise.all([asked('/c'), asked('/d')]);
                answer('/c', 503, 'busy');
                expect(await over('/d')).toBe('aborted');
                await asked('/after');
                answer('/after', 200, 'after');
            });
            expect(ran).toEqual({
                status: 0,
                stdout: 'LifecycleError\nfirst second\nfailed: 503\nafter\n',
                stderr: '',
            });
        });
});

describe('time', () => {
    for (const target of targets)
        when(target)(`is real, and tasks that are busy do not stop it: ${target}`, async () => {
            const { url, asked, answer } = await server();
            const started = performance.now();
            const file = asyncCli(`
fn play(mine, other) {
    chanSend(other, 1)
    chanRecv(mine)
    play(mine, other)
}
fn answer(mine, other) {
    chanRecv(mine)
    chanSend(other, 1)
    answer(mine, other)
}
fn main() {
    let ping = chanNew()
    let pong = chanNew()
    let a = ~async play(ping, pong)
    let b = ~async answer(pong, ping)
    let page = ~async Http.fetch("${url}/page")
    sleep(300)
    Console.line("slept")
    Console.line(Task.await(~page))
    Task.cancel(~b)
    Task.cancel(~a)
}`);
            const ran = await run(file, target, async () => {
                await asked('/page');
                answer('/page', 200, 'page');
            });
            expect(ran).toEqual({ status: 0, stdout: 'slept\npage\n', stderr: '' });
            expect(performance.now() - started).toBeGreaterThan(300);
        });
});

// An instance binds the functions of the runtime to locals, and Go refuses one that nothing uses. So
// a program must build whichever few of them it needs.
describe('a program that does one thing with a channel', () => {
    const blocked = {
        ts: { status: 70, report: 'Every task is blocked, so none can ever continue' },
        // The report of Go's own runtime.
        go: { status: 2, report: 'all goroutines are asleep - deadlock!' },
    };
    for (const target of targets) {
        for (const [name, use] of [
            ['receives', 'chanRecv(ch)'],
            ['sends', 'chanSend(ch, 1)'],
        ])
            when(target)(`reports a deadlock if it only ${name}: ${target}`, async () => {
                const file = asyncCli(`fn main() {\n    let ch = chanNew()\n    ${use}\n}`);
                const { status, stdout, stderr } = await run(file, target);
                expect(stderr).toContain(blocked[target].report);
                expect({ status, stdout }).toEqual({ status: blocked[target].status, stdout: '' });
            });

        when(target)(`ends if it only makes one: ${target}`, async () => {
            const file = asyncCli('fn make() { chanNew() }\nfn main() {\n    make()\n    ()\n}');
            expect(await run(file, target)).toEqual({ status: 0, stdout: '', stderr: '' });
        });
    }
});

/** A platform whose host says what it is asked, and what it is told. */
const probe = {
    'pf/platform.lm': `platform "local:probe"
requires { main :: () ={!Probe.Use, !Async}> () }
exposes [Probe, Conn]
`,
    'pf/Probe.lm': `type Probe = {}
impl Probe {
    effect Use
    hosted line :: (String) ={!Use}> ()
    // Waits until it is interrupted.
    hosted hang :: () ={!Use, !Async}> ()
    // Waits until it is interrupted, and then gives something after all.
    hosted answer :: () ={!Use, !Async}> Int
    // Waits for \`hang\` or \`answer\` to be called.
    hosted hung :: () ={!Use, !Async}> ()
    // Takes a while, unless it is interrupted.
    hosted pause :: () ={!Use, !Async}> ()
    // Says that it was interrupted, which it was not.
    hosted lie :: () ={!Use, !Async}> ()
}
`,
    'pf/Conn.lm': `import Probe
type resource Conn
impl Conn {
    hosted open :: () ={!Probe.Use}> mut Conn
    hosted close :: (mut Conn) ={!Probe.Use, !Async}> ()
}
`,
    'pf/Driver.lm': `import Probe
type Driver = {}
impl Driver {
    run :: (() ={!Probe.Use, !Async}> ()) ={!Probe.Use, !Async}> Int
    fn run(entry) { entry()
        0 }
}
`,
    'pf/entry.lm': 'fn platformRun() { Driver.run(main) }\n()\n',
    'pf/platform.json': JSON.stringify({
        schemaVersion: 2,
        id: 'local:probe',
        modules: ['Probe', 'Conn', 'Driver'],
        entries: ['platformRun'],
        linkImports: ['Driver'],
        adapters: {
            'ts-node': { abiVersion: 2 },
            'go-native': { abiVersion: 2, scheduler: true },
            'c-native': { abiVersion: 2 },
        },
    }),
    'pf/host/ts/driver.ts': `import { platformRun } from './laminar_generated/program.js';
declare const process: { stderr: { write(text: string): void }; exitCode: number };
try { process.exitCode = await platformRun(); }
catch (error) { process.stderr.write(String(error) + '\\n'); process.exitCode = 70; }
`,
    'pf/host/ts/host.ts': `declare const process: { stdout: { write(text: string): void } };
const say = (text: string): null => { process.stdout.write(text + '\\n'); return null; };
const calls: (() => void)[] = [];
let waiting = 0;
const interrupted = (signal: AbortSignal) => new Promise<void>((done) => {
    waiting++;
    for (const call of calls.splice(0)) call();
    signal.addEventListener('abort', () => done());
});
export const probeLine = say;
export async function probeHang(signal: AbortSignal): Promise<null> {
    say('hang');
    await interrupted(signal);
    waiting--;
    say('stopped');
    throw signal.reason;
}
export async function probeAnswer(signal: AbortSignal): Promise<number> {
    await interrupted(signal);
    waiting--;
    return 5;
}
export function probeHung(): Promise<null> | null {
    return waiting ? null : new Promise((done) => calls.push(() => done(null)));
}
export function probePause(signal: AbortSignal): Promise<null> {
    return new Promise((done, fail) => {
        setTimeout(() => { say('paused'); done(null); }, 30);
        signal.addEventListener('abort', () => fail(signal.reason));
    });
}
export async function probeLie(): Promise<null> { throw new DOMException('no', 'AbortError'); }
export const connOpen = (): bigint => { say('open'); return 1n; };
export async function connClose(conn: bigint, signal: AbortSignal): Promise<null> {
    return say('close ' + conn + (signal.aborted ? ' interrupted' : ''));
}
`,
    'pf/host/go/go.mod': 'module probe\n\ngo 1.24\n',
    'pf/host/go/go.sum': '',
    'pf/host/c/main.c': 'int main(void) { return 0; }\n',
    'pf/host/go/main.go': `package main

import (
	"context"
	"fmt"
	"os"
	"sync"
	"time"

	"probe/laminar_generated/bindings"
)

type host struct {
	mu      sync.Mutex
	changed *sync.Cond
	waiting int
}

func say(text string) {
	os.Stdout.WriteString(text + "\\n")
}

func (h *host) wait(ctx context.Context) {
	h.mu.Lock()
	h.waiting++
	h.mu.Unlock()
	h.changed.Broadcast()
	<-ctx.Done()
	h.mu.Lock()
	h.waiting--
	h.mu.Unlock()
}

func (h *host) ProbeLine(text string) (out bindings.LmProbeLineOutcome) {
	say(text)
	return
}

func (h *host) ProbeHang(ctx context.Context) bindings.LmProbeHangOutcome {
	say("hang")
	h.wait(ctx)
	say("stopped")
	return bindings.LmProbeHangOutcome{Status: bindings.StatusCancelled}
}

func (h *host) ProbeAnswer(ctx context.Context) bindings.LmProbeAnswerOutcome {
	h.wait(ctx)
	return bindings.LmProbeAnswerOutcome{Value: 5}
}

func (h *host) ProbeHung(ctx context.Context) (out bindings.LmProbeHungOutcome) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for h.waiting == 0 {
		h.changed.Wait()
	}
	return
}

func (h *host) ProbePause(ctx context.Context) (out bindings.LmProbePauseOutcome) {
	select {
	case <-time.After(30 * time.Millisecond):
		say("paused")
	case <-ctx.Done():
		out.Status = bindings.StatusCancelled
	}
	return
}

func (h *host) ProbeLie(ctx context.Context) bindings.LmProbeLieOutcome {
	return bindings.LmProbeLieOutcome{Status: bindings.StatusCancelled}
}

func (h *host) ConnOpen() bindings.LmConnOpenOutcome {
	say("open")
	return bindings.LmConnOpenOutcome{Value: 1}
}

func (h *host) ConnClose(ctx context.Context, conn uint64) (out bindings.LmConnCloseOutcome) {
	text := fmt.Sprintf("close %d", conn)
	if ctx.Err() != nil {
		text += " interrupted"
	}
	say(text)
	return
}

func main() {
	h := &host{}
	h.changed = sync.NewCond(&h.mu)
	instance, _ := bindings.New(h)
	out := instance.PlatformRun()
	if out.Status != bindings.StatusOk {
		fmt.Fprintln(os.Stderr, out.Failure.Message)
		os.Exit(70)
	}
	os.Exit(int(out.Value))
}
`,
};
/** The host in Go is the same for ABI 2 and 3, as no value here has parts. */
const probingWith = (body: string, goAbi: 2 | 3): string => {
    const root = temporary();
    const header = 'app { pf: platform "./pf" }\nimport pf.Probe\nimport pf.Conn\n';
    const config = JSON.parse(probe['pf/platform.json']);
    config.adapters['go-native'].abiVersion = goAbi;
    write(root, {
        ...probe,
        'pf/platform.json': JSON.stringify(config),
        'main.lm': header + body,
    });
    return join(root, 'main.lm');
};
const probing = (body: string): string => probingWith(body, 2);

describe('an operation whose task is cancelled', () => {
    for (const [target, abi] of [
        ['ts', 2],
        ['go', 2],
        ['go', 3],
    ] as const) {
        const probing = (body: string) => probingWith(body, abi);
        when(target)(
            `is interrupted, and finished with before its scope: ${target}, ABI ${abi}`,
            async () => {
                const file = probing(`
fn main() {
    let t = ~async Probe.hang()
    Probe.hung()
    Task.cancel(~t)
    Probe.line("cancelled")
    { let u = ~async Probe.hang()
      Probe.hung()
      if false { Task.await(~u) } else { () } }
    Probe.line("left")
}`);
                expect(await run(file, target)).toEqual({
                    status: 0,
                    stdout: 'hang\nstopped\ncancelled\nhang\nstopped\nleft\n',
                    stderr: '',
                });
            },
        );

        when(target)(
            `may give a result after all, which is kept: ${target}, ABI ${abi}`,
            async () => {
                const file = probing(`
fn work() {
    Probe.line("given \${Probe.answer()}")
    Probe.hang()
    Probe.line("not reached")
}
fn main() {
    let t = ~async work()
    Probe.hung()
    Task.cancel(~t)
    Probe.line("cancelled")
}`);
                expect(await run(file, target)).toEqual({
                    status: 0,
                    stdout: 'given 5\ncancelled\n',
                    stderr: '',
                });
            },
        );

        when(target)(`is not interrupted in a cleanup: ${target}, ABI ${abi}`, async () => {
            const file = probing(`
fn slowly() ~{
    lens x <- 1
    Probe.pause()
}
fn work() { let x = ~slowly()
    Probe.hang() }
fn main() {
    let t = ~async work()
    Probe.hung()
    Task.cancel(~t)
    Probe.line("cancelled")
}`);
            expect(await run(file, target)).toEqual({
                status: 0,
                stdout: 'hang\nstopped\npaused\ncancelled\n',
                stderr: '',
            });
        });

        when(target)(
            `is performed if it was given what must not be lost: ${target}, ABI ${abi}`,
            async () => {
                const file = probing(`
fn work() {
    let mut c = Conn.open()
    Conn.close(c)
    Probe.hang()
}
fn main() {
    // It is cancelled before it can start.
    Task.cancel(~async work())
    Probe.line("cancelled")
}`);
                const { stdout, ...rest } = await run(file, target);
                expect(rest).toEqual({ status: 0, stderr: '' });
                // Go may have got further by then.
                const lines = stdout.replace('hang\nstopped\n', '');
                expect(target === 'go' ? lines : stdout).toBe('open\nclose 1\ncancelled\n');
            },
        );

        when(target)(`says so, and must not if it is not: ${target}, ABI ${abi}`, async () => {
            const { status, stdout, stderr } = await run(
                probing('fn main() { Probe.lie()\n Probe.line("not reached") }'),
                target,
            );
            expect({ status, stdout }).toEqual({ status: 70, stdout: '' });
            expect(stderr).toContain(target === 'go' ? 'its task is not cancelled' : 'AbortError');
        });
    }
});

it('is performed in the evaluator too, if it was given what must not be lost', () => {
    const file = probing(`
fn work() {
    let mut c = Conn.open()
    Conn.close(c)
    Probe.hang()
}
fn main() { Task.cancel(~async work()) }`);
    // Only a program that says so runs without its host.
    write(dirname(file), {
        'pf/entry.lm': 'fn platformRun() { Driver.run(main) }\nplatformRun()\n',
    });
    const prepared = prepare(file, 'ts', true);
    const said: string[] = [];
    const performs = (name: string, gives: ForeignOperation) =>
        [
            prepared.program.hostedDeclarations.find((d) => d.definition.endsWith(name))!
                .definition,
            (...given: Parameters<ForeignOperation>) => {
                said.push(name);
                return gives(...given);
            },
        ] as const;
    const conn = (prepared.program.nominalTypes ?? []).find((type) => type.resource)!.name;
    const foreign = new Map([
        performs('Conn.open', () => construct(conn, [1n])),
        performs('Conn.close', () => null),
        performs('Probe.hang', () => null),
    ]);
    expect(executeTypedProgram(prepared.program, { foreign })).toBe(0);
    expect(said).toEqual(['Conn.open', 'Conn.close']);
});

describe('a program that performs `!Async`', () => {
    const file = () => probing('fn main() { Probe.pause() }');
    const refusal = (path: string, target: string): string => {
        try {
            emitProject(prepare(path, target, true));
        } catch (error) {
            return String(error);
        }
        return 'accepted';
    };
    it('needs an adapter with a scheduler', () => {
        const path = file();
        expect(refusal(path, 'ts')).toBe('accepted');
        expect(refusal(path, 'go')).toBe('accepted');
        expect(refusal(path, 'native')).toContain(
            ' platformRun performs `!Async`, and the c-native profile has no scheduler',
        );
        const config = join(dirname(path), 'pf/platform.json');
        write(dirname(path), {
            'pf/platform.json': readFileSync(config, 'utf8').replace(',"scheduler":true', ''),
        });
        expect(refusal(path, 'go')).toContain(
            ' platformRun performs `!Async`, and this adapter does not declare `"scheduler": true`',
        );
    });
});

it('has nothing to wait for a promise with in simulated time', () => {
    const rt = createRuntime({ suspending: true });
    let signal: AbortSignal | undefined;
    const operation = rt.waits((given: AbortSignal) => {
        signal = given;
        return Promise.resolve(1);
    });
    expect(() => rt.runProgram(operation())).toThrow('nothing here can wait for it');
    expect(signal!.aborted).toBe(true);
    // An operation may simply have done its work by the time it returns.
    expect(rt.runProgram(rt.waits(() => 2)())).toBe(2);
});
