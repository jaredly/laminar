// Entry results and hosted-call arguments are freed by the generated C glue once copied out:
// an entry drops its result (success and declared error) and the arguments the entry code only
// borrowed, and a hosted operation's wrapper drops the arguments it owns, except a borrowed
// resource, which is lent. A repeatable entry is called thousands of times and the instance's
// live runtime allocations must stay flat before `lm_destroy`. Every scenario also runs under
// the address and undefined-behavior sanitizers, with optimization off and on, to catch a double
// free; the counting allocator covers the output arenas the instance does not track.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { MemoryModuleHost } from '@/src/modules.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { emitBoundary, type EmittedBoundary } from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { backendAvailable } from '../backend/backends.ts';
import { cNativeTarget } from './helpers.ts';

setDefaultTimeout(300_000);

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const unavailable =
    !backendAvailable('native') || process.platform === 'win32'
        ? 'no C compiler (clang) on PATH'
        : undefined;

const ROOT = '/app/main.lm';
const PACKAGE = '/app/pf';
const CONTRACT = `${PACKAGE}/platform.lm`;
const CONFIG = `${PACKAGE}/platform.json`;

const CANVAS = `type resource Canvas

impl Canvas {
    hosted create  :: (Int) => mut Canvas
    hosted read    :: (mut ~Canvas) => Int
    hosted release :: (mut Canvas) => ()
}
`;

const LOOKUP = `type Lookup = {}
impl Lookup {
    alias Failure = [Bad(String), Missing]
    type Row = {id: Int, title: String, on: Bool}
    hosted text    :: (String) => ()
    hosted numbers :: (List(Int)) => List(Int)
    hosted box     :: (Row) => Row
    hosted fail    :: (String, Int) ={Failure}> Int
}
`;

const APP = `import pf.Canvas
import pf.Lookup

pList :: (List(Int)) => List(Int)
fn pList(xs) { xs }
pString :: (String) => String
fn pString(s) { s }
pRow :: (Lookup.Row) => Lookup.Row
fn pRow(row) { row }
pFailEntry :: (Int) ={Lookup.Failure}> String
fn pFailEntry(n) { throw Bad("from entry") }
pLog :: (String, Int) => ()
fn pLog(s, n) {
    if n <= 0 { () } else {
        Lookup.text("\${s}\${n}")
        pLog(s, n - 1)
    }
}
pListCall :: (Int) => List(Int)
fn pListCall(n) { Lookup.numbers([n, n + 1, n + 2]) }
pRowCall :: (Lookup.Row) => Lookup.Row
fn pRowCall(row) { Lookup.box(row) }
pFailCall :: (String, Int) ={Lookup.Failure}> Int
fn pFailCall(s, n) { Lookup.fail(s, n) }
pRead :: (mut ~Canvas) => Int
fn pRead(mut ~c) { Canvas.read(~c) }
pCreateRelease :: (Int) => Int
fn pCreateRelease(n) {
    let mut canvas = Canvas.create(n)
    let seen = Canvas.read(~canvas)
    Canvas.release(canvas)
    seen
}
main :: () => Int
fn main() { 0 }
`;

const EXPORTS = [
    'pList',
    'pString',
    'pRow',
    'pFailEntry',
    'pLog',
    'pListCall',
    'pRowCall',
    'pFailCall',
    'pRead',
    'pCreateRelease',
];

function emitCorpus(optimize: boolean): EmittedBoundary {
    const prepared = preparePlatformProject({
        root: { id: ROOT, path: ROOT, text: `app { pf: platform "./pf" }\n${APP}` },
        contract: {
            id: CONTRACT,
            path: CONTRACT,
            text: `platform "local:leaks"\nrequires {\n    main :: () => Int\n}\nexposes [Canvas, Lookup]\n`,
        },
        config: {
            id: CONFIG,
            path: CONFIG,
            text: JSON.stringify({
                schemaVersion: 2,
                id: 'local:leaks',
                adapters: {
                    'c-native': { abiVersion: 2, product: 'executable', entryPolicy: 'repeatable' },
                },
            }),
        },
        host: new MemoryModuleHost({
            [`${PACKAGE}/Canvas.lm`]: CANVAS,
            [`${PACKAGE}/Lookup.lm`]: LOOKUP,
        }),
        modules: ['Canvas', 'Lookup'],
        exports: EXPORTS,
        profile: 'c-native',
        target: cNativeTarget,
        typeErrors: 'strict',
    });
    const boundary = prepared.validate();
    if (!boundary.ok) throw Error(JSON.stringify(boundary.diagnostics));
    return emitBoundary(boundary.value, defaultBoundaryTargets, { optimization: { optimize } });
}

