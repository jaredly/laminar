// Phase 7 of docs/plans/c-go-abi3-plan.md: hosted operations of a C host under ABI 3, which work on
// the program's own values.
//
//   1. a host       under sanitizers and optimized, compared with the reference evaluator
//   2. the header   what an operation is declared as
//   3. names        what an application cannot change
//   4. resources    created, borrowed and released through their handles
//   5. a build      through the CLI
//   6. refusals     what waits, and what holds functions
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { emitBoundary, type EmitOptions } from '@/src/boundary/index.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { MemoryModuleHost } from '@/src/modules.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { backendAvailable } from '../backend/backends.ts';
import { typedProgram } from '../backend/typed-program.ts';
import { APP, DEFINITIONS, EXPORTS, HOST, PROBE, SCENARIOS } from './c-hosted-operations-host.ts';
import { ALLOC_HOOK } from './c-reference-entries-host.ts';
import { cNativeTarget } from './helpers.ts';

setDefaultTimeout(300_000);

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
/** A new directory with `files`. */
function stage(files: Readonly<Record<string, string>>): string {
    const root = mkdtempSync(join(tmpdir(), 'c-hosted-operations-'));
    roots.push(root);
    for (const [name, contents] of Object.entries(files)) {
        const path = join(root, name);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, contents);
    }
    return root;
}

const native = backendAvailable('native') && process.platform !== 'win32';

/** Validates `app` on a platform with one module, whose `exports` are its entries. */
function validate(app: string, exports: readonly string[], [name, text]: [string, string]) {
    const unit = (path: string, contents: string) => ({ id: path, path, text: contents });
    return preparePlatformProject({
        root: unit('/app/main.lm', `app { pf: platform "./pf" }\n${app}`),
        contract: unit(
            '/app/pf/platform.lm',
            `platform "local:hosted"\nrequires {\n    main :: () => Int\n}\nexposes [${name}]\n`,
        ),
        config: unit(
            '/app/pf/platform.json',
            JSON.stringify({
                schemaVersion: 2,
                id: 'local:hosted',
                adapters: { 'c-native': { abiVersion: 3, entryPolicy: 'repeatable' } },
            }),
        ),
        host: new MemoryModuleHost({ [`/app/pf/${name}.lm`]: text }),
        modules: [name],
        exports: [...exports],
        profile: 'c-native',
        target: cNativeTarget,
        typeErrors: 'strict',
    }).validate();
}
/** The generated files. */
function emitted(
    app: string,
    exports: readonly string[],
    module: [string, string],
    options: EmitOptions = {},
) {
    const result = validate(app, exports, module);
    if (!result.ok) throw Error(result.diagnostics.map((d) => d.message).join('\n'));
    const { files } = emitBoundary(result.value, defaultBoundaryTargets, options);
    return Object.fromEntries(files.map((file) => [file.path, file.text]));
}

const run = (cwd: string, command: string, args: string[]) =>
    spawnSync(command, args, {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, ASAN_OPTIONS: 'detect_stack_use_after_return=1' },
    });
const STRICT = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic'];
function checked(cwd: string, command: string, args: string[]): void {
    const out = run(cwd, command, args);
    if (out.status !== 0) throw Error(`${command}: ${out.status}\n${out.stdout}\n${out.stderr}`);
}

/** What each scenario prints, by the reference evaluator. */
const reference: Record<string, string> = {};
beforeAll(() => {
    for (const [name, block] of Object.entries(SCENARIOS))
        reference[name] = String(executeTypedProgram(typedProgram(DEFINITIONS + block)));
});

it('the reference evaluator', () => {
    expect(reference).toMatchInlineSnapshot(`
      {
        "apart": "4 6 joined, 6 11 joined - (.3.) 2, 5, 6 6 joined",
        "echoes": "3 7 h - (.3.) 2, 3 7 h - (.3.) 2, 4 7 h - (.3.) 2",
        "shapes": "21.5 1none none 5b",
        "throws": "zero, 3 7 bumped by host ((.3.)0.) 2; full 40 81 h - (.40.) 2, 4 8 bumped by host (((.3.)0.)1.) 2; two 2, 6 10 bumped by host ((((.3.)0.)1.)2.) 2; 30 61 h - (.30.) 2, 9 13 bumped by host (((((.3.)0.)1.)2.)3.) 2; zero 10 joined",
        "writes": "3 7 h - (.3.) 2, 19 22 bumped by host (((.3.)7.)8.) 2, 13 18 bumped by host ((.4.)9.) 2",
      }
    `);
});

