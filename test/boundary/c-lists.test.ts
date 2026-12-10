// Platform unions 03 stage 3: C list and vector conversions in both directions, ownership and
// partial-failure cleanup, executed under the address and undefined-behavior sanitizers with
// optimization off and on. Every case runs a real C host against the generated bindings.
//
// Lists are only reachable through the internal `BoundarySpec.allowBoundaryLists` gate until the
// Go and TypeScript emitters land, so the fixture sets it directly. A checked-error payload uses
// `Vector(String)` because `List` is not nameable inside a `type` alias (a language limitation
// unrelated to the boundary); the wire form is the same list.
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
    buildBoundaryFixture,
    emitBoundary,
    type EmittedBoundary,
} from '../../src/boundary/index.ts';
import { wasm32Emscripten } from '../../src/backend/target.ts';
import { backendAvailable } from '../backend/backends.ts';
import { cNativeTarget } from './helpers.ts';

const roots: string[] = [];
afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const ROW = '{id: Int, name: String}';
const FOUND = '[Found(String), Missing]';
const HOST_MODULE = `type HostError = [Broken(String), Listed(Vector(String))]
type Lookup := {}
impl Lookup {
    rows :: (List(${ROW})) => List(${ROW})
    fn rows(value) { value }
    scores :: (Vector(Float)) => Vector(Float)
    fn scores(value) { value }
    found :: (List(${FOUND})) => List(${FOUND})
    fn found(value) { value }
    failing :: (Int) ={HostError}> List(Int)
    fn failing(n) { [] }
    mixed :: (Vector(U8), List(U8)) => List(Vector(U8))
    fn mixed(a, b) { [] }
    carry :: ([Items(List(String)), Empty]) => [Items(List(String)), Empty]
    fn carry(value) { value }
    grid :: (List(List(Int))) => List(List(Int))
    fn grid(value) { value }
    ints :: (List(Int)) => List(Int)
    fn ints(value) { value }
    vints :: (Vector(Int)) => Vector(Int)
    fn vints(value) { value }
}

run_rows :: (List(${ROW})) => List(${ROW})
fn run_rows(value) { Lookup.rows(value) }
run_scores :: (Vector(Float)) => Vector(Float)
fn run_scores(value) { Lookup.scores(value) }
run_found :: (List(${FOUND})) => List(${FOUND})
fn run_found(value) { Lookup.found(value) }
run_failing :: (Int) ={HostError}> List(Int)
fn run_failing(n) { Lookup.failing(n) }
run_mixed :: (Vector(U8), List(U8)) => List(Vector(U8))
fn run_mixed(a, b) { Lookup.mixed(a, b) }
run_carry :: ([Items(List(String)), Empty]) => [Items(List(String)), Empty]
fn run_carry(value) { Lookup.carry(value) }
run_grid :: (List(List(Int))) => List(List(Int))
fn run_grid(value) { Lookup.grid(value) }
run_ints :: (List(Int)) => List(Int)
fn run_ints(value) { Lookup.ints(value) }
run_vints :: (Vector(Int)) => Vector(Int)
fn run_vints(value) { Lookup.vints(value) }
echo_rows :: (List(${ROW})) => List(${ROW})
fn echo_rows(value) { value }
echo_scores :: (Vector(Float)) => Vector(Float)
fn echo_scores(value) { value }
echo_grid :: (List(List(String))) => List(List(String))
fn echo_grid(value) { value }
`;

const HOSTED = [
    'rows',
    'scores',
    'found',
    'failing',
    'mixed',
    'carry',
    'grid',
    'ints',
    'vints',
] as const;
const EXPORTS = [...HOSTED.map((name) => `run_${name}`), 'echo_rows', 'echo_scores', 'echo_grid'];

/** Emit the corpus for the C profile. */
function emitCorpus(
    optimize: boolean,
    profile: 'c-native' | 'emscripten-node' | 'wasm-browser' = 'c-native',
): EmittedBoundary {
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': HOST_MODULE },
        operations: HOSTED.map((name) => ({
            module: '/Lookup.lm',
            name: `Lookup.${name}`,
            ownerId: 'fixture',
        })),
        exports: EXPORTS.map((name) => ({ name })),
        profile,
        target:
            profile === 'c-native'
                ? cNativeTarget
                : wasm32Emscripten(
                      'test',
                      profile === 'wasm-browser' ? 'emscripten-browser' : 'emscripten-node',
                  ),
    });
    fixture.spec.allowBoundaryLists = true;
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation, n) => ({
                operation: operation.id,
                symbol: `host_h_${HOSTED[n]}`,
            })),
            exports: fixture.exports.map((entry, n) => ({
                definition: entry.definition,
                symbol: `app_${EXPORTS[n]!.replace(/^run_/, '')}`,
            })),
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
    return emitBoundary(checked.value, { optimization: { optimize } });
}

