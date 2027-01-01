import { spawnSync } from 'node:child_process';
import { asyncSamples } from '../backend/async-samples.ts';
import { executionEnabled, whereAsync } from '../backend/backends.ts';
import { internalOutputBindings } from '../backend/internal-output.ts';
import { checkedEntry, returned } from '../backend/checked-entry.ts';
import { expect, it } from 'bun:test';
import { readFileSync, realpathSync } from 'node:fs';
import { CompileError, checkSource, compileSource } from '../backend/checked-source.ts';
import { goTarget } from '@/src/backend/target.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';
import { emitProject, prepareProject } from '@/src/platform-project.ts';

const execute = executionEnabled('go') ? it : it.skip;

const dual = (
    source: string,
) => `// Fixture logging is best effort; execution tests compare every emitted byte.
fn recordOutput(text) {try {print(text)} catch {IoError(_) -> ()}}
${source.replaceAll('print(', 'recordOutput(')}`;
const emit = (source: string) => compileSource(dual(source), { target: goTarget('test') }).code;
const rejection = (source: string) => {
    try {
        checkSource(checkedEntry(dual(source)));
    } catch (error) {
        if (error instanceof CompileError) return error.code;
        throw error;
    }
    return 'ok';
};
const conn = 'type linear Conn = Int\nfn finish(mut c) {match c {mut Conn.(fd) -> ()}}\n';

it('runs a task on a goroutine', () =>
    whereAsync('go', () =>
        expect(emit('{let k = 7\n Task.detach(~async print("task ${k}"))\n sleep(10)}')).toContain(
            'go func()',
        ),
    ));

it('gives a sleep a way to throw', () => {
    const code = emit('sleep(10)');
    // Sleeping may be cancelled, so it goes through a callable that can return the error.
    // The main task is never cancelled, so it gives a context that is never done.
    expect(code).toMatch(/native\d+\(nil, context\.Background\(\), int64\(10\)\)/);
    expect(code).toContain('if !hostSleep(task, arg0)');
});

// Go refuses an unused local, which only building shows.
execute.each([
    ['an empty task', 'Task.detach(~async (fn () { () })())', ''],
    ['a task with no captures', '{Task.detach(~async print("ran"))\n sleep(20)}', 'ran\n'],
    ['a named function', 'fn idle() { () }\n{ Task.detach(~async idle()) }', ''],
    [
        'two tasks',
        '{Task.detach(~async (fn () { () })())\n Task.detach(~async (fn () { () })())}',
        '',
    ],
    [
        'a task that starts one',
        '{Task.detach(~async (fn () { Task.detach(~async (fn () { () })()) })())\n sleep(20)}',
        '',
    ],
    [
        'a task that keeps what its caller was lent',
        'fn start(s: String, n: Int) { Task.detach(~async print("${s}${s}")) }\n{ start("a${n0()}", 1)\n sleep(20) }\nfn n0() { 7 }',
        'a7a7\n',
    ],
    ['a task that captures', '{let k = 7\n Task.detach(~async print("${k}"))\n sleep(20)}', '7\n'],
    [
        'a task passed in',
        'fn start(mut task) { Task.detach(~async task()) }\n{ start(fn () { print("in") })\n sleep(20) }',
        'in\n',
    ],
])(
    'builds and runs %s',
    async (_, source, output) => {
        await whereAsync('go', () => buildAndRunGo(emit(source), { output, expected: [null] }));
    },
    60_000,
);