for (const optimize of [false, true])
    describe.skipIf(!native)(`a C host of operations (optimized=${optimize})`, () => {
        // AddressSanitizer turns the pool off, so what depends on the pool runs apart, and so does
        // the code as it is built for use.
        const builds = {
            address: ['-fsanitize=address,undefined', '-fno-sanitize-recover=all'],
            pooled: ['-fsanitize=undefined', '-fno-sanitize-recover=all'],
            plain: [],
        };
        let root: string;
        beforeAll(() => {
            root = stage({
                ...emitted(APP, EXPORTS, ['Probe', PROBE], { optimization: { optimize } }),
                'host.c': HOST,
                'alloc_hook.h': ALLOC_HOOK,
            });
            for (const [name, sanitizers] of Object.entries(builds)) {
                const flags = [...STRICT, optimize ? '-O2' : '-O0', ...sanitizers];
                const objects = ['program', 'bindings'].map((file) => {
                    const object = `${name}-${file}.o`;
                    checked(root, 'clang', [
                        ...[...flags, '-include', 'alloc_hook.h'],
                        ...['-c', `generated/${file}.c`, '-o', object],
                    ]);
                    return object;
                });
                checked(root, 'clang', [
                    ...[...flags, '-Igenerated', 'host.c', ...objects, '-lm', '-o', name],
                ]);
            }
        });
        const printed: Record<string, () => string> = {
            ...Object.fromEntries(
                Object.keys(SCENARIOS).map((name) => [name, () => reference[name]!]),
            ),
            keeps: () => '1999 3999 h - (.1999.) 2'.repeat(2),
            flat: () => '',
            raises: () => '10 1',
            nests: () => '21',
            'fails 0': () => 'panic: no luck',
            'fails 1': () => 'host-fault: a code of the host',
            'fails 2': () => 'host-fault: host operation failed',
            // This operation has no declared error, and the last status is not one of an operation.
            'fails 3': () => 'invalid-value: invalid host outcome status',
            'fails 4': () => 'invalid-value: invalid host outcome status',
        };
        for (const build of Object.keys(builds)) {
            for (const [scenario, expected] of Object.entries(printed))
                it(`${scenario} (${build})`, () => {
                    const out = run(root, join(root, build), scenario.split(' '));
                    expect([out.stderr, out.status, out.stdout]).toEqual(['', 0, expected()]);
                });
            it(`ends the process when a helper runs out of memory (${build})`, () => {
                const out = run(root, join(root, build), ['fails', '5']);
                expect(out.signal).toBe('SIGABRT');
                expect(out.stderr).toStartWith('laminar: allocation: ');
            });
        }
    });

it('declares what an operation is given and lent, also if it is never called', () => {
    const module = `type Probe = {}
impl Probe {
    type S = {n: Int, xs: List(Int)}
    hosted all :: (S, mut S, mut ~S, mut ~(Int, String), mut Int) ={[Bad(S)]}> mut S
    hosted none :: () => ()
}
`;
    const files = emitted('fn f() { 0 }\nfn main() { 0 }', ['f'], ['Probe', module]);
    const header = files['generated/bindings.h']!;
    expect(header).toContain(`
/* For the hosted operation probe_all. It is given a1. It may write through a2 and a3. Its result must be alone. */
typedef struct lm_probe_all_outcome {
    union {
        struct { lm_Probe_S value; } ok;
        struct { lm_Union_Bad_Probe_S error; } declared;
        lm_failure failure;
    } as;
} lm_probe_all_outcome;
`);
    expect(header).toContain(`typedef struct {
    void *context;
    lm_status (*probe_all)(void *context, lm_Probe_S a0, lm_Probe_S a1, lm_Probe_S *a2, lm_Tuple_Int_String *a3, int64_t a4, lm_probe_all_outcome *out);
    lm_status (*probe_none)(void *context, lm_probe_none_outcome *out);
} lm_host;
`);
    expect(files['generated/program.c']).not.toContain('probe_all');
});