function stage(emitted: EmittedBoundary): string {
    const root = mkdtempSync(join(tmpdir(), 'boundary-c-lists-'));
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

function run(command: string, args: string[], cwd: string) {
    const out = spawnSync(command, args, { cwd, encoding: 'utf8' });
    if (out.status !== 0) throw Error(`${command}: ${out.status}\n${out.stdout}\n${out.stderr}`);
    return out.stdout;
}

/** The C type names the host needs, read from the generated header. */
function declaredTypes(header: string) {
    const unions = new Map<string, string>();
    for (const match of header.matchAll(
        /\/\* wire union ([0-9a-f]+) \*\/\n\/\* cases: ([^\n]*?) \*\//g,
    ))
        unions.set(match[2]!, `lm_u_${match[1]}`);
    const union = (cases: string): string => {
        const name = unions.get(cases);
        if (!name) throw Error(`No union with cases ${cases}`);
        return name;
    };
    const record = (fieldMap: string): string => {
        const match = new RegExp(
            `field map: ${fieldMap} \\*/\\ntypedef struct (lm_t_[0-9a-f]+) \\{`,
        ).exec(header);
        if (!match) throw Error(`No record with field map ${fieldMap}`);
        return match[1]!;
    };
    const parameter = (operation: string, index: number): string => {
        const match = new RegExp(
            `\\(\\*host_h_${operation}\\)\\(void \\*context, (.*?), lm_h_${operation}_outcome \\*out\\)`,
        ).exec(header);
        if (!match) throw Error(`No host entry for ${operation}`);
        return match[1]!.split(', ')[index]!.replace(/ a\d+$/, '');
    };
    const exportParameter = (name: string): string => {
        const match = new RegExp(`typedef struct lm_${name}_args \\{\\n\\s+(\\S+) a0;`).exec(
            header,
        );
        if (!match) throw Error(`No argument struct for ${name}`);
        return match[1]!;
    };
    const result = (operation: string): string => {
        const match = new RegExp(
            `typedef struct lm_h_${operation}_outcome \\{[\\s\\S]*?struct \\{ (\\S+) value; \\} ok;`,
        ).exec(header);
        if (!match) throw Error(`No outcome for ${operation}`);
        return match[1]!;
    };
    const errorList = /struct \{ (lm_l_[0-9a-f]+) v0; \} c2;\/\* Listed \*\//.exec(header);
    if (!errorList) throw Error('No Listed error payload');
    return {
        row: record('f_6964=id, f_6e616d65=name'),
        rows: parameter('rows', 0),
        scores: parameter('scores', 0),
        found: union('1=Found, 2=Missing'),
        foundList: parameter('found', 0),
        ints: parameter('ints', 0),
        grid: parameter('grid', 0),
        strings: errorList[1]!,
        byteLists: result('mixed'),
        u8s: parameter('mixed', 1),
        echoGrid: exportParameter('echo_grid'),
    };
}

const HOST = (types: ReturnType<typeof declaredTypes>) => String.raw`
#include "bindings.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef ${types.row} Row;
typedef ${types.rows} Rows;
typedef ${types.scores} Scores;
typedef ${types.found} Found;
typedef ${types.foundList} Founds;
typedef ${types.ints} Ints;
typedef ${types.grid} Grid;
typedef ${types.strings} Strings;
typedef ${types.byteLists} ByteLists;
typedef ${types.u8s} U8s;
typedef ${types.echoGrid} StrGrid;
#define FOUND_CTOR(n) ${types.found}_##n
#define FOUND_GET(n) ${types.found}__get_##n
#define FOUND_IS(n) ${types.found}__is_##n

#define ID f_6964
#define NAME f_6e616d65

static const char *g_case = "";
static int g_releases = 0;
static int g_calls = 0;
static int is_case(const char *name) { return strcmp(g_case, name) == 0; }

/* Producer-owned storage. Releasing poisons and frees every chunk, so a consumer that kept a
   borrowed array or view past the release is caught by the sanitizers or the content checks. */
typedef struct { void **chunks; size_t *sizes; int count, capacity; } Pool;
void pool_release(void *context);
static Pool *pool_new(lm_owner *owner) {
    Pool *pool = calloc(1, sizeof *pool);
    owner->context = pool;
    owner->release = pool_release;
    return pool;
}
void pool_release(void *context) {
    Pool *pool = context;
    g_releases++;
    for (int i = 0; i < pool->count; i++) { memset(pool->chunks[i], 0xDD, pool->sizes[i]); free(pool->chunks[i]); }
    free(pool->chunks);
    free(pool->sizes);
    free(pool);
}
static void *pool_alloc(Pool *pool, size_t length) {
    if (pool->count == pool->capacity) {
        pool->capacity = pool->capacity ? pool->capacity * 2 : 8;
        pool->chunks = realloc(pool->chunks, (size_t)pool->capacity * sizeof *pool->chunks);
        pool->sizes = realloc(pool->sizes, (size_t)pool->capacity * sizeof *pool->sizes);
    }
    void *copy = malloc(length ? length : 1);
    pool->chunks[pool->count] = copy;
    pool->sizes[pool->count++] = length ? length : 1;
    return copy;
}
static lm_view pool_add(Pool *pool, const void *bytes, size_t length) {
    unsigned char *copy = pool_alloc(pool, length);
    if (length) memcpy(copy, bytes, length);
    return (lm_view){length ? copy : NULL, (uint64_t)length};
}
static lm_view pool_text(Pool *pool, const char *text) { return pool_add(pool, text, strlen(text)); }
static lm_view text(const char *value) { return (lm_view){(const uint8_t *)value, (uint64_t)strlen(value)}; }
static int view_is(lm_view view, const char *expected) {
    return view.length == strlen(expected) && (view.length == 0 || memcmp(view.data, expected, (size_t)view.length) == 0);
}
static const uint8_t BAD[] = {0xC3, 0x28};

/* Host-side input rows: names live in a static table that outlives every call. */
static char g_names[4096][16];
static Row *make_rows(size_t n) {
    Row *rows = calloc(n ? n : 1, sizeof *rows);
    for (size_t i = 0; i < n; i++) {
        snprintf(g_names[i], sizeof g_names[i], "row-%zu", i);
        rows[i].ID = (int64_t)i * 10;
        rows[i].NAME = text(g_names[i]);
    }
    return rows;
}

/* ---- hosted operations: the host is the producer ---- */
static lm_status h_rows(void *context, Rows a0, lm_h_rows_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_h_rows_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    if (is_case("emptynull")) { out->as.ok.value = (Rows){NULL, 0}; return out->status; }
    if (is_case("nullnonzero")) { out->as.ok.value = (Rows){NULL, 3}; return out->status; }
    Row *rows = pool_alloc(pool, (size_t)a0.length * sizeof *rows);
    for (uint64_t i = 0; i < a0.length; i++) {
        rows[i] = a0.data[i];
        rows[i].ID += 1;
        unsigned char *name = pool_alloc(pool, (size_t)a0.data[i].NAME.length + 1);
        memcpy(name, a0.data[i].NAME.data, (size_t)a0.data[i].NAME.length);
        name[a0.data[i].NAME.length] = '!';
        rows[i].NAME = (lm_view){name, a0.data[i].NAME.length + 1};
    }
    if (is_case("badrow") && a0.length > 2) rows[2].NAME = (lm_view){BAD, 2};
    out->as.ok.value = (Rows){rows, a0.length};
    return out->status;
}

static lm_status h_scores(void *context, Scores a0, lm_h_scores_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_h_scores_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    double *data = pool_alloc(pool, (size_t)a0.length * sizeof *data);
    for (uint64_t i = 0; i < a0.length; i++) data[i] = a0.data[i] * 2.0;
    out->as.ok.value = (Scores){data, a0.length};
    return out->status;
}

/* Found(s) becomes Missing, Missing becomes Found("filled"). */
static lm_status h_found(void *context, Founds a0, lm_h_found_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_h_found_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    Found *data = pool_alloc(pool, (size_t)a0.length * sizeof *data);
    for (uint64_t i = 0; i < a0.length; i++)
        data[i] = FOUND_IS(Found)(&a0.data[i]) ? FOUND_CTOR(Missing)() : FOUND_CTOR(Found)(pool_text(pool, "filled"));
    if (is_case("badtag") && a0.length > 1) data[1].tag = 9;
    out->as.ok.value = (Founds){data, a0.length};
    return out->status;
}

static lm_status h_failing(void *context, int64_t a0, lm_h_failing_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_h_failing_outcome){0};
    Pool *pool = pool_new(&out->owner);
    if (is_case("broken")) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1;
        out->as.declared.error.as.c1.v0 = pool_text(pool, "boom");
    } else if (is_case("listed")) {
        lm_view *items = pool_alloc(pool, 3 * sizeof *items);
        items[0] = pool_text(pool, "one");
        items[1] = pool_text(pool, "two");
        items[2] = pool_text(pool, "three");
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 2;
        out->as.declared.error.as.c2.v0 = (Strings){items, 3};
    } else if (is_case("listedbad")) {
        lm_view *items = pool_alloc(pool, 2 * sizeof *items);
        items[0] = pool_text(pool, "fine");
        items[1] = (lm_view){BAD, 2};
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 2;
        out->as.declared.error.as.c2.v0 = (Strings){items, 2};
    } else {
        int64_t *items = pool_alloc(pool, (size_t)a0 * sizeof *items);
        for (int64_t i = 0; i < a0; i++) items[i] = a0 + i;
        out->status = LM_STATUS_OK;
        out->as.ok.value = (Ints){items, (uint64_t)a0};
    }
    return out->status;
}

/* Returns [bytes, the u8 list reinterpreted as bytes, empty]. */
static lm_status h_mixed(void *context, lm_view a0, U8s a1, lm_h_mixed_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_h_mixed_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    lm_view *items = pool_alloc(pool, 3 * sizeof *items);
    items[0] = pool_add(pool, a0.data, (size_t)a0.length);
    items[1] = pool_add(pool, a1.data, (size_t)a1.length);
    items[2] = (lm_view){NULL, 0};
    out->as.ok.value = (ByteLists){items, 3};
    return out->status;
}

/* Items(list) comes back reversed; Empty comes back as Items([]). */
static lm_status h_carry(void *context, const lm_h_carry_arg0 *a0, lm_h_carry_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_h_carry_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    Strings items;
    if (lm_h_carry_arg0__get_Items(a0, &items)) {
        lm_view *copy = pool_alloc(pool, (size_t)items.length * sizeof *copy);
        for (uint64_t i = 0; i < items.length; i++)
            copy[i] = pool_add(pool, items.data[items.length - 1 - i].data, (size_t)items.data[items.length - 1 - i].length);
        out->as.ok.value = lm_h_carry_result_Items((Strings){copy, items.length});
    } else {
        assert(lm_h_carry_arg0__is_Empty(a0));
        out->as.ok.value = lm_h_carry_result_Items((Strings){NULL, 0});
    }
    return out->status;
}

/* Reverses the outer list and adds one to every inner element. */
static lm_status h_grid(void *context, Grid a0, lm_h_grid_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_h_grid_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    Ints *rows = pool_alloc(pool, (size_t)a0.length * sizeof *rows);
    for (uint64_t i = 0; i < a0.length; i++) {
        const Ints *inner = &a0.data[a0.length - 1 - i];
        int64_t *items = pool_alloc(pool, (size_t)inner->length * sizeof *items);
        for (uint64_t j = 0; j < inner->length; j++) items[j] = inner->data[j] + 1;
        rows[i] = (Ints){items, inner->length};
    }
    out->as.ok.value = (Grid){rows, a0.length};
    return out->status;
}

static lm_status h_ints(void *context, Ints a0, lm_h_ints_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_h_ints_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    int64_t *items = pool_alloc(pool, (size_t)a0.length * sizeof *items);
    for (uint64_t i = 0; i < a0.length; i++) items[i] = a0.data[i] + 1;
    out->as.ok.value = (Ints){items, a0.length};
    return out->status;
}

static lm_status h_vints(void *context, Ints a0, lm_h_vints_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_h_vints_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    int64_t *items = pool_alloc(pool, (size_t)a0.length * sizeof *items);
    for (uint64_t i = 0; i < a0.length; i++) items[i] = -a0.data[i];
    out->as.ok.value = (Ints){items, a0.length};
    return out->status;
}

static lm_instance *start(void) {
    lm_host host = {0};
    host.host_h_rows = h_rows;
    host.host_h_scores = h_scores;
    host.host_h_found = h_found;
    host.host_h_failing = h_failing;
    host.host_h_mixed = h_mixed;
    host.host_h_carry = h_carry;
    host.host_h_grid = h_grid;
    host.host_h_ints = h_ints;
    host.host_h_vints = h_vints;
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    assert(lm_create(&host, &instance, &failure) == LM_STATUS_OK);
    return instance;
}
static void finish(lm_instance *instance) { assert(lm_destroy(instance) == LM_STATUS_OK); }
#define RELEASE(out) do { if ((out).owner.release) (out).owner.release((out).owner.context); } while (0)
#define EXPECT_FATAL(status, out, expected) do { \
    assert((status) == LM_STATUS_FATAL); \
    assert(strcmp((out).as.failure.code, expected) == 0); \
    RELEASE(out); } while (0)

static void check_rows(Rows rows, size_t n, const char *suffix) {
    assert(rows.length == n);
    for (size_t i = 0; i < n; i++) {
        char expected[32];
        snprintf(expected, sizeof expected, "row-%zu%s", i, suffix);
        assert(rows.data[i].ID == (int64_t)i * 10 + (*suffix ? 1 : 0));
        assert(view_is(rows.data[i].NAME, expected));
    }
}

int main(void) {
    int before, calls;

    /* A list of records through a host that returns a new list: both directions. */
    for (size_t n = 0; n <= 3; n++) {
        lm_instance *instance = start();
        Row *rows = make_rows(n);
        lm_rows_args args = {(Rows){n ? rows : NULL, (uint64_t)n}};
        lm_rows_outcome out = {0};
        g_case = ""; before = g_releases;
        assert(app_rows(instance, &args, &out) == LM_STATUS_OK);
        assert(g_releases == before + 1); /* the producer's storage was released exactly once */
        check_rows(out.as.ok.value, n, "!");
        RELEASE(out); /* the copy lives in the outcome's arena, not the producer's pool */
        free(rows);
        finish(instance);
    }
    /* Many elements, well past any recursion limit, and a result that outlives the producer. */
    for (size_t n = 1000; n <= 4000; n += 3000) {
        lm_instance *instance = start();
        Row *rows = make_rows(n);
        lm_rows_args args = {(Rows){rows, (uint64_t)n}};
        lm_rows_outcome out = {0};
        g_case = "";
        assert(app_rows(instance, &args, &out) == LM_STATUS_OK);
        check_rows(out.as.ok.value, n, "!");
        RELEASE(out);
        free(rows);
        finish(instance);
    }
    /* The host may return NULL for an empty list. */
    {
        lm_instance *instance = start();
        lm_rows_args args = {(Rows){NULL, 0}};
        lm_rows_outcome out = {0};
        g_case = "emptynull";
        assert(app_rows(instance, &args, &out) == LM_STATUS_OK);
        assert(out.as.ok.value.length == 0);
        RELEASE(out);
        finish(instance);
    }
    /* Invalid input: NULL with a length, a huge length, a bad string at element k. */
    {
        lm_instance *instance = start();
        lm_rows_args args = {(Rows){NULL, 3}};
        lm_rows_outcome out = {0};
        g_case = ""; calls = g_calls;
        EXPECT_FATAL(app_rows(instance, &args, &out), out, "invalid-value");
        assert(g_calls == calls);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        Row *rows = make_rows(2);
        lm_rows_args args = {(Rows){rows, UINT64_MAX}};
        lm_rows_outcome out = {0};
        calls = g_calls;
        EXPECT_FATAL(app_rows(instance, &args, &out), out, "invalid-value");
        assert(g_calls == calls);
        free(rows);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        Row *rows = make_rows(5);
        rows[3].NAME = (lm_view){BAD, 2}; /* elements 0..2 are built before this one fails */
        lm_rows_args args = {(Rows){rows, 5}};
        lm_rows_outcome out = {0};
        calls = g_calls;
        EXPECT_FATAL(app_rows(instance, &args, &out), out, "invalid-value");
        assert(g_calls == calls);
        free(rows);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        Row *rows = make_rows(5);
        rows[0].NAME = (lm_view){BAD, 2}; /* the first element converted from the back is fine */
        lm_rows_args args = {(Rows){rows, 5}};
        lm_rows_outcome out = {0};
        EXPECT_FATAL(app_rows(instance, &args, &out), out, "invalid-value");
        free(rows);
        finish(instance);
    }
    /* Invalid output: a bad element after good ones, and NULL with a length. */
    {
        lm_instance *instance = start();
        Row *rows = make_rows(5);
        lm_rows_args args = {(Rows){rows, 5}};
        lm_rows_outcome out = {0};
        g_case = "badrow"; before = g_releases;
        EXPECT_FATAL(app_rows(instance, &args, &out), out, "invalid-value");
        assert(g_releases == before + 1);
        free(rows);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_rows_args args = {(Rows){NULL, 0}};
        lm_rows_outcome out = {0};
        g_case = "nullnonzero"; before = g_releases;
        EXPECT_FATAL(app_rows(instance, &args, &out), out, "invalid-value");
        assert(g_releases == before + 1);
        finish(instance);
    }

    /* A pure exported function converts the list in and straight back out. */
    {
        lm_instance *instance = start();
        Row *rows = make_rows(4);
        lm_echo_rows_args args = {(Rows){rows, 4}};
        lm_echo_rows_outcome out = {0};
        calls = g_calls;
        assert(app_echo_rows(instance, &args, &out) == LM_STATUS_OK);
        assert(g_calls == calls);
        check_rows(out.as.ok.value, 4, "");
        RELEASE(out);
        free(rows);
        finish(instance);
    }

    /* Vector(Float): scalar elements, a container with no cons cells. */
    {
        lm_instance *instance = start();
        double input[] = {1.5, -2.0, 0.25};
        lm_scores_args args = {(Scores){input, 3}};
        lm_scores_outcome out = {0};
        assert(app_scores(instance, &args, &out) == LM_STATUS_OK);
        assert(out.as.ok.value.length == 3);
        assert(out.as.ok.value.data[0] == 3.0 && out.as.ok.value.data[1] == -4.0 && out.as.ok.value.data[2] == 0.5);
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_scores_args args = {(Scores){NULL, 0}};
        lm_scores_outcome out = {0};
        assert(app_scores(instance, &args, &out) == LM_STATUS_OK);
        assert(out.as.ok.value.length == 0);
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        double input[] = {1.0, 2.0};
        lm_echo_scores_args args = {(Scores){input, 2}};
        lm_echo_scores_outcome out = {0};
        assert(app_echo_scores(instance, &args, &out) == LM_STATUS_OK);
        assert(out.as.ok.value.length == 2 && out.as.ok.value.data[1] == 2.0);
        RELEASE(out);
        finish(instance);
    }

    /* A list of unions in both directions, including an invalid tag at element k. */
    {
        lm_instance *instance = start();
        Found input[] = {FOUND_CTOR(Found)(text("a")), FOUND_CTOR(Missing)(), FOUND_CTOR(Found)(text("b"))};
        lm_found_args args = {(Founds){input, 3}};
        lm_found_outcome out = {0};
        g_case = ""; before = g_releases;
        assert(app_found(instance, &args, &out) == LM_STATUS_OK);
        assert(g_releases == before + 1);
        lm_view view;
        assert(out.as.ok.value.length == 3);
        assert(FOUND_IS(Missing)(&out.as.ok.value.data[0]));
        assert(FOUND_GET(Found)(&out.as.ok.value.data[1], &view) && view_is(view, "filled"));
        assert(FOUND_IS(Missing)(&out.as.ok.value.data[2]));
        RELEASE(out);
        finish(instance);
    }
    {
        /* Two Found strings are already converted when the third element fails. */
        lm_instance *instance = start();
        Found input[] = {FOUND_CTOR(Found)(text("a")), FOUND_CTOR(Found)(text("b")), FOUND_CTOR(Found)(text("c")), FOUND_CTOR(Found)(text("d"))};
        input[1].tag = 0;
        lm_found_args args = {(Founds){input, 4}};
        lm_found_outcome out = {0};
        calls = g_calls;
        EXPECT_FATAL(app_found(instance, &args, &out), out, "invalid-value");
        assert(g_calls == calls);
        finish(instance);
    }
    {
        Found input[] = {FOUND_CTOR(Found)(text("a")), FOUND_CTOR(Found)(text("b")), FOUND_CTOR(Found)(text("c"))};
        input[2].tag = 99; /* the first element built from the back */
        lm_instance *instance = start();
        lm_found_args args = {(Founds){input, 3}};
        lm_found_outcome out = {0};
        EXPECT_FATAL(app_found(instance, &args, &out), out, "invalid-value");
        finish(instance);
    }
    {
        Found input[] = {FOUND_CTOR(Missing)(), FOUND_CTOR(Missing)(), FOUND_CTOR(Missing)()};
        lm_instance *instance = start();
        lm_found_args args = {(Founds){input, 3}};
        lm_found_outcome out = {0};
        g_case = "badtag"; before = g_releases;
        EXPECT_FATAL(app_found(instance, &args, &out), out, "invalid-value");
        assert(g_releases == before + 1);
        finish(instance);
    }

    /* A list in a checked-error payload next to a real declared error, and the ordinary result. */
    {
        lm_instance *instance = start();
        lm_failing_args args = {4};
        lm_failing_outcome out = {0};
        g_case = "";
        assert(app_failing(instance, &args, &out) == LM_STATUS_OK);
        assert(out.as.ok.value.length == 4 && out.as.ok.value.data[0] == 4 && out.as.ok.value.data[3] == 7);
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_failing_args args = {0};
        lm_failing_outcome out = {0};
        assert(app_failing(instance, &args, &out) == LM_STATUS_OK);
        assert(out.as.ok.value.length == 0);
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_failing_args args = {1};
        lm_failing_outcome out = {0};
        g_case = "broken"; before = g_releases;
        assert(app_failing(instance, &args, &out) == LM_STATUS_DECLARED_ERROR);
        assert(g_releases == before + 1);
        assert(out.as.declared.error.tag == 1 && view_is(out.as.declared.error.as.c1.v0, "boom"));
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_failing_args args = {1};
        lm_failing_outcome out = {0};
        g_case = "listed"; before = g_releases;
        assert(app_failing(instance, &args, &out) == LM_STATUS_DECLARED_ERROR);
        assert(g_releases == before + 1);
        assert(out.as.declared.error.tag == 2);
        Strings names = out.as.declared.error.as.c2.v0;
        assert(names.length == 3 && view_is(names.data[0], "one") && view_is(names.data[1], "two") && view_is(names.data[2], "three"));
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_failing_args args = {1};
        lm_failing_outcome out = {0};
        g_case = "listedbad"; before = g_releases;
        EXPECT_FATAL(app_failing(instance, &args, &out), out, "invalid-value");
        assert(g_releases == before + 1);
        finish(instance);
    }

    /* Vector(U8) stays bytes beside List(U8), which is a list of u8; List(Vector(U8)) is views. */
    {
        lm_instance *instance = start();
        const uint8_t u8s[] = {7, 8, 9};
        lm_mixed_args args = {text("xy"), (U8s){u8s, 3}};
        lm_mixed_outcome out = {0};
        assert(app_mixed(instance, &args, &out) == LM_STATUS_OK);
        ByteLists lists = out.as.ok.value;
        assert(lists.length == 3);
        assert(view_is(lists.data[0], "xy"));
        assert(lists.data[1].length == 3 && lists.data[1].data[0] == 7 && lists.data[1].data[2] == 9);
        assert(lists.data[2].length == 0);
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_mixed_args args = {text(""), (U8s){NULL, 0}};
        lm_mixed_outcome out = {0};
        assert(app_mixed(instance, &args, &out) == LM_STATUS_OK);
        assert(out.as.ok.value.length == 3 && out.as.ok.value.data[1].length == 0);
        RELEASE(out);
        finish(instance);
    }

    /* A union that carries a list. */
    {
        lm_instance *instance = start();
        lm_view items[] = {text("a"), text("bb"), text("ccc")};
        lm_carry_args args = {lm_carry_arg0_Items((Strings){items, 3})};
        lm_carry_outcome out = {0};
        before = g_releases;
        assert(app_carry(instance, &args, &out) == LM_STATUS_OK);
        assert(g_releases == before + 1);
        Strings back;
        assert(lm_carry_result__get_Items(&out.as.ok.value, &back));
        assert(back.length == 3 && view_is(back.data[0], "ccc") && view_is(back.data[2], "a"));
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_carry_args args = {lm_carry_arg0_Empty()};
        lm_carry_outcome out = {0};
        assert(app_carry(instance, &args, &out) == LM_STATUS_OK);
        Strings back;
        assert(lm_carry_result__get_Items(&out.as.ok.value, &back) && back.length == 0);
        RELEASE(out);
        finish(instance);
    }
    {
        /* The carried list has a bad element after a good one: the union payload is cleaned up. */
        lm_instance *instance = start();
        lm_view items[] = {text("fine"), (lm_view){BAD, 2}};
        lm_carry_args args = {lm_carry_arg0_Items((Strings){items, 2})};
        lm_carry_outcome out = {0};
        calls = g_calls;
        EXPECT_FATAL(app_carry(instance, &args, &out), out, "invalid-value");
        assert(g_calls == calls);
        finish(instance);
    }

    /* Lists of lists. */
    {
        lm_instance *instance = start();
        int64_t a[] = {1, 2, 3}, b[] = {10}, c[] = {0};
        Ints inner[] = {{a, 3}, {b, 1}, {NULL, 0}, {c, 1}};
        lm_grid_args args = {(Grid){inner, 4}};
        lm_grid_outcome out = {0};
        assert(app_grid(instance, &args, &out) == LM_STATUS_OK);
        Grid grid = out.as.ok.value;
        assert(grid.length == 4);
        assert(grid.data[0].length == 1 && grid.data[0].data[0] == 1);
        assert(grid.data[1].length == 0);
        assert(grid.data[2].length == 1 && grid.data[2].data[0] == 11);
        assert(grid.data[3].length == 3 && grid.data[3].data[0] == 2 && grid.data[3].data[2] == 4);
        RELEASE(out);
        finish(instance);
    }
    {
        /* An inner list is NULL with a length, after an inner list that built fine. */
        lm_instance *instance = start();
        int64_t a[] = {1, 2};
        Ints inner[] = {{a, 2}, {NULL, 5}};
        lm_grid_args args = {(Grid){inner, 2}};
        lm_grid_outcome out = {0};
        calls = g_calls;
        EXPECT_FATAL(app_grid(instance, &args, &out), out, "invalid-value");
        assert(g_calls == calls);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        const char *words[] = {"x", "y"};
        lm_view first[] = {text(words[0]), text(words[1])};
        lm_view second[] = {text("z")};
        Strings inner[] = {{first, 2}, {second, 1}, {NULL, 0}};
        lm_echo_grid_args args = {(StrGrid){inner, 3}};
        lm_echo_grid_outcome out = {0};
        assert(app_echo_grid(instance, &args, &out) == LM_STATUS_OK);
        assert(out.as.ok.value.length == 3);
        assert(out.as.ok.value.data[0].length == 2 && view_is(out.as.ok.value.data[0].data[1], "y"));
        assert(out.as.ok.value.data[1].length == 1 && view_is(out.as.ok.value.data[1].data[0], "z"));
        assert(out.as.ok.value.data[2].length == 0);
        RELEASE(out);
        finish(instance);
    }

    /* Long lists convert iteratively in both directions: no recursion on the host boundary.
       The list is also consed, dropped and walked by the program's own runtime. */
    {
        size_t n = 20000;
        int64_t *values = malloc(n * sizeof *values);
        for (size_t i = 0; i < n; i++) values[i] = (int64_t)i;
        lm_instance *instance = start();
        lm_ints_args args = {(Ints){values, (uint64_t)n}};
        lm_ints_outcome out = {0};
        before = g_releases;
        assert(app_ints(instance, &args, &out) == LM_STATUS_OK);
        assert(g_releases == before + 1);
        assert(out.as.ok.value.length == n);
        for (size_t i = 0; i < n; i++) assert(out.as.ok.value.data[i] == (int64_t)i + 1);
        RELEASE(out);
        finish(instance);
        free(values);
    }
    {
        /* Vector(Int) shares List(Int)'s wire list type but converts as a vector. */
        size_t n = 50000;
        int64_t *values = malloc(n * sizeof *values);
        for (size_t i = 0; i < n; i++) values[i] = (int64_t)i;
        lm_instance *instance = start();
        lm_vints_args args = {(Ints){values, (uint64_t)n}};
        lm_vints_outcome out = {0};
        assert(app_vints(instance, &args, &out) == LM_STATUS_OK);
        assert(out.as.ok.value.length == n);
        for (size_t i = 0; i < n; i++) assert(out.as.ok.value.data[i] == -(int64_t)i);
        RELEASE(out);
        finish(instance);
        free(values);
    }
    {
        /* A failure after thousands of cells were chained releases them all, iteratively. */
        size_t n = 20000;
        const char *name = "item";
        lm_view *items = malloc(n * sizeof *items);
        for (size_t i = 0; i < n; i++) items[i] = text(name);
        items[0] = (lm_view){BAD, 2};
        lm_instance *instance = start();
        lm_carry_args args = {lm_carry_arg0_Items((Strings){items, (uint64_t)n})};
        lm_carry_outcome out = {0};
        EXPECT_FATAL(app_carry(instance, &args, &out), out, "invalid-value");
        finish(instance);
        free(items);
    }

    puts("OK");
    return 0;
}
`;

describe('C lists: generated declarations', () => {
    it('declares each list after its element and aligns arena storage for elements', () => {
        const emitted = emitCorpus(true);
        const header = emitted.files.find((f) => f.path === 'generated/bindings.h')!.text;
        const rowList = /typedef struct (lm_l_[0-9a-f]+) \{ const (lm_t_[0-9a-f]+) \*data;/.exec(
            header,
        )!;
        expect(header.indexOf(`typedef struct ${rowList[2]} {`)).toBeLessThan(
            header.indexOf(rowList[0]),
        );
        // List(Int) and Vector(Int) share one declaration.
        expect(header.match(/\{ const int64_t \*data; uint64_t length; \}/g)).toHaveLength(1);
        const program = emitted.files.find((f) => f.path === 'generated/program.c')!.text;
        expect(program).toContain('_Alignas(max_align_t) unsigned char bytes[]');
    });
});

describe('C lists: other profiles generated from C', () => {
    it('emscripten-node and wasm-browser publish the same list API as c-native', () => {
        const native = emitCorpus(true);
        for (const profile of ['emscripten-node', 'wasm-browser'] as const) {
            const emitted = emitCorpus(true, profile);
            const text = (e: EmittedBoundary, path: string) =>
                e.files.find((f) => f.path === path)!.text;
            expect(text(emitted, 'generated/bindings.h')).toBe(
                text(native, 'generated/bindings.h'),
            );
            expect(text(emitted, 'generated/program.c')).toMatch(
                /int lm_from_wire_[0-9a-f]+\(lm_l_/,
            );
            expect(text(emitted, 'generated/program.c')).toMatch(
                /int lm_to_wire_[0-9a-f]+\(.*lm_l_/,
            );
        }
    });
});

describe('C lists: conformance under sanitizers', () => {
    for (const optimize of [false, true])
        it(`converts lists and vectors in both directions (optimized=${optimize})`, () => {
            if (!backendAvailable('native') || process.platform === 'win32') return;
            const emitted = emitCorpus(optimize);
            const header = emitted.files.find((f) => f.path === 'generated/bindings.h')!.text;
            const root = stage(emitted);
            writeFileSync(join(root, 'main.c'), HOST(declaredTypes(header)));
            run(
                'clang',
                [
                    ...cFlags,
                    optimize ? '-O2' : '-O0',
                    '-Igenerated',
                    'generated/program.c',
                    'generated/bindings.c',
                    'main.c',
                    '-lm',
                    '-o',
                    join(root, 'program'),
                ],
                root,
            );
            expect(run(join(root, 'program'), [], root)).toBe('OK\n');
        }, 120000);
});
