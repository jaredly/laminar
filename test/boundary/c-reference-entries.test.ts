// Phase 5 of docs/plans/c-go-abi3-plan.md: C entries under ABI 3, whose arguments and results are
// the program's own values.
//
//   1. a host       built from what `emitBoundary` gives, under sanitizers and optimized
//   2. the header   what an entry is declared as
//   3. a build      through the CLI, from a platform on disk
//   4. refusals     what has no glue yet is not built
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { HotSlots, HotVersion } from '@/src/backend/hot.ts';
import { emitCReferenceSource } from '@/src/backends/c/boundary.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { emitBoundary, type EmitOptions, type ValidatedBoundary } from '@/src/boundary/index.ts';
import { MemoryModuleHost } from '@/src/modules.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { backendAvailable } from '../backend/backends.ts';
import { ALLOC_HOOK, APP, EXPORTS, HOST, SHAPES } from './c-reference-entries-host.ts';
import { cNativeTarget } from './helpers.ts';

setDefaultTimeout(300_000);

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
/** A new directory with `files`. */
function stage(files: Readonly<Record<string, string | Uint8Array>>): string {
    const root = mkdtempSync(join(tmpdir(), 'c-reference-entries-'));
    roots.push(root);
    for (const [name, contents] of Object.entries(files)) {
        const path = join(root, name);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, contents);
    }
    return root;
}

const native = backendAvailable('native') && process.platform !== 'win32';

type Program = {
    app: string;
    exports: readonly string[];
    /** The one module of the platform, `Shapes` if it is not said. */
    module?: readonly [name: string, text: string];
    entryPolicy?: 'single' | 'repeatable';
};

function boundary({
    app,
    exports,
    module,
    entryPolicy = 'repeatable',
}: Program): ValidatedBoundary {
    const [name, text] = module ?? ['Shapes', SHAPES];
    const unit = (path: string, contents: string) => ({ id: path, path, text: contents });
    const result = preparePlatformProject({
        root: unit('/app/main.lm', `app { pf: platform "./pf" }\n${app}`),
        contract: unit(
            '/app/pf/platform.lm',
            `platform "local:entries"\nrequires {\n    main :: () => Int\n}\nexposes [${name}]\n`,
        ),
        config: unit(
            '/app/pf/platform.json',
            JSON.stringify({
                schemaVersion: 2,
                id: 'local:entries',
                adapters: { 'c-native': { abiVersion: 3, product: 'executable', entryPolicy } },
            }),
        ),
        host: new MemoryModuleHost({ [`/app/pf/${name}.lm`]: text }),
        modules: [name],
        exports: [...exports],
        profile: 'c-native',
        target: cNativeTarget,
        typeErrors: 'strict',
    }).validate();
    if (!result.ok) throw Error(result.diagnostics.map((d) => d.message).join('\n'));
    return result.value;
}
const emit = (program: Program, options: EmitOptions = {}) =>
    emitBoundary(boundary(program), defaultBoundaryTargets, options);

const run = (cwd: string, command: string, args: string[]) =>
    spawnSync(command, args, {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, ASAN_OPTIONS: 'detect_stack_use_after_return=1' },
    });
function checked(cwd: string, command: string, args: string[]): string {
    const out = run(cwd, command, args);
    if (out.status !== 0) throw Error(`${command}: ${out.status}\n${out.stdout}\n${out.stderr}`);
    return out.stdout;
}
const STRICT = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic'];

/** Compiles the host with the generated files, whose allocations it counts. */
function compile(root: string, output: string, flags: string[]): void {
    const generated = ['program', 'bindings'].map((name) => {
        const object = `${output}-${name}.o`;
        const source = `generated/${name}.c`;
        checked(root, 'clang', [
            ...[...STRICT, ...flags, '-include', 'alloc_hook.h', '-c', source, '-o', object],
        ]);
        return object;
    });
    checked(root, 'clang', [
        ...[...STRICT, ...flags, '-Igenerated', '-Wno-language-extension-token', 'host.c'],
        ...[...generated, '-lm', '-o', output],
    ]);
}
const CORPUS: Program = { app: APP, exports: EXPORTS };
const filesOf = (emitted: ReturnType<typeof emit>) =>
    Object.fromEntries(emitted.files.map((file) => [file.path, file.bytes]));
const SOURCES = { 'host.c': HOST, 'alloc_hook.h': ALLOC_HOOK };

for (const optimize of [false, true])
    describe.skipIf(!native)(`a C host of entries (optimized=${optimize})`, () => {
        // AddressSanitizer turns the pool off, so what depends on the pool runs apart, and so does
        // the code as it is built for use.
        const builds = {
            address: ['-fsanitize=address,undefined', '-fno-sanitize-recover=all'],
            pooled: ['-fsanitize=undefined', '-fno-sanitize-recover=all'],
            plain: [],
        };
        let root: string;
        beforeAll(() => {
            const options = { optimization: { optimize } };
            root = stage({ ...filesOf(emit(CORPUS, options)), ...SOURCES });
            for (const [name, flags] of Object.entries(builds))
                compile(root, name, [optimize ? '-O2' : '-O0', ...flags]);
        });
        const scenarios = {
            unchanged: '',
            flat: '',
            scalar: '',
            lifecycle: '',
            fault: 'a heap allocation\n',
        };
        for (const build of Object.keys(builds))
            for (const [scenario, printed] of Object.entries(scenarios))
                it(`${scenario} (${build})`, () => {
                    const out = run(root, join(root, build), [scenario]);
                    expect([out.stderr, out.status, out.stdout]).toEqual(['', 0, printed]);
                });
    });

