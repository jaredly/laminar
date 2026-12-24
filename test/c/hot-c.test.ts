// Hot reload in generated C: a running host loads modules made from edited source. The host and
// the modules are built and driven as docs/plans/hot-reload-compiled.md describes. The tests
// that need a compiler run with `LAMINAR_EXEC=1` or `LAMINAR_BACKENDS=native`.
import { afterAll, describe, expect, it } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { Duplex } from 'node:stream';
import { HotSlots, HotVersion } from '@/src/backend/hot.ts';
import { hotHostFlags, hotModuleFlags } from '@/src/backends/c/hot-runtime.ts';
import type { EmittedBoundary } from '@/src/boundary/emit/types.ts';
import { emitArtifact, emitProject, prepareProject } from '@/src/platform-project.ts';
import { executionEnabled } from '../backend/backends.ts';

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

type Seen := {total: Int${field && ', extra: Int'}}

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
    let line = Console.getInput("")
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
    if Console.getInput("") == "" then false else {
        Console.print("at \${n}")
        true
    }
}

fn loop(n) { if pass(n) then loop(n + ${step}) else () }

fn main() { loop(0) }
`;

const emit = (source: string, slots: HotSlots, module = false) => {
    const hot = new HotVersion(slots, module);
    const emitted = emitProject(project(source), { hot });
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

    it('fills no slot for a function that nothing reaches', () => {
        const { hot, emitted } = emit(app(), new HotSlots());
        const program = text(emitted, 'generated/program.c')!;
        expect(program).not.toMatch(/\bunused\(/);
        expect([...hot.claimed.values()].map((s) => s.definition).join()).not.toContain('unused');
        expect(program.match(/^ {4}\[\d+\] = \(lm_hot_fn\)/gm)).toHaveLength(hot.claimed.size);
    });
});

describe('emission', () => {
    it('checks the table first in each pass of a self tail loop', () => {
        const program = text(emit(counter(1), new HotSlots()).emitted, 'generated/program.c')!;
        expect(program).toMatch(/ loop\([^\n]*\{\n {4}for \(;;\) \{\n {8}\{\n {12}lm_hot_fn /);
    });

    it('adds the runtime to the host, and the entry to a module', () => {
        const host = emit(app(), new HotSlots()).emitted;
        const module = emit(app(), new HotSlots(), true).emitted;
        expect(host.recipe).toMatchObject({
            sources: expect.arrayContaining(['generated/hot.c', 'generated/bindings.c']),
        });
        expect(module.recipe).toMatchObject({ sources: ['generated/program.c'] });
        expect(text(host, 'generated/program.c')).not.toContain('lm_hot_module');
        expect(text(module, 'generated/program.c')).toContain('lm_hot_module');
        expect(text(module, 'generated/hot.c')).toBeUndefined();
    });

    it('leaves nothing of it in an ordinary build', () => {
        const emitted = emitProject(project(app()));
        expect(emitted.files.some((f) => f.path.includes('hot'))).toBe(false);
        expect(emitted.files.map((f) => f.text).join('\n')).not.toContain('lm_hot');
    });
});

/** Stages and compiles one version, and gives the path of what was built. */
function build(source: string, slots: HotSlots, version: number, compiler: string): string {
    const module = version > 0;
    const destination = mkdtempSync(join(root, `${compiler}-v${version}-`));
    emitArtifact(project(source), { destination, hot: new HotVersion(slots, module) });
    const recipe = JSON.parse(readFileSync(join(destination, 'build/recipe.json'), 'utf8'));
    const output = join(destination, module ? 'module.so' : 'host.out');
    const args = [
        ...['-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic', '-O1'],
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

/** The lines of a stream, one at a time. */
function lines(stream: NodeJS.ReadableStream): () => Promise<string> {
    const ready: string[] = [];
    const waiting: ((line: string) => void)[] = [];
    let rest = '';
    stream.on('data', (chunk) => {
        const parts = (rest + chunk).split('\n');
        rest = parts.pop()!;
        for (const line of parts) (waiting.shift() ?? ((l) => ready.push(l)))(line);
    });
    return () =>
        ready.length ? Promise.resolve(ready.shift()!) : new Promise((r) => waiting.push(r));
}

function start(host: string) {
    const child = spawn(host, {
        stdio: ['pipe', 'pipe', 'inherit', 'pipe'],
        env: { ...process.env, LAMINAR_HOT_FD: '3' },
    });
    const channel = child.stdio[3] as Duplex;
    const output = lines(child.stdout!);
    const replies = lines(channel);
    const exited = new Promise<number | null>((r) => child.on('exit', r));
    return {
        reply: replies,
        load(version: number, path: string) {
            channel.write(`load ${version} ${path}\n`);
            return replies();
        },
        say(line: string) {
            child.stdin!.write(`${line}\n`);
            return output();
        },
        end: () => child.stdin!.end('\n'),
        disconnect: () => channel.destroy(),
        exited,
    };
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
            const program = start(host);
            expect(await program.reply()).toBe('ready 1');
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
            expect(await program.say('')).toBe('end 6');
            expect(await program.exited).toBe(0);
        }, 60_000);

        it('moves a frame that loops to the new loop at its next pass', async () => {
            const slots = new HotSlots();
            const program = start(build(counter(1), slots, 0, compiler));
            const module = build(counter(10), slots, 1, compiler);
            expect(await program.reply()).toBe('ready 1');
            expect(await program.say('x')).toBe('at 0');
            expect(await program.load(1, module)).toBe('loaded 1');
            expect(await program.say('x')).toBe('at 1');
            expect(await program.say('x')).toBe('at 2');
            expect(await program.say('x')).toBe('at 12');
            program.end();
            expect(await program.exited).toBe(0);
        }, 60_000);

        it('runs as usual without a channel', () => {
            const host = build(app(), new HotSlots(), 0, compiler);
            const env = { ...process.env, LAMINAR_HOT_FD: undefined };
            const run = spawnSync(host, { input: 'x\n\n', encoding: 'utf8', env });
            expect(run).toMatchObject({
                status: 0,
                stdout: 'A 0 hello x / hello x / 2 0\nend 1\n',
            });
        }, 60_000);
    },
);
