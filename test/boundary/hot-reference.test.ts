// Hot reload of platforms of ABI 3, whose hosts keep the program's own values and functions while
// one version of it replaces another (docs/hot-reload.md#hosts-that-hold-the-programs-values).
//
//   1. a host       keeps what each version made, and uses it with the others, on C and Go
//   2. agreement    which edits leave what the host holds as it is, and what is said of the others
//
// `test/hot-compiled.test.ts` has the same through the CLI. The first part needs a compiler: run it
// with `LAMINAR_EXEC=1` or `LAMINAR_BACKENDS=native,go`.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { HotSlots, HotVersion } from '@/src/backend/hot.ts';
import { hotHostFlags, hotModuleFlags } from '@/src/backends/c/hot-runtime.ts';
import { disagreements } from '@/src/hot/compiled/agreement.ts';
import { goHotTarget } from '@/src/hot/compiled/go.ts';
import {
    contractCheckTarget,
    emitProject,
    prepareProject,
    stageEmission,
} from '@/src/platform-project.ts';
import { executionEnabled } from '../backend/backends.ts';
import { startHotProgram } from '../backend/hot-program.ts';
import { DESK, desk, type Parts } from './hot-reference-platform.ts';

setDefaultTimeout(300_000);

const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-hot-reference-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
for (const [name, text] of Object.entries(DESK)) {
    mkdirSync(dirname(join(root, 'desk', name)), { recursive: true });
    writeFileSync(join(root, 'desk', name), text);
}
const file = join(root, 'app.lm');
writeFileSync(file, '');

type Target = 'native' | 'go';
type Build = { target: Target; optimize?: boolean };

/** One version of the application, for a process that has `slots`. */
function version({ target, optimize }: Build, slots: HotSlots, module: boolean, parts: Parts) {
    const project = prepareProject({
        file,
        text: desk(parts),
        sourceId: file,
        target,
        typeErrors: 'strict',
        writeGeneratedSources: false,
        ...(executionEnabled(target) ? {} : { resolveTarget: contractCheckTarget }),
    });
    const hot = new HotVersion(slots, module);
    return { project, version: hot, emitted: emitProject(project, { hot, optimize }) };
}
type Version = ReturnType<typeof version>;

const fromInt = 'Float.fromInt';
/** A function that treats its lens on a pair in another way than the first version's. */
const partly = `let (name, _) = ~p
        name := "\${dup(~name)}B"
        ()`;

describe.each([
    { target: 'native', optimize: false },
    { target: 'native', optimize: true },
    { target: 'go', optimize: false },
    { target: 'go', optimize: true },
] as Build[])('agreement on $target (optimize=$optimize)', (build) => {
    const slots = new HotSlots();
    const first = version(build, slots, false, {});
    const compare = (parts: Parts) => disagreements(first, version(build, slots, true, parts));

    it('allows edits that change only what the program does', () => {
        expect(compare({ mark: 'B', by: '2', names: '["b", "c"]' })).toEqual([]);
        expect(compare({ turn: fromInt })).toEqual([]);
        // However the function treats its lens on a pair, it is called in the same way.
        for (const pair of ['()', 'p := (dup("z"), 3)\n        ()', 'fst(~p) := "z"\n        ()'])
            expect(compare({ pair })).toEqual([]);
        // The two parts of the lens are apart, or one variable.
        for (const lent of [
            'let mut a = "a"\n    let mut b = 1\n    f(~(a, b))',
            'let mut p = ("a", 1)\n    f(~p)',
        ])
            expect(
                compare({
                    more: `more :: () => String\nfn more() {\n    let f = pairs()\n    ${lent}\n    ""\n}`,
                    use: 'more()',
                }),
            ).toEqual([]);
    });

    it('names a type of the application that the host holds', () => {
        const found = compare({ field: ', more: Int', first: ', more: 1' });
        expect(found).toMatchObject([{ kind: 'type', name: 'State' }]);
    });

    it('names a function type whose record has another shape, though no type changed', () => {
        const next = version(build, slots, true, {
            more: 'more :: ((Bool) ={![]}> Int) => Int\nfn more(f) { f(true) }',
            use: 'more(fn (b) { 2 })',
        });
        expect(next.emitted.abiFingerprint).not.toBe(first.emitted.abiFingerprint);
        expect(disagreements(first, next)[0]).toMatchObject({
            kind: 'type',
            name: '(shared Bool) -> shared Int',
        });
    });
});

