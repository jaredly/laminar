// Phase 9 of docs/done/c-go-abi3-plan.md: functions that cross to and from a C host under ABI 3.
//
//   1. a host       under sanitizers and optimized, compared with the reference evaluator
//   2. the header   how a function is declared, and one that an opaque type hides
//   3. single       a function outlives the only entry of a `single` instance
//   4. refusals     what no ABI 3 boundary passes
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
import { HOST } from './c-functions-host.ts';
import { ALLOC_HOOK } from './c-reference-entries-host.ts';
import {
    APP,
    DEFINITIONS,
    EXPORTS,
    HIDING,
    PROBE,
    REFUSED,
    SCENARIOS,
} from './functions-corpus.ts';
import { cNativeTarget } from './helpers.ts';

setDefaultTimeout(300_000);

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
/** A new directory with `files`. */
function stage(files: Readonly<Record<string, string>>): string {
    const root = mkdtempSync(join(tmpdir(), 'c-functions-'));
    roots.push(root);
    for (const [name, contents] of Object.entries(files)) {
        const path = join(root, name);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, contents);
    }
    return root;
}

const native = backendAvailable('native') && process.platform !== 'win32';

/** Validates `app` on a platform with the module `Probe`, whose `exports` are its entries. */
function validate(
    app: string,
    exports: readonly string[],
    probe = 'type Probe = {}\n',
    entryPolicy = 'repeatable',
) {
    const unit = (path: string, contents: string) => ({ id: path, path, text: contents });
    return preparePlatformProject({
        root: unit('/app/main.lm', `app { pf: platform "./pf" }\n${app}\nfn main() { 0 }\n`),
        contract: unit(
            '/app/pf/platform.lm',
            'platform "local:functions"\nrequires {\n    main :: () => Int\n}\nexposes [Probe]\n',
        ),
        config: unit(
            '/app/pf/platform.json',
            JSON.stringify({
                schemaVersion: 2,
                id: 'local:functions',
                adapters: { 'c-native': { abiVersion: 3, entryPolicy } },
            }),
        ),
        host: new MemoryModuleHost({ '/app/pf/Probe.lm': probe }),
        modules: ['Probe'],
        exports: [...exports],
        profile: 'c-native',
        target: cNativeTarget,
        typeErrors: 'strict',
    }).validate();
}
/** The generated files. */
function emitted(options: EmitOptions, ...program: Parameters<typeof validate>) {
    const result = validate(...program);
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
        "adds": "118",
        "after": "a0a;a!; a1a;a!; a2a;a!; 11 8",
        "edits": "12 by 3;by 3;start;",
        "given": "32 7 11",
        "hidden": "6 -3 7 4",
        "higher": "21 23 5",
        "inside": "i0i;i!;,i1i;i!;,i2i;i!;,,i0i;i!;,,i0i;i!;,i1i;i!;,,i9i;i!;",
        "merges": "5 m start;;start; 6 p start;;start; 4 start; 11 start; 5 start;",
        "natives": "2 6 8.5",
        "offers": "o!! 12 start;",
        "once": "ends 3;one; ends 5;two; host 5",
        "parts": "7 8 x+ 14 n++ 5 6 15 n 8 16",
        "shelf": "62006",
        "tree": "2 saw 1;saw 0;start;",
      }
    `);
});

for (const optimize of [false, true])
    describe.skipIf(!native)(`a C host of functions (optimized=${optimize})`, () => {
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
                ...emitted({ optimization: { optimize } }, APP, EXPORTS, PROBE),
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
                Object.keys(SCENARIOS).map((name) => [name, () => reference[name]!]),
            ),
            flat: () => '',
            'faults 0': () => '6',
            'faults 1': () => 'panic: stopped',
            'faults 2': () => 'panic: stopped',
            'faults 3': () => 'allocation: a heap allocation',
            'breaks 0': () => 'panic: stopped',
            'breaks 1': () => 'panic: stopped',
            'refuses 0': () => 'host-fault: no more',
            'refuses 1': () => 'invalid-value: invalid host outcome status',
            'chains 0': () => '5',
            'chains 1': () => '5',
            crosses: () => '102 102',
        };
        for (const build of Object.keys(builds))
            for (const [scenario, expected] of Object.entries(printed))
                it(`${scenario} (${build})`, () => {
                    const out = run(root, join(root, build), scenario.split(' '));
                    expect([out.stderr, out.status, out.stdout]).toEqual(['', 0, expected()]);
                });
    });

it('declares a function without what its code takes, and hides the hidden', () => {
    const header = emitted({}, HIDING.app, HIDING.exports, HIDING.module[1])[
        'laminar_generated/bindings.h'
    ]!;
    const functions = header
        .split('\n')
        .filter((line) => /Fn_|Once_|lm_code/.test(line) && !line.startsWith('typedef struct'));
    expect(functions.join('\n')).toMatchInlineSnapshot(`
      "typedef void (*lm_code)(void);
      struct lm_Fn_Int_to_Int {
          lm_code dispose;
          lm_code invoke0;
      struct lm_Fn_List_Int_ref_Int_to_List_Int {
          lm_code dispose;
          lm_code invoke0;
      struct lm_Hidden_Fn_Int_to_Int {
          lm_code dispose;
      struct lm_Tuple_Fn_Int_to_Int_Int {
          lm_Hidden_Fn_Int_to_Int item0;
              lm_Tuple_Fn_Int_to_Int_Int Box;
      typedef lm_Fn_List_Int_ref_Int_to_List_Int lm_Once_mut_List_Int_ref_Int_to_mut_List_Int;
      lm_Fn_Int_to_Int lm_Fn_Int_to_Int_share(lm_Fn_Int_to_Int value);
      void lm_Fn_Int_to_Int_drop(lm_Fn_Int_to_Int value);
      /* What a call of lm_Fn_Int_to_Int fills in, whoever made it. */
      } lm_Fn_Int_to_Int_outcome;
      lm_status lm_Fn_Int_to_Int_call(lm_instance *instance, lm_Fn_Int_to_Int function, int64_t a0, lm_Fn_Int_to_Int_outcome *out);
      lm_Fn_Int_to_Int lm_Fn_Int_to_Int_make(lm_status (*call)(void *context, int64_t a0, lm_Fn_Int_to_Int_outcome *out), void *context, void (*release)(void *context));
      lm_Fn_List_Int_ref_Int_to_List_Int lm_Fn_List_Int_ref_Int_to_List_Int_share(lm_Fn_List_Int_ref_Int_to_List_Int value);
      void lm_Fn_List_Int_ref_Int_to_List_Int_drop(lm_Fn_List_Int_ref_Int_to_List_Int value);
      static inline void lm_Once_mut_List_Int_ref_Int_to_mut_List_Int_drop(lm_Once_mut_List_Int_ref_Int_to_mut_List_Int value) { lm_Fn_List_Int_ref_Int_to_List_Int_drop(value); }
      /* What a call of lm_Once_mut_List_Int_ref_Int_to_mut_List_Int fills in, whoever made it. It is called at most once, which ends the hold on it. It is given a0. Its result is alone. */
      } lm_Once_mut_List_Int_ref_Int_to_mut_List_Int_outcome;
      lm_status lm_Once_mut_List_Int_ref_Int_to_mut_List_Int_call(lm_instance *instance, lm_Once_mut_List_Int_ref_Int_to_mut_List_Int function, lm_List_Int a0, int64_t *a1, lm_Once_mut_List_Int_ref_Int_to_mut_List_Int_outcome *out);
      lm_Once_mut_List_Int_ref_Int_to_mut_List_Int lm_Once_mut_List_Int_ref_Int_to_mut_List_Int_make(lm_status (*call)(void *context, lm_List_Int a0, int64_t *a1, lm_Once_mut_List_Int_ref_Int_to_mut_List_Int_outcome *out), void *context, void (*release)(void *context));
      lm_status take(lm_instance *instance, lm_Fn_Int_to_Int a0, lm_Once_mut_List_Int_ref_Int_to_mut_List_Int a1, lm_take_outcome *out);"
    `);
});

it.skipIf(!native)('calls a function after the only entry of a `single` instance', () => {
    const app = 'adder :: (Int) => (Int) ={![]}> Int\nfn adder(n) { fn (x) { x + n } }';
    const host = String.raw`#include "./laminar_generated/bindings.h"
#include <stdio.h>
int main(void) {
    lm_host host = {0};
    lm_instance *instance;
    lm_adder_outcome made, again;
    lm_Fn_Int_to_Int_outcome out;
    lm_create(&host, &instance, NULL);
    adder(instance, 2, &made);
    printf("%d", adder(instance, 2, &again));
    for (int n = 3; n < 5; n++) {
        lm_status status = lm_Fn_Int_to_Int_call(instance, made.as.ok.value, n, &out);
        printf(" %d %lld", status, (long long)out.as.ok.value);
    }
    return lm_destroy(instance);
}
`;
    const root = stage({
        ...emitted({}, app, ['adder'], undefined, 'single'),
        'host.c': host,
    });
    const files = ['host.c', 'laminar_generated/program.c', 'laminar_generated/bindings.c'];
    checked(root, 'clang', [...STRICT, '-Ilaminar_generated', ...files, '-lm', '-o', 'host']);
    expect(run(root, join(root, 'host'), []).stdout).toBe('3 0 5 0 6');
});

for (const [name, { app, exports, code }] of Object.entries(REFUSED))
    it(`refuses ${name}`, () => {
        const result = validate(app, exports);
        expect(result.ok ? [] : result.diagnostics.map((d) => d.code)).toContain(code);
    });

it('takes a hold on what a function that can be called again captured, and copies nothing', () => {
    const app = `count :: (List(Int)) => Int
fn count(xs) {
    match xs {
        [] -> 0
        [_, ...rest] -> 1 + count(rest)
    }
}
counter :: (List(Int)) => (Int) ={![]}> Int
fn counter(xs) { fn (n) { n + count(xs) } }`;
    const program = emitted({}, app, ['counter'])['laminar_generated/program.c']!;
    const captures = program.split('\n').filter((line) => line.includes('capture0 : '));
    expect(captures).toHaveLength(1);
    expect(captures[0]).toContain(' : share_lm_List_Int(');
});
