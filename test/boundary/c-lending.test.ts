// Phase 6 of docs/done/c-go-abi3-plan.md: a C host lends its variable to an entry as `mut ~T`, and
// the program updates it in place.
//
//   1. a host       under sanitizers and optimized, compared with the reference evaluator
//   2. the header   what an entry that borrows is declared as
//   3. a build      through the CLI, of a platform that keeps its state in the host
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
import { checkSourceWithItems } from '../backend/checked-source.ts';
import { typedProgram } from '../backend/typed-program.ts';
import { BROKEN, DEFINITIONS, EXPORTS, HOST, SCENARIOS } from './c-lending-host.ts';
import { ALLOC_HOOK } from './c-reference-entries-host.ts';
import { cNativeTarget } from './helpers.ts';

setDefaultTimeout(300_000);

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
/** A new directory with `files`. */
function stage(files: Readonly<Record<string, string | Uint8Array>>): string {
    const root = mkdtempSync(join(tmpdir(), 'c-lending-'));
    roots.push(root);
    for (const [name, contents] of Object.entries(files)) {
        const path = join(root, name);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, contents);
    }
    return root;
}

const native = backendAvailable('native') && process.platform !== 'win32';

/** The generated files of `app`, whose `exports` are its entries. */
function emitted(app: string, exports: readonly string[], options: EmitOptions = {}) {
    const unit = (path: string, text: string) => ({ id: path, path, text });
    const result = preparePlatformProject({
        root: unit('/app/main.lm', `app { pf: platform "./pf" }\n${app}\nfn main() { 0 }`),
        contract: unit(
            '/app/pf/platform.lm',
            'platform "local:lending"\nrequires {\n    main :: () => Int\n}\nexposes [Empty]\n',
        ),
        config: unit(
            '/app/pf/platform.json',
            JSON.stringify({
                schemaVersion: 2,
                id: 'local:lending',
                adapters: { 'c-native': { abiVersion: 3, entryPolicy: 'repeatable' } },
            }),
        ),
        host: new MemoryModuleHost({ '/app/pf/Empty.lm': 'type Empty = {}\n' }),
        modules: ['Empty'],
        exports: [...exports],
        profile: 'c-native',
        target: cNativeTarget,
        // One entry has a type error, to trap.
        typeErrors: 'defer',
    }).validate();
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

/** What the trap says, whoever runs the program. */
const TRAP = 'the right side of `+` must be `Int`, but it is `String`';

/** What each scenario prints, by the reference evaluator. */
const reference: Record<string, string> = {};
beforeAll(() => {
    for (const [name, block] of Object.entries(SCENARIOS))
        reference[name] = String(executeTypedProgram(typedProgram(DEFINITIONS + block)));
});

it('the reference evaluator', () => {
    expect(reference).toMatchInlineSnapshot(`
      {
        "parts": "4 5 5 p! ((.9.)4.), 0 7 5 p!! (((.9.)4.)0.), 6 7 new .",
        "replaces": "5 15 s5 - (.5.) 5 6, 6 22 s5+ by1 ((.5.)1.) 5 1",
        "several": "42 3 10 ts2",
        "throws": "zero, 3 10 s3+ by0 ((.3.)0.) 3 0, 1 13 s3++ by-2 (((.3.)0.)-2.) 3 -2, 2, 100 29 s3++++ by2 (((((.3.)0.)-2.)1.)2.) 3 2",
        "updates": "7 14 s3+ by4 ((.3.)4.) 3 4, 12 24 s3++ by5 (((.3.)4.)5.) 3 5",
      }
    `);
    const { program } = checkSourceWithItems(
        `${DEFINITIONS}${BROKEN}{ let mut s = fresh(3)\n broken(~s, 5) }`,
        { typeErrors: 'defer' },
    );
    expect(() => executeTypedProgram(program)).toThrow(TRAP);
});

for (const optimize of [false, true])
    describe.skipIf(!native)(`a C host that lends (optimized=${optimize})`, () => {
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
                ...emitted(DEFINITIONS + BROKEN, EXPORTS, { optimization: { optimize } }),
                'host.c': HOST,
                'alloc_hook.h': ALLOC_HOOK,
            });
            for (const [name, sanitizers] of Object.entries(builds)) {
                const flags = [...STRICT, optimize ? '-O2' : '-O0', ...sanitizers];
                const objects = ['program', 'bindings'].map((file) => {
                    const object = `${name}-${file}.o`;
                    checked(root, 'clang', [
                        ...[...flags, '-include', 'alloc_hook.h'],
                        ...['-c', `laminar_generated/${file}.c`, '-o', object],
                    ]);
                    return object;
                });
                checked(root, 'clang', [
                    ...[...flags, '-Ilaminar_generated', 'host.c', ...objects, '-lm', '-o', name],
                ]);
            }
        });
        const printed: Record<string, () => string> = {
            ...Object.fromEntries(
                Object.keys(SCENARIOS).map((name) => [name, () => reference[name]]),
            ),
            traps: () => `deferred-type-error: ${TRAP}`,
            flat: () => '',
            grows: () => '',
        };
        for (const build of Object.keys(builds))
            for (const [scenario, expected] of Object.entries(printed))
                it(`${scenario} (${build})`, () => {
                    const out = run(root, join(root, build), [scenario]);
                    expect([out.stderr, out.status, out.stdout]).toEqual(['', 0, expected()]);
                });
    });

