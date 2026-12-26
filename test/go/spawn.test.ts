import { executionEnabled } from '../backend/backends.ts';
import { checkedEntry } from '../backend/checked-entry.ts';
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

it('runs a spawned task on a goroutine, reading the task on the spawning side', () => {
    const code = emit('{let k = 7\n spawn(fn () {print("task ${k}")})\n sleep(10)}');
    expect(code).toMatch(/go func\(\) \{ task\.invoke0\(task\.environment\) \}\(\)/);
    // Sleeping may be cancelled, so it goes through a callable that can return the error.
    expect(code).toMatch(/native\d+\(nil, int64\(10\)\)/);
    expect(code).toContain('return hostSleep(arg0)');
});

it('keeps no copy of a task whose call reads nothing', () => {
    const code = emit('spawn(fn () { () })');
    expect(code).toContain('go func() { task.invoke0(task.environment) }()');
    expect(code).toContain('environment: nil');
    expect(code).not.toMatch(/var v\d+ Callable/);
});

// Go refuses an unused local, which only building shows.
execute.each([
    ['an empty task', 'spawn(fn () { () })', ''],
    ['a task with no captures', '{spawn(fn () { print("ran") })\n sleep(20)}', 'ran\n'],
    ['a named function', 'fn idle() { () }\n{ spawn(idle) }', ''],
    ['two tasks', '{spawn(fn () { () })\n spawn(fn () { () })}', ''],
    ['a task that spawns one', '{spawn(fn () { spawn(fn () { () }) })\n sleep(20)}', ''],
    [
        'a task that keeps what its caller was lent',
        'fn start(s: String, n: Int) { spawn(fn () { print("${s}${s}") }) }\n{ start("a${n0()}", 1)\n sleep(20) }\nfn n0() { 7 }',
        'a7a7\n',
    ],
    ['a task that captures', '{let k = 7\n spawn(fn () {print("${k}")})\n sleep(20)}', '7\n'],
    [
        'a task passed in',
        'fn start(mut task) { spawn(task) }\n{ start(fn () { print("in") })\n sleep(20) }',
        'in\n',
    ],
])(
    'builds and runs %s',
    async (_, source, output) => {
        await buildAndRunGo(emit(source), { output, expected: [null] });
    },
    60_000,
);

it('lets tasks share plain values but never borrow', () => {
    // two tasks reading one immutable table
    expect(
        rejection(
            '{let table = [:10, 20:]\n spawn(fn () {try {print("${table[0]}")} catch {IndexOutOfBounds(_) -> recordOutput("index error")}})\n spawn(fn () {try {print("${table[1]}")} catch {IndexOutOfBounds(_) -> recordOutput("index error")}})\n 0}',
        ),
    ).toBe('ok');
    // two tasks bumping one counter would be a data race
    expect(
        rejection(
            '{let mut hits = [:0:]\n spawn(fn () {hits[0] := hits[0] + 1})\n spawn(fn () {hits[0] := hits[0] + 1})\n hits}',
        ),
    ).toBe('borrowed-capture');
    expect(
        rejection('{let mut data = [:1:]\n spawn(fn () {print("${Vector.size(~data)}")})\n data}'),
    ).toBe('borrowed-capture');
});

it('moves a connection into the task that serves it', () => {
    expect(rejection(`${conn}{let mut c = Conn.(1)\n spawn(fn () {finish(c)})\n 0}`)).toBe('ok');
    // used again after the move
    expect(rejection(`${conn}{let mut c = Conn.(1)\n spawn(fn () {finish(c)})\n finish(c)}`)).toBe(
        'use-after-move',
    );
    // never consumed by anyone
    expect(rejection(`${conn}{let mut c = Conn.(1)\n spawn(fn () {print("forgot")})\n 0}`)).toBe(
        'linear-unconsumed',
    );
});

it('is a normal name wherever the program binds it', () => {
    expect(rejection('{let spawn = fn (x) {x + 1}\n spawn(1)}')).toBe('ok');
    expect(() => emit('{let spawn = fn (x) {x + 1}\n spawn(1)}')).not.toThrow();
});

it('needs a task that returns ()', () => {
    expect(() => emit('spawn(fn () {1})')).toThrow('result');
});

it('is only a Go feature for now', () => {
    const source = dual('spawn(fn () {()})');
    expect(() => compileSource(source, { target: detectTarget('native') })).toThrow(
        'spawn has no C implementation',
    );
});

it('keeps a server accept loop a loop', () => {
    const code = emit(
        'fn serve(n) {let mut c = [:0:]\n spawn(fn () {let mut d = c\n print("${Vector.size(~d)}")})\n serve(n + 1)}\nserve(0)',
    );
    expect(code).toContain('for {');
    expect(code).toContain('n = n + int64(1)');
    expect(code).not.toMatch(/= serve\(/);
});

for (const file of ['server.lm', 'server-pool.lm', 'server-bounded.lm', 'server-workers.lm'])
    it(`checks and emits the ${file} example against demo-net`, () => {
        // Stage 2b gave the servers an `app` header, so they go through the platform-aware path.
        const path = realpathSync(new URL(`../../examples/${file}`, import.meta.url).pathname);
        const project = prepareProject({
            file: path,
            text: readFileSync(path, 'utf8'),
            sourceId: path,
            target: 'go',
            typeErrors: 'strict',
            resolveTarget: () => goTarget('test'),
        });
        expect(() => emitProject(project)).not.toThrow();
    });

it('cannot copy a connection or hand a borrowed one to a task', () => {
    const lens =
        'type linear Conn = Int\nfn connection(l) ~{lens conn <- Conn.(l)\n match conn {Conn.(fd) -> ()}}\n';
    expect(rejection(`${lens}{let conn = ~connection(1)\n let mut copy = dup(~conn)\n copy}`)).toBe(
        'dup-linear',
    );
    expect(
        rejection(
            `${lens}{let conn = ~connection(1)\n spawn(fn () {let mut c = dup(~conn)\n print("x")})\n 0}`,
        ),
    ).toBe('dup-linear');
    // a lens argument is borrowed from the caller, so it stays where it is
    expect(rejection('fn f(mut ~n) {spawn(fn () {print("${dup(~n)}")})}\n0')).toBe(
        'borrowed-capture',
    );
});

it('routes pure-mode spawn through the same authorized operation', () => {
    const compiled = compileSource('spawn(fn () {()})', { target: goTarget('test') });
    expect(
        compiled.program.runtimeAuthority?.bindings.some((b) => b.service === 'task.spawn'),
    ).toBe(true);
    expect(compiled.code).toContain('go func()');
});