it.skipIf(!native)('keeps to the policy of a single entry', () => {
    const root = stage({ ...filesOf(emit({ ...CORPUS, entryPolicy: 'single' })), ...SOURCES });
    compile(root, 'address', ['-fsanitize=address,undefined', '-fno-sanitize-recover=all']);
    const out = run(root, join(root, 'address'), ['once']);
    expect([out.stderr, out.status]).toEqual(['', 0]);
});

describe('the header', () => {
    const header = (app: string, name: string, module?: Program['module']) =>
        emitCReferenceSource(boundary({ app: `${app}\nfn main() { 0 }`, exports: [name], module }))
            .header;

    it('has each entry with the types of the program, and says what is given', () => {
        const text = header(
            `type M = {a: Int, xs: List(Int)}
f :: (M, mut M, mut Int) ={[Bad(M)]}> mut M
fn f(m, mut o, mut n) { if n == 0 { throw Bad(m) } else { o } }`,
            'f',
        );
        expect(text.slice(text.indexOf('typedef struct lm_f_outcome'))).toStartWith(
            `typedef struct lm_f_outcome {
    lm_status status;
    union {
        struct { lm_M value; } ok;
        struct { lm_Union_Bad_M error; } declared;
        lm_failure failure;
    } as;
} lm_f_outcome;
/* Takes a1 from the host. The result is alone. */
lm_status f(lm_instance *instance, lm_M a0, lm_M a1, int64_t a2, lm_f_outcome *out);
`,
        );
    });

    it('keeps the names of an entry apart from those of a type', () => {
        const text = header(
            'type Step_outcome = [A(Int), B]\nstep :: (Step_outcome) => Int\nfn step(x) { 0 }',
            'step',
        );
        expect(text).toContain('} lm_step_outcome;');
        const clash = header(
            'type R_at = [A(Int), B]\ntype R = {outcome: Int, s: String}\nr_at :: (R, R_at) => Int\nfn r_at(r, x) { 0 }',
            'r_at',
        );
        expect(clash.match(/^typedef struct lm_r_at_outcome \{/gm)).toHaveLength(1);
    });

    const CANVAS =
        'type resource Canvas\nimpl Canvas {\n    hosted read :: (mut ~Canvas) => Int\n}\n';
    it.skipIf(!native)('takes a resource as the handle of the host', () => {
        const program: Program = {
            app: `import pf.Canvas
look :: (Int, mut ~Canvas) => Int
fn look(n, mut ~c) { if n == 0 { Canvas.read(~c) } else { n } }
fn main() { 0 }`,
            exports: ['look'],
            module: ['Canvas', CANVAS],
        };
        const {
            header,
            internalHeader,
            bindings,
            program: source,
        } = emitCReferenceSource(boundary(program));
        expect(header).toContain(
            'lm_status look(lm_instance *instance, int64_t a0, uint64_t a1, lm_look_outcome *out);',
        );
        const root = stage({
            'generated/bindings.h': header,
            'generated/bindings_internal.h': internalHeader,
            'generated/bindings.c': bindings,
            'generated/program.c': source,
            'alloc_hook.h': ALLOC_HOOK,
            'host.c': `#include "bindings.h"
#include <assert.h>
#include <stdlib.h>
void *test_malloc(size_t size); void *test_malloc(size_t size) { return malloc(size); }
void *test_calloc(size_t n, size_t size); void *test_calloc(size_t n, size_t size) { return calloc(n, size); }
void *test_realloc(void *p, size_t size); void *test_realloc(void *p, size_t size) { return realloc(p, size); }
void test_free(void *p); void test_free(void *p) { free(p); }
int main(void) {
    lm_host host = {0};
    lm_instance *instance;
    assert(lm_create(&host, &instance, NULL) == LM_STATUS_OK);
    lm_look_outcome seen;
    assert(look(instance, 4, 7, &seen) == LM_STATUS_OK && seen.as.ok.value == 4);
    /* The operation itself has no glue yet. */
    assert(look(instance, 0, 7, &seen) == LM_STATUS_FATAL);
    assert(lm_destroy(instance) == LM_STATUS_OK);
    return 0;
}
`,
        });
        compile(root, 'host', ['-fsanitize=address,undefined', '-fno-sanitize-recover=all']);
        checked(root, join(root, 'host'), []);
    });
});

describe('a build of a platform', () => {
    const laminar = join(import.meta.dir, '../../cli/laminar.ts');
    const FILES = {
        'main.lm': `app { pf: platform "./pf" }
import pf.Game
fn main() { 3 }
`,
        'pf/platform.lm': `platform "local:game"
requires { main :: () => Int }
exposes [Game]
`,
        'pf/platform.json': JSON.stringify({
            schemaVersion: 2,
            id: 'local:game',
            modules: ['Game'],
            entries: ['start', 'step', 'show'],
            adapters: { 'c-native': { abiVersion: 3, entryPolicy: 'repeatable' } },
        }),
        'pf/entry.lm': `start :: () => mut Game.State
fn start() { {score: main(), log: []} }
step :: (mut Game.State, Game.Msg) => mut Game.State
fn step(mut s, msg) { Game.update(s, msg) }
show :: (Game.State) => String
fn show(s) { "\${s.score}:\${Game.join(s.log)}" }
()
`,
        'pf/Game.lm': `type Game = {}
impl Game {
    type State = {score: Int, log: List(String)}
    type Msg = [Add(Int, String), Reset]
    update :: (mut State, Msg) => mut State
    fn update(mut s, msg) {
        match msg {
            Add(n, why) -> {
                s.score := s.score + n
                s.log := [dup(why), ...s.log]
            }
            Reset -> {
                s.score := 0
                ()
            }
        }
        s
    }
    join :: (List(String)) => String
    fn join(xs) {
        match xs {
            [] -> ""
            [x, ...rest] -> "\${x}\${join(rest)}"
        }
    }
}
`,
        'pf/host/c/main.c': `#include "bindings.h"
#include <stdio.h>

int main(void) {
    lm_host host = {0};
    lm_instance *instance = NULL;
    lm_start_outcome started;
    if (lm_create(&host, &instance, NULL) != LM_STATUS_OK) return 70;
    if (start(instance, &started) != LM_STATUS_OK) return 71;
    lm_Game_State state = started.as.ok.value;
    for (int i = 0; i < 3; i++) {
        if (lm_begin(instance) != LM_STATUS_OK) return 72;
        lm_Game_Msg msg = lm_Game_Msg_make_Add(i, lm_String_make(&"abc"[i], 1));
        lm_end(instance);
        lm_step_outcome stepped;
        if (step(instance, state, msg, &stepped) != LM_STATUS_OK) return 73;
        state = stepped.as.ok.value;
        lm_begin(instance);
        lm_Game_Msg_drop(msg);
        lm_end(instance);
    }
    lm_show_outcome shown;
    if (show(instance, state, &shown) != LM_STATUS_OK) return 74;
    lm_String text = shown.as.ok.value;
    printf("%.*s\\n", (int)lm_String_length(text), lm_String_bytes(text));
    return lm_destroy(instance) == LM_STATUS_OK ? 0 : 75;
}
`,
    };
    const cli = (root: string, ...args: string[]) =>
        run(root, process.execPath, [laminar, ...args, '--target', 'native']);

    it.skipIf(!native)('builds and runs with the CLI, plain and optimized', () => {
        const root = stage(FILES);
        for (const flags of [[], ['--optimize']]) {
            const out = cli(root, 'run', 'main.lm', ...flags);
            expect([out.stderr, out.status, out.stdout]).toEqual(['', 0, '6:cba\n']);
        }
        const built = cli(root, 'build', 'main.lm', '-o', 'out');
        expect([built.stderr, built.status]).toEqual(['', 0]);
        const concrete = cli(root, 'emit', 'main.lm', '--concrete');
        expect([concrete.stderr, concrete.status]).toEqual(['', 0]);
    });
});

describe('what has no glue yet', () => {
    const hosted = 'type Probe = {}\nimpl Probe {\n    hosted tick :: () => ()\n}\n';
    const entry = (signature: string, body: string): Program => ({
        app: `f :: ${signature}\nfn f${body}\nfn main() { 0 }`,
        exports: ['f'],
    });
    const refused: [string, Program, EmitOptions, string][] = [
        [
            'a hosted operation, called or not',
            { ...entry('(Int) => Int', '(n) { n }'), module: ['Probe', hosted] },
            {},
            'A hosted operation cannot',
        ],
        [
            'an entry that borrows data',
            entry('(mut ~Int) => ()', '(mut ~n) { n := n + 1 }'),
            {},
            'An entry that borrows data',
        ],
        [
            'hot reload',
            entry('(Int) => Int', '(n) { n }'),
            { hot: new HotVersion(new HotSlots(), false) },
            'Hot reload cannot',
        ],
    ];
    for (const [name, program, options, message] of refused)
        it(`refuses ${name}`, () => {
            let thrown: unknown;
            try {
                emit(program, options);
            } catch (error) {
                thrown = error;
            }
            expect(thrown).toMatchObject({ code: 'unsupported-boundary-abi' });
            expect((thrown as Error).message).toStartWith(message);
        });
});

it('gives the build the fingerprint that the header has', () => {
    const emitted = emit(CORPUS);
    const header = Buffer.from(filesOf(emitted)['generated/bindings.h']!).toString();
    expect(header).toContain(`#define LM_ABI_FINGERPRINT "${emitted.abiFingerprint}"`);
    expect(emitted.recipe.abiFingerprint).toBe(emitted.abiFingerprint);
    expect(emitted.abiFingerprint).not.toBe(boundary(CORPUS).abiFingerprint);
});
