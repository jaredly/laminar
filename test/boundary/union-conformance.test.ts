// Platform unions stage 6: one small corpus, one transcript, six profiles.
//
// A real host for each profile (a C program, a Go program, a TypeScript driver, and the C and
// JavaScript hosts of the two Emscripten profiles) builds the same Laminar module through the
// artifact assembler and runs the same script: `Found("héllo ✓")` and `Missing()` built through
// the generated constructors and inspected through the generated helpers, union parameters and
// results in both directions (the host supplies a hosted union result, and the exported wrapper
// takes and returns a union), a union nested in a union, a multi-payload case, byte payloads
// copied across the call, and a union carried inside a checked-error payload beside a real
// declared error (whose case numbers collide with the union's on purpose). Each host prints the
// same transcript, which is compared against one expected text, so the six profiles are compared
// with one another and not merely each with itself.
//
// Browser profiles have no executable: `ts-browser` imports the built ES module and `wasm-browser`
// instantiates the Emscripten module and asks it for the transcript, which is the repository's
// existing browser conformance harness (built products driven in-process, no browser).
//
// A profile whose toolchain is missing is skipped with a visible warning and a test title that
// says UNAVAILABLE; a skip never counts as parity. Set LAMINAR_REQUIRE_UNION_CONFORMANCE=1 (the
// dedicated CI job) to turn a missing toolchain into a failure. The native profiles (C, Go and
// the Emscripten pair) run with the Laminar optimizer off and on; C also runs under the address
// and undefined-behavior sanitizers with the matching C optimization level.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
const required = !!process.env.LAMINAR_REQUIRE_UNION_CONFORMANCE;
for (const [profile, reason] of Object.entries(unavailable)) {
    if (required)
        throw Error(`LAMINAR_REQUIRE_UNION_CONFORMANCE: ${profile} is unavailable (${reason})`);
    console.warn(
        `[union-conformance] SKIPPED ${profile}: ${reason}. A skipped profile is not parity.`,
    );
}

// ---------------------------------------------------------------------------------------------
// The corpus.

const CORPUS = `type HostError = [Broken(String), Rejected([Found(String), Missing])]
type Lookup := {}
impl Lookup {
    lookup :: (String) ={HostError}> [Found(String), Missing]
    fn lookup(key) { Missing }
    swap :: ([Found(String), Missing]) => [Found(String), Missing]
    fn swap(value) { value }
    bytes :: ([Bytes(Vector(U8)), Empty]) => [Bytes(Vector(U8)), Empty]
    fn bytes(value) { value }
    pair :: ([Pair(String, String, Int), None]) => [Pair(String, String, Int), None]
    fn pair(value) { value }
    nested :: ([Outer([Inner(String, Int), Nothing]), Bare(String)]) => [Outer([Inner(String, Int), Nothing]), Bare(String)]
    fn nested(value) { value }
}

appCaught :: (String) => [Found(String), Missing]
fn appCaught(key) {
    try { Lookup.lookup(key) } catch {
        Broken(message) -> Found(message)
        Rejected(value) -> value
    }
}
appSwap :: ([Found(String), Missing]) => [Found(String), Missing]
fn appSwap(value) { Lookup.swap(value) }
appBytes :: ([Bytes(Vector(U8)), Empty]) => [Bytes(Vector(U8)), Empty]
fn appBytes(value) { Lookup.bytes(value) }
appPair :: ([Pair(String, String, Int), None]) => [Pair(String, String, Int), None]
fn appPair(value) { Lookup.pair(value) }
appNested :: ([Outer([Inner(String, Int), Nothing]), Bare(String)]) => [Outer([Inner(String, Int), Nothing]), Bare(String)]
fn appNested(value) { Lookup.nested(value) }
`;

const HOSTED = ['lookup', 'swap', 'bytes', 'pair', 'nested'];
const EXPORTED = ['caught', 'swap', 'bytes', 'pair', 'nested'];
const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

