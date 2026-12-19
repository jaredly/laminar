// Platform unions stage 3: C declarations, constructors, inspection helpers, both conversion
// directions and ownership, executed under the address and undefined-behavior sanitizers with
// optimization off and on. Every case runs a real C host against generated bindings.
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { emitBoundary, type EmittedBoundary } from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from './fixture.ts';
import { wasm32Emscripten } from '@/src/backend/target.ts';
import { backendAvailable } from '../backend/backends.ts';
import { cNativeTarget, goNativeTarget } from './helpers.ts';

const roots: string[] = [];
afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const HOST_MODULE = `type HostError = [Broken(String), Rejected([Found(String), Missing])]
type Lookup := {}
impl Lookup {
    lookup :: (String) ={HostError}> [Found(String), Missing]
    fn lookup(key) { Missing }
    bytes :: ([Bytes(Vector(U8)), Empty]) => [Bytes(Vector(U8)), Empty]
    fn bytes(value) { value }
    pair :: ([Pair(String, String, Int), None]) => [Pair(String, String, Int), None]
    fn pair(value) { value }
    record :: ({first: String, id: Int, hit: [Found(String), Missing]}) => {first: String, id: Int, hit: [Found(String), Missing]}
    fn record(value) { value }
    nested :: ([Outer([Inner(String, Int), Nothing]), Bare(String)]) => [Outer([Inner(String, Int), Nothing]), Bare(String)]
    fn nested(value) { value }
    single :: ([Only(Int)]) => [Only(Int)]
    fn single(value) { value }
    colors :: ([Red, Green, Blue]) => [Red, Green, Blue]
    fn colors(value) { value }
    type Point := {name: String, x: Int}
    wrapped :: ([Wrap(Point, Int), Zero]) => [Wrap(Point, Int), Zero]
    fn wrapped(value) { value }
}

run_lookup :: (String) ={HostError}> [Found(String), Missing]
fn run_lookup(key) { Lookup.lookup(key) }
run_bytes :: ([Bytes(Vector(U8)), Empty]) => [Bytes(Vector(U8)), Empty]
fn run_bytes(value) { Lookup.bytes(value) }
run_pair :: ([Pair(String, String, Int), None]) => [Pair(String, String, Int), None]
fn run_pair(value) { Lookup.pair(value) }
run_record :: ({first: String, id: Int, hit: [Found(String), Missing]}) => {first: String, id: Int, hit: [Found(String), Missing]}
fn run_record(value) { Lookup.record(value) }
run_nested :: ([Outer([Inner(String, Int), Nothing]), Bare(String)]) => [Outer([Inner(String, Int), Nothing]), Bare(String)]
fn run_nested(value) { Lookup.nested(value) }
run_single :: ([Only(Int)]) => [Only(Int)]
fn run_single(value) { Lookup.single(value) }
run_colors :: ([Red, Green, Blue]) => [Red, Green, Blue]
fn run_colors(value) { Lookup.colors(value) }
run_wrapped :: ([Wrap(Lookup.Point, Int), Zero]) => [Wrap(Lookup.Point, Int), Zero]
fn run_wrapped(value) { Lookup.wrapped(value) }
`;

const NAMES = ['lookup', 'bytes', 'pair', 'record', 'nested', 'single', 'colors', 'wrapped'];

/** Emit the corpus for the C profile. */
function emitCorpus(
    optimize: boolean,
    profile: 'c-native' | 'emscripten-node' | 'wasm-browser' = 'c-native',
): EmittedBoundary {
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': HOST_MODULE },
        operations: NAMES.map((name) => ({
            module: '/Lookup.lm',
            name: `Lookup.${name}`,
            ownerId: 'fixture',
        })),
        exports: NAMES.map((name) => ({ name: `run_${name}` })),
        profile,
        target:
            profile === 'c-native'
                ? cNativeTarget
                : wasm32Emscripten(
                      'test',
                      profile === 'wasm-browser' ? 'emscripten-browser' : 'emscripten-node',
                  ),
    });
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation, n) => ({
                operation: operation.id,
                symbol: `host_h_${NAMES[n]}`,
            })),
            exports: fixture.exports.map((entry, n) => ({
                definition: entry.definition,
                symbol: `app_${NAMES[n]}`,
            })),
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
    return emitBoundary(checked.value, defaultBoundaryTargets, { optimization: { optimize } });
}

