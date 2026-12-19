// Platform unions 03 stage 6: one small corpus, one transcript, seven profiles, for lists and vectors.
// `wasm-direct-node` joined in wasm platform stage 3 phase 5: a `List` is a nil/cons chain in the
// guest and crosses its bridge as one wire list, converted by loops.
//
// A real host for each profile (a C program, a Go program, a TypeScript driver, and the C and
// JavaScript hosts of the two Emscripten profiles) builds the same Laminar module through the
// artifact assembler and runs the same script, mirroring `union-conformance.test.ts`:
//
//   - a hosted operation that takes a string and returns a list of records (the task's
//     done-when), through an exported wrapper that also catches a declared error whose payload
//     is a list (`Listed(Vector(String))`) next to a real one (`Broken(String)`), and the
//     empty list;
//   - an exported `step` that takes and returns a list of records, an empty list, 20000 rows (far
//     past any recursion limit) and ownership after the producer releases its storage and the
//     caller clobbers its own;
//   - `Vector(Float)` in and a union that carries a list (`Found(List(String))`) out;
//   - a list of unions, a list of lists, and `Vector(U8)` (bytes) beside `List(U8)` (a list).
//
// Each host prints the same transcript, which is compared against one expected text, so the seven
// profiles are compared with one another and not merely each with itself. Browser profiles have no
// executable: `ts-browser` imports the built ES module and `wasm-browser` instantiates the
// Emscripten module and asks it for the transcript (the repository's existing browser harness).
//
// A profile whose toolchain is missing is skipped with a visible warning and a test title that
// says UNAVAILABLE; a skip never counts as parity. Set LAMINAR_REQUIRE_LIST_CONFORMANCE=1 (the
// dedicated CI job) to turn a missing toolchain into a failure. The native profiles (C, Go and the
// Emscripten pair) run with the Laminar optimizer off and on; C also runs under the address and
// undefined-behavior sanitizers with the matching C optimization level.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    assembleArtifact,
    emitBoundary,
    localToolchainResolver,
    memoryInputMaterializer,
    runArtifact,
    type EmittedBoundary,
} from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from './fixture.ts';
import {
    detectTarget,
    detectTsBrowserTarget,
    detectTsTarget,
    detectWasmBrowserTarget,
} from '@/src/backend/host.ts';
import { wasmTarget } from '@/src/backend/target.ts';
import { backendAvailable } from '../backend/backends.ts';
import { spawnSync } from 'node:child_process';

setDefaultTimeout(600_000);

const PROFILES = [
    'c-native',
    'go-native',
    'ts-node',
    'emscripten-node',
    'ts-browser',
    'wasm-browser',
    'wasm-direct-node',
] as const;
type Profile = (typeof PROFILES)[number];

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = (prefix: string): string => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.push(root);
    return root;
};

// ---------------------------------------------------------------------------------------------
// Toolchain availability: explicit, visible, and never counted as parity.

const hasEmcc = spawnSync('emcc', ['--version']).status === 0;
const unavailable: Partial<Record<Profile, string>> = {};
if (!backendAvailable('native') || process.platform === 'win32')
    unavailable['c-native'] = 'no C compiler (clang) on PATH';
if (!backendAvailable('go')) unavailable['go-native'] = 'no Go toolchain on PATH';
if (!hasEmcc) {
    unavailable['emscripten-node'] = 'no Emscripten (emcc) on PATH';
    unavailable['wasm-browser'] = 'no Emscripten (emcc) on PATH';
}
const required = !!process.env.LAMINAR_REQUIRE_LIST_CONFORMANCE;
for (const [profile, reason] of Object.entries(unavailable)) {
    if (required)
        throw Error(`LAMINAR_REQUIRE_LIST_CONFORMANCE: ${profile} is unavailable (${reason})`);
    console.warn(
        `[list-conformance] SKIPPED ${profile}: ${reason}. A skipped profile is not parity.`,
    );
}

// ---------------------------------------------------------------------------------------------
// The corpus.

const ROW = '{id: Int, name: String}';
const FOUND = '[Found(String), Missing]';
// A checked-error payload uses `Vector(String)` because `List` is not nameable inside a `type`
// alias (a language limitation unrelated to the boundary); the wire form is the same list.
const CORPUS = `type HostError = [Broken(String), Listed(Vector(String))]
type Lookup := {}
impl Lookup {
    search :: (String) ={HostError}> List(${ROW})
    fn search(key) { [] }
    score :: (Vector(Float)) => [Found(List(String)), Missing]
    fn score(values) { Missing }
    step :: (List(${ROW})) => List(${ROW})
    fn step(rows) { rows }
    found :: (List(${FOUND})) => List(${FOUND})
    fn found(values) { values }
    grid :: (List(List(Int))) => List(List(Int))
    fn grid(values) { values }
    mixed :: (List(Vector(U8)), List(U8)) => List(Vector(U8))
    fn mixed(a, b) { [] }
}

appSearch :: (String) => [Hits(List(${ROW})), Broke(String), Names(Vector(String))]
fn appSearch(key) {
    try { Hits(Lookup.search(key)) } catch {
        Broken(message) -> Broke(message)
        Listed(names) -> Names(names)
    }
}
appScore :: (Vector(Float)) => [Found(List(String)), Missing]
fn appScore(values) { Lookup.score(values) }
appStep :: (List(${ROW})) => List(${ROW})
fn appStep(rows) { Lookup.step(rows) }
appFound :: (List(${FOUND})) => List(${FOUND})
fn appFound(values) { Lookup.found(values) }
appGrid :: (List(List(Int))) => List(List(Int))
fn appGrid(values) { Lookup.grid(values) }
appMixed :: (List(Vector(U8)), List(U8)) => List(Vector(U8))
fn appMixed(a, b) { Lookup.mixed(a, b) }
`;

const NAMES = ['search', 'score', 'step', 'found', 'grid', 'mixed'];
const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

/** The script every host runs, and the one transcript every profile must print. */
const EXPECTED = [
    'search hit -> Hits([1 héllo ✓, 2 wörld])',
    'search none -> Hits([])',
    'search broken -> Broke(boom)',
    'search listed -> Names([one, two, three])',
    'step [1 a, 2 b, 3 c] -> [2 a!, 3 b!, 4 c!]',
    'step input and producer storage clobbered after the call: result intact',
    'step [] -> []',
    'step 20000 rows -> 20000 rows, first 1 row-0!, last 20000 row-19999!',
    'score [1.5, -2, 0.25] -> Found([3, -4, 0.5])',
    'score [] -> Missing',
    'found [Found(a), Missing, Found(b)] -> [Missing, Found(filled), Missing]',
    'grid [[1, 2], [], [3]] -> [[4], [], [2, 3]]',
    'mixed [00ff10, empty] + list 0102 -> [00ff10, , 0102]',
    '',
].join('\n');

