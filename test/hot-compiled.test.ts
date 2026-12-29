// `run --hot-reload` of compiled targets: the real CLI runs a program in a temporary directory
// while the test edits its source (docs/done/hot-reload-compiled.md). The programs go on when
// they are given a line, so nothing here depends on how long a build takes. The tests need a
// compiler: run them with `LAMINAR_EXEC=1` or `LAMINAR_BACKENDS=native,go`.
import { afterAll, afterEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    openSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    writeFileSync,
    writeSync,
} from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { executionEnabled, runsAsync } from './backend/backends.ts';
import { DESK, desk } from './boundary/hot-reference-platform.ts';

const repository = join(import.meta.dir, '..');
const cli = join(repository, 'cli/laminar.ts');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-hot-compiled-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
setDefaultTimeout(120_000);

/** A loop on demo-io with a count that must survive, and a definition in another module. */
const application = `app { pf: platform "./demo-io" }
import pf.Console
import Words

type Seen = {total: Int}

const label = "A"

fn show(seen: Seen): String { "\${label} \${Words.word(seen.total)}" }

fn loop(seen: Seen) {
    let line = Console.getInput("")
    if line == "" {
        Console.print("end \${seen.total}")
    } else {
        Console.print("\${line}: \${show(seen)}")
        loop(Seen.{total: seen.total + 1})
    }
}

fn main() { loop(Seen.{total: 0}) }
`;
const words = `type Words = {}
impl Words {
    fn word(n: Int): String { "one \${n}" }
}
`;

/** A game that steps by itself, on text-game. */
const game = `app { pf: platform "./text-game" }

alias State = {steps: Int, keys: Int}

fps :: U32
const fps = 50

fn init(): State { {steps: 0, keys: 0} }
fn step(state: State): State { {...state, steps = state.steps + 1} }
fn onKey(state: State, _key: String): State { {...state, keys = state.keys + 1} }
fn display(state: State): String { "A \${state.steps} \${state.keys};" }
fn done(state: State): Bool { state.keys >= 3 }
`;

/** A server on demo-net: a task for each connection, and one that counts what they all answer. */
const server = (port: number) => `app { pf: platform "./demo-net" }
import pf.Channel
import pf.Console
import pf.Network

fn counter(requests, count) {
    let reply = Channel.recv(requests)
    Channel.send(reply, count + 1)
    counter(requests, count + 1)
}

fn next(requests) {
    let reply = Channel.new()
    Channel.send(requests, dup(reply))
    Channel.recv(reply)
}

fn answer(text, requests) { "A \${text} \${next(requests)}\n" }

fn serve(conn, requests) {
    let text = Network.recv(conn)
    if text == "" { Network.closeHandle(conn) } else {
        Network.send(conn, answer(text, requests))
        serve(conn, requests)
    }
}

fn accept(listener, requests) {
    let conn = Network.accept(listener)
    Task.detach(~async (fn () { try { serve(conn, requests) } catch { _ -> () } })())
    accept(listener, requests)
}

fn main() {
    let requests = Channel.new()
    Task.detach(~async counter(requests, 0))
    let listener = Network.listen(${port})
    Console.print("ready")
    accept(listener, requests)
}
`;

/** The text that a stream has given and that no wait has passed yet. */
class Output {
    private text = '';
    private wake: () => void = () => {};
    private ended = false;

    constructor(stream: NodeJS.ReadableStream) {
        stream.setEncoding('utf8');
        stream.on('data', (chunk: string) => {
            this.text += chunk;
            this.wake();
        });
        stream.on('end', () => {
            this.ended = true;
            this.wake();
        });
    }

    /** Waits for the text, and gives everything up to its end. */
    async until(text: string): Promise<string> {
        for (;;) {
            const at = this.text.indexOf(text);
            if (at >= 0) {
                const passed = this.text.slice(0, at + text.length);
                this.text = this.text.slice(at + text.length);
                return passed;
            }
            if (this.ended) throw Error(`The output ended without "${text}":\n${this.text}`);
            await new Promise<void>((resolve) => (this.wake = resolve));
        }
    }

    /** What is left once the stream has ended. */
    async rest(): Promise<string> {
        while (!this.ended) await new Promise<void>((resolve) => (this.wake = resolve));
        return this.text;
    }
}

const running = new Set<ReturnType<typeof spawn>>();
afterEach(() => {
    for (const child of running) child.kill('SIGKILL');
});