it('keeps the names of a platform, whatever types an application has', () => {
    const module = `type Probe = {n: Int}
impl Probe {
    hosted show :: (Probe, Option(Probe)) => ()
}
`;
    const names = (app: string): string[] => {
        const header = emitted(`${app}\nfn main() { 0 }`, ['f'], ['Probe', module])[
            'generated/bindings.h'
        ]!;
        return [...header.matchAll(/^typedef struct (lm_\w*Probe\w*) \1;$/gm)].map((m) => m[1]!);
    };
    const alone = names('f :: () => Int\nfn f() { 0 }');
    expect(alone).toEqual(['lm_Probe', 'lm_Option_Probe']);
    const crowded = names(
        'type Probe = {a: String}\nf :: (Probe, List(Probe)) => Int\nfn f(x, y) { 0 }',
    );
    for (const name of alone) expect(crowded).toContain(name);
    // The one of the application, which has the same name.
    expect(crowded.filter((name) => /^lm_Probe_[0-9a-f]{8}$/.test(name))).toHaveLength(1);
});

const CANVAS = `type resource Canvas
impl Canvas {
    hosted create :: (String) => mut Canvas
    hosted open :: (Int) ={[Closed(Int)]}> mut Canvas
    hosted draw :: (mut ~Canvas, String) ={[Closed(Int)]}> Int
    hosted release :: (mut Canvas) => ()
}
`;
it.skipIf(!native)('creates, lends and releases a resource by its handle', () => {
    const app = `import pf.Canvas
session :: (Int) => String
fn session(n) {
    let mut canvas = Canvas.create("made")
    let first = try { Canvas.draw(~canvas, "one") } catch { Closed(why) -> why }
    let second = try { Canvas.draw(~canvas, "") } catch { Closed(why) -> why }
    Canvas.release(canvas)
    let third = try {
        let mut other = Canvas.open(n)
        let drawn = try { Canvas.draw(~other, "three") } catch { Closed(_) -> 0 }
        Canvas.release(other)
        drawn
    } catch { Closed(why) -> why }
    "\${first} \${second} \${third}"
}
look :: (mut ~Canvas) => Int
fn look(mut ~canvas) { try { Canvas.draw(~canvas, "look") } catch { Closed(why) -> why } }
fn main() { 0 }`;
    const root = stage({
        ...emitted(app, ['session', 'look'], ['Canvas', CANVAS]),
        'host.c': `#include "bindings.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

static lm_status create(void *context, lm_String a0, lm_canvas_create_outcome *out) {
    assert(lm_String_length(a0) == 4);
    printf("create ");
    out->as.ok.value = (uint64_t)++*(int *)context;
    return LM_STATUS_OK;
}
static lm_status canvas_open(void *context, int64_t a0, lm_canvas_open_outcome *out) {
    if (a0 < 0) {
        out->as.declared.error = lm_Union_Closed_Int_make_Closed(a0);
        return LM_STATUS_DECLARED_ERROR;
    }
    printf("open ");
    out->as.ok.value = (uint64_t)++*(int *)context;
    return LM_STATUS_OK;
}
static lm_status draw(void *context, uint64_t a0, lm_String a1, lm_canvas_draw_outcome *out) {
    (void)context;
    if (!lm_String_length(a1)) {
        out->as.declared.error = lm_Union_Closed_Int_make_Closed(-(int64_t)a0);
        return LM_STATUS_DECLARED_ERROR;
    }
    printf("%.*s:%d ", (int)lm_String_length(a1), lm_String_bytes(a1), (int)a0);
    out->as.ok.value = (int64_t)(a0 * 10);
    return LM_STATUS_OK;
}
static lm_status release(void *context, uint64_t a0, lm_canvas_release_outcome *out) {
    (void)context;
    (void)out;
    printf("release:%d ", (int)a0);
    return LM_STATUS_OK;
}
int main(void) {
    int made = 40;
    lm_host host = {&made, create, canvas_open, draw, release};
    lm_instance *instance = NULL;
    assert(lm_create(&host, &instance, NULL) == LM_STATUS_OK);
    lm_session_outcome ran;
    for (int n = -5; n <= 5; n += 10) {
        assert(session(instance, n, &ran) == LM_STATUS_OK);
        lm_String text = ran.as.ok.value;
        printf("= %.*s, ", (int)lm_String_length(text), lm_String_bytes(text));
    }
    lm_look_outcome looked;
    assert(look(instance, 7, &looked) == LM_STATUS_OK);
    printf("= %lld", (long long)looked.as.ok.value);
    assert(lm_destroy(instance) == LM_STATUS_OK);
    return 0;
}
`,
    });
    const flags = [...STRICT, '-fsanitize=address,undefined', '-fno-sanitize-recover=all'];
    const sources = ['host.c', 'generated/program.c', 'generated/bindings.c'];
    checked(root, 'clang', [...flags, '-Igenerated', ...sources, '-lm', '-o', 'host']);
    const out = run(root, join(root, 'host'), []);
    expect([out.stderr, out.status]).toEqual(['', 0]);
    expect(out.stdout).toBe(
        'create one:41 release:41 = 410 -41 -5, ' +
            'create one:42 release:42 open three:43 release:43 = 420 -42 430, look:7 = 70',
    );
});