function stage(emitted: EmittedBoundary): string {
    const root = mkdtempSync(join(tmpdir(), 'boundary-c-unions-'));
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

/** The C type names of the unions and the record a boundary declares, found by their cases. */
function declaredTypes(header: string) {
    const unions = new Map<string, string>();
    for (const match of header.matchAll(
        /\/\* wire union ([0-9a-f]+) \*\/\n\/\* cases: ([^\n]*?) \*\//g,
    ))
        unions.set(match[2]!, `lm_u_${match[1]}`);
    const find = (cases: string): string => {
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
    return {
        inner: find('1=Inner, 2=Nothing'),
        outer: find('1=Bare, 2=Outer'),
        record: record('f_6669727374=first, f_686974=hit, f_6964=id'),
        point: record('f_6e616d65=name, f_78=x'),
    };
}

const HOST = (types: ReturnType<typeof declaredTypes>) => String.raw`
#include "bindings.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef ${types.record} Rec;
typedef ${types.point} Point;
typedef ${types.inner} InnerU;
typedef ${types.outer} OuterU;
#define INNER_CTOR(n) ${types.inner}_##n
#define INNER_GET(n) ${types.inner}__get_##n
#define OUTER_CTOR(n) ${types.outer}_##n
#define OUTER_GET(n) ${types.outer}__get_##n

static const char *g_case = "";
static int g_releases = 0;
static int is_case(const char *name) { return strcmp(g_case, name) == 0; }

/* Producer-owned storage. Releasing poisons and frees every chunk, so a consumer that kept a
   borrowed view past the release is caught by the sanitizers or by the content checks. */
typedef struct { unsigned char *chunks[4]; size_t sizes[4]; int count; } Pool;
static Pool *pool_new(lm_owner *owner) {
    Pool *pool = calloc(1, sizeof *pool);
    extern void pool_release(void *);
    owner->context = pool;
    owner->release = pool_release;
    return pool;
}
void pool_release(void *context) {
    Pool *pool = context;
    g_releases++;
    for (int i = 0; i < pool->count; i++) { memset(pool->chunks[i], 0xDD, pool->sizes[i]); free(pool->chunks[i]); }
    free(pool);
}
static lm_view pool_add(Pool *pool, const void *bytes, size_t length) {
    unsigned char *copy = malloc(length ? length : 1);
    if (length) memcpy(copy, bytes, length);
    pool->chunks[pool->count] = copy;
    pool->sizes[pool->count++] = length ? length : 1;
    return (lm_view){length ? copy : NULL, (uint64_t)length};
}
static lm_view pool_text(Pool *pool, const char *text) { return pool_add(pool, text, strlen(text)); }
static lm_view text(const char *value) { return (lm_view){(const uint8_t *)value, (uint64_t)strlen(value)}; }
static int view_is(lm_view view, const char *expected) {
    return view.length == strlen(expected) && (view.length == 0 || memcmp(view.data, expected, (size_t)view.length) == 0);
}
static const char HELLO[] = "h\xC3\xA9llo \xE2\x9C\x93"; /* héllo ✓ */

/* ---- hosted operations: the host is the producer ---- */
static lm_status h_lookup(void *context, lm_view a0, lm_h_lookup_outcome *out) {
    (void)context;
    *out = (lm_h_lookup_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    if (view_is(a0, "hit")) out->as.ok.value = lm_h_lookup_result_Found(pool_text(pool, HELLO));
    else if (is_case("inactive")) {
        out->as.ok.value = lm_h_lookup_result_Missing();
        /* Inactive storage is never inspected: garbage here must be ignored. */
        out->as.ok.value.as.c1.v0 = (lm_view){(const uint8_t *)1, 77};
    } else if (is_case("badtag0")) out->as.ok.value.tag = 0;
    else if (is_case("badtag99")) out->as.ok.value.tag = 99;
    else if (is_case("badutf")) { static const uint8_t bad[] = {0xC3, 0x28}; out->as.ok.value = lm_h_lookup_result_Found((lm_view){bad, 2}); }
    else if (is_case("nullview")) out->as.ok.value = lm_h_lookup_result_Found((lm_view){NULL, 3});
    else if (is_case("broken")) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1;
        out->as.declared.error.as.c1.v0 = pool_text(pool, "boom");
    } else if (is_case("reject")) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 2;
        out->as.declared.error.as.c2.v0 = lm_h_lookup_result_Found(pool_text(pool, HELLO));
    } else if (is_case("rejectmissing")) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 2;
        out->as.declared.error.as.c2.v0 = lm_h_lookup_result_Missing();
    } else if (is_case("rejectbad")) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 2;
        out->as.declared.error.as.c2.v0.tag = 0;
    } else if (is_case("rejectbadutf")) {
        static const uint8_t bad[] = {0xFF};
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 2;
        out->as.declared.error.as.c2.v0 = lm_h_lookup_result_Found((lm_view){bad, 1});
    } else out->as.ok.value = lm_h_lookup_result_Missing();
    return out->status;
}

static lm_status h_bytes(void *context, const lm_h_bytes_arg0 *a0, lm_h_bytes_outcome *out) {
    (void)context;
    *out = (lm_h_bytes_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    lm_view input;
    if (is_case("badbytes")) out->as.ok.value = lm_h_bytes_result_Bytes((lm_view){NULL, 4});
    else if (lm_h_bytes_arg0__get_Bytes(a0, &input)) {
        unsigned char *copy = malloc(input.length + 1);
        for (uint64_t i = 0; i < input.length; i++) copy[i] = (unsigned char)(input.data[i] + 1);
        copy[input.length] = 0x7F;
        out->as.ok.value = lm_h_bytes_result_Bytes(pool_add(pool, copy, (size_t)input.length + 1));
        free(copy);
    } else {
        assert(lm_h_bytes_arg0__is_Empty(a0));
        out->as.ok.value = lm_h_bytes_result_Empty();
    }
    return out->status;
}

static lm_status h_pair(void *context, const lm_h_pair_arg0 *a0, lm_h_pair_outcome *out) {
    (void)context;
    *out = (lm_h_pair_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    lm_view a, b; int64_t n;
    if (lm_h_pair_arg0__get_Pair(a0, &a, &b, &n)) {
        if (is_case("badsecond")) {
            static const uint8_t bad[] = {0xC3, 0x28};
            out->as.ok.value = lm_h_pair_result_Pair(pool_add(pool, a.data, (size_t)a.length), (lm_view){bad, 2}, n);
        } else out->as.ok.value = lm_h_pair_result_Pair(pool_add(pool, b.data, (size_t)b.length), pool_add(pool, a.data, (size_t)a.length), n + 1);
    } else {
        assert(lm_h_pair_arg0__is_None(a0));
        out->as.ok.value = lm_h_pair_result_None();
    }
    return out->status;
}

static lm_status h_record(void *context, const Rec *a0, lm_h_record_outcome *out) {
    (void)context;
    *out = (lm_h_record_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    Rec result;
    memset(&result, 0, sizeof result);
    result.f_6964 = a0->f_6964 + 1;
    result.f_6669727374 = pool_add(pool, a0->f_6669727374.data, (size_t)a0->f_6669727374.length);
    lm_view found;
    if (lm_lookup_result__get_Found(&a0->f_686974, &found)) result.f_686974 = lm_lookup_result_Missing();
    else result.f_686974 = lm_lookup_result_Found(pool_text(pool, HELLO));
    if (is_case("badrecord")) result.f_686974.tag = 0;
    out->as.ok.value = result;
    return out->status;
}

static lm_status h_nested(void *context, const lm_h_nested_arg0 *a0, lm_h_nested_outcome *out) {
    (void)context;
    *out = (lm_h_nested_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    InnerU inner; lm_view s; int64_t n; lm_view bare;
    if (OUTER_GET(Outer)(a0, &inner)) {
        if (INNER_GET(Inner)(&inner, &s, &n)) out->as.ok.value = OUTER_CTOR(Outer)(INNER_CTOR(Inner)(pool_add(pool, s.data, (size_t)s.length), n + 1));
        else out->as.ok.value = OUTER_CTOR(Bare)(pool_text(pool, "was nothing"));
    } else {
        assert(OUTER_GET(Bare)(a0, &bare));
        assert(view_is(bare, "bare"));
        out->as.ok.value = OUTER_CTOR(Outer)(INNER_CTOR(Nothing)());
    }
    return out->status;
}

static lm_status h_single(void *context, const lm_h_single_arg0 *a0, lm_h_single_outcome *out) {
    (void)context;
    *out = (lm_h_single_outcome){0};
    pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    int64_t n;
    assert(lm_h_single_arg0__get_Only(a0, &n));
    out->as.ok.value = lm_h_single_result_Only(n * 2);
    return out->status;
}

static lm_status h_colors(void *context, const lm_h_colors_arg0 *a0, lm_h_colors_outcome *out) {
    (void)context;
    *out = (lm_h_colors_outcome){0};
    pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    if (is_case("badcolor")) out->as.ok.value.tag = 4;
    else if (a0->tag == LM_H_COLORS_ARG0_TAG_Red) out->as.ok.value = lm_h_colors_result_Green();
    else if (lm_h_colors_arg0__is_Green(a0)) out->as.ok.value = lm_h_colors_result_Blue();
    else out->as.ok.value = lm_h_colors_result_Red();
    return out->status;
}

static lm_status h_wrapped(void *context, const lm_h_wrapped_arg0 *a0, lm_h_wrapped_outcome *out) {
    (void)context;
    *out = (lm_h_wrapped_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    Point point; int64_t n;
    if (lm_h_wrapped_arg0__get_Wrap(a0, &point, &n)) {
        point.f_6e616d65 = pool_add(pool, point.f_6e616d65.data, (size_t)point.f_6e616d65.length);
        point.f_78 += 1;
        out->as.ok.value = lm_h_wrapped_result_Wrap(point, n + 1);
    } else out->as.ok.value = lm_h_wrapped_result_Zero();
    return out->status;
}

static lm_instance *start(void) {
    lm_host host = {0};
    host.host_h_lookup = h_lookup;
    host.host_h_bytes = h_bytes;
    host.host_h_pair = h_pair;
    host.host_h_record = h_record;
    host.host_h_nested = h_nested;
    host.host_h_single = h_single;
    host.host_h_colors = h_colors;
    host.host_h_wrapped = h_wrapped;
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

int main(void) {
    int before;

    /* Constructors build values without any runtime; inactive storage is zero. */
    {
        lm_lookup_result found = lm_lookup_result_Found(text(HELLO));
        lm_lookup_result missing = lm_lookup_result_Missing();
        assert(found.tag == LM_LOOKUP_RESULT_TAG_Found && missing.tag == LM_LOOKUP_RESULT_TAG_Missing);
        assert(found.tag == 1 && missing.tag == 2); /* one-based, case-name order */
        assert(lm_lookup_result__is_Found(&found) && !lm_lookup_result__is_Missing(&found));
        assert(lm_lookup_result__is_Missing(&missing) && !lm_lookup_result__is_Found(&missing));
        assert(!lm_lookup_result__is_Found(NULL));
        lm_view view = {(const uint8_t *)"untouched", 9};
        assert(!lm_lookup_result__get_Found(&missing, &view));
        assert(view.length == 9 && view.data != NULL); /* a mismatch writes no output */
        assert(lm_lookup_result__get_Found(&found, &view) && view_is(view, HELLO));
        assert(lm_lookup_result__get_Missing(&missing));
        assert(missing.as.c1.v0.data == NULL && missing.as.c1.v0.length == 0);
    }

    /* A hosted union result survives the producer's release (string copied, then released). */
    {
        lm_instance *instance = start();
        lm_lookup_args args = {text("hit")};
        lm_lookup_outcome out = {0};
        g_case = ""; before = g_releases;
        assert(app_lookup(instance, &args, &out) == LM_STATUS_OK);
        assert(g_releases == before + 1); /* the host owner was released exactly once */
        lm_view view;
        assert(lm_lookup_result__get_Found(&out.as.ok.value, &view) && view_is(view, HELLO));
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_lookup_args args = {text("miss")};
        lm_lookup_outcome out = {0};
        g_case = ""; before = g_releases;
        assert(app_lookup(instance, &args, &out) == LM_STATUS_OK);
        assert(g_releases == before + 1);
        assert(lm_lookup_result__is_Missing(&out.as.ok.value));
        RELEASE(out);
        finish(instance);
    }
    /* Inactive payload storage with garbage is ignored in both directions. */
    {
        lm_instance *instance = start();
        lm_lookup_args args = {text("inactive")};
        lm_lookup_outcome out = {0};
        g_case = "inactive"; before = g_releases;
        assert(app_lookup(instance, &args, &out) == LM_STATUS_OK);
        assert(g_releases == before + 1);
        assert(lm_lookup_result__is_Missing(&out.as.ok.value));
        assert(out.as.ok.value.as.c1.v0.data == NULL); /* the program's own output is zeroed */
        RELEASE(out);
        finish(instance);
    }
    /* Invalid tags and malformed active payloads from the host are fatal invalid-value, and the
       host's output owner is released exactly once. */
    {
        const char *cases[] = {"badtag0", "badtag99", "badutf", "nullview", "rejectbad", "rejectbadutf"};
        for (size_t n = 0; n < sizeof cases / sizeof *cases; n++) {
            lm_instance *instance = start();
            lm_lookup_args args = {text("any")};
            lm_lookup_outcome out = {0};
            g_case = cases[n]; before = g_releases;
            lm_status status = app_lookup(instance, &args, &out);
            /* The reject cases arrive as declared errors, so those take the error-row path. */
            if (n >= 4) { /* host reports a declared error; its payload is invalid */ }
            EXPECT_FATAL(status, out, "invalid-value");
            assert(g_releases == before + 1);
            finish(instance);
        }
    }

    /* A real declared error beside a successful union result: the two tag domains differ.
       Broken is error case 1 and Rejected case 2, while Found is union case 1 and Missing 2. */
    {
        lm_instance *instance = start();
        lm_lookup_args args = {text("any")};
        lm_lookup_outcome out = {0};
        g_case = "broken"; before = g_releases;
        assert(app_lookup(instance, &args, &out) == LM_STATUS_DECLARED_ERROR);
        assert(g_releases == before + 1);
        assert(out.as.declared.error.tag == 1);
        assert(view_is(out.as.declared.error.as.c1.v0, "boom"));
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_lookup_args args = {text("any")};
        lm_lookup_outcome out = {0};
        g_case = "reject"; before = g_releases;
        assert(app_lookup(instance, &args, &out) == LM_STATUS_DECLARED_ERROR);
        assert(g_releases == before + 1);
        assert(out.as.declared.error.tag == 2);
        lm_view view;
        assert(lm_lookup_result__get_Found(&out.as.declared.error.as.c2.v0, &view) && view_is(view, HELLO));
        RELEASE(out);
        finish(instance);
    }
    {
        /* Error tag 2 carrying union tag 2 (Missing): neither domain is confused with the other. */
        lm_instance *instance = start();
        lm_lookup_args args = {text("any")};
        lm_lookup_outcome out = {0};
        g_case = "rejectmissing"; before = g_releases;
        assert(app_lookup(instance, &args, &out) == LM_STATUS_DECLARED_ERROR);
        assert(g_releases == before + 1);
        assert(out.as.declared.error.tag == 2);
        assert(lm_lookup_result__is_Missing(&out.as.declared.error.as.c2.v0));
        RELEASE(out);
        finish(instance);
    }

    /* Bytes inside a union: copied across the call, independent of both owners. */
    {
        lm_instance *instance = start();
        unsigned char *input = malloc(3);
        input[0] = 0x00; input[1] = 0xFF; input[2] = 0x10;
        lm_bytes_args args = {lm_bytes_arg0_Bytes((lm_view){input, 3})};
        lm_bytes_outcome out = {0};
        g_case = ""; before = g_releases;
        assert(app_bytes(instance, &args, &out) == LM_STATUS_OK);
        memset(input, 0xEE, 3); free(input); /* the host's input was only borrowed for the call */
        assert(g_releases == before + 1);
        lm_view view;
        assert(lm_bytes_result__get_Bytes(&out.as.ok.value, &view));
        assert(view.length == 4 && view.data[0] == 0x01 && view.data[1] == 0x00 && view.data[2] == 0x11 && view.data[3] == 0x7F);
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_bytes_args args = {lm_bytes_arg0_Empty()};
        lm_bytes_outcome out = {0};
        assert(app_bytes(instance, &args, &out) == LM_STATUS_OK);
        assert(lm_bytes_result__is_Empty(&out.as.ok.value));
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_bytes_args args = {lm_bytes_arg0_Bytes((lm_view){NULL, 0})};
        lm_bytes_outcome out = {0};
        assert(app_bytes(instance, &args, &out) == LM_STATUS_OK);
        lm_view view;
        assert(lm_bytes_result__get_Bytes(&out.as.ok.value, &view) && view.length == 1 && view.data[0] == 0x7F);
        RELEASE(out);
        finish(instance);
    }
    {
        /* A malformed active payload in an export argument is rejected before the host runs. */
        lm_instance *instance = start();
        lm_bytes_args args = {lm_bytes_arg0_Bytes((lm_view){NULL, 4})};
        lm_bytes_outcome out = {0};
        before = g_releases;
        EXPECT_FATAL(app_bytes(instance, &args, &out), out, "invalid-value");
        assert(g_releases == before);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_bytes_args args = {lm_bytes_arg0_Bytes((lm_view){(const uint8_t *)"abc", 3})};
        lm_bytes_outcome out = {0};
        g_case = "badbytes"; before = g_releases;
        EXPECT_FATAL(app_bytes(instance, &args, &out), out, "invalid-value");
        assert(g_releases == before + 1);
        finish(instance);
    }

    /* Several positional payloads: order preserved, partial copies cleaned up on failure. */
    {
        lm_instance *instance = start();
        lm_pair_args args = {lm_pair_arg0_Pair(text("ab"), text("cd"), 5)};
        lm_pair_outcome out = {0};
        g_case = ""; before = g_releases;
        assert(app_pair(instance, &args, &out) == LM_STATUS_OK);
        assert(g_releases == before + 1);
        lm_view a, b; int64_t n;
        assert(lm_pair_result__get_Pair(&out.as.ok.value, &a, &b, &n));
        assert(view_is(a, "cd") && view_is(b, "ab") && n == 6);
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_pair_args args = {lm_pair_arg0_None()};
        lm_pair_outcome out = {0};
        assert(app_pair(instance, &args, &out) == LM_STATUS_OK);
        assert(lm_pair_result__is_None(&out.as.ok.value));
        RELEASE(out);
        finish(instance);
    }
    {
        static const uint8_t bad[] = {0xC3, 0x28};
        lm_instance *instance = start();
        lm_pair_args args = {lm_pair_arg0_Pair(text("fine"), (lm_view){bad, 2}, 1)};
        lm_pair_outcome out = {0};
        before = g_releases;
        EXPECT_FATAL(app_pair(instance, &args, &out), out, "invalid-value");
        assert(g_releases == before);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_pair_args args = {lm_pair_arg0_Pair(text("ab"), text("cd"), 5)};
        lm_pair_outcome out = {0};
        g_case = "badsecond"; before = g_releases;
        EXPECT_FATAL(app_pair(instance, &args, &out), out, "invalid-value");
        assert(g_releases == before + 1);
        finish(instance);
    }

    /* A union inside a record, in both directions. */
    {
        lm_instance *instance = start();
        Rec record;
        memset(&record, 0, sizeof record);
        record.f_6964 = 41;
        record.f_6669727374 = text("first");
        record.f_686974 = lm_lookup_result_Found(text("x"));
        lm_record_args args = {record};
        lm_record_outcome out = {0};
        g_case = ""; before = g_releases;
        assert(app_record(instance, &args, &out) == LM_STATUS_OK);
        assert(g_releases == before + 1);
        assert(out.as.ok.value.f_6964 == 42 && lm_lookup_result__is_Missing(&out.as.ok.value.f_686974));
        assert(view_is(out.as.ok.value.f_6669727374, "first"));
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        Rec record;
        memset(&record, 0, sizeof record);
        record.f_686974 = lm_lookup_result_Missing();
        lm_record_args args = {record};
        lm_record_outcome out = {0};
        assert(app_record(instance, &args, &out) == LM_STATUS_OK);
        lm_view view;
        assert(lm_lookup_result__get_Found(&out.as.ok.value.f_686974, &view) && view_is(view, HELLO));
        RELEASE(out);
        finish(instance);
    }
    {
        /* The record's string field is copied before its union field is found invalid: the
           partial copy is released and the instance stays consistent. */
        lm_instance *instance = start();
        Rec record;
        memset(&record, 0, sizeof record);
        record.f_6669727374 = text("first");
        record.f_686974.tag = 7;
        lm_record_args args = {record};
        lm_record_outcome out = {0};
        EXPECT_FATAL(app_record(instance, &args, &out), out, "invalid-value");
        finish(instance);
    }
    {
        /* The host returns a record whose union field is invalid (after a valid string). */
        lm_instance *instance = start();
        Rec record;
        memset(&record, 0, sizeof record);
        record.f_6669727374 = text("first");
        record.f_686974 = lm_lookup_result_Missing();
        lm_record_args args = {record};
        lm_record_outcome out = {0};
        g_case = "badrecord"; before = g_releases;
        EXPECT_FATAL(app_record(instance, &args, &out), out, "invalid-value");
        assert(g_releases == before + 1);
        finish(instance);
    }

    /* Nested unions with multiple payloads. */
    {
        lm_instance *instance = start();
        lm_nested_args args = {OUTER_CTOR(Outer)(INNER_CTOR(Inner)(text("deep"), 7))};
        lm_nested_outcome out = {0};
        g_case = ""; before = g_releases;
        assert(app_nested(instance, &args, &out) == LM_STATUS_OK);
        assert(g_releases == before + 1);
        InnerU inner; lm_view s; int64_t n;
        assert(OUTER_GET(Outer)(&out.as.ok.value, &inner));
        assert(INNER_GET(Inner)(&inner, &s, &n) && view_is(s, "deep") && n == 8);
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_nested_args args = {OUTER_CTOR(Outer)(INNER_CTOR(Nothing)())};
        lm_nested_outcome out = {0};
        assert(app_nested(instance, &args, &out) == LM_STATUS_OK);
        lm_view s;
        assert(OUTER_GET(Bare)(&out.as.ok.value, &s) && view_is(s, "was nothing"));
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_nested_args args = {OUTER_CTOR(Bare)(text("bare"))};
        lm_nested_outcome out = {0};
        assert(app_nested(instance, &args, &out) == LM_STATUS_OK);
        InnerU inner;
        assert(OUTER_GET(Outer)(&out.as.ok.value, &inner) && INNER_GET(Nothing)(&inner));
        RELEASE(out);
        finish(instance);
    }
    {
        /* The outer case is valid but its nested union has an unknown tag. */
        lm_instance *instance = start();
        InnerU inner = INNER_CTOR(Nothing)();
        inner.tag = 0;
        lm_nested_args args = {OUTER_CTOR(Outer)(inner)};
        lm_nested_outcome out = {0};
        EXPECT_FATAL(app_nested(instance, &args, &out), out, "invalid-value");
        finish(instance);
    }

    /* A single-case union and an all-nullary union. */
    {
        lm_instance *instance = start();
        lm_single_args args = {lm_single_arg0_Only(21)};
        lm_single_outcome out = {0};
        assert(app_single(instance, &args, &out) == LM_STATUS_OK);
        int64_t n;
        assert(lm_single_result__get_Only(&out.as.ok.value, &n) && n == 42);
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_colors_args args = {lm_colors_arg0_Red()};
        lm_colors_outcome out = {0};
        g_case = "";
        assert(app_colors(instance, &args, &out) == LM_STATUS_OK);
        assert(out.as.ok.value.tag == LM_COLORS_RESULT_TAG_Green);
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_colors_args args = {lm_colors_arg0_Green()};
        lm_colors_outcome out = {0};
        assert(app_colors(instance, &args, &out) == LM_STATUS_OK);
        assert(lm_colors_result__is_Blue(&out.as.ok.value));
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_colors_args args = {lm_colors_arg0_Blue()};
        lm_colors_outcome out = {0};
        assert(app_colors(instance, &args, &out) == LM_STATUS_OK);
        assert(lm_colors_result__is_Red(&out.as.ok.value));
        RELEASE(out);
        finish(instance);
    }
    {
        const uint32_t tags[] = {0u, 4u, 0xFFFFFFFFu};
        for (size_t n = 0; n < sizeof tags / sizeof *tags; n++) {
            lm_instance *instance = start();
            lm_colors_arg0 color = lm_colors_arg0_Red();
            color.tag = tags[n];
            lm_colors_args args = {color};
            lm_colors_outcome out = {0};
            before = g_releases;
            EXPECT_FATAL(app_colors(instance, &args, &out), out, "invalid-value");
            assert(g_releases == before);
            finish(instance);
        }
        lm_instance *instance = start();
        lm_colors_args args = {lm_colors_arg0_Red()};
        lm_colors_outcome out = {0};
        g_case = "badcolor"; before = g_releases;
        EXPECT_FATAL(app_colors(instance, &args, &out), out, "invalid-value");
        assert(g_releases == before + 1);
        finish(instance);
    }
    /* A nominal record payload (the transparent nominal-record wire form) next to a plain item. */
    {
        lm_instance *instance = start();
        Point point = {text("pt"), 9};
        lm_wrapped_args args = {lm_wrapped_arg0_Wrap(point, 3)};
        lm_wrapped_outcome out = {0};
        before = g_releases;
        assert(app_wrapped(instance, &args, &out) == LM_STATUS_OK);
        assert(g_releases == before + 1);
        int64_t n;
        assert(lm_wrapped_result__get_Wrap(&out.as.ok.value, &point, &n));
        assert(view_is(point.f_6e616d65, "pt") && point.f_78 == 10 && n == 4);
        RELEASE(out);
        finish(instance);
    }
    {
        lm_instance *instance = start();
        lm_wrapped_args args = {lm_wrapped_arg0_Zero()};
        lm_wrapped_outcome out = {0};
        assert(app_wrapped(instance, &args, &out) == LM_STATUS_OK);
        assert(lm_wrapped_result__is_Zero(&out.as.ok.value));
        RELEASE(out);
        finish(instance);
    }
    {
        static const uint8_t bad[] = {0xFF};
        lm_instance *instance = start();
        Point point = {(lm_view){bad, 1}, 9};
        lm_wrapped_args args = {lm_wrapped_arg0_Wrap(point, 3)};
        lm_wrapped_outcome out = {0};
        EXPECT_FATAL(app_wrapped(instance, &args, &out), out, "invalid-value");
        finish(instance);
    }
    puts("OK");
    return 0;
}
`;

describe('C structural unions: generated header', () => {
    it('declares unions in dependency order with constructors, inspectors and aliases', () => {
        const emitted = emitCorpus(true);
        const header = emitted.files.find((f) => f.path === 'generated/bindings.h')!.text;
        const types = declaredTypes(header);
        // Nested unions and the record that contains one precede their users.
        expect(header.indexOf(types.inner)).toBeLessThan(header.indexOf(types.outer));
        expect(header).toContain(
            `static inline ${types.outer} ${types.outer}_Outer(${types.inner} v0)`,
        );
        expect(header).toContain('static inline bool ' + `${types.inner}__is_Nothing`);
        expect(header).toContain(
            `${types.inner}__get_Inner(const ${types.inner} *value, lm_view *out0, int64_t *out1)`,
        );
        expect(header).toContain('typedef ' + types.outer + ' lm_nested_arg0;');
        expect(header).toContain('#define lm_nested_arg0_Outer ' + types.outer + '_Outer');
        expect(header).toContain('uint8_t reserved;');
    });
});

describe('C structural unions: other profiles generated from C', () => {
    it('emscripten-node and wasm-browser publish the same union API and conversions as c-native', () => {
        const native = emitCorpus(true);
        for (const profile of ['emscripten-node', 'wasm-browser'] as const) {
            const emitted = emitCorpus(true, profile);
            expect(emitted.profile).toBe(profile);
            const text = (e: EmittedBoundary, path: string) =>
                e.files.find((f) => f.path === path)!.text;
            // The public API does not depend on the target; the conversions are target-specific
            // C (wasm32 layouts differ) but are generated by the same lowerer.
            expect(text(emitted, 'generated/bindings.h')).toBe(
                text(native, 'generated/bindings.h'),
            );
            expect(text(emitted, 'generated/program.c')).toMatch(
                /int lm_from_wire_[0-9a-f]+\(lm_u_/,
            );
            expect(text(emitted, 'generated/program.c')).toMatch(
                /int lm_to_wire_[0-9a-f]+\(.*lm_u_/,
            );
        }
    });
});

describe('C structural unions: conformance under sanitizers', () => {
    for (const optimize of [false, true])
        it(`converts unions in both directions (optimized=${optimize})`, () => {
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