it('declares a pointer to what an entry borrows', () => {
    const header = emitted(
        `type S = {n: Int, xs: List(Int)}
f :: (mut ~S, mut ~(Int, String), mut ~String, mut S) => ()
fn f(mut ~s, mut ~p, mut ~t, mut o) { () }`,
        ['f'],
    )['laminar_generated/bindings.h']!;
    expect(header).toContain(`/* Takes a3 from the host. Writes through a0 and a1 and a2. */
lm_status f(lm_instance *instance, lm_S *a0, lm_Tuple_Int_String *a1, lm_String *a2, lm_S a3, lm_f_outcome *out);
`);
});

// Shaped as `game-2d` is, without drawing: the host keeps the state, `step`
// updates it there, and `draw` and `done` look at it through a read-only lens inside the program.
describe('a platform whose state stays in the host', () => {
    const laminar = join(import.meta.dir, '../../cli/laminar.ts');
    const FILES = {
        'main.lm': `app { pf: platform "./pf" }

type State = {ticks: Int, trail: List(Int)}

fn init(): State { State.{ticks: 0, trail: []} }

fn step(mut ~state: mut ~State, by: Int) {
    state.ticks := state.ticks + by
    state.trail := [dup(~state.ticks), ...state.trail]
    ()
}

fn join(~xs: ~List(Int)): String {
    match ~xs {
        [] -> ""
        [x, ...rest] -> "\${dup(~x)} \${join(~rest)}"
    }
}
fn draw(~state: ~State): String { join(~state.trail) }
fn done(~state: ~State): Bool { dup(~state.ticks) >= 6 }
`,
        'pf/platform.lm': `platform "local:frames"
requires {
    type State
    init :: () ={![]}> State
    step :: (mut ~State, Int) ={![]}> ()
    draw :: (~State) ={![]}> String
    done :: (~State) ={![]}> Bool
}
exposes [Driver]
`,
        'pf/platform.json': JSON.stringify({
            schemaVersion: 2,
            id: 'local:frames',
            modules: ['Driver'],
            entries: ['platformStart', 'platformStep'],
            linkImports: ['Driver'],
            adapters: { 'c-native': { abiVersion: 3, entryPolicy: 'repeatable' } },
        }),
        'pf/entry.lm': `platformStart :: () ={![]}> mut State
fn platformStart() { dup(init()) }
platformStep :: (mut ~State, Int) ={![]}> Driver.Frame
fn platformStep(mut ~state, by) { Driver.step(step, draw, done, ~state, by) }

()
`,
        'pf/Driver.lm': `type Driver = []
impl Driver {
    type Frame = {done: Bool, text: String}
    fn step(
        step: (mut ~model, Int) ={![]}> (),
        draw: (~model) ={![]}> String,
        done: (~model) ={![]}> Bool,
        mut ~state: mut ~model,
        by: Int,
    ): Frame {
        step(~state, by)
        Frame.{done: done(~state), text: draw(~state)}
    }
}
`,
        'pf/host/c/main.c': `#include "./laminar_generated/bindings.h"
#include <stdio.h>

int main(void) {
    lm_host host = {0};
    lm_instance *instance = NULL;
    if (lm_create(&host, &instance, NULL) != LM_STATUS_OK) return 70;
    lm_platform_start_outcome started;
    if (platform_start(instance, &started) != LM_STATUS_OK) return 71;
    __typeof__(started.as.ok.value) state = started.as.ok.value;
    for (int by = 1, done = 0; !done; by++) {
        lm_platform_step_outcome stepped;
        if (platform_step(instance, &state, by, &stepped) != LM_STATUS_OK) return 72;
        lm_Driver_Frame frame = stepped.as.ok.value;
        done = *lm_Driver_Frame_at_done(&frame);
        lm_String text = *lm_Driver_Frame_at_text(&frame);
        printf("%.*s| ", (int)lm_String_length(text), lm_String_bytes(text));
        if (lm_begin(instance) != LM_STATUS_OK) return 73;
        lm_Driver_Frame_drop(frame);
        lm_end(instance);
    }
    return lm_destroy(instance) == LM_STATUS_OK ? 0 : 74;
}
`,
    };
    it.skipIf(!native)('builds and runs with the CLI, plain and optimized', () => {
        const root = stage(FILES);
        for (const flags of [[], ['--optimize']]) {
            const args = [laminar, 'run', 'main.lm', '--target', 'native', ...flags];
            const out = run(root, process.execPath, args);
            expect([out.stderr, out.status, out.stdout]).toEqual(['', 0, '1 | 3 1 | 6 3 1 | ']);
        }
    });
});
