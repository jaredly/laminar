// Hot reload in generated C: a running host loads modules made from edited source. The host and
// the modules are built and driven as docs/done/hot-reload-compiled.md describes. The tests
// that need a compiler run with `LAMINAR_EXEC=1` or `LAMINAR_BACKENDS=native`.
import { afterAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { HotSlots, HotVersion } from '@/src/backend/hot.ts';
import { hotHostFlags, hotModuleFlags, hotSource } from '@/src/backends/c/hot-runtime.ts';
import { hotReserved } from '@/src/backends/c/lower/hot.ts';
import { CNames } from '@/src/backends/c/names.ts';
import type { EmittedBoundary } from '@/src/boundary/emit/types.ts';
import { emitArtifact, emitProject, prepareProject } from '@/src/platform-project.ts';
import { executionEnabled } from '../backend/backends.ts';
import { startHotProgram } from '../backend/hot-program.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-hot-c-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const platform = relative(root, join(import.meta.dir, '../../examples/platforms/demo-io'));
const file = join(root, 'app.lm');
// The text given to each project is what it compiles. The file only has to exist.
writeFileSync(file, '');
const project = (text: string) =>
    prepareProject({
        file,
        text,
        sourceId: file,
        target: 'native',
        defaultPlatform: false,
        typeErrors: 'strict',
        writeGeneratedSources: false,
    });

/**
 * A loop that waits for a line, with a count that must survive, a function value made before
 * any edit, a constant, and a record whose layout a test changes.
 */
const app = ({ loop = 'A', greeting = 'hello', names = '"a", "b"', field = '' } = {}) => `
app { pf: platform "${platform}" }
import pf.Console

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

fn unused(n) { n + ${names.length} }

fn loop(n, stored) {
    let line = Console.getInput("?\\n")
    if line == "" {
        Console.print("end \${n}")
    } else {
        Console.print("${loop} \${n} \${greet(line)} / \${stored(line)} / \${count(names)} \${note(Seen.{total: n${field}})}")
        loop(n + 1, stored)
    }
}

fn main() { loop(0, greet) }
`;

/** A loop whose self tail call is a jump, so that one frame runs every pass. */
const counter = (step: number) => `
app { pf: platform "${platform}" }
import pf.Console

fn pass(n) {
    if Console.getInput("?\\n") == "" { false } else {
        Console.print("at \${n}")
        true
    }
}

fn loop(n) { if pass(n) { loop(n + ${step}) } else { () } }

fn main() { loop(0) }
`;

/**
 * A loop that writes what it was lent a lens on, and holds and passes on records of numbers. Each
 * pass asks for a line after `quiet` passes that do not.
 */
const tally = (step: number, quiet = 0) => `
app { pf: platform "${platform}" }
import pf.Console

type Step = {by: Int}

fn pass(total: Int) {
    if Console.getInput("?\\n") == "" { false } else {
        Console.print("at \${total}")
        true
    }
}

fn loop(mut ~total: mut ~Int, step: Step, n: Int) {
    let next = dup(step)
    total = total + next.by * ${step}
    if n < ${quiet} { loop(~total, step, n + 1) } else {
        if pass(total) { loop(~total, step, n + 1) } else { total = 0 - total }
    }
}

fn main() {
    let mut total = 0
    loop(~total, Step.{by: 1}, 0)
    Console.print("end \${total}")
}
`;

/**
 * Functions that are lent text and a list, called directly, from a loop that passes them on, and
 * through a function value that is kept. Each version does something else with them.
 */
const lending = ({ pick = '"none"', take = 'xs', keep = 's', mode = '' } = {}) => `
app { pf: platform "${platform}" }
import pf.Console

fn all(xs) { match xs { [] -> ""; [x, ...r] -> "\${x};\${all(r)}" } }

pick :: (List(String), String) => String
fn pick(xs, s) { match xs { [x, ..._] -> ${pick}; [] -> s } }

take :: (${mode}List(String), String) => List(String)
fn take(${mode}xs, s) { ${take} }

fn keeper(s: String) { fn (t: String) { "\${${keep}}\${t}" } }

fn loop(n, xs: List(String), stored: (List(String), String) => String) {
    let line = Console.getInput("?\\n")
    if line == "" { Console.print("end \${n}") } else {
        let kept = keeper(line)
        let more = take(${mode ? 'dup(xs)' : 'xs'}, line)
        Console.print("\${pick(xs, line)} / \${stored(["\${line}!"], line)} / \${all(more)} / \${kept(line)}")
        loop(n + 1, xs, stored)
    }
}

fn main() { loop(0, ["a\${1}", "b\${2}"], pick) }
`;

/**
 * A function that adds to a list as it goes, called directly from a loop. An ordinary build hands
 * it the list if `end` is `acc`, and lends it if `end` only looks at it.
 */
const growing = (end: string, mark = '') => `
app { pf: platform "${platform}" }
import pf.Console

fn all(xs) { match xs { [] -> ""; [x, ...r] -> "\${x};\${all(r)}" } }

grow :: (Int, List(String)) => List(String)
fn grow(n, acc) { if n == 0 { ${end} } else { grow(n - 1, ["\${n}${mark}", ...acc]) } }

fn loop(xs: List(String)) {
    let line = Console.getInput("?\\n")
    if line == "" { Console.print("end") } else {
        Console.print("\${all(grow(2, xs))} / \${all(grow(1, [line]))} / \${all(xs)}")
        loop(xs)
    }
}

fn main() { loop(["a\${1}"]) }
`;

const emit = (source: string, slots: HotSlots, module = false, optimize = false) => {
    const hot = new HotVersion(slots, module);
    const emitted = emitProject(project(source), { hot, optimize });
    return { hot, emitted };
};
const text = (emitted: EmittedBoundary, path: string) =>
    emitted.files.find((f) => f.path === path)?.text;
/** The slot of the definition called `name`. */
const slotOf = (hot: HotVersion, name: string) => {
    const found = [...hot.claimed.values()].filter((s) => s.definition.endsWith(`%40${name}`));
    expect(found).toHaveLength(1);
    return found[0]!;
};

describe('slots', () => {
    it('gives the first free index to a new key, for good', () => {
        const slots = new HotSlots();
        expect([slots.index('a'), slots.index('b'), slots.index('a'), slots.size]).toEqual([
            0, 1, 0, 2,
        ]);
    });

    it('keeps a slot across a body edit, and changes it with a layout', () => {
        const slots = new HotSlots();
        const first = emit(app(), slots).hot;
        const size = slots.size;
        const edited = emit(app({ loop: 'B', greeting: 'bye' }), slots, true).hot;
        expect(slots.size).toBe(size);
        expect(edited.claimed).toEqual(first.claimed);

        const grown = emit(app({ field: ', extra: 1' }), slots, true).hot;
        expect(slotOf(grown, 'greet')).toEqual(slotOf(first, 'greet'));
        const [before, after] = [slotOf(first, 'note'), slotOf(grown, 'note')];
        expect(after.instance).toBe(before.instance);
        expect(after.key).not.toBe(before.key);
        expect(after.index).toBeGreaterThanOrEqual(size);
    });

    it('changes a slot when functions in what it takes have another record', () => {
        // The type says nothing of how its function is called, and at first nothing calls one.
        const held = (more = '0') => `
app { pf: platform "${platform}" }
import pf.Console
type Held = {f: (Bool) ={![]}> Int, n: Int}
keep :: (Held) => Int
fn keep(held) { held.n }
more :: ((Bool) => Int) => Int
fn more(f) { ${more} }
fn plain(n: Int): Int { n }
fn main() {
    let f = fn (b) { if b { 1 } else { 2 } }
    Console.print("\${keep(Held.{f: f, n: 1})} \${more(f)} \${plain(1)}")
}
`;
        const slots = new HotSlots();
        const first = emit(held(), slots).hot;
        expect(slotOf(emit(held('1'), slots, true).hot, 'keep')).toEqual(slotOf(first, 'keep'));
        const called = emit(held('f(true)'), slots, true).hot;
        expect(slotOf(called, 'keep').instance).toBe(slotOf(first, 'keep').instance);
        expect(slotOf(called, 'keep').key).not.toBe(slotOf(first, 'keep').key);
        expect(slotOf(called, 'plain')).toEqual(slotOf(first, 'plain'));
    });

    it('changes a slot when a parameter is no longer lent', () => {
        const slots = new HotSlots();
        const first = emit(lending(), slots).hot;
        const edited = emit(lending({ take: '[s, ...xs]' }), slots, true).hot;
        expect(slotOf(edited, 'take')).toEqual(slotOf(first, 'take'));
        const owned = emit(lending({ mode: 'mut ' }), slots, true).hot;
        expect(slotOf(owned, 'take').key).not.toBe(slotOf(first, 'take').key);
        expect(slotOf(owned, 'pick')).toEqual(slotOf(first, 'pick'));
    });

    it('keeps a slot in an optimized build when a function no longer keeps a parameter', () => {
        const slots = new HotSlots();
        const first = emit(growing('acc'), slots, false, true).hot;
        const edited = emit(growing('["${all(acc)}"]'), slots, true, true).hot;
        expect(slotOf(edited, 'grow')).toEqual(slotOf(first, 'grow'));
    });

    it('fills no slot for a function that nothing reaches', () => {
        const { hot, emitted } = emit(app(), new HotSlots());
        const program = text(emitted, 'host/c/laminar_generated/program.c')!;
        expect(program).not.toMatch(/\bunused\(/);
        expect([...hot.claimed.values()].map((s) => s.definition).join()).not.toContain('unused');
        expect(program.match(/^ {4}\[\d+\] = \(lm_hot_fn\)/gm)).toHaveLength(hot.claimed.size);
    });
});

describe('emission', () => {
    it('checks the table first in each pass of a self tail loop', () => {
        const program = text(
            emit(counter(1), new HotSlots()).emitted,
            'host/c/laminar_generated/program.c',
        )!;
        expect(program).toMatch(/ loop\([^\n]*\{\n {4}for \(;;\) \{\n {8}\{\n {12}lm_hot_fn /);
    });

    it('loops when it writes a lens and passes on a record of numbers', () => {
        for (const optimize of [false, true]) {
            const { emitted } = emit(tally(1), new HotSlots(), false, optimize);
            const program = text(emitted, 'host/c/laminar_generated/program.c')!;
            expect(program).toMatch(
                / loop\([^\n]*\{\n {4}for \(;;\) \{\n {8}\{\n {12}lm_hot_fn /,
            );
        }
    });

    it('adds the runtime to the host, and the entry to a module', () => {
        const host = emit(app(), new HotSlots()).emitted;
        const module = emit(app(), new HotSlots(), true).emitted;
        expect(host.recipe).toMatchObject({
            sources: expect.arrayContaining([
                'host/c/laminar_generated/hot.c',
                'host/c/laminar_generated/bindings.c',
            ]),
        });
        expect(module.recipe).toMatchObject({ sources: ['host/c/laminar_generated/program.c'] });
        expect(text(host, 'host/c/laminar_generated/program.c')).not.toContain('lm_hot_module');
        expect(text(module, 'host/c/laminar_generated/program.c')).toContain('lm_hot_module');
        expect(text(module, 'host/c/laminar_generated/hot.c')).toBeUndefined();
    });

    it('keeps every function that the runtime calls out of the names of the program', () => {
        const names = new CNames(hotReserved);
        const called = [...hotSource.matchAll(/(?<![\w.])([a-z]\w*)\(/g)].map((m) => m[1]!);
        expect(called).toContain('read');
        const own = /^(?:hot_|atomic_|(?:if|while|for|return|sizeof|entry|defined|constructor)$)/;
        const free = called.filter((name) => !own.test(name) && names.source(name) === name);
        expect(free).toEqual([]);
    });

    it('leaves nothing of it in an ordinary build', () => {
        const emitted = emitProject(project(app()));
        expect(emitted.files.some((f) => f.path.includes('hot'))).toBe(false);
        expect(emitted.files.map((f) => f.text).join('\n')).not.toContain('lm_hot');
    });
});

/** Stages and compiles one version, and gives the path of what was built. */
function build(
    source: string,
    slots: HotSlots,
    version: number,
    compiler: string,
    flags: string[] = [],
    optimize = false,
): string {
    const module = version > 0;
    const destination = mkdtempSync(join(root, `${compiler}-v${version}-`));
    emitArtifact(project(source), { destination, optimize, hot: new HotVersion(slots, module) });
    const recipe = JSON.parse(readFileSync(join(destination, 'build/recipe.json'), 'utf8'));
    const output = join(destination, module ? 'module.so' : 'host.out');
    const args = [
        ...['-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic', '-O1', ...flags],
        ...(process.platform === 'darwin'
            ? [
                  '-Wno-nullability-extension',
                  '-Wno-nullability-completeness',
                  '-Wno-expansion-to-defined',
              ]
            : []),
        ...[...recipe.includeRoots, ...recipe.sourceRoots].map((i) => `-I${join(destination, i)}`),
        ...recipe.sources.map((s: string) => join(destination, s)),
        ...['-o', output],
        ...(module ? hotModuleFlags(process.platform) : hotHostFlags),
        '-lm',
    ];
    const built = spawnSync(compiler, args, { encoding: 'utf8' });
    if (built.status !== 0) throw Error(built.stderr);
    return output;
}

const compilers = ['clang', 'gcc'].filter((c) => Bun.which(c));

describe.skipIf(!executionEnabled('native') || process.platform === 'win32').each(compilers)(
    'a running program built with %s',
    (compiler) => {
        it('takes new functions, function values and constants, and keeps its state', async () => {
            const slots = new HotSlots();
            const host = build(app(), slots, 0, compiler);
            const first = app({ loop: 'B', greeting: 'bye', names: '"a", "b", "c"' });
            const modules = [
                build(first, slots, 1, compiler),
                build(
                    app({ loop: 'C', greeting: 'ciao', field: ', extra: 1' }),
                    slots,
                    2,
                    compiler,
                ),
            ];
            const program = startHotProgram(host);
            expect(await program.reply()).toBe('ready 1');
            expect(await program.waits()).toBe('');
            expect(await program.say('x')).toBe('A 0 hello x / hello x / 2 0');

            expect(await program.load(1, modules[0]!)).toBe('loaded 1');
            // The call that was waiting ends in the old loop, which calls new functions.
            expect(await program.say('y')).toBe('A 1 bye y / bye y / 3 1');
            expect(await program.say('z')).toBe('B 2 bye z / bye z / 3 2');

            const missing = await program.load(7, join(root, 'nothing.so'));
            expect(missing).toStartWith('failed 7 ');
            expect(missing).toContain('nothing.so');

            // `note` has another layout now, so the old loop still calls its own.
            expect(await program.load(2, modules[1]!)).toBe('loaded 2');
            expect(await program.say('u')).toBe('B 3 ciao u / ciao u / 2 3');
            expect(await program.say('v')).toBe('C 4 ciao v / ciao v / 2 4');

            program.disconnect();
            expect(await program.say('w')).toBe('C 5 ciao w / ciao w / 2 5');
            expect(await program.last('')).toBe('end 6');
            expect(await program.exited).toBe(0);
        }, 60_000);

        it('moves a frame that loops to the new loop at its next pass', async () => {
            const slots = new HotSlots();
            const program = startHotProgram(build(counter(1), slots, 0, compiler));
            const module = build(counter(10), slots, 1, compiler);
            expect(await program.reply()).toBe('ready 1');
            expect(await program.waits()).toBe('');
            expect(await program.say('x')).toBe('at 0');
            expect(await program.load(1, module)).toBe('loaded 1');
            expect(await program.say('x')).toBe('at 1');
            expect(await program.say('x')).toBe('at 2');
            expect(await program.say('x')).toBe('at 12');
            program.end();
            expect(await program.exited).toBe(0);
        }, 60_000);

        it('keeps what a loop wrote through its lens when a new loop takes over', async () => {
            const slots = new HotSlots();
            const passes = 1_000_000;
            const program = startHotProgram(build(tally(1, passes), slots, 0, compiler, ['-O0']));
            const module = build(tally(10, passes), slots, 1, compiler);
            expect(await program.reply()).toBe('ready 1');
            expect(await program.waits()).toBe('');
            expect(await program.say('x')).toBe(`at ${passes + 1}`);
            expect(await program.load(1, module)).toBe('loaded 1');
            expect(await program.say('x')).toBe(`at ${passes + 2}`);
            expect(await program.say('x')).toBe(`at ${passes + 12}`);
            expect(await program.last('')).toBe(`end -${passes + 22}`);
            expect(await program.exited).toBe(0);
        }, 60_000);

        it('lends arguments to functions of other versions', async () => {
            const slots = new HotSlots();
            const flags = ['-g', '-fsanitize=address,undefined', '-fno-sanitize-recover=all'];
            const make = (source: string, version: number) =>
                build(source, slots, version, compiler, flags);
            const program = startHotProgram(make(lending(), 0));
            const modules = [
                lending({ pick: 'x', take: '[s, ...xs]', keep: 'all([s, s])' }),
                lending({ pick: 's', take: '[s, s]', mode: 'mut ' }),
            ].map((source, n) => make(source, n + 1));
            expect(await program.reply()).toBe('ready 1');
            expect(await program.waits()).toBe('');
            expect(await program.say('x')).toBe('none / none / a1;b2; / xx');
            expect(await program.load(1, modules[0]!)).toBe('loaded 1');
            expect(await program.say('y')).toBe('a1 / y! / y;a1;b2; / y;y;y');
            expect(await program.say('z')).toBe('a1 / z! / z;a1;b2; / z;z;z');
            // `take` owns its list now, so a loop that still lends it calls the version before.
            expect(await program.load(2, modules[1]!)).toBe('loaded 2');
            expect(await program.say('u')).toBe('u / u / u;a1;b2; / uu');
            expect(await program.say('v')).toBe('v / v / v;v; / vv');
            program.disconnect();
            expect(await program.last('')).toBe('end 5');
            expect(await program.exited).toBe(0);
        }, 120_000);

        it.each([
            { from: 'acc', to: '["<${all(acc)}>"]' },
            { from: '["<${all(acc)}>"]', to: 'acc' },
        ])(
            'takes an edit from $from to $to in an optimized build',
            async ({ from, to }) => {
                const slots = new HotSlots();
                const flags = ['-g', '-fsanitize=address,undefined', '-fno-sanitize-recover=all'];
                const sources = [growing(from), growing(to, "'"), growing(from, '+')];
                const [host, ...modules] = sources.map((source, version) =>
                    build(source, slots, version, compiler, flags, true),
                );
                const line = (end: string, mark: string, last: string) => {
                    const show = (items: string) => (end === 'acc' ? items : `<${items}>;`);
                    const [two, one] = [`1${mark};2${mark};a1;`, `1${mark};${last};`];
                    return `${show(two)} / ${show(one)} / a1;`;
                };
                const program = startHotProgram(host!);
                expect(await program.reply()).toBe('ready 1');
                expect(await program.waits()).toBe('');
                expect(await program.say('x')).toBe(line(from, '', 'x'));
                expect(await program.load(1, modules[0]!)).toBe('loaded 1');
                expect(await program.say('y')).toBe(line(to, "'", 'y'));
                expect(await program.say('z')).toBe(line(to, "'", 'z'));
                expect(await program.load(2, modules[1]!)).toBe('loaded 2');
                expect(await program.say('u')).toBe(line(from, '+', 'u'));
                program.disconnect();
                expect(await program.last('')).toBe('end');
                expect(await program.exited).toBe(0);
            },
            120_000,
        );

        it('runs as usual without a channel', () => {
            const host = build(app(), new HotSlots(), 0, compiler);
            const env = { ...process.env, LAMINAR_HOT_FD: undefined };
            const run = spawnSync(host, { input: 'x\n\n', encoding: 'utf8', env });
            expect(run).toMatchObject({
                status: 0,
                stdout: '?\nA 0 hello x / hello x / 2 0\n?\nend 1\n',
            });
        }, 60_000);
    },
);