it.skipIf(!native)('builds and runs with the CLI, plain and optimized', () => {
    const laminar = join(import.meta.dir, '../../cli/laminar.ts');
    const root = stage({
        'main.lm': `app { pf: platform "./pf" }
import pf.Log
fn main() {
    Log.line("one")
    Log.line("two")
    Log.count()
}
`,
        'pf/platform.lm': `platform "local:log"
requires { main :: () ={!Log.Log}> Int }
exposes [Log]
`,
        'pf/platform.json': JSON.stringify({
            schemaVersion: 2,
            id: 'local:log',
            modules: ['Log'],
            entries: ['start'],
            adapters: { 'c-native': { abiVersion: 3 } },
        }),
        'pf/entry.lm': `start :: () ={!Log.Log}> Int\nfn start() { main() }\n()\n`,
        'pf/Log.lm': `type Log = {}
impl Log {
    effect Log
    hosted line :: (String) ={!Log}> ()
    hosted count :: () ={!Log}> Int
}
`,
        'pf/host/c/main.c': `#include "bindings.h"
#include <stdio.h>

static lm_status line(void *context, lm_String a0, lm_log_line_outcome *out) {
    (void)out;
    ++*(int *)context;
    printf("%.*s|", (int)lm_String_length(a0), lm_String_bytes(a0));
    return LM_STATUS_OK;
}
static lm_status count(void *context, lm_log_count_outcome *out) {
    out->as.ok.value = *(int *)context;
    return LM_STATUS_OK;
}
int main(void) {
    int lines = 0;
    lm_host host = {.context = &lines, .log_line = line, .log_count = count};
    lm_instance *instance = NULL;
    if (lm_create(&host, &instance, NULL) != LM_STATUS_OK) return 70;
    lm_start_outcome started;
    if (start(instance, &started) != LM_STATUS_OK) return 71;
    printf("%lld", (long long)started.as.ok.value);
    return lm_destroy(instance) == LM_STATUS_OK ? 0 : 72;
}
`,
    });
    for (const flags of [[], ['--optimize']]) {
        const args = [laminar, 'run', 'main.lm', '--target', 'native', ...flags];
        const out = run(root, process.execPath, args);
        expect([out.stderr, out.status, out.stdout]).toEqual(['', 0, 'one|two|2']);
    }
});

describe('what a C host of ABI 3 cannot do', () => {
    const module = (operation: string): [string, string] => [
        'Probe',
        `type Probe = {}\nimpl Probe {\n    hosted ${operation}\n}\n`,
    ];
    const codes = (app: string, probe: [string, string]) => {
        const result = validate(`import pf.Probe\n${app}\nfn main() { 0 }`, ['f'], probe);
        return result.ok ? [] : result.diagnostics.map((d) => d.code);
    };

    it('is to wait: there is no scheduler', () => {
        const wait = module('wait :: (Int) ={!Async}> Int');
        const waits = 'f :: (Int) ={!Async}> Int\nfn f(n) { Probe.wait(n) }';
        expect(codes(waits, wait)).toContain('boundary/no-scheduler');
        const task =
            'f :: (Int) ={!Async}> Int\nfn f(n) {\n    let t = ~async Probe.wait(n)\n    Task.await(~t)\n}';
        expect(codes(task, wait)).toContain('boundary/no-scheduler');
        // One that is only declared is never called, so the host just has it in its table.
        expect(codes('fn f() { 0 }', wait)).toEqual([]);
    });

    it('is to take functions, called or not', () => {
        const probe = module('each :: ((Int) ={![]}> Int) => ()');
        expect(() => emitted('fn f() { 0 }\nfn main() { 0 }', ['f'], probe)).toThrow(
            'A type that holds functions cannot be published yet on c-native',
        );
    });

    it('is to give out a lens or keep one', () => {
        expect(codes('fn f() { 0 }', module('at :: (mut ~(Int, Int)) => mut ~Int'))).toContain(
            'boundary/lens',
        );
        expect(codes('fn f() { 0 }', module('look :: (~String) => ()'))).toContain('boundary/lens');
    });
});
