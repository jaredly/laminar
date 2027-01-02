// Hot reload in generated Go: a running host loads plugins made from edited source, as
// docs/done/hot-reload-compiled.md describes. The host is `hot-host/main.go`, which runs several
// instances. The tests that need a toolchain run with `LAMINAR_EXEC=1` or `LAMINAR_BACKENDS=go`.
import { afterAll, describe, expect, it } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HotSlots, HotVersion } from '@/src/backend/hot.ts';
import { hotReserved, hotSource } from '@/src/backends/go/hot-runtime.ts';
import type { EmittedBoundary } from '@/src/boundary/emit/types.ts';
import { goHotTarget } from '@/src/hot/compiled/go.ts';
import { emitProject, prepareProject, stageEmission } from '@/src/platform-project.ts';
import { executionEnabled, runsAsync } from '../backend/backends.ts';
import { startHotProgram } from '../backend/hot-program.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-hot-go-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** demo-net with the test's own host, beside the application. */
function platform(name: string, files: Record<string, string> = {}): string {
    const directory = join(root, name);
    const go = join(directory, 'demo-net/host/go');
    cpSync(
        join(import.meta.dir, '../../examples/platforms/demo-net'),
        join(directory, 'demo-net'),
        {
            recursive: true,
        },
    );
    cpSync(join(import.meta.dir, 'hot-host/main.go'), join(go, 'main.go'));
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(go, path, '..'), { recursive: true });
        writeFileSync(join(go, path), text);
    }
    // The text given to each project is what it compiles. The file only has to exist.
    writeFileSync(join(directory, 'app.lm'), '');
    return join(directory, 'app.lm');
}
const file = platform('plain');

const project = (text: string, from = file) =>
    prepareProject({
        file: from,
        text,
        sourceId: from,
        target: 'go',
        defaultPlatform: false,
        typeErrors: 'strict',
        writeGeneratedSources: false,
    });

const imports = `
app { pf: platform "./demo-net" }
import pf.Channel
import pf.Console
import pf.Network
`;

/**
 * A loop that waits for a line, and a task that answers it. A line that starts with \`-\` does
 * not reach the task, so the loop can be a version ahead of it.
 */
const app = ({ mark = 'A', greeting = 'hello', names = '"a", "b"', field = '' } = {}) => `${imports}
type Job = {id: Int, text: String}
type Seen = {total: Int${field && ', extra: Int'}}

const names = [${names}]

fn count(l) {
    match l {
        [] -> 0
        [_, ...r] -> 1 + count(r)
    }
}

fn greet(who) { "${greeting} \${who}" }

note :: (Seen) => Int
fn note(seen) { seen.total }

// The error has a payload that each version has a type of its own for.
fn risky(text) {
    if text == "throw" { throw Odd({by: "${mark}", text: text}) } else { "\${count(names)}" }
}

fn say(text) { Console.print(text) }

fn worker(jobs, done, idle) {
    Channel.send(idle, true)
    let Job.({id, text}) = Channel.recv(jobs)
    Channel.send(done, (Job.{id: dup(id), text: "${mark} \${greet(text)}"}, id * 2))
    worker(jobs, done, idle)
}

// The worker is past the start of its pass when it says that it is idle.
fn ask(jobs, done, idle, id, text) {
    Channel.send(jobs, Job.{id: dup(id), text: dup(text)})
    let (Job.(reply), twice) = Channel.recv(done)
    let _ = Channel.recv(idle)
    "\${reply.text} \${reply.id} \${twice}"
}

fn loop(n, jobs, done, idle, stored) {
    let line = Network.recv(0)
    match line {
        "" -> say("end \${n}")
        "-" -> {
            say("${mark} \${n} \${stored("s")} \${note(Seen.{total: n${field}})}")
            loop(n + 1, jobs, done, idle, stored)
        }
        _ -> {
            let checked = try { risky(line) } catch { Odd({by, text}) -> "caught \${text} by \${by}" }
            say(if line == "fail" { line } else { "${mark} \${n} / \${ask(jobs, done, idle, n, line)} / \${checked}" })
            loop(n + 1, jobs, done, idle, stored)
        }
    }
}

fn main() {
    let jobs = Channel.new()
    let done = Channel.new()
    let idle = Channel.new()
    let bracket = "<"
    Task.detach(~async worker(jobs, done, idle))
    let _ = Channel.recv(idle)
    loop(0, jobs, done, idle, fn (who) { "\${bracket}\${greet(who)}" })
}
`;