it('tells the interface of functions apart where the header cannot', () => {
    // An ordinary build decides from the bodies of a type's functions how the parts of a lens on a
    // pair are passed. The C header says only that there is code, so the fingerprint has to say it.
    const emitted = (parts: Parts) => {
        const project = prepareProject({
            file,
            text: desk(parts),
            sourceId: file,
            target: 'native',
            typeErrors: 'strict',
            writeGeneratedSources: false,
            resolveTarget: contractCheckTarget,
        });
        const { abiFingerprint, files } = emitProject(project);
        const header = files.find((f) => f.path === 'host/c/laminar_generated/bindings.h')!.text!;
        return { abiFingerprint, header: header.replace(abiFingerprint, '') };
    };
    const [one, other, same] = [{}, { pair: partly }, { mark: 'B' }].map(emitted);
    expect(other!.header).toBe(one!.header);
    expect(other!.abiFingerprint).not.toBe(one!.abiFingerprint);
    expect(same).toEqual(one!);
});

const versions: Parts[] = [
    {},
    { mark: 'B', by: '10', names: '["two", "more"]', turn: fromInt, pair: partly },
    {
        mark: 'C',
        by: '100',
        names: '["three"]',
        pair: 'p := (dup("c"), 3)\n        ()',
        more: 'more :: () => String\nfn more() {\n    let f = pairs()\n    let mut a = "a"\n    let mut b = 1\n    f(~(a, b))\n    "${a}${b}"\n}',
        use: 'more()',
    },
];

type Built = { host: string; modules: string[] };

/** Builds the host and the modules, once each of them agrees with the version before. */
function builder(
    build: Build,
    compile: (version: Version, stage: string, module: number) => string,
): Built {
    const slots = new HotSlots();
    const made = versions.map((parts, n) => version(build, slots, n > 0, parts));
    made.slice(1).forEach((next, n) => expect(disagreements(made[n]!, next)).toEqual([]));
    const stage = mkdtempSync(join(root, 'stage-'));
    stageEmission(made[0]!.project, made[0]!.emitted, { destination: stage });
    const [host, ...modules] = made.map((v, n) => compile(v, stage, n));
    return { host: host!, modules };
}

/** Compiles C as the harness does, with warnings as errors and `flags`. */
const compileC =
    (compiler: string, flags: string[]) => (made: Version, stage: string, n: number) => {
        const directory = n ? join(stage, `v${n}`) : stage;
        if (n) {
            for (const { path, bytes } of made.emitted.files) {
                mkdirSync(dirname(join(directory, path)), { recursive: true });
                writeFileSync(join(directory, path), bytes);
            }
        }
        const { recipe } = made.emitted;
        if (recipe.profile !== 'c-native') throw Error('Expected C');
        const output = join(directory, n ? 'module.so' : 'host.out');
        const args = [
            ...['-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic', '-g', ...flags],
            ...[...recipe.includeRoots, ...recipe.sourceRoots].map(
                (i) => `-I${join(directory, i)}`,
            ),
            ...recipe.sources.map((s) => join(directory, s)),
            ...['-o', output],
            ...(n ? hotModuleFlags(process.platform) : hotHostFlags),
            '-lm',
        ];
        const built = spawnSync(compiler, args, { encoding: 'utf8' });
        if (built.status !== 0) throw Error(built.stderr);
        return output;
    };

const sanitizers = ['-fno-sanitize-recover=all', '-O1'];
const builds: Record<string, { target: Target; make: () => Built }> = {
    ...Object.fromEntries(
        // AddressSanitizer turns the pool off, so what depends on the pool runs apart.
        ['clang', 'gcc']
            .filter((c) => Bun.which(c))
            .flatMap((c) => [
                [`C (${c}, address)`, c, false, ['-fsanitize=address,undefined', ...sanitizers]],
                [`C (${c}, pooled)`, c, true, ['-fsanitize=undefined', ...sanitizers]],
            ])
            .map(([name, compiler, optimize, flags]) => [
                name as string,
                {
                    target: 'native' as const,
                    make: () =>
                        builder(
                            { target: 'native', optimize: optimize as boolean },
                            compileC(compiler as string, flags as string[]),
                        ),
                },
            ]),
    ),
    ...Object.fromEntries(
        [false, true].map((optimize) => [
            `Go (optimize=${optimize})`,
            {
                target: 'go' as const,
                make: () => {
                    const target = goHotTarget();
                    return builder({ target: 'go', optimize }, ({ emitted }, stage, n) =>
                        n
                            ? target.buildModule(emitted, { host: stage, directory: `hot/v${n}` })
                            : target.buildHost(emitted, stage),
                    );
                },
            },
        ]),
    ),
};