function stage(emitted: EmittedBoundary): string {
    const root = mkdtempSync(join(tmpdir(), 'boundary-c-leaks-'));
    roots.push(root);
    for (const file of emitted.files) {
        const path = join(root, file.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, file.bytes);
    }
    return root;
}

const cFlags = [
    '-std=c11',
    '-Wall',
    '-Wextra',
    '-Werror',
    '-pedantic',
    ...(process.platform === 'darwin'
        ? [
              '-Wno-nullability-extension',
              '-Wno-nullability-completeness',
              '-Wno-expansion-to-defined',
          ]
        : []),
    '-fsanitize=address,undefined',
    '-fno-sanitize-recover=all',
];

function run(command: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) {
    const out = spawnSync(command, args, {
        cwd,
        encoding: 'utf8',
        env: env ? { ...process.env, ...env } : process.env,
    });
    if (out.status !== 0) throw Error(`${command}: ${out.status}\n${out.stdout}\n${out.stderr}`);
    return out.stdout;
}

/** The C type names the host needs, read from the generated header. */
function declaredTypes(header: string) {
    const list =
        /typedef struct (lm_l_[0-9a-f]+) \{ const int64_t \*data; uint64_t length; \}/.exec(header);
    if (!list) throw Error('No wire list of Int');
    const row =
        /field map: f_6964=id, f_6f6e=on, f_7469746c65=title \*\/\ntypedef struct (lm_t_[0-9a-f]+) \{/.exec(
            header,
        );
    if (!row) throw Error('No wire Row record');
    return { ints: list[1]!, row: row[1]! };
}

const HOST = (t: ReturnType<typeof declaredTypes>) => String.raw`
#include "./laminar_generated/bindings.h"
#include "bindings_internal.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* ---- the counting allocator the program side is compiled against (see alloc_hook.h) ---- */
long g_allocs = 0, g_frees = 0;
void *lm_test_malloc(size_t n) { void *p = malloc(n); if (p) g_allocs++; return p; }
void *lm_test_calloc(size_t a, size_t b) { void *p = calloc(a, b); if (p) g_allocs++; return p; }
void *lm_test_realloc(void *p, size_t n) { void *q = realloc(p, n); if (!p && q) g_allocs++; return q; }
void lm_test_free(void *p) { if (p) g_frees++; free(p); }

typedef ${t.ints} Ints;
typedef ${t.row} Row;
#define ID f_6964
#define ON f_6f6e
#define TITLE f_7469746c65

static lm_view text(const char *value) {
    return (lm_view){(const uint8_t *)value, (uint64_t)strlen(value)};
}
static int view_is(lm_view view, const char *expected) {
    return view.length == strlen(expected) &&
        (view.length == 0 || memcmp(view.data, expected, (size_t)view.length) == 0);
}

/* Host-owned outcomes: releasing the program's copy frees what the host built for it. */
typedef struct { void *pointer; } Owned;
static void owned_release(void *context) {
    Owned *owned = context;
    free(owned->pointer);
    free(owned);
}
static void own_result(lm_owner *owner, void *pointer) {
    Owned *owned = malloc(sizeof *owned);
    assert(owned);
    owned->pointer = pointer;
    owner->context = owned;
    owner->release = owned_release;
}

typedef struct {
    uint64_t next;
    int creates, reads, releases;
    int texts, numbers, boxes, fails;
} Host;

static lm_status h_create(void *context, int64_t a0, lm_canvas_create_outcome *out) {
    Host *host = context;
    (void)a0;
    host->creates++;
    out->status = LM_STATUS_OK;
    out->as.ok.value = host->next++;
    return out->status;
}
static lm_status h_read(void *context, uint64_t a0, lm_canvas_read_outcome *out) {
    Host *host = context;
    host->reads++;
    out->status = LM_STATUS_OK;
    out->as.ok.value = (int64_t)a0 + 1;
    return out->status;
}
static lm_status h_release(void *context, uint64_t a0, lm_canvas_release_outcome *out) {
    Host *host = context;
    (void)a0;
    host->releases++;
    out->status = LM_STATUS_OK;
    out->as.ok.value = 0;
    return out->status;
}
static lm_status h_text(void *context, lm_view a0, lm_lookup_text_outcome *out) {
    Host *host = context;
    (void)a0;
    host->texts++;
    out->status = LM_STATUS_OK;
    out->as.ok.value = 0;
    return out->status;
}
static lm_status h_numbers(void *context, Ints a0, lm_lookup_numbers_outcome *out) {
    Host *host = context;
    host->numbers++;
    out->status = LM_STATUS_OK;
    if (!a0.length) {
        out->as.ok.value = (Ints){NULL, 0};
        return out->status;
    }
    int64_t *data = malloc((size_t)a0.length * sizeof *data);
    assert(data);
    for (uint64_t i = 0; i < a0.length; i++) data[i] = a0.data[i] + 1;
    out->as.ok.value = (Ints){data, a0.length};
    own_result(&out->owner, data);
    return out->status;
}
static lm_status h_box(void *context, const Row *a0, lm_lookup_box_outcome *out) {
    Host *host = context;
    host->boxes++;
    size_t length = (size_t)a0->TITLE.length;
    unsigned char *title = malloc(length ? length : 1);
    assert(title);
    if (length) memcpy(title, a0->TITLE.data, length);
    Row row = *a0;
    row.ID = a0->ID + 1;
    row.ON = !a0->ON;
    row.TITLE = (lm_view){title, (uint64_t)length};
    out->status = LM_STATUS_OK;
    out->as.ok.value = row;
    own_result(&out->owner, title);
    return out->status;
}
static lm_status h_fail(void *context, lm_view a0, int64_t a1, lm_lookup_fail_outcome *out) {
    Host *host = context;
    (void)a0;
    (void)a1;
    host->fails++;
    const char *message = "host-fail";
    size_t length = strlen(message);
    unsigned char *copy = malloc(length);
    assert(copy);
    memcpy(copy, message, length);
    out->status = LM_STATUS_DECLARED_ERROR;
    out->as.declared.error.tag = 1; /* Bad */
    out->as.declared.error.as.c1.v0 = (lm_view){copy, (uint64_t)length};
    own_result(&out->owner, copy);
    return out->status;
}

static lm_instance *start(Host *host) {
    lm_host callbacks = {0};
    callbacks.context = host;
    callbacks.canvas_create = h_create;
    callbacks.canvas_read = h_read;
    callbacks.canvas_release = h_release;
    callbacks.lookup_text = h_text;
    callbacks.lookup_numbers = h_numbers;
    callbacks.lookup_box = h_box;
    callbacks.lookup_fail = h_fail;
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    assert(lm_create(&callbacks, &instance, &failure) == LM_STATUS_OK);
    return instance;
}

/* The instance tracks every runtime allocation; the live count must return to its baseline
   after each entry's outcome is released, before the instance is destroyed. */
static long g_live = 0;
static void check_flat(lm_instance *instance, int line) {
    if (instance->allocations) {
        fprintf(stderr, "leak: the instance held runtime allocations at line %d\n", line);
        abort();
    }
    if (g_allocs - g_frees != g_live) {
        fprintf(stderr, "leak: %ld live allocations, expected %ld at line %d\n",
            g_allocs - g_frees, g_live, line);
        abort();
    }
}
#define CHECK_FLAT(instance) check_flat(instance, __LINE__)
#define RELEASE(out) do { if ((out).owner.release) (out).owner.release((out).owner.context); } while (0)

#define CALLS 2000

int main(void) {
    Host host = {.next = 100};
    lm_instance *instance = start(&host);
    g_live = g_allocs - g_frees;
    const int64_t values[] = {1, 2};

    /* ---- entry results: list, string and boxed record ---- */
    for (int i = 0; i < CALLS; i++) {
        lm_p_list_args args = {(Ints){values, 2}};
        lm_p_list_outcome out = {0};
        assert(p_list(instance, &args, &out) == LM_STATUS_OK);
        assert(out.status == LM_STATUS_OK && out.as.ok.value.length == 2);
        assert(out.as.ok.value.data[0] == 1 && out.as.ok.value.data[1] == 2);
        RELEASE(out);
        CHECK_FLAT(instance);
    }
    for (int i = 0; i < CALLS; i++) {
        lm_p_string_args args = {text("entry string")};
        lm_p_string_outcome out = {0};
        assert(p_string(instance, &args, &out) == LM_STATUS_OK);
        assert(out.status == LM_STATUS_OK && view_is(out.as.ok.value, "entry string"));
        RELEASE(out);
        CHECK_FLAT(instance);
    }
    {
        Row input = {.ID = 5, .ON = 1, .TITLE = text("row title")};
        for (int i = 0; i < CALLS; i++) {
            lm_p_row_args args = {input};
            lm_p_row_outcome out = {0};
            assert(p_row(instance, &args, &out) == LM_STATUS_OK);
            assert(out.status == LM_STATUS_OK);
            assert(out.as.ok.value.ID == 5 && out.as.ok.value.ON == 1 &&
                view_is(out.as.ok.value.TITLE, "row title"));
            RELEASE(out);
            CHECK_FLAT(instance);
        }
    }

    /* ---- declared error returned by an entry: its payload is freed too ---- */
    for (int i = 0; i < CALLS; i++) {
        lm_p_fail_entry_args args = {i};
        lm_p_fail_entry_outcome out = {0};
        assert(p_fail_entry(instance, &args, &out) == LM_STATUS_DECLARED_ERROR);
        assert(out.status == LM_STATUS_DECLARED_ERROR);
        assert(out.as.declared.error.tag == 1);
        assert(view_is(out.as.declared.error.as.c1.v0, "from entry"));
        RELEASE(out);
        CHECK_FLAT(instance);
    }

    /* ---- hosted arguments: string, list and boxed record ---- */
    int texts_before = host.texts;
    for (int i = 0; i < CALLS; i++) {
        lm_p_log_args args = {text("abc"), 2};
        lm_p_log_outcome out = {0};
        assert(p_log(instance, &args, &out) == LM_STATUS_OK);
        assert(out.status == LM_STATUS_OK);
        RELEASE(out);
        CHECK_FLAT(instance);
    }
    assert(host.texts - texts_before == CALLS * 2);

    int numbers_before = host.numbers;
    for (int i = 0; i < CALLS; i++) {
        lm_p_list_call_args args = {i};
        lm_p_list_call_outcome out = {0};
        assert(p_list_call(instance, &args, &out) == LM_STATUS_OK);
        assert(out.status == LM_STATUS_OK && out.as.ok.value.length == 3);
        assert(out.as.ok.value.data[0] == i + 1 && out.as.ok.value.data[2] == i + 3);
        RELEASE(out);
        CHECK_FLAT(instance);
    }
    assert(host.numbers - numbers_before == CALLS);

    {
        Row input = {.ID = 9, .ON = 1, .TITLE = text("box me")};
        int boxes_before = host.boxes;
        for (int i = 0; i < CALLS; i++) {
            lm_p_row_call_args args = {input};
            lm_p_row_call_outcome out = {0};
            assert(p_row_call(instance, &args, &out) == LM_STATUS_OK);
            assert(out.status == LM_STATUS_OK);
            assert(out.as.ok.value.ID == 10 && out.as.ok.value.ON == 0 &&
                view_is(out.as.ok.value.TITLE, "box me"));
            RELEASE(out);
            CHECK_FLAT(instance);
        }
        assert(host.boxes - boxes_before == CALLS);
    }

    /* ---- hosted declared error, with an owned string argument ---- */
    int fails_before = host.fails;
    for (int i = 0; i < CALLS; i++) {
        lm_p_fail_call_args args = {text("argument"), i};
        lm_p_fail_call_outcome out = {0};
        assert(p_fail_call(instance, &args, &out) == LM_STATUS_DECLARED_ERROR);
        assert(out.status == LM_STATUS_DECLARED_ERROR);
        assert(out.as.declared.error.tag == 1);
        assert(view_is(out.as.declared.error.as.c1.v0, "host-fail"));
        RELEASE(out);
        CHECK_FLAT(instance);
    }
    assert(host.fails - fails_before == CALLS);

    /* ---- a borrowed resource is lent, never dropped; its host release does not run twice ---- */
    int reads_before = host.reads;
    for (int i = 0; i < CALLS; i++) {
        lm_p_read_args args = {41};
        lm_p_read_outcome out = {0};
        assert(p_read(instance, &args, &out) == LM_STATUS_OK);
        assert(out.status == LM_STATUS_OK && out.as.ok.value == 42);
        RELEASE(out);
        CHECK_FLAT(instance);
    }
    assert(host.reads - reads_before == CALLS);

    int creates_before = host.creates;
    reads_before = host.reads;
    int releases_before = host.releases;
    for (int i = 0; i < CALLS; i++) {
        lm_p_create_release_args args = {7};
        lm_p_create_release_outcome out = {0};
        assert(p_create_release(instance, &args, &out) == LM_STATUS_OK);
        assert(out.status == LM_STATUS_OK && out.as.ok.value > 7);
        RELEASE(out);
        CHECK_FLAT(instance);
    }
    assert(host.creates - creates_before == CALLS);
    assert(host.reads - reads_before == CALLS);
    assert(host.releases - releases_before == CALLS);

    assert(lm_destroy(instance) == LM_STATUS_OK);
    assert(g_allocs == g_frees);
    puts("OK");
    return 0;
}
`;

const HOOK = `#ifndef LM_TEST_ALLOC_HOOK
#define LM_TEST_ALLOC_HOOK
#include <stdlib.h>
#include <stddef.h>
void *lm_test_malloc(size_t);
void *lm_test_calloc(size_t, size_t);
void *lm_test_realloc(void *, size_t);
void lm_test_free(void *);
#define malloc lm_test_malloc
#define calloc lm_test_calloc
#define realloc lm_test_realloc
#define free lm_test_free
#endif
`;

describe('C boundary allocations: entries and hosted calls', () => {
    for (const optimize of [false, true])
        it(`frees entry results and hosted arguments (optimized=${optimize})`, () => {
            if (unavailable) {
                console.warn(
                    `[c-boundary-leaks] UNAVAILABLE optimized=${optimize}: ${unavailable}`,
                );
                return;
            }
            const emitted = emitCorpus(optimize);
            const header = emitted.files.find(
                (f) => f.path === 'laminar_generated/bindings.h',
            )!.text;
            const root = stage(emitted);
            writeFileSync(join(root, 'main.c'), HOST(declaredTypes(header)));
            writeFileSync(join(root, 'alloc_hook.h'), HOOK);
            const level = optimize ? '-O2' : '-O0';
            const compile = (sources: string[], out: string, extra: string[] = []) =>
                run(
                    'clang',
                    [
                        ...cFlags,
                        level,
                        '-DLM_POOLED=0',
                        '-Ilaminar_generated',
                        '-I.',
                        ...extra,
                        '-c',
                        ...sources,
                        '-o',
                        out,
                    ],
                    root,
                );
            // Only the generated sources see the counting allocator.
            compile(['laminar_generated/program.c'], 'program.o', ['-include', 'alloc_hook.h']);
            compile(['laminar_generated/bindings.c'], 'bindings.o', ['-include', 'alloc_hook.h']);
            compile(['main.c'], 'main.o');
            run(
                'clang',
                [...cFlags, level, 'program.o', 'bindings.o', 'main.o', '-lm', '-o', 'program'],
                root,
            );
            expect(
                run(join(root, 'program'), [], root, {
                    ASAN_OPTIONS: 'detect_stack_use_after_return=1:abort_on_error=0',
                    UBSAN_OPTIONS: 'print_stacktrace=1',
                }),
            ).toBe('OK\n');
        });
});