/** A program that runs in a directory of its own, which also gets the harness's build files. */
class Run {
    readonly directory = mkdtempSync(join(root, 'run-'));
    readonly file = join(this.directory, 'app.lm');
    out!: Output;
    err!: Output;
    exited!: Promise<number | null>;
    private child!: ReturnType<typeof spawn>;
    private keys?: number;

    constructor(files: Record<string, string>, platform?: string) {
        // Unless the files have a platform of their own.
        const name = platform ?? (Object.keys(files).some((f) => f.includes('/')) ? '' : 'demo-io');
        if (name) {
            const source = join(repository, 'examples/platforms', name);
            // Other tests can leave generated files in the examples.
            const filter = (path: string) => !path.endsWith('laminar_generated');
            cpSync(source, join(this.directory, name), { recursive: true, filter });
        }
        for (const [name, text] of Object.entries(files)) this.write(name, text);
    }

    start(args: string[]): this {
        const child = spawn(process.execPath, args, {
            cwd: this.directory,
            env: { ...process.env, TMPDIR: this.directory, NO_COLOR: '1' },
            stdio: [this.keys ?? 'pipe', 'pipe', 'pipe'],
        });
        running.add(child);
        this.child = child;
        this.out = new Output(child.stdout!);
        this.err = new Output(child.stderr!);
        this.exited = new Promise((resolve) =>
            child.on('exit', (code) => {
                running.delete(child);
                resolve(code);
            }),
        );
        return this;
    }

    /**
     * Gives the program its input through a named pipe. text-game opens `/dev/stdin` again, which
     * the socket that `spawn` makes does not allow.
     */
    withKeys(): this {
        const pipe = join(this.directory, 'keys');
        expect(spawnSync('mkfifo', [pipe]).status).toBe(0);
        this.keys = openSync(pipe, 'r+');
        return this;
    }

    hot(target: string, ...args: string[]): this {
        return this.start([cli, 'run', this.file, '--hot-reload', '--target', target, ...args]);
    }

    /** Replaces a file in one step, as many editors do. */
    write(name: string, text: string): void {
        mkdirSync(dirname(join(this.directory, name)), { recursive: true });
        writeFileSync(join(this.directory, `${name}.new`), text);
        renameSync(join(this.directory, `${name}.new`), join(this.directory, name));
    }

    edit(name: string, from: string, to: string): void {
        const text = readFileSync(join(this.directory, name), 'utf8');
        expect(text).toContain(from);
        this.write(name, text.replaceAll(from, to));
    }

    /** Gives the program a line, and gives the line that it answers with. */
    async say(line: string): Promise<string> {
        this.child.stdin!.write(`${line}\n`);
        return (await this.out.until('\n')).trimEnd();
    }

    /** Gives the program keys through the pipe of `withKeys`. */
    press(keys: string): void {
        writeSync(this.keys!, keys);
    }

    /** Ends the program's input. */
    end(): void {
        this.child.stdin!.end();
    }

    kill(signal: NodeJS.Signals): void {
        this.child.kill(signal);
    }

    /** What the harness left behind of its builds. */
    leftovers(): string[] {
        return readdirSync(this.directory).filter((name) => name.startsWith('laminar-hot-'));
    }
}

/** An unused port of this machine. */
async function freePort(): Promise<number> {
    const listener = createServer();
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
    const { port } = listener.address() as AddressInfo;
    await new Promise((resolve) => listener.close(resolve));
    return port;
}

/** A connection to the server, which answers each text with a line. */
function client(port: number) {
    const socket = connect(port, '127.0.0.1');
    const answers = new Output(socket);
    return {
        async ask(text: string): Promise<string> {
            socket.write(text);
            return (await answers.until('\n')).trimEnd();
        },
        close: () => socket.end(),
    };
}

const applied = 'reload applied';
const kept = 'kept the running program';

const targets = (['native', 'go'] as const).filter((target) => executionEnabled(target));