it('stops a task only where it waits, and never in a cleanup', () => {
    const waiting = emit('fn f(c) { sleep(1)\n chanRecv(c) + 1 }\n{ let c = chanNew()\n f(c) }');
    expect(waiting).toContain('func f(task context.Context, c int64)');
    expect(waiting).toMatch(/native\d+\(nil, task, int64\(1\)\)/);
    // What does not wait takes no task.
    expect(emit('fn f(n) { n + 1 }\nf(1)')).not.toContain('context');
    const cleanup = emit(
        'fn l(c) ~{\n lens v <- 1\n chanSend(c, dup(~v))\n }\nfn f(c) { let v = ~l(c)\n sleep(1)\n dup(~v) }\nf(chanNew())',
    );
    expect(cleanup).toMatch(/native\d+\(nil, context\.Background\(\), c, /);
    expect(cleanup).toMatch(/native\d+\(nil, task, int64\(1\)\)/);
    // One send is a wait that a cancel ends. The other would lose what it sends.
    const sends = emit(
        'type linear Job = Int\nfn f(c, d) { chanSend(c, 1)\n chanSend(d, Job.(1)) }\nf(chanNew(), chanNew())',
    );
    expect(sends).toContain('if !hostChanSend(task, arg0, arg1)');
    expect(sends).toMatch(/\n\thostChanSend\(context\.Background\(\), arg0, arg1\)/);
});

/** Without a C compiler Go has no race detector. */
const races =
    executionEnabled('go') &&
    spawnSync('go', ['env', 'CGO_ENABLED'], { encoding: 'utf8' }).stdout.trim() === '1';
(races ? it : it.skip).each([
    'results',
    'a result the holder may change, made of what the task only read',
    'an owned lens moves in, and ends with the task',
    'nested tasks end from the inside, the one that is awaited first',
    'a cleanup that is under way is not cancelled, and what waits after it is',
    'a send of a linear value is not interrupted, and what waits after it is',
    'a detached task goes on after the scope that started it',
    '`Task.all` of any number of tasks, started by a recursive function',
    '`Task.race` of any number of tasks, started by a recursive function',
    'groups in groups, which a cancel ends from the inside',
])(
    'has no data race: %s',
    async (name) => {
        const { source, expected, output } = asyncSamples.find((s) => s.name === name)!;
        const { code } = compileSource(checkedEntry(source), {
            target: goTarget('test'),
            serviceBindings: internalOutputBindings(),
        });
        const env = { GOFLAGS: `${process.env.GOFLAGS ?? ''} -race`.trim() };
        await buildAndRunGo(code, { output, expected: [returned(expected)], env });
    },
    120_000,
);

it('lets tasks share plain values but never borrow', () => {
    // two tasks reading one immutable table
    expect(
        rejection(
            '{let table = [:10, 20:]\n Task.detach(~async (fn () {try {print("${table[0]}")} catch {IndexOutOfBounds(_) -> recordOutput("index error")}})())\n Task.detach(~async (fn () {try {print("${table[1]}")} catch {IndexOutOfBounds(_) -> recordOutput("index error")}})())\n 0}',
        ),
    ).toBe('ok');
    // two tasks bumping one counter would be a data race
    expect(
        rejection(
            '{let mut hits = [:0:]\n Task.detach(~async (fn () {hits[0] := hits[0] + 1})())\n Task.detach(~async (fn () {hits[0] := hits[0] + 1})())\n hits}',
        ),
    ).toBe('borrowed-capture');
    expect(
        rejection(
            '{let mut data = [:1:]\n Task.detach(~async (fn () {print("${Vector.size(~data)}")})())\n data}',
        ),
    ).toBe('borrowed-capture');
});

it('moves a connection into the task that serves it', () => {
    expect(rejection(`${conn}{let mut c = Conn.(1)\n Task.detach(~async finish(c))\n 0}`)).toBe(
        'ok',
    );
    // used again after the move
    expect(
        rejection(`${conn}{let mut c = Conn.(1)\n Task.detach(~async finish(c))\n finish(c)}`),
    ).toBe('use-after-move');
    // never consumed by anyone
    expect(
        rejection(`${conn}{let mut c = Conn.(1)\n Task.detach(~async print("forgot"))\n 0}`),
    ).toBe('linear-unconsumed');
});

it('leaves `spawn` a name like any other', () => {
    expect(rejection('{let spawn = fn (x) {x + 1}\n spawn(1)}')).toBe('ok');
    expect(() => emit('{let spawn = fn (x) {x + 1}\n spawn(1)}')).not.toThrow();
});

it('detaches only a task that returns ()', () => {
    expect(() => emit('Task.detach(~async (fn () {1})())')).toThrow('must be `Task((), [])`');
});

it('is not in C', () => {
    const source = dual('Task.detach(~async (fn () {()})())');
    expect(() => compileSource(source, { target: detectTarget('native') })).toThrow(
        '`async` starts a task, which the C target does not support yet',
    );
});

it('keeps a server accept loop a loop', () =>
    whereAsync('go', () => {
        const code = emit(
            'fn serve(n) {let mut c = [:0:]\n Task.detach(~async (fn () {let mut d = c\n print("${Vector.size(~d)}")})())\n serve(n + 1)}\nserve(0)',
        );
        expect(code).toContain('for {');
        expect(code).toContain('n = n + int64(1)');
        expect(code).not.toMatch(/= serve\(/);
    }));

for (const file of ['server.lm', 'server-pool.lm', 'server-bounded.lm', 'server-workers.lm'])
    it(`checks and emits the ${file} example against demo-net`, () => {
        // Stage 2b gave the servers an `app` header, so they go through the platform-aware path.
        const path = realpathSync(
            new URL(`../../examples/servers/${file}`, import.meta.url).pathname,
        );
        const project = prepareProject({
            file: path,
            text: readFileSync(path, 'utf8'),
            sourceId: path,
            target: 'go',
            typeErrors: 'strict',
            resolveTarget: () => goTarget('test'),
        });
        return whereAsync('go', () => emitProject(project));
    });

it('cannot copy a connection or hand a borrowed one to a task', () => {
    const lens =
        'type linear Conn = Int\nfn connection(l) ~{lens conn <- Conn.(l)\n match conn {Conn.(fd) -> ()}}\n';
    expect(rejection(`${lens}{let conn = ~connection(1)\n let mut copy = dup(~conn)\n copy}`)).toBe(
        'dup-linear',
    );
    expect(
        rejection(
            `${lens}{let conn = ~connection(1)\n Task.detach(~async (fn () {let mut c = dup(~conn)\n print("x")})())\n 0}`,
        ),
    ).toBe('dup-linear');
    // a lens argument is borrowed from the caller, so it stays where it is
    expect(rejection('fn f(mut ~n) {Task.detach(~async (fn () {print("${dup(~n)}")})())}\n0')).toBe(
        'borrowed-capture',
    );
});