// ---------------------------------------------------------------------------------------------
// Emission.

function emit(profile: Profile, optimize: boolean): EmittedBoundary {
    const target = {
        'c-native': () => detectTarget('native'),
        'go-native': () => detectTarget('go'),
        'ts-node': () => detectTsTarget(),
        'emscripten-node': () => detectTarget('wasm32'),
        'ts-browser': () => detectTsBrowserTarget(),
        'wasm-browser': () => detectWasmBrowserTarget(),
        'wasm-direct-node': () => wasmTarget(),
    }[profile]();
    const assembly = {
        'c-native': { sources: ['host/c/main.c'] },
        'emscripten-node': { sources: ['host/c/main.c'] },
        'go-native': { module: 'host/go' },
        'ts-node': { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
        'ts-browser': { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
        'wasm-browser': { sources: ['host/c/wasm.c'], module: 'host/js', entry: 'index.js' },
        // The direct profile has no assembly in this in-process fixture: the loader is imported.
        'wasm-direct-node': undefined,
    }[profile];
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': CORPUS },
        operations: NAMES.map((name) => ({
            module: '/Lookup.lm',
            name: `Lookup.${name}`,
            ownerId: 'fixture',
        })),
        exports: NAMES.map((name) => ({ name: `app${pascal(name)}` })),
        profile,
        target,
        ...(assembly ? { assembly: { root: '/assembly', profile, declaration: assembly } } : {}),
    });
    const isC =
        profile === 'c-native' || profile === 'emscripten-node' || profile === 'wasm-browser';
    const hosted = (name: string) =>
        isC
            ? `host_h_${name}`
            : profile === 'go-native'
              ? `Op${pascal(name)}`
              : `host${pascal(name)}`;
    const exported = (name: string) =>
        isC ? `app_${name}` : profile === 'go-native' ? `Run${pascal(name)}` : `app${pascal(name)}`;
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation, n) => ({
                operation: operation.id,
                symbol: hosted(NAMES[n]!),
            })),
            exports: fixture.exports.map((entry, n) => ({
                definition: entry.definition,
                symbol: exported(NAMES[n]!),
            })),
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
    return emitBoundary(checked.value, defaultBoundaryTargets, { optimization: { optimize } });
}

const fileText = (emitted: EmittedBoundary, path: string): string =>
    emitted.files.find((file) => file.path === path)?.text ??
    (() => {
        throw Error(`No emitted file ${path}`);
    })();