describe.skipIf(!targets.length || process.platform === 'win32').each(targets)(
    'hot reload of a %s program',
    (target) => {
        it('loads edits of bodies, constants and modules into a running loop', async () => {
            const run = new Run({ 'app.lm': application, 'Words.lm': words }).hot(target);
            expect(await run.say('a')).toBe('a: A one 0');

            run.edit('app.lm', '"${label} $', '"${label}! $');
            expect(await run.err.until(applied)).not.toContain('rejected');
            expect(await run.err.until('\n')).toContain('changed: show');
            expect(await run.say('b')).toBe('b: A! one 1');

            run.edit('app.lm', 'label = "A"', 'label = "B"');
            await run.err.until(applied);
            expect(await run.say('c')).toBe('c: B! one 2');

            run.edit('Words.lm', '"one', '"two');
            await run.err.until(applied);
            expect(await run.say('d')).toBe('d: B! two 3');

            expect(await run.say('')).toBe('end 4');
            expect(await run.exited).toBe(0);
            expect(run.leftovers()).toEqual([]);
            // Nothing was written beside the platform's own sources.
            expect(
                readdirSync(join(run.directory, 'demo-io'), {
                    recursive: true,
                    withFileTypes: true,
                }).some((entry) => entry.name === 'laminar_generated'),
            ).toBe(false);
        });

        it('keeps the program when an edit does not compile, and takes the next one', async () => {
            const run = new Run({ 'app.lm': application, 'Words.lm': words }).hot(target);
            expect(await run.say('a')).toBe('a: A one 0');

            run.edit('app.lm', 'label = "A"', 'label = 5 +');
            expect(await run.err.until('app.lm:')).toMatch(/reload rejected:\nparse error/);
            expect(await run.say('b')).toBe('b: A one 1');

            run.edit('app.lm', 'label = 5 +', 'label = "A"');
            run.edit('Words.lm', '"one ${n}"', 'n');
            expect(await run.err.until('Words.lm:')).toMatch(/reload rejected:\ntype error/);
            expect(await run.say('c')).toBe('c: A one 2');

            run.edit('Words.lm', '{ n }', '{ "good ${n}" }');
            expect(await run.err.until(applied)).not.toContain('rejected');
            expect(await run.say('d')).toBe('d: A good 3');

            expect(await run.say('')).toBe('end 4');
            expect(await run.exited).toBe(0);
        });

        it('watches a file that a rejected edit has begun to import', async () => {
            const run = new Run({ 'app.lm': application, 'Words.lm': words }).hot(target);
            expect(await run.say('a')).toBe('a: A one 0');
            run.write('More.lm', 'type More = {}\nimpl More {\n    fn more(): String { 5 }\n}\n');
            const text = application
                .replace('import Words', 'import Words\nimport More')
                .replace('"${label}', '"${More.more()}');
            run.write('app.lm', text);
            await run.err.until('reload rejected');
            run.edit('More.lm', '5', '"more"');
            await run.err.until(applied);
            expect(await run.say('b')).toBe('b: more one 1');
            expect(await run.say('')).toBe('end 2');
            expect(await run.exited).toBe(0);
        });

        it('says why it cannot take a changed type, and goes on', async () => {
            const run = new Run({ 'app.lm': application, 'Words.lm': words }).hot(target);
            expect(await run.say('a')).toBe('a: A one 0');

            // A definition with another type.
            const retyped = application
                .replace('show(seen: Seen)', 'show(seen: Seen, extra: Int)')
                .replace('show(seen)}', 'show(seen, 1)}');
            run.write('app.lm', retyped);
            const definition = await run.err.until(kept);
            expect(definition).toMatch(/\nshow\n {2}prev: .*Seen.*\n {2}new: {2}.*Seen.*Int.*\n/);
            expect(await run.say('b')).toBe('b: A one 1');

            // A type of the same name that holds something else.
            const grown = application
                .replace('{total: Int}', '{total: Int, more: Int}')
                .replace('{total: 0}', '{total: 0, more: 0}')
                .replace('seen.total + 1}', 'seen.total + 1, more: 0}');
            run.write('app.lm', grown);
            const nominal = await run.err.until(kept);
            expect(nominal).toContain('\nSeen\n  prev: {total: Int}\n  new:  {more: Int, total');
            expect(nominal).not.toContain('\nshow\n');
            expect(await run.say('c')).toBe('c: A one 2');

            // The program that runs is still the one to agree with.
            run.write('app.lm', application.replace('"A"', '"B"'));
            await run.err.until(applied);
            expect(await run.say('d')).toBe('d: B one 3');

            // The host that runs was built with its own platform.
            const host = join(
                'demo-io',
                { native: 'host/c/main.c', go: 'host/go/main.go' }[target],
            );
            writeFileSync(
                join(run.directory, host),
                `${readFileSync(join(run.directory, host), 'utf8')}\n/* edited */\n`,
            );
            expect(await run.err.until(kept)).toContain('platform host/');
            expect(await run.say('')).toBe('end 4');
            expect(await run.exited).toBe(0);
        });

        it('draws the next frame of a game with new code, and keeps its state', async () => {
            const run = new Run({ 'app.lm': game }, 'text-game').withKeys().hot(target);
            /** The numbers of steps and keys in a frame that the version draws. */
            const frame = async (mark: string): Promise<number[]> => {
                await run.out.until(`${mark} `);
                return (await run.out.until(';')).slice(0, -1).split(' ').map(Number);
            };
            await run.out.until(' 3 0;');
            run.press('x');
            await run.out.until(' 1;');
            run.edit('app.lm', '"A ', '"B ');
            await run.err.until(applied);
            const [steps, keys] = await frame('B');
            expect(steps).toBeGreaterThan(3);
            expect(keys).toBe(1);

            // The speed is a constant that the platform's loop reads.
            run.edit('app.lm', 'fps = 50', 'fps = 100');
            await run.err.until(applied);
            run.press('x');
            await run.out.until(' 2;');
            run.press('x');
            expect(await run.exited).toBe(0);
        });

        it('swaps under a host that holds values and functions of the program', async () => {
            const files = Object.fromEntries(
                Object.entries(DESK).map(([n, t]) => [`desk/${n}`, t]),
            );
            const run = new Run({ ...files, 'app.lm': desk() }).hot(target, '--optimize');
            await run.out.until('?\n');
            // The host writes a line `?` after each answer.
            const say = async (line: string) => {
                const answer = await run.say(line);
                await run.out.until('?\n');
                return answer;
            };
            expect(await say('m 3')).toBe('handler 0');

            run.write('app.lm', desk({ mark: 'B', by: '10' }));
            await run.err.until(applied);
            expect(await say('c 0')).toBe('B 16 Bcalled;BA3;x;;BA3;x;;');

            // The state that the host holds has no such field.
            run.write('app.lm', desk({ mark: 'C', field: ', more: Int', first: ', more: 1' }));
            expect(await run.err.until(kept)).toContain('\nState\n  prev: {');
            expect(await say('s y')).toBe('B 26 By;Bcalled;BA3;x;;BA3;x;;');

            // No type changed, but the program calls functions of one that it did not call before.
            const more = 'more :: ((Bool) ={![]}> Int) => Int\nfn more(f) { f(true) }';
            run.write('app.lm', desk({ mark: 'C', more, use: 'more(fn (b) { 2 })' }));
            const reason = await run.err.until(kept);
            expect(reason).toContain('\n(shared Bool) -> shared Int\n  prev: ');
            expect(reason).toContain('\n  new:  laid out for other calls\n');
            expect(await say('a 0')).toStartWith('B 32 BA3;x;;BA3;x;;By;');

            run.write('app.lm', desk({ mark: 'D' }));
            await run.err.until(applied);
            expect(await say('c 0')).toStartWith('D 39 Dcalled;DA3;x;;DA3;x;;BA3;x;;');
            expect(await run.say('')).toBe('ended');
            expect(await run.exited).toBe(0);
        });

        it('runs an application of laminar:default', async () => {
            // It has no input, so `wait` spins until an edit gives it another number.
            const source = `const number = 1
fn wait(last) { if number == last { wait(last) } else { number } }
fn loop(last, n) {
    let now = wait(last)
    Console.print("\${n}: \${now}")
    if now == 0 { () } else { loop(now, n + 1) }
}
fn main() { loop(0, 0) }
`;
            const run = new Run({ 'app.lm': source }).hot(target, '--optimize');
            expect(await run.out.until('\n')).toBe('0: 1\n');
            run.edit('app.lm', '= 1\n', '= 2\n');
            expect(await run.out.until('\n')).toBe('1: 2\n');
            run.edit('app.lm', '= 2\n', '= 0\n');
            expect(await run.out.until('\n')).toBe('2: 0\n');
            expect(await run.exited).toBe(0);
            expect(run.leftovers()).toEqual([]);
        });

        it('ends with the status of the program', async () => {
            const failing = application.replace('Console.print("end ${seen.total}")', 'fail(0)');
            const text = `${failing}\nfn fail(n: Int): () { if 1 / n == 1 { fail(n) } else { () } }\n`;
            const run = new Run({ 'app.lm': text, 'Words.lm': words });
            const plain = spawnSync(process.execPath, [cli, 'run', run.file, '--target', target], {
                input: 'a\n\n',
                encoding: 'utf8',
                cwd: run.directory,
            });
            run.hot(target);
            expect(await run.say('a')).toBe('a: A one 0');
            run.end();
            expect(await run.exited).toBe(plain.status);
            expect(plain.status).not.toBe(0);
            expect(run.leftovers()).toEqual([]);
        });

        it.each([
            ['SIGTERM', 143],
            ['SIGINT', 130],
        ] as const)('passes on %s, and ends after the program', async (signal, status) => {
            const run = new Run({ 'app.lm': application, 'Words.lm': words }).hot(target);
            expect(await run.say('a')).toBe('a: A one 0');
            run.kill(signal);
            expect(await run.exited).toBe(status);
            expect(run.leftovers()).toEqual([]);
        });

        it('restarts with the edit if that is confirmed, and not otherwise', async () => {
            const run = new Run({ 'app.lm': application, 'Words.lm': words });
            // The runner itself, with answers in place of a terminal: first no, then yes.
            const harness = `
import { readFileSync } from 'node:fs';
import { runCompiledHot } from ${JSON.stringify(join(repository, 'src/hot/compiled/runner.ts'))};
import { compiledHotTarget } from ${JSON.stringify(join(repository, 'src/hot/compiled/targets.ts'))};
import { prepareProject } from ${JSON.stringify(join(repository, 'src/platform-project.ts'))};
const [file, target] = process.argv.slice(2);
const answers = [false, true];
process.exit(await runCompiledHot({
    file,
    source: readFileSync(file, 'utf8'),
    target: compiledHotTarget(target),
    prepare: (text, options) => prepareProject({
        file, text, sourceId: file, target, typeErrors: 'defer', writeGeneratedSources: false, ...options,
    }),
    describe: String,
    async confirm(question) {
        const answer = answers.shift();
        process.stderr.write(question + answer + '\\n');
        return answer;
    },
}));
`;
            run.write('harness.ts', harness);
            run.start([join(run.directory, 'harness.ts'), run.file, target]);
            expect(await run.say('a')).toBe('a: A one 0');
            const grown = (more: string) =>
                application
                    .replace('{total: Int}', '{total: Int, more: Int}')
                    .replace('{total: 0}', `{total: 0, more: ${more}}`)
                    .replace('seen.total + 1}', 'seen.total + 1, more: 0}');
            run.write('app.lm', grown('1'));
            expect(await run.err.until('Restart and discard state? [y/N] false')).toContain('Seen');
            await run.err.until(kept);
            expect(await run.say('b')).toBe('b: A one 1');

            run.write('app.lm', grown('2'));
            await run.err.until('Restart and discard state? [y/N] true');
            await run.err.until('restarted the program');
            expect(await run.say('c')).toBe('c: A one 0');

            // The new program takes edits as the first did.
            run.edit('Words.lm', '"one', '"two');
            await run.err.until(applied);
            expect(await run.say('d')).toBe('d: A two 1');
            expect(await run.say('')).toBe('end 2');
            expect(await run.exited).toBe(0);
            expect(run.leftovers()).toEqual([]);
        });
    },
);

// Only Go has an adapter for demo-net.
describe.skipIf(!executionEnabled('go') || !runsAsync('go') || process.platform === 'win32')(
    'hot reload of a Go server',
    () => {
        it('keeps its connections, tasks and channels', async () => {
            const port = await freePort();
            const run = new Run({ 'app.lm': server(port) }, 'demo-net').hot('go');
            await run.out.until('ready');
            const first = client(port);
            expect(await first.ask('a')).toBe('A a 1');

            // The task of the connection waits for text, and the counting one for a request.
            run.edit('app.lm', '"A $', '"B $');
            await run.err.until(applied);
            expect(await first.ask('b')).toBe('B b 2');
            const second = client(port);
            expect(await second.ask('c')).toBe('B c 3');

            run.edit('app.lm', 'count + 1', 'count + 10');
            await run.err.until(applied);
            expect(await second.ask('d')).toBe('B d 4');
            expect(await first.ask('e')).toBe('B e 14');
            first.close();
            second.close();
            run.kill('SIGTERM');
            expect(await run.exited).toBe(143);
            expect(run.leftovers()).toEqual([]);
        });
    },
);