for (const [name, { target, make }] of Object.entries(builds))
    describe.skipIf(!executionEnabled(target) || process.platform === 'win32')(
        `a host of ${name}`,
        () => {
            let built: Built | undefined;
            const start = async () => {
                built ??= make();
                const program = startHotProgram(built.host);
                expect(await program.reply()).toBe('ready 1');
                expect(await program.waits()).toBe('');
                const load = async (n: number) =>
                    expect(await program.load(n, built!.modules[n - 1]!)).toBe(`loaded ${n}`);
                return { ...program, load };
            };

            it('keeps values and functions of every version', async () => {
                const { say, load, last, exited } = await start();
                const transcript: string[] = [];
                const all = async (...lines: string[]) => {
                    for (const line of lines) transcript.push(`${line}: ${await say(line)}`);
                };
                await all('s x', 'm 3', 'p', 'l 2', 'b', 'e', 'c 0');
                await load(1);
                await all('c 0', 'a 0', 'm 4', 'c 1', 'b', 'e', 'p', 'l 2', 's bonus');
                await load(2);
                await all('c 0', 'a 1', 'm 5', 'a 2', 'b', 'e', 'p', 'l 2', 's bonus');
                expect(transcript.join('\n')).toMatchInlineSnapshot(`
                  "s x: A 1 Ax;
                  m 3: handler 0
                  p: 2 pA
                  l 2: 4.25
                  b: A reads A one;
                  A reads A one;
                  A reads A one;
                  A reads A one;
                  e: A A 2
                  c 0: A 8 Acalled;AA3;x;;AA3;x;;Ax;
                  c 0: B 24 Bcalled;BA3;x;;BA3;x;;Acalled;AA3;x;;AA3;x;;Ax;
                  a 0: B 30 BA3;x;;BA3;x;;Bcalled;BA3;x;;BA3;x;;Acalled;AA3;x;;AA3;x;;Ax;
                  m 4: handler 1
                  c 1: B 48 Bcalled;BB4;x;;BB4;x;;BA3;x;;BA3;x;;Bcalled;BA3;x;;BA3;x;;Acalled;AA3;x;;AA3;x;;Ax;
                  b: B reads A one;
                  B reads A one;
                  B reads A one;
                  B reads B two;more;
                  e: B B 11
                  p: 2 pA
                  l 2: 4.25
                  s bonus: B 63 Bcalled;BB4;x;;BB4;x;;BA3;x;;BA3;x;;Bcalled;BA3;x;;BA3;x;;Acalled;AA3;x;;AA3;x;;Ax;
                  c 0: C 169 Ccalled;CA3;x;;CA3;x;;Bcalled;BB4;x;;BB4;x;;BA3;x;;BA3;x;;Bcalled;BA3;x;;BA3;x;;Acalled;AA3;x;;AA3;x;;Ax;c3
                  a 1: C 177 CB4;x;;CB4;x;;Ccalled;CA3;x;;CA3;x;;Bcalled;BB4;x;;BB4;x;;BA3;x;;BA3;x;;Bcalled;BA3;x;;BA3;x;;Acalled;AA3;x;;AA3;x;;Ax;
                  m 5: handler 2
                  a 2: C 187 CC5;x;;CC5;x;;CB4;x;;CB4;x;;Ccalled;CA3;x;;CA3;x;;Bcalled;BB4;x;;BB4;x;;BA3;x;;BA3;x;;Bcalled;BA3;x;;BA3;x;;Acalled;AA3;x;;AA3;x;;Ax;
                  b: C reads A one;
                  C reads A one;
                  C reads A one;
                  C reads C three;
                  e: C full 101
                  p: 2 pA
                  l 2: 4.25
                  s bonus: C 292 CC5;x;;CC5;x;;CB4;x;;CB4;x;;Ccalled;CA3;x;;CA3;x;;Bcalled;BB4;x;;BB4;x;;BA3;x;;BA3;x;;Bcalled;BA3;x;;BA3;x;;Acalled;AA3;x;;AA3;x;;Ax;c3"
                `);
                expect(await last('')).toBe('ended');
                expect(await exited).toBe(0);
            });

            it('ends the instance if a function of an older version faults', async () => {
                const { say, load, last, exited } = await start();
                expect(await say('m 0')).toBe('handler 0');
                await load(1);
                await load(2);
                expect(await last('c 0')).toBe('failed panic out of range');
                expect(await exited).toBe(3);
            });

            it('ends the instance if a newer version faults', async () => {
                const { say, load, last, exited } = await start();
                expect(await say('m 1')).toBe('handler 0');
                await load(1);
                expect(await last('s fail')).toBe('failed panic out of range');
                expect(await exited).toBe(3);
            });
        },
    );