/** The script every host runs, and the one transcript every profile must print. */
const EXPECTED = [
    'caught hit -> Found(héllo ✓)',
    'caught broken -> Found(boom)',
    'caught reject -> Found(héllo ✓)',
    'caught rejectmissing -> Missing',
    'swap Found(héllo ✓) -> Found(héllo ✓!)',
    'swap Missing -> Found(héllo ✓)',
    'bytes Bytes(00ff10) -> Bytes(0100117f)',
    'bytes Empty -> Empty',
    'bytes input clobbered after the call: result intact',
    'pair Pair(ab, cd, 5) -> Pair(cd, ab, 6)',
    'pair None -> None',
    'nested Outer(Inner(deep, 1)) -> Outer(Inner(deep, 2))',
    'nested Outer(Nothing) -> Bare(was nothing)',
    'nested Bare(bare) -> Outer(Nothing)',
    'discriminators: union Found Missing, error Broken Rejected',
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
    }[profile]();
    const assembly = {
        'c-native': { sources: ['host/c/main.c'] },
        'emscripten-node': { sources: ['host/c/main.c'] },
        'go-native': { module: 'host/go' },
        'ts-node': { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
        'ts-browser': { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
        'wasm-browser': { sources: ['host/c/wasm.c'], module: 'host/js', entry: 'index.js' },
    }[profile];
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': CORPUS },
        operations: HOSTED.map((name) => ({
            module: '/Lookup.lm',
            name: `Lookup.${name}`,
            ownerId: 'fixture',
        })),
        exports: EXPORTED.map((name) => ({ name: `app${pascal(name)}` })),
        profile,
        target,
        assembly: { root: '/assembly', profile, declaration: assembly },
    });
    const hosted = (name: string) =>
        profile === 'c-native' || profile === 'emscripten-node' || profile === 'wasm-browser'
            ? `host_h_${name}`
            : profile === 'go-native'
              ? `Op${pascal(name)}`
              : `host${pascal(name)}`;
    const exported = (name: string) =>
        profile === 'c-native' || profile === 'emscripten-node' || profile === 'wasm-browser'
            ? `app_${name}`
            : profile === 'go-native'
              ? `Run${pascal(name)}`
              : `app${pascal(name)}`;
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation, n) => ({
                operation: operation.id,
                symbol: hosted(HOSTED[n]!),
            })),
            exports: fixture.exports.map((entry, n) => ({
                definition: entry.definition,
                symbol: exported(EXPORTED[n]!),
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

/** Fingerprint-based names of the nested union, found by its case list in the generated code. */
const cInner = (header: string): string => {
    for (const match of header.matchAll(
        /\/\* wire union ([0-9a-f]+) \*\/\n\/\* cases: ([^\n]*?) \*\//g,
    ))
        if (match[2] === '1=Inner, 2=Nothing') return `lm_u_${match[1]}`;
    throw Error('no Inner/Nothing union in the C header');
};
const goInner = (source: string): string => {
    for (const match of source.matchAll(/\/\/ wire union ([0-9a-f]+)\n\/\/ cases: ([^\n]*)\n/g))
        if (match[2] === '1=Inner, 2=Nothing') return `LmU_${match[1]}`;
    throw Error('no Inner/Nothing union in the Go bindings');
};
const goLookupError = (source: string): string => {
    const match = /type LmOpLookupOutcome = Outcome\[\w+, (\w+)\]/.exec(source);
    if (!match) throw Error('no lookup outcome in the Go bindings');
    return match[1]!;
};
const tsInner = (source: string): string => {
    for (const match of source.matchAll(
        /\/\*\* Wire union [0-9a-f]+: ([^*]*?)\. \*\/\nexport type (LmU_[0-9a-f]+) =/g,
    ))
        if (match[1] === 'Inner | Nothing') return match[2]!;
    throw Error('no Inner/Nothing union in the TypeScript bindings');
};

// ---------------------------------------------------------------------------------------------
// Hosts. Each prints (or returns) EXPECTED.

/** The C host, shared by c-native, emscripten-node and wasm-browser (the latter via wasm.c). */
const C_CORPUS = (inner: string) => String.raw`
#include "bindings.h"
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define CHECK(condition) do { if (!(condition)) { fprintf(stderr, "check failed: %s (line %d)\n", #condition, __LINE__); abort(); } } while (0)
#define RELEASE(out) do { if ((out).owner.release) (out).owner.release((out).owner.context); } while (0)

typedef ${inner} InnerU;
#define INNER_CTOR(n) ${inner}_##n
#define INNER_GET(n) ${inner}__get_##n
#define INNER_IS(n) ${inner}__is_##n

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
#define VIEW(view) (int)(view).length, (const char *)(view).data

static const char HELLO[] = "h\xC3\xA9llo \xE2\x9C\x93"; /* héllo ✓ */
static lm_view text(const char *value) { return (lm_view){(const uint8_t *)value, (uint64_t)strlen(value)}; }
static int view_is(lm_view view, const char *expected) {
    return view.length == strlen(expected) && (view.length == 0 || memcmp(view.data, expected, (size_t)view.length) == 0);
}

/* Producer-owned storage. Releasing poisons and frees every chunk, so a consumer that kept a
   borrowed view past the release would read 0xDD bytes; each call must release exactly once. */
typedef struct { unsigned char *chunks[4]; size_t sizes[4]; int count; } Pool;
static int g_owners, g_releases;
static void pool_release(void *context) {
    Pool *pool = context;
    g_releases++;
    for (int i = 0; i < pool->count; i++) { memset(pool->chunks[i], 0xDD, pool->sizes[i]); free(pool->chunks[i]); }
    free(pool);
}
static Pool *pool_new(lm_owner *owner) {
    Pool *pool = calloc(1, sizeof *pool);
    g_owners++;
    owner->context = pool;
    owner->release = pool_release;
    return pool;
}
static lm_view pool_add(Pool *pool, const void *bytes, size_t length) {
    unsigned char *copy = malloc(length ? length : 1);
    if (length) memcpy(copy, bytes, length);
    pool->chunks[pool->count] = copy;
    pool->sizes[pool->count++] = length ? length : 1;
    return (lm_view){length ? copy : NULL, (uint64_t)length};
}
static lm_view pool_text(Pool *pool, const char *value) { return pool_add(pool, value, strlen(value)); }

/* ---- hosted operations: the host is the producer ---- */
static lm_status h_lookup(void *context, lm_view key, lm_h_lookup_outcome *out) {
    (void)context;
    *out = (lm_h_lookup_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    if (view_is(key, "hit")) out->as.ok.value = lm_h_lookup_result_Found(pool_text(pool, HELLO));
    else if (view_is(key, "broken")) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1; /* Broken: error cases are one-based, by name */
        out->as.declared.error.as.c1.v0 = pool_text(pool, "boom");
    } else if (view_is(key, "reject")) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 2; /* Rejected carries a union; Found is union case 1 */
        out->as.declared.error.as.c2.v0 = lm_h_lookup_result_Found(pool_text(pool, HELLO));
    } else if (view_is(key, "rejectmissing")) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 2;
        out->as.declared.error.as.c2.v0 = lm_h_lookup_result_Missing();
    } else out->as.ok.value = lm_h_lookup_result_Missing();
    return out->status;
}

static lm_status h_swap(void *context, const lm_h_swap_arg0 *a0, lm_h_swap_outcome *out) {
    (void)context;
    *out = (lm_h_swap_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    lm_view found;
    if (lm_h_swap_arg0__get_Found(a0, &found)) {
        char *longer = malloc((size_t)found.length + 2);
        memcpy(longer, found.data, (size_t)found.length);
        longer[found.length] = '!';
        longer[found.length + 1] = 0;
        out->as.ok.value = lm_h_swap_result_Found(pool_text(pool, longer));
        free(longer);
    } else {
        CHECK(lm_h_swap_arg0__is_Missing(a0));
        out->as.ok.value = lm_h_swap_result_Found(pool_text(pool, HELLO));
    }
    return out->status;
}

static lm_status h_bytes(void *context, const lm_h_bytes_arg0 *a0, lm_h_bytes_outcome *out) {
    (void)context;
    *out = (lm_h_bytes_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    lm_view input;
    if (lm_h_bytes_arg0__get_Bytes(a0, &input)) {
        unsigned char *copy = malloc((size_t)input.length + 1);
        for (uint64_t i = 0; i < input.length; i++) copy[i] = (unsigned char)(input.data[i] + 1);
        copy[input.length] = 0x7F;
        out->as.ok.value = lm_h_bytes_result_Bytes(pool_add(pool, copy, (size_t)input.length + 1));
        free(copy);
    } else {
        CHECK(lm_h_bytes_arg0__is_Empty(a0));
        out->as.ok.value = lm_h_bytes_result_Empty();
    }
    return out->status;
}

static lm_status h_pair(void *context, const lm_h_pair_arg0 *a0, lm_h_pair_outcome *out) {
    (void)context;
    *out = (lm_h_pair_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    lm_view a, b;
    int64_t n;
    if (lm_h_pair_arg0__get_Pair(a0, &a, &b, &n))
        out->as.ok.value = lm_h_pair_result_Pair(pool_add(pool, b.data, (size_t)b.length), pool_add(pool, a.data, (size_t)a.length), n + 1);
    else {
        CHECK(lm_h_pair_arg0__is_None(a0));
        out->as.ok.value = lm_h_pair_result_None();
    }
    return out->status;
}

static lm_status h_nested(void *context, const lm_h_nested_arg0 *a0, lm_h_nested_outcome *out) {
    (void)context;
    *out = (lm_h_nested_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    InnerU in;
    lm_view s, bare;
    int64_t n;
    if (lm_h_nested_arg0__get_Outer(a0, &in)) {
        if (INNER_GET(Inner)(&in, &s, &n))
            out->as.ok.value = lm_h_nested_result_Outer(INNER_CTOR(Inner)(pool_add(pool, s.data, (size_t)s.length), n + 1));
        else out->as.ok.value = lm_h_nested_result_Bare(pool_text(pool, "was nothing"));
    } else {
        CHECK(lm_h_nested_arg0__get_Bare(a0, &bare) && view_is(bare, "bare"));
        out->as.ok.value = lm_h_nested_result_Outer(INNER_CTOR(Nothing)());
    }
    return out->status;
}

static lm_instance *start(void) {
    lm_host host = {0};
    host.host_h_lookup = h_lookup;
    host.host_h_swap = h_swap;
    host.host_h_bytes = h_bytes;
    host.host_h_pair = h_pair;
    host.host_h_nested = h_nested;
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    CHECK(lm_create(&host, &instance, &failure) == LM_STATUS_OK);
    return instance;
}
static void finish(lm_instance *instance) { CHECK(lm_destroy(instance) == LM_STATUS_OK); }

/* ---- inspection through the generated helpers ---- */
#define SHOW_LOOKUP(P, value) do { \
    lm_view shown; \
    if (P##__get_Found(&(value), &shown)) say("Found(%.*s)", VIEW(shown)); \
    else { CHECK(P##__is_Missing(&(value))); say("Missing"); } } while (0)

static void show_inner(const InnerU *value) {
    lm_view s;
    int64_t n;
    if (INNER_GET(Inner)(value, &s, &n)) say("Inner(%.*s, %lld)", VIEW(s), (long long)n);
    else { CHECK(INNER_IS(Nothing)(value)); say("Nothing"); }
}
static void show_nested(const lm_nested_result *value) {
    InnerU in;
    lm_view bare;
    if (lm_nested_result__get_Outer(value, &in)) { say("Outer("); show_inner(&in); say(")"); }
    else { CHECK(lm_nested_result__get_Bare(value, &bare)); say("Bare(%.*s)", VIEW(bare)); }
}

static void caught(const char *key) {
    lm_instance *instance = start();
    lm_caught_args args = {text(key)};
    lm_caught_outcome out = {0};
    CHECK(app_caught(instance, &args, &out) == LM_STATUS_OK);
    say("caught %s -> ", key);
    SHOW_LOOKUP(lm_caught_result, out.as.ok.value);
    say("\n");
    RELEASE(out);
    finish(instance);
}

static void swap(lm_swap_arg0 value, const char *label) {
    lm_instance *instance = start();
    lm_swap_args args = {value};
    lm_swap_outcome out = {0};
    CHECK(app_swap(instance, &args, &out) == LM_STATUS_OK);
    say("swap %s -> ", label);
    SHOW_LOOKUP(lm_swap_result, out.as.ok.value);
    say("\n");
    RELEASE(out);
    finish(instance);
}

static void bytes_case(void) {
    lm_instance *instance = start();
    unsigned char *input = malloc(3);
    input[0] = 0x00; input[1] = 0xFF; input[2] = 0x10;
    lm_bytes_args args = {lm_bytes_arg0_Bytes((lm_view){input, 3})};
    lm_bytes_outcome out = {0};
    CHECK(app_bytes(instance, &args, &out) == LM_STATUS_OK);
    memset(input, 0xEE, 3); /* the input was only borrowed for the call */
    free(input);
    lm_view view;
    CHECK(lm_bytes_result__get_Bytes(&out.as.ok.value, &view));
    say("bytes Bytes(00ff10) -> Bytes(");
    for (uint64_t i = 0; i < view.length; i++) say("%02x", (unsigned)view.data[i]);
    say(")\n");
    RELEASE(out);
    finish(instance);

    instance = start();
    lm_bytes_args empty = {lm_bytes_arg0_Empty()};
    lm_bytes_outcome empty_out = {0};
    CHECK(app_bytes(instance, &empty, &empty_out) == LM_STATUS_OK);
    CHECK(lm_bytes_result__is_Empty(&empty_out.as.ok.value));
    say("bytes Empty -> Empty\n");
    RELEASE(empty_out);
    finish(instance);
    say("bytes input clobbered after the call: result intact\n");
}

static void pair_case(void) {
    lm_instance *instance = start();
    lm_pair_args args = {lm_pair_arg0_Pair(text("ab"), text("cd"), 5)};
    lm_pair_outcome out = {0};
    CHECK(app_pair(instance, &args, &out) == LM_STATUS_OK);
    lm_view a, b;
    int64_t n;
    CHECK(lm_pair_result__get_Pair(&out.as.ok.value, &a, &b, &n));
    say("pair Pair(ab, cd, 5) -> Pair(%.*s, %.*s, %lld)\n", VIEW(a), VIEW(b), (long long)n);
    RELEASE(out);
    finish(instance);

    instance = start();
    lm_pair_args none = {lm_pair_arg0_None()};
    lm_pair_outcome none_out = {0};
    CHECK(app_pair(instance, &none, &none_out) == LM_STATUS_OK);
    CHECK(lm_pair_result__is_None(&none_out.as.ok.value));
    say("pair None -> None\n");
    RELEASE(none_out);
    finish(instance);
}

static void nested(lm_nested_arg0 value, const char *label) {
    lm_instance *instance = start();
    lm_nested_args args = {value};
    lm_nested_outcome out = {0};
    CHECK(app_nested(instance, &args, &out) == LM_STATUS_OK);
    say("nested %s -> ", label);
    show_nested(&out.as.ok.value);
    say("\n");
    RELEASE(out);
    finish(instance);
}

static int corpus(void) {
    used = 0;
    transcript[0] = 0;
    g_owners = g_releases = 0;

    /* Constructors need no runtime and set the one-based, case-name-ordered discriminators. */
    lm_caught_result found = lm_caught_result_Found(text(HELLO));
    lm_caught_result missing = lm_caught_result_Missing();
    CHECK(found.tag == LM_CAUGHT_RESULT_TAG_Found && missing.tag == LM_CAUGHT_RESULT_TAG_Missing);
    CHECK(found.tag == 1 && missing.tag == 2);
    CHECK(lm_caught_result__is_Found(&found) && lm_caught_result__is_Missing(&missing));

    caught("hit"); caught("broken"); caught("reject"); caught("rejectmissing");
    swap(lm_swap_arg0_Found(text(HELLO)), "Found(h\xC3\xA9llo \xE2\x9C\x93)");
    swap(lm_swap_arg0_Missing(), "Missing");
    bytes_case();
    pair_case();
    nested(lm_nested_arg0_Outer(INNER_CTOR(Inner)(text("deep"), 1)), "Outer(Inner(deep, 1))");
    nested(lm_nested_arg0_Outer(INNER_CTOR(Nothing)()), "Outer(Nothing)");
    nested(lm_nested_arg0_Bare(text("bare")), "Bare(bare)");

    /* The error tag domain (Broken 1, Rejected 2) is not the union's (Found 1, Missing 2). */
    say("discriminators: union Found Missing, error Broken Rejected\n");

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

const GO_MAIN = (inner: string, lookupError: string) => String.raw`
package main

import (
	"fmt"
	"os"
	"strings"

	"host/laminar_generated/bindings"
)

type InnerU = bindings.${inner}
type LookupErr = bindings.${lookupError}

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
	received []byte
	given    []byte
}

func (h *host) OpLookup(key string) bindings.LmOpLookupOutcome {
	ok := func(v bindings.LmOpLookupResult) bindings.LmOpLookupOutcome {
		return bindings.LmOpLookupOutcome{Status: bindings.StatusOk, Value: v}
	}
	declared := func(e LookupErr) bindings.LmOpLookupOutcome {
		return bindings.LmOpLookupOutcome{Status: bindings.StatusDeclaredError, Error: e}
	}
	switch key {
	case "hit":
		return ok(bindings.LmOpLookupResult_Found(hello))
	case "broken":
		return declared(LookupErr{Case: 1, C1V0: "boom"}) // Broken: error cases are one-based, by name
	case "reject":
		return declared(LookupErr{Case: 2, C2V0: bindings.LmOpLookupResult_Found(hello)}) // Rejected carries a union
	case "rejectmissing":
		return declared(LookupErr{Case: 2, C2V0: bindings.LmOpLookupResult_Missing()})
	}
	return ok(bindings.LmOpLookupResult_Missing())
}

func (h *host) OpSwap(a0 bindings.LmOpSwapArg0) bindings.LmOpSwapOutcome {
	if s, ok := bindings.LmOpSwapArg0__Get_Found(a0); ok {
		return bindings.LmOpSwapOutcome{Status: bindings.StatusOk, Value: bindings.LmOpSwapResult_Found(s + "!")}
	}
	must(bindings.LmOpSwapArg0__Is_Missing(a0), "swap Missing argument")
	return bindings.LmOpSwapOutcome{Status: bindings.StatusOk, Value: bindings.LmOpSwapResult_Found(hello)}
}

func (h *host) OpBytes(a0 bindings.LmOpBytesArg0) bindings.LmOpBytesOutcome {
	if data, ok := bindings.LmOpBytesArg0__Get_Bytes(a0); ok {
		h.received = data
		result := make([]byte, len(data)+1)
		for i, b := range data {
			result[i] = b + 1
		}
		result[len(data)] = 0x7F
		h.given = result
		return bindings.LmOpBytesOutcome{Status: bindings.StatusOk, Value: bindings.LmOpBytesResult_Bytes(result)}
	}
	must(bindings.LmOpBytesArg0__Is_Empty(a0), "bytes Empty argument")
	return bindings.LmOpBytesOutcome{Status: bindings.StatusOk, Value: bindings.LmOpBytesResult_Empty()}
}

func (h *host) OpPair(a0 bindings.LmOpPairArg0) bindings.LmOpPairOutcome {
	if a, b, n, ok := bindings.LmOpPairArg0__Get_Pair(a0); ok {
		return bindings.LmOpPairOutcome{Status: bindings.StatusOk, Value: bindings.LmOpPairResult_Pair(b, a, n+1)}
	}
	must(bindings.LmOpPairArg0__Is_None(a0), "pair None argument")
	return bindings.LmOpPairOutcome{Status: bindings.StatusOk, Value: bindings.LmOpPairResult_None()}
}

func (h *host) OpNested(a0 bindings.LmOpNestedArg0) bindings.LmOpNestedOutcome {
	result := func(v bindings.LmOpNestedResult) bindings.LmOpNestedOutcome {
		return bindings.LmOpNestedOutcome{Status: bindings.StatusOk, Value: v}
	}
	if in, ok := bindings.LmOpNestedArg0__Get_Outer(a0); ok {
		if s, n, ok := bindings.${inner}__Get_Inner(in); ok {
			return result(bindings.LmOpNestedResult_Outer(bindings.${inner}_Inner(s, n+1)))
		}
		return result(bindings.LmOpNestedResult_Bare("was nothing"))
	}
	s, ok := bindings.LmOpNestedArg0__Get_Bare(a0)
	must(ok && s == "bare", "nested Bare argument")
	return result(bindings.LmOpNestedResult_Outer(bindings.${inner}_Nothing()))
}

func start(h *host) *bindings.Instance {
	instance, failure := bindings.New(h)
	must(failure == nil, "New")
	return instance
}

func finish(instance *bindings.Instance) { must(instance.Destroy() == nil, "Destroy") }

func caught(key string) {
	instance := start(&host{})
	result := instance.RunCaught(bindings.LmRunCaughtArgs{A0: key})
	must(result.Status == bindings.StatusOk, "caught status")
	say("caught %s -> ", key)
	if s, ok := bindings.LmRunCaughtResult__Get_Found(result.Value); ok {
		say("Found(%s)", s)
	} else {
		must(bindings.LmRunCaughtResult__Is_Missing(result.Value), "caught union case")
		say("Missing")
	}
	say("\n")
	finish(instance)
}

func swap(value bindings.LmRunSwapArg0, label string) {
	instance := start(&host{})
	result := instance.RunSwap(bindings.LmRunSwapArgs{A0: value})
	must(result.Status == bindings.StatusOk, "swap status")
	s, ok := bindings.LmRunSwapResult__Get_Found(result.Value)
	must(ok, "swap result is Found")
	say("swap %s -> Found(%s)\n", label, s)
	finish(instance)
}

func bytesCase() {
	h := &host{}
	instance := start(h)
	input := []byte{0x00, 0xFF, 0x10}
	result := instance.RunBytes(bindings.LmRunBytesArgs{A0: bindings.LmRunBytesArg0_Bytes(input)})
	must(result.Status == bindings.StatusOk, "bytes status")
	got, ok := bindings.LmRunBytesResult__Get_Bytes(result.Value)
	must(ok, "bytes result is Bytes")
	must(&h.received[0] != &input[0], "the program's argument does not alias the caller's slice")
	must(&got[0] != &h.given[0], "the result does not alias the host's slice")
	say("bytes Bytes(00ff10) -> Bytes(%x)\n", got)
	for i := range input {
		input[i] = 0xEE
	}
	for i := range h.given {
		h.given[i] = 0xEE
	}
	must(string(got) == string([]byte{0x01, 0x00, 0x11, 0x7F}), "mutating either source leaves the result alone")
	finish(instance)

	instance = start(&host{})
	empty := instance.RunBytes(bindings.LmRunBytesArgs{A0: bindings.LmRunBytesArg0_Empty()})
	must(empty.Status == bindings.StatusOk && bindings.LmRunBytesResult__Is_Empty(empty.Value), "bytes Empty")
	say("bytes Empty -> Empty\n")
	finish(instance)
	say("bytes input clobbered after the call: result intact\n")
}

func pairCase() {
	instance := start(&host{})
	result := instance.RunPair(bindings.LmRunPairArgs{A0: bindings.LmRunPairArg0_Pair("ab", "cd", 5)})
	a, b, n, ok := bindings.LmRunPairResult__Get_Pair(result.Value)
	must(result.Status == bindings.StatusOk && ok, "pair result")
	say("pair Pair(ab, cd, 5) -> Pair(%s, %s, %d)\n", a, b, n)
	finish(instance)

	instance = start(&host{})
	none := instance.RunPair(bindings.LmRunPairArgs{A0: bindings.LmRunPairArg0_None()})
	must(none.Status == bindings.StatusOk && bindings.LmRunPairResult__Is_None(none.Value), "pair None")
	say("pair None -> None\n")
	finish(instance)
}

func nested(value bindings.LmRunNestedArg0, label string) {
	instance := start(&host{})
	result := instance.RunNested(bindings.LmRunNestedArgs{A0: value})
	must(result.Status == bindings.StatusOk, "nested status")
	say("nested %s -> ", label)
	if in, ok := bindings.LmRunNestedResult__Get_Outer(result.Value); ok {
		say("Outer(")
		if s, n, ok := bindings.${inner}__Get_Inner(in); ok {
			say("Inner(%s, %d)", s, n)
		} else {
			must(bindings.${inner}__Is_Nothing(in), "inner union case")
			say("Nothing")
		}
		say(")")
	} else {
		s, ok := bindings.LmRunNestedResult__Get_Bare(result.Value)
		must(ok, "nested result is Bare")
		say("Bare(%s)", s)
	}
	say("\n")
	finish(instance)
}

func main() {
	// Constructors need no runtime and set the one-based, case-name-ordered discriminators.
	found := bindings.LmRunCaughtResult_Found(hello)
	missing := bindings.LmRunCaughtResult_Missing()
	must(found.Case == bindings.LmRunCaughtResult__Tag_Found && missing.Case == bindings.LmRunCaughtResult__Tag_Missing, "constructor tags")
	must(found.Case == 1 && missing.Case == 2, "one-based case-name order")

	for _, key := range []string{"hit", "broken", "reject", "rejectmissing"} {
		caught(key)
	}
	swap(bindings.LmRunSwapArg0_Found(hello), "Found("+hello+")")
	swap(bindings.LmRunSwapArg0_Missing(), "Missing")
	bytesCase()
	pairCase()
	nested(bindings.LmRunNestedArg0_Outer(bindings.${inner}_Inner("deep", 1)), "Outer(Inner(deep, 1))")
	nested(bindings.LmRunNestedArg0_Outer(bindings.${inner}_Nothing()), "Outer(Nothing)")
	nested(bindings.LmRunNestedArg0_Bare("bare"), "Bare(bare)")

	// The error tag domain (Broken 1, Rejected 2) is not the union's (Found 1, Missing 2).
	say("discriminators: union Found Missing, error Broken Rejected\n")
	fmt.Print(out.String())
}
`;

const TS_HOST = (inner: string) => String.raw`
import { LaminarThrow } from '../../laminar_generated/program.js';
import {
    LmHostLookupResult,
    LmHostSwapArg0,
    LmHostSwapResult,
    LmHostBytesArg0,
    LmHostBytesResult,
    LmHostPairArg0,
    LmHostPairResult,
    LmHostNestedArg0,
    LmHostNestedResult,
    ${inner} as InnerU,
} from '../../laminar_generated/bindings.js';

const hello = 'héllo ✓';

export function hostLookup(key: string): LmHostLookupResult {
    // A declared error is thrown as the generated runtime's LaminarThrow: Broken is error case
    // "Broken" and Rejected carries a union. A union result is ordinary data, never a throw.
    if (key === 'broken') throw new LaminarThrow({ tag: 'Broken', items: ['boom'] });
    if (key === 'reject')
        throw new LaminarThrow({ tag: 'Rejected', items: [LmHostLookupResult.Found(hello)] });
    if (key === 'rejectmissing')
        throw new LaminarThrow({ tag: 'Rejected', items: [LmHostLookupResult.Missing()] });
    return key === 'hit' ? LmHostLookupResult.Found(hello) : LmHostLookupResult.Missing();
}

export function hostSwap(a0: LmHostSwapArg0): LmHostSwapResult {
    return a0.tag === 'Found' ? LmHostSwapResult.Found(a0.items[0] + '!') : LmHostSwapResult.Found(hello);
}

export function hostBytes(a0: LmHostBytesArg0): LmHostBytesResult {
    if (a0.tag === 'Bytes') {
        const data = a0.items[0];
        const out = new Uint8Array(data.length + 1);
        data.forEach((byte, index) => (out[index] = byte + 1));
        out[data.length] = 0x7f;
        return LmHostBytesResult.Bytes(out);
    }
    return LmHostBytesResult.Empty();
}

export function hostPair(a0: LmHostPairArg0): LmHostPairResult {
    if (a0.tag === 'Pair') {
        const [a, b, n] = a0.items;
        return LmHostPairResult.Pair(b, a, n + 1);
    }
    return LmHostPairResult.None();
}

export function hostNested(a0: LmHostNestedArg0): LmHostNestedResult {
    if (a0.tag === 'Outer') {
        const inner: InnerU = a0.items[0];
        if (inner.tag === 'Inner') {
            const [text, n] = inner.items;
            return LmHostNestedResult.Outer(InnerU.Inner(text, n + 1));
        }
        return LmHostNestedResult.Bare('was nothing');
    }
    if (a0.items[0] !== 'bare') throw new Error('unexpected Bare payload');
    return LmHostNestedResult.Outer(InnerU.Nothing());
}
`;

const TS_DRIVER = (inner: string, node: boolean) => String.raw`
import * as program from '../../laminar_generated/program.js';
import {
    LmHostLookupResult,
    LmHostSwapArg0,
    LmHostBytesArg0,
    LmHostPairArg0,
    LmHostNestedArg0,
    LmHostNestedResult,
    ${inner} as InnerU,
} from '../../laminar_generated/bindings.js';

declare const process: { stdout: { write(text: string): void } };

const hello = 'héllo ✓';
const showLookup = (value: LmHostLookupResult): string =>
    value.tag === 'Found' ? 'Found(' + value.items[0] + ')' : 'Missing';
const hex = (bytes: Uint8Array): string =>
    Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

export function transcript(): string {
    const lines: string[] = [];

    // Constructors need no runtime; TypeScript names its cases rather than numbering them.
    if (LmHostLookupResult.Found(hello).tag !== 'Found' || LmHostLookupResult.Missing().tag !== 'Missing')
        throw new Error('constructor tags');
    if (Object.hasOwn(LmHostLookupResult.Missing(), 'items')) throw new Error('nullary items');

    for (const key of ['hit', 'broken', 'reject', 'rejectmissing'])
        lines.push('caught ' + key + ' -> ' + showLookup(program.appCaught(key)));

    for (const [label, value] of [
        ['Found(' + hello + ')', LmHostSwapArg0.Found(hello)],
        ['Missing', LmHostSwapArg0.Missing()],
    ] as const)
        lines.push('swap ' + label + ' -> ' + showLookup(program.appSwap(value)));

    // Byte payloads are copied: neither the caller's array nor the host's aliases the result.
    const input = Uint8Array.of(0x00, 0xff, 0x10);
    const bytes = program.appBytes(LmHostBytesArg0.Bytes(input));
    if (bytes.tag !== 'Bytes') throw new Error('bytes result');
    const got = bytes.items[0];
    input.fill(0xee);
    lines.push('bytes Bytes(00ff10) -> Bytes(' + hex(got) + ')');
    lines.push('bytes Empty -> ' + program.appBytes(LmHostBytesArg0.Empty()).tag);
    if (hex(got) !== '0100117f') throw new Error('bytes were aliased');
    lines.push('bytes input clobbered after the call: result intact');

    const pair = program.appPair(LmHostPairArg0.Pair('ab', 'cd', 5));
    if (pair.tag !== 'Pair') throw new Error('pair result');
    lines.push('pair Pair(ab, cd, 5) -> Pair(' + pair.items.join(', ') + ')');
    lines.push('pair None -> ' + program.appPair(LmHostPairArg0.None()).tag);

    const showNested = (value: LmHostNestedResult): string => {
        if (value.tag === 'Bare') return 'Bare(' + value.items[0] + ')';
        const inner = value.items[0];
        return 'Outer(' + (inner.tag === 'Inner' ? 'Inner(' + inner.items.join(', ') + ')' : 'Nothing') + ')';
    };
    for (const [label, value] of [
        ['Outer(Inner(deep, 1))', LmHostNestedArg0.Outer(InnerU.Inner('deep', 1))],
        ['Outer(Nothing)', LmHostNestedArg0.Outer(InnerU.Nothing())],
        ['Bare(bare)', LmHostNestedArg0.Bare('bare')],
    ] as const)
        lines.push('nested ' + label + ' -> ' + showNested(program.appNested(value)));

    // Error cases are their own names, not the union's: there is no numbering to confuse here.
    lines.push('discriminators: union Found Missing, error Broken Rejected');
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
            const inner = cInner(fileText(emitted, 'generated/bindings.h'));
            return [file('host/c/corpus.h', C_CORPUS(inner)), file('host/c/main.c', C_MAIN)];
        }
        case 'wasm-browser': {
            const inner = cInner(fileText(emitted, 'generated/bindings.h'));
            return [
                file('host/c/corpus.h', C_CORPUS(inner)),
                file('host/c/wasm.c', C_WASM),
                file('host/js/index.js', WASM_JS),
            ];
        }
        case 'go-native': {
            const source = fileText(emitted, 'laminar_generated/bindings/bindings.go');
            return [
                file('host/go/go.mod', 'module host\n\ngo 1.24\n'),
                file('host/go/go.sum', ''),
                file('host/go/main.go', GO_MAIN(goInner(source), goLookupError(source))),
            ];
        }
        case 'ts-node':
        case 'ts-browser': {
            const inner = tsInner(fileText(emitted, 'laminar_generated/bindings.ts'));
            return [
                file('host/ts/host.ts', TS_HOST(inner)),
                file('host/ts/driver.ts', TS_DRIVER(inner, profile === 'ts-node')),
            ];
        }
    }
}

function build(profile: Profile, optimize: boolean) {
    const emitted = emit(profile, optimize);
    const destination = join(temp(`union-conformance-${profile}-`), 'artifact');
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

/** The transcript one profile's host produces from a built artifact. */
async function transcriptOf(profile: Profile, optimize: boolean): Promise<string> {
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
describe('union conformance: one transcript on every profile', () => {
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
                `[union-conformance] parity checked on ${expected.join(', ')}; NOT checked on ${Object.keys(unavailable).join(', ')}`,
            );
    });
});