/** The C type names the host needs, read from the generated header. */
function cTypes(header: string) {
    const parameter = (operation: string, index: number): string => {
        const match = new RegExp(
            `\\(\\*host_h_${operation}\\)\\(void \\*context, (.*?), lm_h_${operation}_outcome \\*out\\)`,
        ).exec(header);
        if (!match) throw Error(`No host entry for ${operation}`);
        return match[1]!.split(', ')[index]!.replace(/ a\d+$/, '');
    };
    const elementOf = (list: string): string => {
        const match = new RegExp(`typedef struct ${list} \\{ const (\\S+) \\*data;`).exec(header);
        if (!match) throw Error(`No list ${list}`);
        return match[1]!;
    };
    const record =
        /field map: f_6964=id, f_6e616d65=name \*\/\ntypedef struct (lm_t_[0-9a-f]+) \{/.exec(
            header,
        );
    const names = /struct \{ (lm_l_[0-9a-f]+) v0; \} c2;\/\* Listed \*\//.exec(header);
    if (!record || !names) throw Error('no row record or error list in the C header');
    const foundList = parameter('found', 0);
    const grid = parameter('grid', 0);
    const mixed = /typedef struct lm_h_mixed_outcome \{[\s\S]*?struct \{ (\S+) value; \} ok;/.exec(
        header,
    );
    if (!mixed) throw Error('no mixed outcome in the C header');
    return {
        byteLists: mixed[1]!,
        row: record[1]!,
        rows: parameter('step', 0),
        strings: names[1]!,
        scores: parameter('score', 0),
        found: elementOf(foundList),
        foundList,
        grid,
        ints: elementOf(grid),
        u8s: parameter('mixed', 1),
    };
}
const goTypes = (source: string) => {
    const row = /type (Lm_[0-9a-f]+) struct \{\n\s+F_6964 /.exec(source)?.[1];
    const found = /OpFound\(a0 \[\](\w+)\)/.exec(source)?.[1];
    const error = /type LmOpSearchOutcome = Outcome\[[^,]+, (\w+)\]/.exec(source)?.[1];
    if (!row || !found || !error)
        throw Error('no row, found union or search error in the Go bindings');
    return { row, found, error };
};

// ---------------------------------------------------------------------------------------------
// Hosts. Each prints (or returns) EXPECTED.

/** The C host, shared by c-native, emscripten-node and wasm-browser (the latter via wasm.c). */
const C_CORPUS = (t: ReturnType<typeof cTypes>) => String.raw`
#include "bindings.h"
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define CHECK(condition) do { if (!(condition)) { fprintf(stderr, "check failed: %s (line %d)\n", #condition, __LINE__); abort(); } } while (0)
#define RELEASE(out) do { if ((out).owner.release) (out).owner.release((out).owner.context); } while (0)

typedef ${t.row} Row;
typedef ${t.rows} Rows;
typedef ${t.strings} Strings;
typedef ${t.scores} Scores;
typedef ${t.found} Found;
typedef ${t.foundList} Founds;
typedef ${t.grid} Grid;
typedef ${t.ints} Ints;
typedef ${t.u8s} U8s;
typedef ${t.byteLists} ByteLists;
#define FOUND_CTOR(n) ${t.found}_##n
#define FOUND_GET(n) ${t.found}__get_##n
#define FOUND_IS(n) ${t.found}__is_##n
#define ID f_6964
#define NAME f_6e616d65

static char transcript[8192];
static size_t used;
static void say(const char *format, ...) {
    va_list args;
    va_start(args, format);
    int n = vsnprintf(transcript + used, sizeof transcript - used, format, args);
    va_end(args);
    CHECK(n >= 0 && used + (size_t)n < sizeof transcript);
    used += (size_t)n;
}
static void say_view(lm_view view) { say("%.*s", (int)view.length, view.length ? (const char *)view.data : ""); }

static const char HELLO[] = "h\xC3\xA9llo \xE2\x9C\x93"; /* héllo ✓ */
static const char WORLD[] = "w\xC3\xB6rld";              /* wörld */
static lm_view text(const char *value) { return (lm_view){(const uint8_t *)value, (uint64_t)strlen(value)}; }
static int view_is(lm_view view, const char *expected) {
    return view.length == strlen(expected) && (view.length == 0 || memcmp(view.data, expected, (size_t)view.length) == 0);
}

/* Producer-owned storage. Releasing poisons and frees every chunk, so a consumer that kept a
   borrowed array or view past the release would read 0xDD bytes; each call must release exactly
   once, on success and on declared errors. */
typedef struct { void **chunks; size_t *sizes; int count, capacity; } Pool;
static int g_owners, g_releases;
static void pool_release(void *context) {
    Pool *pool = context;
    g_releases++;
    for (int i = 0; i < pool->count; i++) { memset(pool->chunks[i], 0xDD, pool->sizes[i]); free(pool->chunks[i]); }
    free(pool->chunks);
    free(pool->sizes);
    free(pool);
}
static Pool *pool_new(lm_owner *owner) {
    Pool *pool = calloc(1, sizeof *pool);
    g_owners++;
    owner->context = pool;
    owner->release = pool_release;
    return pool;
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
static lm_view pool_text(Pool *pool, const char *value) { return pool_add(pool, value, strlen(value)); }

/* ---- hosted operations: the host is the producer ---- */
static lm_status h_search(void *context, lm_view key, lm_h_search_outcome *out) {
    (void)context;
    *out = (lm_h_search_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    if (view_is(key, "hit")) {
        Row *rows = pool_alloc(pool, 2 * sizeof *rows);
        rows[0].ID = 1; rows[0].NAME = pool_text(pool, HELLO);
        rows[1].ID = 2; rows[1].NAME = pool_text(pool, WORLD);
        out->as.ok.value = (Rows){rows, 2};
    } else if (view_is(key, "none")) {
        out->as.ok.value = (Rows){NULL, 0};
    } else if (view_is(key, "broken")) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1; /* Broken: error cases are one-based, by name */
        out->as.declared.error.as.c1.v0 = pool_text(pool, "boom");
    } else {
        lm_view *items = pool_alloc(pool, 3 * sizeof *items);
        items[0] = pool_text(pool, "one");
        items[1] = pool_text(pool, "two");
        items[2] = pool_text(pool, "three");
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 2; /* Listed carries a list */
        out->as.declared.error.as.c2.v0 = (Strings){items, 3};
    }
    return out->status;
}

static lm_status h_score(void *context, Scores a0, lm_h_score_outcome *out) {
    (void)context;
    *out = (lm_h_score_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    if (a0.length == 0) {
        out->as.ok.value = lm_h_score_result_Missing();
        return out->status;
    }
    lm_view *items = pool_alloc(pool, (size_t)a0.length * sizeof *items);
    for (uint64_t i = 0; i < a0.length; i++) {
        char buffer[32];
        snprintf(buffer, sizeof buffer, "%g", a0.data[i] * 2.0);
        items[i] = pool_text(pool, buffer);
    }
    out->as.ok.value = lm_h_score_result_Found((Strings){items, a0.length});
    return out->status;
}

static lm_status h_step(void *context, Rows a0, lm_h_step_outcome *out) {
    (void)context;
    *out = (lm_h_step_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    Row *rows = pool_alloc(pool, (size_t)a0.length * sizeof *rows);
    for (uint64_t i = 0; i < a0.length; i++) {
        unsigned char *name = pool_alloc(pool, (size_t)a0.data[i].NAME.length + 1);
        memcpy(name, a0.data[i].NAME.data, (size_t)a0.data[i].NAME.length);
        name[a0.data[i].NAME.length] = '!';
        rows[i].ID = a0.data[i].ID + 1;
        rows[i].NAME = (lm_view){name, a0.data[i].NAME.length + 1};
    }
    out->as.ok.value = (Rows){rows, a0.length};
    return out->status;
}

/* Found(s) becomes Missing, Missing becomes Found("filled"). */
static lm_status h_found(void *context, Founds a0, lm_h_found_outcome *out) {
    (void)context;
    *out = (lm_h_found_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    Found *data = pool_alloc(pool, (size_t)a0.length * sizeof *data);
    for (uint64_t i = 0; i < a0.length; i++)
        data[i] = FOUND_IS(Found)(&a0.data[i]) ? FOUND_CTOR(Missing)() : FOUND_CTOR(Found)(pool_text(pool, "filled"));
    out->as.ok.value = (Founds){data, a0.length};
    return out->status;
}

/* Reverses the outer list and adds one to every inner element. */
static lm_status h_grid(void *context, Grid a0, lm_h_grid_outcome *out) {
    (void)context;
    *out = (lm_h_grid_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    Ints *rows = pool_alloc(pool, (size_t)a0.length * sizeof *rows);
    for (uint64_t i = 0; i < a0.length; i++) {
        const Ints *inner = &a0.data[a0.length - 1 - i];
        int64_t *items = pool_alloc(pool, (size_t)inner->length * sizeof *items);
        for (uint64_t j = 0; j < inner->length; j++) items[j] = inner->data[j] + 1;
        rows[i] = (Ints){inner->length ? items : NULL, inner->length};
    }
    out->as.ok.value = (Grid){rows, a0.length};
    return out->status;
}

/* Returns the byte vectors followed by the u8 list reinterpreted as one more byte vector. */
static lm_status h_mixed(void *context, ByteLists a0, U8s a1, lm_h_mixed_outcome *out) {
    (void)context;
    *out = (lm_h_mixed_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    lm_view *items = pool_alloc(pool, (size_t)(a0.length + 1) * sizeof *items);
    for (uint64_t i = 0; i < a0.length; i++) items[i] = pool_add(pool, a0.data[i].data, (size_t)a0.data[i].length);
    items[a0.length] = pool_add(pool, a1.data, (size_t)a1.length);
    out->as.ok.value = (ByteLists){items, a0.length + 1};
    return out->status;
}

static lm_instance *start(void) {
    lm_host host = {0};
    host.host_h_search = h_search;
    host.host_h_score = h_score;
    host.host_h_step = h_step;
    host.host_h_found = h_found;
    host.host_h_grid = h_grid;
    host.host_h_mixed = h_mixed;
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    CHECK(lm_create(&host, &instance, &failure) == LM_STATUS_OK);
    return instance;
}
static void finish(lm_instance *instance) { CHECK(lm_destroy(instance) == LM_STATUS_OK); }

/* ---- inspection ---- */
static void show_rows(Rows rows) {
    say("[");
    for (uint64_t i = 0; i < rows.length; i++) {
        if (i) say(", ");
        say("%lld ", (long long)rows.data[i].ID);
        say_view(rows.data[i].NAME);
    }
    say("]");
}
static void show_strings(Strings strings) {
    say("[");
    for (uint64_t i = 0; i < strings.length; i++) {
        if (i) say(", ");
        say_view(strings.data[i]);
    }
    say("]");
}

static void search(const char *key) {
    lm_instance *instance = start();
    lm_search_args args = {text(key)};
    lm_search_outcome out = {0};
    CHECK(app_search(instance, &args, &out) == LM_STATUS_OK);
    say("search %s -> ", key);
    Rows rows;
    Strings names;
    lm_view broke;
    if (lm_search_result__get_Hits(&out.as.ok.value, &rows)) { say("Hits("); show_rows(rows); say(")"); }
    else if (lm_search_result__get_Broke(&out.as.ok.value, &broke)) { say("Broke("); say_view(broke); say(")"); }
    else { CHECK(lm_search_result__get_Names(&out.as.ok.value, &names)); say("Names("); show_strings(names); say(")"); }
    say("\n");
    RELEASE(out);
    finish(instance);
}

static char *copy_text(const char *value) { char *copy = malloc(strlen(value) + 1); strcpy(copy, value); return copy; }

static void step_small(void) {
    lm_instance *instance = start();
    Row input[3];
    char *names[3] = {copy_text("a"), copy_text("b"), copy_text("c")};
    for (int i = 0; i < 3; i++) { input[i].ID = i + 1; input[i].NAME = text(names[i]); }
    lm_step_args args = {(Rows){input, 3}};
    lm_step_outcome out = {0};
    CHECK(app_step(instance, &args, &out) == LM_STATUS_OK);
    /* The input was only borrowed for the call and the producer's storage is already released
       (poisoned): neither may be read by the result. */
    for (int i = 0; i < 3; i++) { memset(names[i], 'X', strlen(names[i])); free(names[i]); }
    memset(input, 0xEE, sizeof input);
    say("step [1 a, 2 b, 3 c] -> ");
    show_rows(out.as.ok.value);
    say("\n");
    say("step input and producer storage clobbered after the call: result intact\n");
    RELEASE(out);
    finish(instance);

    instance = start();
    lm_step_args none = {(Rows){NULL, 0}};
    lm_step_outcome none_out = {0};
    CHECK(app_step(instance, &none, &none_out) == LM_STATUS_OK);
    say("step [] -> ");
    show_rows(none_out.as.ok.value);
    say("\n");
    RELEASE(none_out);
    finish(instance);
}

#define MANY 20000
static char g_names[MANY][16];
static void step_many(void) {
    lm_instance *instance = start();
    Row *rows = calloc(MANY, sizeof *rows);
    for (int i = 0; i < MANY; i++) {
        snprintf(g_names[i], sizeof g_names[i], "row-%d", i);
        rows[i].ID = i;
        rows[i].NAME = text(g_names[i]);
    }
    lm_step_args args = {(Rows){rows, MANY}};
    lm_step_outcome out = {0};
    CHECK(app_step(instance, &args, &out) == LM_STATUS_OK);
    Rows result = out.as.ok.value;
    CHECK(result.length == MANY);
    say("step %d rows -> %llu rows, first %lld ", MANY, (unsigned long long)result.length, (long long)result.data[0].ID);
    say_view(result.data[0].NAME);
    say(", last %lld ", (long long)result.data[MANY - 1].ID);
    say_view(result.data[MANY - 1].NAME);
    say("\n");
    RELEASE(out);
    free(rows);
    finish(instance);
}

static void score_case(const double *values, uint64_t length, const char *label) {
    lm_instance *instance = start();
    lm_score_args args = {(Scores){values, length}};
    lm_score_outcome out = {0};
    CHECK(app_score(instance, &args, &out) == LM_STATUS_OK);
    say("score %s -> ", label);
    Strings found;
    if (lm_score_result__get_Found(&out.as.ok.value, &found)) { say("Found("); show_strings(found); say(")"); }
    else { CHECK(lm_score_result__is_Missing(&out.as.ok.value)); say("Missing"); }
    say("\n");
    RELEASE(out);
    finish(instance);
}

static void found_case(void) {
    lm_instance *instance = start();
    Found input[] = {FOUND_CTOR(Found)(text("a")), FOUND_CTOR(Missing)(), FOUND_CTOR(Found)(text("b"))};
    lm_found_args args = {(Founds){input, 3}};
    lm_found_outcome out = {0};
    CHECK(app_found(instance, &args, &out) == LM_STATUS_OK);
    say("found [Found(a), Missing, Found(b)] -> [");
    for (uint64_t i = 0; i < out.as.ok.value.length; i++) {
        lm_view view;
        if (i) say(", ");
        if (FOUND_GET(Found)(&out.as.ok.value.data[i], &view)) { say("Found("); say_view(view); say(")"); }
        else { CHECK(FOUND_IS(Missing)(&out.as.ok.value.data[i])); say("Missing"); }
    }
    say("]\n");
    RELEASE(out);
    finish(instance);
}

static void grid_case(void) {
    lm_instance *instance = start();
    int64_t first[] = {1, 2}, third[] = {3};
    Ints input[] = {{first, 2}, {NULL, 0}, {third, 1}};
    lm_grid_args args = {(Grid){input, 3}};
    lm_grid_outcome out = {0};
    CHECK(app_grid(instance, &args, &out) == LM_STATUS_OK);
    say("grid [[1, 2], [], [3]] -> [");
    for (uint64_t i = 0; i < out.as.ok.value.length; i++) {
        if (i) say(", ");
        say("[");
        for (uint64_t j = 0; j < out.as.ok.value.data[i].length; j++) say(j ? ", %lld" : "%lld", (long long)out.as.ok.value.data[i].data[j]);
        say("]");
    }
    say("]\n");
    RELEASE(out);
    finish(instance);
}

static void mixed_case(void) {
    lm_instance *instance = start();
    const uint8_t bytes[] = {0x00, 0xFF, 0x10};
    const uint8_t list[] = {1, 2};
    lm_view vectors[] = {{bytes, 3}, {NULL, 0}};
    lm_mixed_args args = {(ByteLists){vectors, 2}, (U8s){list, 2}};
    lm_mixed_outcome out = {0};
    CHECK(app_mixed(instance, &args, &out) == LM_STATUS_OK);
    say("mixed [00ff10, empty] + list 0102 -> [");
    for (uint64_t i = 0; i < out.as.ok.value.length; i++) {
        if (i) say(", ");
        for (uint64_t j = 0; j < out.as.ok.value.data[i].length; j++) say("%02x", (unsigned)out.as.ok.value.data[i].data[j]);
    }
    say("]\n");
    RELEASE(out);
    finish(instance);
}

static int corpus(void) {
    used = 0;
    transcript[0] = 0;
    g_owners = g_releases = 0;

    search("hit"); search("none"); search("broken"); search("listed");
    step_small();
    step_many();
    const double values[] = {1.5, -2.0, 0.25};
    score_case(values, 3, "[1.5, -2, 0.25]");
    score_case(NULL, 0, "[]");
    found_case();
    grid_case();
    mixed_case();

    /* Every host-produced owner was released exactly once, on success and on declared errors. */
    CHECK(g_owners == g_releases);
    CHECK(g_owners > 0);
    return 0;
}
`;

const C_MAIN = `#include "corpus.h"
int main(void) {
    int status = corpus();
    fputs(transcript, stdout);
    return status;
}
`;

const C_WASM = `#include "corpus.h"
#include <emscripten.h>
EMSCRIPTEN_KEEPALIVE const char *corpus_transcript(void) { return corpus() == 0 ? transcript : "FAILED"; }
`;

const WASM_JS = `import createLaminarModule from './program.js';
export async function createCorpus(options = {}) {
    const module = await createLaminarModule(options);
    return {
        transcript: () => {
            // The module's own bytes: the only exported runtime views are HEAPU8 and ccall.
            const start = module._corpus_transcript();
            let end = start;
            while (module.HEAPU8[end] !== 0) end++;
            return new TextDecoder().decode(module.HEAPU8.subarray(start, end));
        },
    };
}
`;

const GO_MAIN = (t: ReturnType<typeof goTypes>) => String.raw`
package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"

	"host/laminar_generated/bindings"
)

type Row = bindings.${t.row}
type Found = bindings.${t.found}
type LookupErr = bindings.${t.error}

const hello = "héllo ✓"

var out strings.Builder

func say(format string, args ...any) { fmt.Fprintf(&out, format, args...) }

func must(ok bool, what string) {
	if !ok {
		fmt.Fprintln(os.Stderr, "FAILED: "+what)
		os.Exit(1)
	}
}

type host struct {
	received []Row
	given    []Row
}

func (h *host) OpSearch(key string) bindings.LmOpSearchOutcome {
	ok := func(v []Row) bindings.LmOpSearchOutcome {
		return bindings.LmOpSearchOutcome{Status: bindings.StatusOk, Value: v}
	}
	declared := func(e LookupErr) bindings.LmOpSearchOutcome {
		return bindings.LmOpSearchOutcome{Status: bindings.StatusDeclaredError, Error: e}
	}
	switch key {
	case "hit":
		return ok([]Row{{F_6964: 1, F_6e616d65: hello}, {F_6964: 2, F_6e616d65: "wörld"}})
	case "none":
		return ok(nil)
	case "broken":
		return declared(LookupErr{Case: 1, C1V0: "boom"}) // Broken: error cases are one-based, by name
	}
	return declared(LookupErr{Case: 2, C2V0: []string{"one", "two", "three"}}) // Listed carries a list
}

func (h *host) OpScore(a0 []float64) bindings.LmOpScoreOutcome {
	if len(a0) == 0 {
		return bindings.LmOpScoreOutcome{Status: bindings.StatusOk, Value: bindings.LmOpScoreResult_Missing()}
	}
	out := make([]string, len(a0))
	for i, v := range a0 {
		out[i] = strconv.FormatFloat(v*2, 'g', -1, 64)
	}
	return bindings.LmOpScoreOutcome{Status: bindings.StatusOk, Value: bindings.LmOpScoreResult_Found(out)}
}

func (h *host) OpStep(a0 []Row) bindings.LmOpStepOutcome {
	h.received = a0
	out := make([]Row, len(a0))
	for i, row := range a0 {
		out[i] = Row{F_6964: row.F_6964 + 1, F_6e616d65: row.F_6e616d65 + "!"}
	}
	h.given = out
	return bindings.LmOpStepOutcome{Status: bindings.StatusOk, Value: out}
}

// Found becomes Missing and Missing becomes Found("filled").
func (h *host) OpFound(a0 []Found) bindings.LmOpFoundOutcome {
	out := make([]Found, len(a0))
	for i, v := range a0 {
		if bindings.${t.found}__Is_Found(v) {
			out[i] = bindings.${t.found}_Missing()
		} else {
			out[i] = bindings.${t.found}_Found("filled")
		}
	}
	return bindings.LmOpFoundOutcome{Status: bindings.StatusOk, Value: out}
}

// Reverses the outer list and adds one to every inner element.
func (h *host) OpGrid(a0 [][]int64) bindings.LmOpGridOutcome {
	out := make([][]int64, len(a0))
	for i, inner := range a0 {
		row := make([]int64, len(inner))
		for j, v := range inner {
			row[j] = v + 1
		}
		out[len(a0)-1-i] = row
	}
	return bindings.LmOpGridOutcome{Status: bindings.StatusOk, Value: out}
}

// Returns the byte vectors followed by the u8 list reinterpreted as one more byte vector.
func (h *host) OpMixed(a0 [][]byte, a1 []uint8) bindings.LmOpMixedOutcome {
	out := make([][]byte, 0, len(a0)+1)
	for _, bytes := range a0 {
		out = append(out, append([]byte(nil), bytes...))
	}
	out = append(out, append([]byte(nil), a1...))
	return bindings.LmOpMixedOutcome{Status: bindings.StatusOk, Value: out}
}

func start(h *host) *bindings.Instance {
	instance, failure := bindings.New(h)
	must(failure == nil, "New")
	return instance
}

func finish(instance *bindings.Instance) { must(instance.Destroy() == nil, "Destroy") }

func showRows(rows []Row) string {
	parts := make([]string, len(rows))
	for i, row := range rows {
		parts[i] = strconv.FormatInt(row.F_6964, 10) + " " + row.F_6e616d65
	}
	return "[" + strings.Join(parts, ", ") + "]"
}

func search(key string) {
	instance := start(&host{})
	result := instance.RunSearch(bindings.LmRunSearchArgs{A0: key})
	must(result.Status == bindings.StatusOk, "search status")
	say("search %s -> ", key)
	if rows, ok := bindings.LmRunSearchResult__Get_Hits(result.Value); ok {
		say("Hits(%s)", showRows(rows))
	} else if broke, ok := bindings.LmRunSearchResult__Get_Broke(result.Value); ok {
		say("Broke(%s)", broke)
	} else {
		names, ok := bindings.LmRunSearchResult__Get_Names(result.Value)
		must(ok, "search union case")
		say("Names([%s])", strings.Join(names, ", "))
	}
	say("\n")
	finish(instance)
}

func stepSmall() {
	h := &host{}
	instance := start(h)
	input := []Row{{F_6964: 1, F_6e616d65: "a"}, {F_6964: 2, F_6e616d65: "b"}, {F_6964: 3, F_6e616d65: "c"}}
	result := instance.RunStep(bindings.LmRunStepArgs{A0: input})
	must(result.Status == bindings.StatusOk, "step status")
	must(&h.received[0] != &input[0], "the program's argument does not alias the caller's slice")
	must(&result.Value[0] != &h.given[0], "the result does not alias the host's slice")
	for i := range input {
		input[i] = Row{F_6964: -1, F_6e616d65: "X"}
	}
	for i := range h.given {
		h.given[i] = Row{F_6964: -2, F_6e616d65: "X"}
	}
	say("step [1 a, 2 b, 3 c] -> %s\n", showRows(result.Value))
	say("step input and producer storage clobbered after the call: result intact\n")
	finish(instance)

	instance = start(&host{})
	empty := instance.RunStep(bindings.LmRunStepArgs{A0: nil})
	must(empty.Status == bindings.StatusOk, "empty step status")
	say("step [] -> %s\n", showRows(empty.Value))
	finish(instance)
}

func stepMany() {
	const many = 20000
	rows := make([]Row, many)
	for i := range rows {
		rows[i] = Row{F_6964: int64(i), F_6e616d65: "row-" + strconv.Itoa(i)}
	}
	instance := start(&host{})
	result := instance.RunStep(bindings.LmRunStepArgs{A0: rows})
	must(result.Status == bindings.StatusOk && len(result.Value) == many, "many rows")
	first, last := result.Value[0], result.Value[many-1]
	say("step %d rows -> %d rows, first %d %s, last %d %s\n", many, len(result.Value), first.F_6964, first.F_6e616d65, last.F_6964, last.F_6e616d65)
	finish(instance)
}

func scoreCase(values []float64, label string) {
	instance := start(&host{})
	result := instance.RunScore(bindings.LmRunScoreArgs{A0: values})
	must(result.Status == bindings.StatusOk, "score status")
	say("score %s -> ", label)
	if found, ok := bindings.LmRunScoreResult__Get_Found(result.Value); ok {
		say("Found([%s])", strings.Join(found, ", "))
	} else {
		must(bindings.LmRunScoreResult__Is_Missing(result.Value), "score union case")
		say("Missing")
	}
	say("\n")
	finish(instance)
}

func foundCase() {
	instance := start(&host{})
	input := []Found{bindings.${t.found}_Found("a"), bindings.${t.found}_Missing(), bindings.${t.found}_Found("b")}
	result := instance.RunFound(bindings.LmRunFoundArgs{A0: input})
	must(result.Status == bindings.StatusOk, "found status")
	parts := make([]string, len(result.Value))
	for i, v := range result.Value {
		if s, ok := bindings.${t.found}__Get_Found(v); ok {
			parts[i] = "Found(" + s + ")"
		} else {
			must(bindings.${t.found}__Is_Missing(v), "found union case")
			parts[i] = "Missing"
		}
	}
	say("found [Found(a), Missing, Found(b)] -> [%s]\n", strings.Join(parts, ", "))
	finish(instance)
}

func gridCase() {
	instance := start(&host{})
	result := instance.RunGrid(bindings.LmRunGridArgs{A0: [][]int64{{1, 2}, nil, {3}}})
	must(result.Status == bindings.StatusOk, "grid status")
	parts := make([]string, len(result.Value))
	for i, inner := range result.Value {
		items := make([]string, len(inner))
		for j, v := range inner {
			items[j] = strconv.FormatInt(v, 10)
		}
		parts[i] = "[" + strings.Join(items, ", ") + "]"
	}
	say("grid [[1, 2], [], [3]] -> [%s]\n", strings.Join(parts, ", "))
	finish(instance)
}

func mixedCase() {
	instance := start(&host{})
	result := instance.RunMixed(bindings.LmRunMixedArgs{A0: [][]byte{{0x00, 0xFF, 0x10}, nil}, A1: []uint8{1, 2}})
	must(result.Status == bindings.StatusOk, "mixed status")
	parts := make([]string, len(result.Value))
	for i, bytes := range result.Value {
		parts[i] = fmt.Sprintf("%x", bytes)
	}
	say("mixed [00ff10, empty] + list 0102 -> [%s]\n", strings.Join(parts, ", "))
	finish(instance)
}

func main() {
	for _, key := range []string{"hit", "none", "broken", "listed"} {
		search(key)
	}
	stepSmall()
	stepMany()
	scoreCase([]float64{1.5, -2, 0.25}, "[1.5, -2, 0.25]")
	scoreCase(nil, "[]")
	foundCase()
	gridCase()
	mixedCase()
	fmt.Print(out.String())
}
`;

const TS_HOST = String.raw`
import { LaminarThrow } from '../../laminar_generated/program.js';

type Row = { readonly id: number; readonly name: string };
type Found = { readonly tag: 'Found'; readonly items: readonly [string] } | { readonly tag: 'Missing' };
type Score = { readonly tag: 'Found'; readonly items: readonly [string[]] } | { readonly tag: 'Missing' };

export const stats = {
    received: undefined as readonly Row[] | undefined,
    given: undefined as Row[] | undefined,
};

export function hostSearch(key: string): Row[] {
    if (key === 'hit') return [{ id: 1, name: 'héllo ✓' }, { id: 2, name: 'wörld' }];
    if (key === 'none') return [];
    // Declared errors are thrown as the generated runtime's LaminarThrow: Broken carries a string
    // and Listed carries a list. A list result is ordinary data, never a throw.
    if (key === 'broken') throw new LaminarThrow({ tag: 'Broken', items: ['boom'] });
    throw new LaminarThrow({ tag: 'Listed', items: [['one', 'two', 'three']] });
}

export function hostScore(a0: readonly number[]): Score {
    if (a0.length === 0) return { tag: 'Missing' };
    return { tag: 'Found', items: [a0.map((value) => String(value * 2))] };
}

export function hostStep(a0: readonly Row[]): Row[] {
    stats.received = a0;
    const out = a0.map((row) => ({ id: row.id + 1, name: row.name + '!' }));
    stats.given = out;
    return out;
}

// Found becomes Missing and Missing becomes Found("filled").
export function hostFound(a0: readonly Found[]): Found[] {
    return a0.map((value): Found => (value.tag === 'Found' ? { tag: 'Missing' } : { tag: 'Found', items: ['filled'] }));
}

// Reverses the outer list and adds one to every inner element.
export function hostGrid(a0: readonly (readonly number[])[]): number[][] {
    return a0.map((row) => row.map((n) => n + 1)).reverse();
}

// Returns the byte vectors followed by the u8 list reinterpreted as one more byte vector.
export function hostMixed(a0: readonly Uint8Array[], a1: readonly number[]): Uint8Array[] {
    return [...a0.map((bytes) => Uint8Array.from(bytes)), Uint8Array.from(a1)];
}
`;

const TS_DRIVER = (node: boolean) => String.raw`
import * as program from '../../laminar_generated/program.js';
import { stats } from './host.js';

declare const process: { stdout: { write(text: string): void } };

type Loose = { tag: string; items?: readonly any[] };
type Row = { id: number; name: string };

const hex = (bytes: Uint8Array): string =>
    Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const showRows = (rows: readonly Row[]): string =>
    '[' + rows.map((row) => row.id + ' ' + row.name).join(', ') + ']';

export function transcript(): string {
    const lines: string[] = [];

    for (const key of ['hit', 'none', 'broken', 'listed']) {
        const value = program.appSearch(key) as Loose;
        const shown =
            value.tag === 'Hits'
                ? 'Hits(' + showRows(value.items![0]) + ')'
                : value.tag === 'Broke'
                  ? 'Broke(' + value.items![0] + ')'
                  : 'Names([' + value.items![0].join(', ') + '])';
        lines.push('search ' + key + ' -> ' + shown);
    }

    // The input and the host's own array are only copied: mutating either leaves the result alone.
    const input: Row[] = [{ id: 1, name: 'a' }, { id: 2, name: 'b' }, { id: 3, name: 'c' }];
    const result = program.appStep(input);
    if (stats.received === input) throw new Error('the program saw the caller array itself');
    if (result === stats.given) throw new Error('the result is the host array itself');
    for (const row of input) {
        (row as { id: number }).id = -1;
        (row as { name: string }).name = 'X';
    }
    input.length = 0;
    for (const row of stats.given!) {
        (row as { id: number }).id = -2;
        (row as { name: string }).name = 'X';
    }
    stats.given!.length = 0;
    lines.push('step [1 a, 2 b, 3 c] -> ' + showRows(result));
    lines.push('step input and producer storage clobbered after the call: result intact');
    lines.push('step [] -> ' + showRows(program.appStep([])));

    const many: Row[] = Array.from({ length: 20000 }, (_, id) => ({ id, name: 'row-' + id }));
    const stepped = program.appStep(many);
    const first = stepped[0]!;
    const last = stepped[stepped.length - 1]!;
    lines.push(
        'step 20000 rows -> ' + stepped.length + ' rows, first ' + first.id + ' ' + first.name +
            ', last ' + last.id + ' ' + last.name,
    );

    for (const [label, values] of [['[1.5, -2, 0.25]', [1.5, -2, 0.25]], ['[]', []]] as const) {
        const score = program.appScore(values) as Loose;
        lines.push(
            'score ' + label + ' -> ' + (score.tag === 'Found' ? 'Found([' + score.items![0].join(', ') + '])' : 'Missing'),
        );
    }

    const found = program.appFound([
        { tag: 'Found', items: ['a'] },
        { tag: 'Missing' },
        { tag: 'Found', items: ['b'] },
    ] as never) as Loose[];
    lines.push(
        'found [Found(a), Missing, Found(b)] -> [' +
            found.map((value) => (value.tag === 'Found' ? 'Found(' + value.items![0] + ')' : 'Missing')).join(', ') + ']',
    );

    const grid = program.appGrid([[1, 2], [], [3]]);
    lines.push('grid [[1, 2], [], [3]] -> [' + grid.map((inner) => '[' + inner.join(', ') + ']').join(', ') + ']');

    const mixed = program.appMixed([Uint8Array.of(0x00, 0xff, 0x10), new Uint8Array(0)], [1, 2]);
    lines.push('mixed [00ff10, empty] + list 0102 -> [' + mixed.map(hex).join(', ') + ']');
    return lines.join('\n') + '\n';
}
${node ? 'process.stdout.write(transcript());' : ''}
`;

// ---------------------------------------------------------------------------------------------
// Assembly and execution.

const encoder = new TextEncoder();
const file = (path: string, text: string) => ({ path, bytes: encoder.encode(text) });

function hostFiles(profile: Profile, emitted: EmittedBoundary) {
    switch (profile) {
        case 'c-native':
        case 'emscripten-node': {
            const types = cTypes(fileText(emitted, 'generated/bindings.h'));
            return [file('host/c/corpus.h', C_CORPUS(types)), file('host/c/main.c', C_MAIN)];
        }
        case 'wasm-browser': {
            const types = cTypes(fileText(emitted, 'generated/bindings.h'));
            return [
                file('host/c/corpus.h', C_CORPUS(types)),
                file('host/c/wasm.c', C_WASM),
                file('host/js/index.js', WASM_JS),
            ];
        }
        case 'go-native': {
            const types = goTypes(fileText(emitted, 'laminar_generated/bindings/bindings.go'));
            return [
                file('host/go/go.mod', 'module host\n\ngo 1.24\n'),
                file('host/go/go.sum', ''),
                file('host/go/main.go', GO_MAIN(types)),
            ];
        }
        case 'wasm-direct-node':
            return [];
        case 'ts-node':
        case 'ts-browser':
            return [
                file('host/ts/host.ts', TS_HOST),
                file('host/ts/driver.ts', TS_DRIVER(profile === 'ts-node')),
            ];
    }
}

function build(profile: Profile, optimize: boolean) {
    const emitted = emit(profile, optimize);
    const destination = join(temp(`list-conformance-${profile}-`), 'artifact');
    const result = assembleArtifact(emitted, {
        destination,
        inputs: memoryInputMaterializer({ files: hostFiles(profile, emitted) }),
        resolver: localToolchainResolver,
        environment: {
            PATH: process.env.PATH ?? '',
            HOME: process.env.HOME ?? '',
            TMPDIR: process.env.TMPDIR ?? tmpdir(),
        } as NodeJS.ProcessEnv,
        ...(profile === 'c-native'
            ? {
                  optimization: optimize ? (2 as const) : (0 as const),
                  sanitizers: ['address', 'undefined'] as const,
              }
            : profile === 'emscripten-node' || profile === 'wasm-browser'
              ? { optimization: optimize ? (2 as const) : (0 as const) }
              : {}),
    });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return { emitted, artifact: result.value, destination };
}

// The direct Wasm host: the generated Node loader, driven in process. An instance runs one entry,
// so every probe gets a fresh program. `Int` is a bigint and `Vector(U8)` a `Uint8Array`.
type DirectRow = { id: bigint; name: string };
type DirectLoose = { tag: string; items?: readonly any[] };

async function directTranscript(optimize: boolean): Promise<string> {
    const root = temp('list-conformance-wasm-direct-');
    for (const entry of emit('wasm-direct-node', optimize).files) {
        const path = join(root, entry.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, entry.bytes);
    }
    const loader = await import(pathToFileURL(join(root, 'laminar_generated/loader.mjs')).href);
    const wasm = readFileSync(join(root, 'laminar_generated/program.wasm'));
    const stats: { received?: readonly DirectRow[]; given?: DirectRow[] } = {};
    const operations = {
        hostSearch: (key: string) => {
            if (key === 'hit')
                return {
                    status: 'ok',
                    value: [
                        { id: 1n, name: 'héllo ✓' },
                        { id: 2n, name: 'wörld' },
                    ],
                };
            if (key === 'none') return { status: 'ok', value: [] };
            if (key === 'broken')
                return { status: 'declared-error', error: { tag: 'Broken', items: ['boom'] } };
            return {
                status: 'declared-error',
                error: { tag: 'Listed', items: [['one', 'two', 'three']] },
            };
        },
        hostScore: (values: readonly number[]) => ({
            status: 'ok',
            value: values.length
                ? { tag: 'Found', items: [values.map((value) => String(value * 2))] }
                : { tag: 'Missing' },
        }),
        hostStep: (rows: readonly DirectRow[]) => {
            stats.received = rows;
            stats.given = rows.map((row) => ({ id: row.id + 1n, name: row.name + '!' }));
            return { status: 'ok', value: stats.given };
        },
        hostFound: (values: readonly DirectLoose[]) => ({
            status: 'ok',
            value: values.map((value) =>
                value.tag === 'Found' ? { tag: 'Missing' } : { tag: 'Found', items: ['filled'] },
            ),
        }),
        hostGrid: (rows: readonly (readonly bigint[])[]) => ({
            status: 'ok',
            value: rows.map((row) => row.map((n) => n + 1n)).reverse(),
        }),
        hostMixed: (bytes: readonly Uint8Array[], list: readonly number[]) => ({
            status: 'ok',
            value: [...bytes.map((entry) => Uint8Array.from(entry)), Uint8Array.from(list)],
        }),
    };
    const fresh = (): Record<string, (...args: any[]) => any> =>
        loader.createProgram(wasm, operations);
    const hex = (bytes: Uint8Array): string =>
        Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    const showRows = (rows: readonly DirectRow[]): string =>
        '[' + rows.map((row) => row.id + ' ' + row.name).join(', ') + ']';
    const lines: string[] = [];

    for (const key of ['hit', 'none', 'broken', 'listed']) {
        const value = fresh().appSearch!(key) as DirectLoose;
        const shown =
            value.tag === 'Hits'
                ? 'Hits(' + showRows(value.items![0]) + ')'
                : value.tag === 'Broke'
                  ? 'Broke(' + value.items![0] + ')'
                  : 'Names([' + value.items![0].join(', ') + '])';
        lines.push('search ' + key + ' -> ' + shown);
    }

    const input: DirectRow[] = [
        { id: 1n, name: 'a' },
        { id: 2n, name: 'b' },
        { id: 3n, name: 'c' },
    ];
    const result = fresh().appStep!(input) as DirectRow[];
    if (stats.received === input) throw new Error('the program saw the caller array itself');
    if (result === stats.given) throw new Error('the result is the host array itself');
    for (const row of input) {
        row.id = -1n;
        row.name = 'X';
    }
    input.length = 0;
    for (const row of stats.given!) {
        row.id = -2n;
        row.name = 'X';
    }
    stats.given!.length = 0;
    lines.push('step [1 a, 2 b, 3 c] -> ' + showRows(result));
    lines.push('step input and producer storage clobbered after the call: result intact');
    lines.push('step [] -> ' + showRows(fresh().appStep!([])));

    const many: DirectRow[] = Array.from({ length: 20000 }, (_, id) => ({
        id: BigInt(id),
        name: 'row-' + id,
    }));
    const stepped = fresh().appStep!(many) as DirectRow[];
    const first = stepped[0]!;
    const last = stepped[stepped.length - 1]!;
    lines.push(
        'step 20000 rows -> ' +
            stepped.length +
            ' rows, first ' +
            first.id +
            ' ' +
            first.name +
            ', last ' +
            last.id +
            ' ' +
            last.name,
    );

    for (const [label, values] of [
        ['[1.5, -2, 0.25]', [1.5, -2, 0.25]],
        ['[]', []],
    ] as const) {
        const score = fresh().appScore!(values) as DirectLoose;
        lines.push(
            'score ' +
                label +
                ' -> ' +
                (score.tag === 'Found' ? 'Found([' + score.items![0].join(', ') + '])' : 'Missing'),
        );
    }

    const found = fresh().appFound!([
        { tag: 'Found', items: ['a'] },
        { tag: 'Missing' },
        { tag: 'Found', items: ['b'] },
    ]) as DirectLoose[];
    lines.push(
        'found [Found(a), Missing, Found(b)] -> [' +
            found
                .map((value) =>
                    value.tag === 'Found' ? 'Found(' + value.items![0] + ')' : 'Missing',
                )
                .join(', ') +
            ']',
    );

    const grid = fresh().appGrid!([[1n, 2n], [], [3n]]) as bigint[][];
    lines.push(
        'grid [[1, 2], [], [3]] -> [' +
            grid.map((inner) => '[' + inner.join(', ') + ']').join(', ') +
            ']',
    );

    const mixed = fresh().appMixed!(
        [Uint8Array.of(0x00, 0xff, 0x10), new Uint8Array(0)],
        [1, 2],
    ) as Uint8Array[];
    lines.push('mixed [00ff10, empty] + list 0102 -> [' + mixed.map(hex).join(', ') + ']');
    return lines.join('\n') + '\n';
}

/** The transcript one profile's host produces from a built artifact. */
async function transcriptOf(profile: Profile, optimize: boolean): Promise<string> {
    if (profile === 'wasm-direct-node') return directTranscript(optimize);
    const { artifact, destination } = build(profile, optimize);
    if (profile === 'ts-browser') {
        const module = await import(
            pathToFileURL(join(destination, 'dist/host/ts/driver.js')).href
        );
        return (module as { transcript(): string }).transcript();
    }
    if (profile === 'wasm-browser') {
        const module = await import(pathToFileURL(join(destination, 'dist/index.js')).href);
        const corpus = await (
            module as { createCorpus(): Promise<{ transcript(): string }> }
        ).createCorpus();
        return corpus.transcript();
    }
    const run = runArtifact(artifact, { environment: process.env });
    if (!run.ok) throw Error(JSON.stringify(run.diagnostics, null, 2));
    if (run.status !== 0)
        throw Error(`${profile} exited ${run.status}\n${run.stdout}\n${run.stderr}`);
    return run.stdout;
}

// ---------------------------------------------------------------------------------------------

const executed: string[] = [];
describe('list conformance: one transcript on every profile', () => {
    for (const profile of PROFILES) {
        const reason = unavailable[profile];
        for (const optimize of [false, true])
            it.skipIf(!!reason)(
                `${profile}${reason ? ` [UNAVAILABLE: ${reason}; not parity]` : ''} prints the shared transcript (optimizer ${optimize ? 'on' : 'off'})`,
                async () => {
                    const transcript = await transcriptOf(profile, optimize);
                    expect(transcript).toBe(EXPECTED);
                    executed.push(`${profile}:${optimize ? 'opt' : 'noopt'}`);
                },
            );
    }

    it('records exactly which profiles ran', () => {
        const ran = new Set(executed.map((entry) => entry.split(':')[0]));
        const expected = PROFILES.filter((profile) => !unavailable[profile]);
        // Parity is only claimed for the profiles that really executed.
        expect([...ran].sort()).toEqual([...expected].sort());
        if (Object.keys(unavailable).length)
            console.warn(
                `[list-conformance] parity checked on ${expected.join(', ')}; NOT checked on ${Object.keys(unavailable).join(', ')}`,
            );
    });
});