/** A loop whose self tail call is a jump, so that one frame runs every pass. */
const counter = (step: number) => `${imports}
fn pass(n) {
    if Network.recv(0) == "" { false } else {
        Console.print("at \${n}")
        true
    }
}

fn loop(n) { if pass(n) { loop(n + ${step}) } else { () } }

fn main() { loop(0) }
`;

const emit = (source: string, slots: HotSlots, module = false, optimize = false) => {
    const hot = new HotVersion(slots, module);
    return { hot, emitted: emitProject(project(source), { hot, optimize }) };
};
// Generated files are staged beside the host module they serve.
const directory = 'host/host/go/laminar_generated/bindings';
const text = (emitted: EmittedBoundary, name: string) =>
    emitted.files.find((f) => f.path === `${directory}/${name}`)?.text;

// `app` starts a task, which Go does not run yet (docs/done/async-plan.md, phase 5).
const withTasks = it.skipIf(!runsAsync('go'));

describe('emission', () => {
    it('checks the table first in each pass of a self tail loop', () => {
        const program = text(emit(counter(1), new HotSlots()).emitted, 'program.go')!;
        expect(program).toMatch(
            /\tloop = func\([^\n]*\{\n\t\tfor \{\n\t\t\tif next := hot\.Load\(\)\[\d+\]; next != /,
        );
    });

    withTasks('gives a module the same bindings, and a program of its own', () => {
        const slots = new HotSlots();
        const host = emit(app(), slots);
        const module = emit(app({ mark: 'B', greeting: 'bye' }), slots, true);
        for (const name of ['bindings.go', 'bindings.json', 'hot.go'])
            expect(text(module.emitted, name)).toBe(text(host.emitted, name)!);
        expect(module.hot.claimed).toEqual(host.hot.claimed);
        expect(text(host.emitted, 'program.go')).toStartWith('package bindings\n');
        const program = text(module.emitted, 'program.go')!;
        expect(program).toStartWith('package main\n');
        expect(program).toContain('\nfunc LmHotModule(instance *bindings.Instance, ');
        expect(program).toContain('\ntype LmPlatformRunOutcome = bindings.LmPlatformRunOutcome\n');
        expect(program).toContain('\nvar hostMu = bindings.HotShared[sync.Mutex]("hostMu", nil)\n');
    });

    it('keeps every slot in an optimized build when a function no longer keeps a parameter', () => {
        const grow = (end: string) => `${imports}
fn all(xs) { match xs { [] -> ""; [x, ...r] -> "\${x};\${all(r)}" } }
grow :: (Int, List(String)) => List(String)
fn grow(n, acc) { if n == 0 { ${end} } else { grow(n - 1, ["\${n}", ...acc]) } }
fn main() { Console.print(all(grow(2, []))) }
`;
        const slots = new HotSlots();
        const first = emit(grow('acc'), slots, false, true).hot;
        const edited = emit(grow('["${all(acc)}"]'), slots, true, true).hot;
        expect(edited.claimed).toEqual(first.claimed);
    });

    withTasks(
        'tells messages apart by their Go type, which is the same for an Int and a Chan',
        () => {
            const program = text(
                emit(
                    `${imports}
fn main() {
    let replies = Channel.new()
    let numbers = Channel.new()
    Task.detach(~async (fn () { Channel.send(replies, dup(numbers)) })())
    Task.detach(~async (fn () { Channel.send(numbers, 1) })())
    let reply = Channel.recv(replies)
    Console.print("\${Channel.recv(reply)}")
}
`,
                    new HotSlots(),
                ).emitted,
                'program.go',
            )!;
            expect(program.match(/HotBox\[int64\]\("int64", /g)).toHaveLength(2);
            expect(program.match(/HotUnbox\("int64", /g)).toHaveLength(2);
        },
    );

    it('reserves every name that the runtime has in the package', () => {
        const source = hotSource('bindings');
        const names = [...source.matchAll(/^(?:func|type|\t|var) ?(hot\w*|Hot\w*)/gm)].map(
            (m) => m[1]!,
        );
        expect(names.length).toBeGreaterThan(15);
        expect(names.filter((name) => !hotReserved.includes(name))).toEqual([]);
    });

    withTasks('leaves nothing of it in an ordinary build', () => {
        const emitted = emitProject(project(app()));
        expect(emitted.files.some((f) => f.path.includes('hot.'))).toBe(false);
        const program = text(emitted, 'program.go')!;
        expect(program).not.toMatch(/\bhot\.|Hot[A-Z]|unsafe/);
        expect(program).toContain('\nvar hostMu sync.Mutex\n\nvar hostObjects = map[int64]any{}\n');
    });
});

/** Builds the host, and gives what builds the modules that it can load. */
function builder(source: string, from = file) {
    const target = goHotTarget();
    const slots = new HotSlots();
    const stage = mkdtempSync(join(root, 'stage-'));
    const first = project(source, from);
    const emitted = emitProject(first, { hot: new HotVersion(slots, false) });
    stageEmission(first, emitted, { destination: stage });
    const host = target.buildHost(emitted, stage);
    let made = 0;
    const module = (source: string) =>
        target.buildModule(
            emitProject(project(source, from), { hot: new HotVersion(slots, true) }),
            {
                host: stage,
                directory: `hot/v${++made}`,
            },
        );
    return { host, module, target };
}

describe.skipIf(!executionEnabled('go') || process.platform === 'win32')(
    'a running program',
    () => {
        withTasks(
            'takes new functions and constants, and keeps its tasks and state',
            async () => {
                const { host, module } = builder(app());
                const modules = [
                    module(app({ mark: 'B', greeting: 'bye', names: '"a", "b", "c"' })),
                    module(app({ mark: 'C', greeting: 'ciao', field: ', extra: 1' })),
                ];
                const program = startHotProgram(host);
                expect(await program.reply()).toBe('ready 1');
                expect(await program.say('new p')).toBe('');
                expect(await program.say('p x')).toBe('p A 0 / A hello x 0 0 / 2');
                expect(await program.say('p throw')).toBe(
                    'p A 1 / A hello throw 1 2 / caught throw by A',
                );

                expect(await program.load(1, modules[0]!)).toBe('loaded 1');
                // The old loop goes on with this line, and calls the closure it holds.
                expect(await program.say('p -')).toBe('p A 2 <bye s 2');
                // The new loop's message goes to the old task, which waits since before the load.
                expect(await program.say('p y')).toBe('p B 3 / A bye y 3 6 / 3');
                expect(await program.say('p y')).toBe('p B 4 / B bye y 4 8 / 3');

                const missing = await program.load(7, join(root, 'nothing.so'));
                expect(missing).toStartWith('failed 7 ');
                expect(missing).toContain('nothing.so');

                // An error of the new version, caught by the frame of the old one.
                expect(await program.load(2, modules[1]!)).toBe('loaded 2');
                expect(await program.say('p throw')).toBe(
                    'p B 5 / B ciao throw 5 10 / caught throw by C',
                );
                expect(await program.say('p -')).toBe('p C 6 <ciao s 6');

                program.disconnect();
                expect(await program.say('p z')).toBe('p C 7 / C ciao z 7 14 / 2');
                // The host's failure is a panic of the module, which the bindings recover.
                expect(await program.last('p fail')).toBe('p failed host-fault no more paper');
                program.end();
                expect(await program.exited).toBe(0);
            },
            300_000,
        );

        it('replaces the functions of every instance, and of later ones', async () => {
            const { host, module } = builder(counter(1));
            const program = startHotProgram(host);
            expect(await program.reply()).toBe('ready 1');
            expect(await program.say('new p')).toBe('');
            expect(await program.say('p x')).toBe('p at 0');
            expect(await program.say('new q')).toBe('');
            expect(await program.say('q x')).toBe('q at 0');
            expect(await program.load(1, module(counter(10)))).toBe('loaded 1');
            // The frame that waits ends its pass, and moves to the new loop at the next one.
            expect(await program.say('p x')).toBe('p at 1');
            expect(await program.say('p x')).toBe('p at 2');
            expect(await program.say('p x')).toBe('p at 12');
            expect(await program.say('q x')).toBe('q at 1');
            expect(await program.say('new r')).toBe('');
            expect(await program.say('r x')).toBe('r at 0');
            expect(await program.say('r x')).toBe('r at 10');
            // Nothing keeps an instance that has ended.
            expect(await program.last('end q')).toBe('q returned 0');
            expect(await program.last('collected q')).toBe('q collected');
            expect(await program.load(2, module(counter(100)))).toBe('loaded 2');
            expect(await program.say('r x')).toBe('r at 20');
            expect(await program.say('r x')).toBe('r at 30');
            expect(await program.say('r x')).toBe('r at 130');
            program.end();
            expect(await program.exited).toBe(0);
        }, 300_000);

        it('loads into a host with packages of its own and vendored ones', async () => {
            const main = await Bun.file(join(import.meta.dir, 'hot-host/main.go')).text();
            const from = platform('vendored', {
                'main.go': main
                    .replace('"demonet/', '"demonet/words"\n\t"example.com/shout"\n\n\t"demonet/')
                    .replace('h.name + " " + text', 'h.name + shout.Loud(words.Space) + text'),
                'words/words.go': 'package words\n\nconst Space = " "\n',
                'go.mod':
                    '// The module of the test.\nmodule demonet // demo\n\ngo 1.24\n\nrequire example.com/shout v1.0.0\n',
                'go.sum':
                    'example.com/shout v1.0.0 h1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n',
                'vendor/modules.txt':
                    '# example.com/shout v1.0.0\n## explicit; go 1.20\nexample.com/shout\n',
                'vendor/example.com/shout/shout.go':
                    'package shout\n\nimport "strings"\n\nfunc Loud(text string) string { return strings.ToUpper(text) + "! " }\n',
            });
            const { host, module, target } = builder(counter(1), from);
            const program = startHotProgram(host);
            expect(target.handlesSignals!(host)).toBe(false);
            expect(await program.reply()).toBe('ready 1');
            expect(await program.say('new p')).toBe('');
            expect(await program.say('p x')).toBe('p ! at 0');
            expect(await program.load(1, module(counter(10)))).toBe('loaded 1');
            expect(await program.say('p x')).toBe('p ! at 1');
            program.end();
            expect(await program.exited).toBe(0);
        }, 300_000);

        /** Runs with a variable of the environment changed. */
        const withVariable = (name: string, value: string, run: () => void) => {
            const before = process.env[name];
            process.env[name] = value;
            try {
                run();
            } finally {
                if (before === undefined) delete process.env[name];
                else process.env[name] = before;
            }
        };

        it('says so when there is no C compiler', () => {
            withVariable('CC', 'no-such-compiler', () =>
                expect(() => builder(counter(1))).toThrow(
                    /needs cgo and a C compiler, and Go's, "no-such-compiler", does not run/,
                ),
            );
        });

        it('says so when Go is too old', () => {
            const bin = mkdtempSync(join(root, 'old-go-'));
            const script = `#!/bin/sh\n[ "$2" = GOVERSION ] && echo go1.23.4 && echo cc && exit\nexec '${Bun.which('go')}' "$@"\n`;
            writeFileSync(join(bin, 'go'), script, { mode: 0o755 });
            withVariable('PATH', `${bin}:${process.env.PATH}`, () =>
                expect(() => builder(counter(1))).toThrow(
                    /needs Go 1\.24 or later, and ".*" is go1\.23\.4/,
                ),
            );
        });
    },
);
