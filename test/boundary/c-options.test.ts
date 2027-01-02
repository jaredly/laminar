// Platform unions 07 stage 3: `Option(t)` across the C boundary. `Option` is an ordinary nominal
// sum, so the C converters are the generic nominal-sum ones: a tagged union with `None` as tag 1
// and `Some` as tag 2. A real C host passes and receives options: round trips of `Some` and
// `None`, nested options (`Some(None)` against `None`), options in records, lists and declared
// error payloads, and `Option(Tree)` at and over the depth cap. Hosted operations return options
// that the program copies and releases; the host's outcome is released before the result is read.
//
// The program is compiled with the address and undefined-behavior sanitizers, with optimization
// off and on, and run. A second describe block proves the sanitizer runtime is live by running a
// deliberate heap overflow and a signed overflow built the same way: if the runtime is missing,
// that block fails instead of passing silently. A missing C compiler is reported as UNAVAILABLE;
// set `LAMINAR_REQUIRE_C_OPTIONS` to turn that into a failure.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { emitBoundary, type EmittedBoundary } from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from './fixture.ts';
import { LM_WIRE_MAX_DEPTH } from '@/src/backend/boundary-wire.ts';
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
if (unavailable) {
    if (process.env.LAMINAR_REQUIRE_C_OPTIONS)
        throw Error(`LAMINAR_REQUIRE_C_OPTIONS: c-native is unavailable (${unavailable})`);
    console.warn(
        `[c-options] UNAVAILABLE c-native: ${unavailable}. The conformance cases did not run.`,
    );
}

// `Lookup.Tree` is recursive through a list; `Lookup.Chain` is recursive through an option, so
// `Option(Chain)` is the pointer a link holds. The alias names `Option(Lookup.Tree)` as the error.
const HOST_MODULE = `alias HostError = [Broken(String), Bad(Option(Lookup.Tree))]
type Lookup = {}
impl Lookup {
    type Tree = [Leaf(Int), Branch(List(Tree))]
    type Rec = {name: Option(String), n: Int, kids: List(Option(String))}
    type Chain = [End, Link(Int, Option(Chain))]
    hostOpt :: (Option(String)) => Option(String)
    fn hostOpt(o) { o }
    hostNested :: (Option(Option(String))) => Option(Option(String))
    fn hostNested(o) { o }
    hostRec :: (Rec) => Rec
    fn hostRec(r) { r }
    hostTree :: (Option(Tree)) => Option(Tree)
    fn hostTree(t) { t }
    hostFailing :: (Int) ={HostError}> Option(Tree)
    fn hostFailing(n) { Some(Leaf(n)) }
}
echoOpt :: (Option(String)) => Option(String)
fn echoOpt(o) { o }
echoNested :: (Option(Option(String))) => Option(Option(String))
fn echoNested(o) { o }
echoRec :: (Lookup.Rec) => Lookup.Rec
fn echoRec(r) { r }
echoList :: (List(Option(String))) => List(Option(String))
fn echoList(xs) { xs }
echoTree :: (Option(Lookup.Tree)) => Option(Lookup.Tree)
fn echoTree(t) { t }
echoChain :: (Lookup.Chain) => Lookup.Chain
fn echoChain(c) { c }
runOpt :: (Option(String)) => Option(String)
fn runOpt(o) { Lookup.hostOpt(o) }
runNested :: (Option(Option(String))) => Option(Option(String))
fn runNested(o) { Lookup.hostNested(o) }
runRec :: (Lookup.Rec) => Lookup.Rec
fn runRec(r) { Lookup.hostRec(r) }
runTree :: (Option(Lookup.Tree)) => Option(Lookup.Tree)
fn runTree(t) { Lookup.hostTree(t) }
runFailing :: (Int) ={HostError}> Option(Lookup.Tree)
fn runFailing(n) { Lookup.hostFailing(n) }
`;

const HOSTED = ['hostOpt', 'hostNested', 'hostRec', 'hostTree', 'hostFailing'] as const;
const EXPORTS = [
    'echoOpt',
    'echoNested',
    'echoRec',
    'echoList',
    'echoTree',
    'echoChain',
    'runOpt',
    'runNested',
    'runRec',
    'runTree',
    'runFailing',
];

function emitCorpus(optimize: boolean): EmittedBoundary {
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': HOST_MODULE },
        operations: HOSTED.map((name) => ({
            module: '/Lookup.lm',
            name: `Lookup.${name}`,
            ownerId: 'fixture',
        })),
        exports: EXPORTS.map((name) => ({ name })),
        profile: 'c-native',
        target: cNativeTarget,
    });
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
                symbol: `app_${EXPORTS[n]}`,
            })),
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
    return emitBoundary(checked.value, defaultBoundaryTargets, { optimization: { optimize } });
}

function stage(emitted: EmittedBoundary): string {
    const root = mkdtempSync(join(tmpdir(), 'boundary-c-options-'));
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
    // The type of an export's first parameter, from its generated args struct.
    const argType = (exported: string): string => {
        const match = new RegExp(
            `typedef struct lm_app_${exported}_args \\{\\n\\s+(lm_[a-z]_\\w+) a0;`,
        ).exec(header);
        if (!match) throw Error(`No argument type for ${exported}`);
        return match[1]!;
    };
    const unionByCases = (cases: string): string => {
        const match = new RegExp(
            `/\\* wire union [0-9a-f]+ \\*/\\n/\\* cases: ${cases} \\*/\\n(?:typedef )?struct (lm_u_\\w+)`,
        ).exec(header);
        if (!match) throw Error(`No union with cases ${cases}`);
        return match[1]!;
    };
    const list = (element: string): string => {
        const match = new RegExp(
            `typedef struct (lm_l_\\w+) \\{ const ${element} \\*data; uint64_t length; \\}`,
        ).exec(header);
        if (!match) throw Error(`No list of ${element}`);
        return match[1]!;
    };
    const tree = unionByCases('1=Branch, 2=Leaf');
    // The Option(Chain) pointer a link holds: `const lm_u_... *v1;` inside the Link case.
    const optChain = /const (lm_u_\w+) \*v1;/.exec(header);
    if (!optChain) throw Error('No Option(Chain) link pointer');
    return {
        optStr: argType('echoOpt'),
        optOptStr: argType('echoNested'),
        rec: argType('echoRec'),
        optStrs: argType('echoList'),
        optTree: argType('echoTree'),
        chain: argType('echoChain'),
        optChain: optChain[1]!,
        tree,
        trees: list(tree),
    };
}

const MAX = LM_WIRE_MAX_DEPTH;

const HOST = (t: ReturnType<typeof declaredTypes>) => String.raw`
#include "./laminar_generated/bindings.h"
#include "bindings_internal.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_DEPTH ${MAX}u

#if defined(__SANITIZE_ADDRESS__)
#define LM_ASAN 1
#elif defined(__has_feature)
#if __has_feature(address_sanitizer)
#define LM_ASAN 1
#endif
#endif
#ifndef LM_ASAN
#define LM_ASAN 0
#endif
#if !LM_ASAN
#error "this program must be built with AddressSanitizer"
#endif

/* ---- the counting allocator the program side is compiled against (see alloc_hook.h) ---- */
long g_allocs = 0, g_frees = 0;
void *lm_test_malloc(size_t n) { void *p = malloc(n); if (p) g_allocs++; return p; }
void *lm_test_calloc(size_t a, size_t b) { void *p = calloc(a, b); if (p) g_allocs++; return p; }
void *lm_test_realloc(void *p, size_t n) { void *q = realloc(p, n); if (!p && q) g_allocs++; return q; }
void lm_test_free(void *p) { if (p) g_frees++; free(p); }

typedef ${t.optStr} OptStr;
typedef ${t.optOptStr} OptOptStr;
typedef ${t.rec} Rec;
typedef ${t.optStrs} OptStrs;
typedef ${t.optTree} OptTree;
typedef ${t.tree} Tree;
typedef ${t.trees} Trees;
typedef ${t.chain} Chain;
typedef ${t.optChain} OptChain;

#define OS_NONE ${t.optStr}_None
#define OS_SOME ${t.optStr}_Some
#define OS_IS_NONE ${t.optStr}__is_None
#define OS_GET_SOME ${t.optStr}__get_Some
#define OOS_NONE ${t.optOptStr}_None
#define OOS_SOME ${t.optOptStr}_Some
#define OOS_IS_NONE ${t.optOptStr}__is_None
#define OOS_GET_SOME ${t.optOptStr}__get_Some
#define OT_NONE ${t.optTree}_None
#define OT_SOME ${t.optTree}_Some
#define OT_IS_NONE ${t.optTree}__is_None
#define OT_GET_SOME ${t.optTree}__get_Some
#define T_LEAF ${t.tree}_Leaf
#define T_BRANCH ${t.tree}_Branch
#define T_GET_LEAF ${t.tree}__get_Leaf
#define T_GET_BRANCH ${t.tree}__get_Branch
#define C_END ${t.chain}_End
#define C_LINK ${t.chain}_Link
#define C_GET_LINK ${t.chain}__get_Link
#define C_IS_END ${t.chain}__is_End
#define OC_NONE ${t.optChain}_None
#define OC_SOME ${t.optChain}_Some
#define OC_IS_NONE ${t.optChain}__is_None
#define OC_GET_SOME ${t.optChain}__get_Some
#define FLD_NAME f_6e616d65
#define FLD_N f_6e
#define FLD_KIDS f_6b696473

static const char *g_case = "";
static int g_releases = 0;
static int g_calls = 0;
static size_t g_n = 0;      /* a size the hosted operation uses to build its result */
static const uint8_t BAD[] = {0xC3, 0x28};

static lm_view text(const char *value) { return (lm_view){(const uint8_t *)value, (uint64_t)strlen(value)}; }
static int view_is(lm_view view, const char *expected) {
    return view.length == strlen(expected) && (view.length == 0 || memcmp(view.data, expected, (size_t)view.length) == 0);
}

/* ---- host-owned storage for the values the host builds: freed in one go ---- */
static void **g_host = NULL;
static size_t g_host_count = 0, g_host_capacity = 0;
static void *halloc(size_t length) {
    if (g_host_count == g_host_capacity) {
        g_host_capacity = g_host_capacity ? g_host_capacity * 2 : 64;
        g_host = realloc(g_host, g_host_capacity * sizeof *g_host);
    }
    void *p = calloc(1, length ? length : 1);
    g_host[g_host_count++] = p;
    return p;
}
static void hfree_all(void) {
    for (size_t i = 0; i < g_host_count; i++) free(g_host[i]);
    g_host_count = 0;
}

/* ---- producer-owned storage for hosted results: releasing poisons and frees every chunk, so a
   consumer that kept a borrowed pointer past the release is caught by the sanitizers ---- */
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
    memset(copy, 0, length ? length : 1);
    pool->chunks[pool->count] = copy;
    pool->sizes[pool->count++] = length ? length : 1;
    return copy;
}
static lm_view pool_view(Pool *pool, lm_view v, size_t extra) {
    unsigned char *copy = pool_alloc(pool, (size_t)v.length + extra);
    if (v.length) memcpy(copy, v.data, (size_t)v.length);
    for (size_t i = 0; i < extra; i++) copy[v.length + i] = '!';
    return (lm_view){copy, v.length + extra};
}

/* ---- Option(String) and the other option values the host reads and builds ---- */
static int os_is(const OptStr *o, const char *expected) {
    lm_view v;
    if (!expected) return OS_IS_NONE(o);
    return OS_GET_SOME(o, &v) && view_is(v, expected);
}
/* 0: None; 1: Some(None); 2: Some(Some(text)); -1: anything else. */
static int oos_kind(const OptOptStr *o, lm_view *inner_text) {
    OptStr inner;
    if (OOS_IS_NONE(o)) return 0;
    if (!OOS_GET_SOME(o, &inner)) return -1;
    if (OS_IS_NONE(&inner)) return 1;
    if (!OS_GET_SOME(&inner, inner_text)) return -1;
    return 2;
}
static int list_is(OptStrs list, const char *const *items, size_t count) {
    if (list.length != count) return 0;
    for (size_t i = 0; i < count; i++) if (!os_is(&list.data[i], items[i])) return 0;
    return 1;
}
static Rec rec_of(OptStr name, int64_t n, OptStr *kids, size_t count) {
    Rec r = {0};
    r.FLD_NAME = name;
    r.FLD_N = n;
    r.FLD_KIDS = (OptStrs){count ? kids : NULL, count};
    return r;
}
static int rec_is(const Rec *r, const char *name, int64_t n, const char *const *items, size_t count) {
    return os_is(&r->FLD_NAME, name) && r->FLD_N == n && list_is(r->FLD_KIDS, items, count);
}
static OptStr copy_opt(Pool *pool, const OptStr *o) {
    lm_view v;
    if (OS_GET_SOME(o, &v)) return OS_SOME(pool_view(pool, v, 1));
    return OS_NONE();
}

/* ---- trees: the same recursive shape as the recursive conformance cases ---- */
static Tree tree_branch(size_t n, const Tree *kids) { return T_BRANCH((Trees){n ? kids : NULL, (uint64_t)n}); }
static Tree *tree_array(size_t n) { return halloc(n * sizeof(Tree)); }
/* A chain of nested single-child branches: depth levels is n branches plus the final leaf. */
static Tree tree_deep(size_t branches, int64_t leaf) {
    Tree *nodes = tree_array(branches + 1);
    nodes[branches] = T_LEAF(leaf);
    for (size_t i = branches; i-- > 0;) nodes[i] = tree_branch(1, &nodes[i + 1]);
    return nodes[0];
}
static Tree sample_tree(void) {
    Tree *top = tree_array(3);
    Tree *mid = tree_array(2);
    mid[0] = T_LEAF(2);
    mid[1] = tree_branch(0, NULL);
    top[0] = T_LEAF(1);
    top[1] = tree_branch(2, mid);
    top[2] = T_LEAF(4);
    return tree_branch(3, top);
}
static int tree_eq(const Tree *a, const Tree *b, int64_t delta) {
    int64_t x, y;
    Trees ka, kb;
    if (T_GET_LEAF(a, &x)) return T_GET_LEAF(b, &y) && y == x + delta;
    if (!T_GET_BRANCH(a, &ka) || !T_GET_BRANCH(b, &kb) || ka.length != kb.length) return 0;
    for (uint64_t i = 0; i < ka.length; i++) if (!tree_eq(&ka.data[i], &kb.data[i], delta)) return 0;
    return 1;
}
static int ot_is_some_tree(const OptTree *o, const Tree *expected, int64_t delta) {
    Tree t = {0};
    return OT_GET_SOME(o, &t) && tree_eq(expected, &t, delta);
}
/* Copies a tree, adding one to each leaf. */
static Tree copy_tree(Pool *pool, const Tree *t) {
    int64_t n;
    Trees kids;
    if (T_GET_LEAF(t, &n)) return T_LEAF(n + 1);
    assert(T_GET_BRANCH(t, &kids));
    Tree *copy = pool_alloc(pool, (size_t)kids.length * sizeof *copy);
    for (uint64_t i = 0; i < kids.length; i++) copy[i] = copy_tree(pool, &kids.data[i]);
    return T_BRANCH((Trees){kids.length ? copy : NULL, kids.length});
}

/* ---- chains whose links hold their successor through an Option pointer ---- */
static Chain chain_build(size_t links, int64_t base, int tail_some) {
    Chain *nodes = halloc((links + 1) * sizeof *nodes);
    OptChain *opts = halloc((links + 1) * sizeof *opts);
    nodes[links] = C_END();
    opts[links] = tail_some ? OC_SOME(&nodes[links]) : OC_NONE();
    for (size_t i = links; i-- > 0;) {
        nodes[i] = C_LINK(base + (int64_t)i, &opts[i + 1]);
        opts[i] = OC_SOME(&nodes[i]);
    }
    return nodes[0];
}
/* The number of links, or -1 if a link's value is wrong or the chain is malformed. */
static long chain_walk(const Chain *start, int64_t base) {
    const Chain *cur = start;
    long n = 0;
    int64_t v;
    const OptChain *next;
    while (C_GET_LINK(cur, &v, &next)) {
        if (v != base + n) return -1;
        n++;
        if (OC_IS_NONE(next)) return n;
        const Chain *payload;
        if (!OC_GET_SOME(next, &payload)) return -1;
        cur = payload;
    }
    return C_IS_END(cur) ? n : -1;
}

/* ---- hosted operations: each returns a copy the program converts and then releases ---- */
static lm_status h_hostOpt(void *context, const OptStr *a0, lm_host_h_hostOpt_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_host_h_hostOpt_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    if (strcmp(g_case, "badtag") == 0) { out->as.ok.value.tag = 9; return out->status; }
    if (strcmp(g_case, "badutf8") == 0) { out->as.ok.value = OS_SOME(((lm_view){BAD, 2})); return out->status; }
    out->as.ok.value = copy_opt(pool, a0);
    return out->status;
}
static lm_status h_hostNested(void *context, const OptOptStr *a0, lm_host_h_hostNested_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_host_h_hostNested_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    OptStr inner = {0};
    if (OOS_GET_SOME(a0, &inner)) out->as.ok.value = OOS_SOME(copy_opt(pool, &inner));
    else out->as.ok.value = OOS_NONE();
    return out->status;
}
static Rec copy_rec(Pool *pool, const Rec *r) {
    Rec out = {0};
    out.FLD_NAME = copy_opt(pool, &r->FLD_NAME);
    out.FLD_N = r->FLD_N + 1;
    OptStr *items = pool_alloc(pool, (size_t)r->FLD_KIDS.length * sizeof *items);
    for (uint64_t i = 0; i < r->FLD_KIDS.length; i++) items[i] = copy_opt(pool, &r->FLD_KIDS.data[i]);
    out.FLD_KIDS = (OptStrs){r->FLD_KIDS.length ? items : NULL, r->FLD_KIDS.length};
    return out;
}
static lm_status h_hostRec(void *context, const Rec *a0, lm_host_h_hostRec_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_host_h_hostRec_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    out->as.ok.value = copy_rec(pool, a0);
    return out->status;
}
static lm_status h_hostTree(void *context, const OptTree *a0, lm_host_h_hostTree_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_host_h_hostTree_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    Tree t = {0};
    if (strcmp(g_case, "deep") == 0) {
        Tree *nodes = pool_alloc(pool, (g_n + 1) * sizeof *nodes);
        nodes[g_n] = T_LEAF(1);
        for (size_t i = g_n; i-- > 0;) nodes[i] = T_BRANCH((Trees){&nodes[i + 1], 1});
        out->as.ok.value = OT_SOME(nodes[0]);
    } else if (strcmp(g_case, "badleaf") == 0) {
        Tree *kids = pool_alloc(pool, 2 * sizeof *kids);
        kids[0] = T_LEAF(1);
        kids[1] = T_LEAF(2);
        kids[1].tag = 9;
        out->as.ok.value = OT_SOME(T_BRANCH((Trees){kids, 2}));
    } else if (OT_GET_SOME(a0, &t)) {
        out->as.ok.value = OT_SOME(copy_tree(pool, &t));
    } else {
        out->as.ok.value = OT_NONE();
    }
    return out->status;
}
/* Error row: 1=Bad(Option(Tree)), 2=Broken(String). */
static lm_status h_hostFailing(void *context, int64_t a0, lm_host_h_hostFailing_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_host_h_hostFailing_outcome){0};
    Pool *pool = pool_new(&out->owner);
    if (strcmp(g_case, "bad") == 0 || strcmp(g_case, "badnone") == 0 || strcmp(g_case, "badtree") == 0) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1;
        if (strcmp(g_case, "badnone") == 0) {
            out->as.declared.error.as.c1.v0 = OT_NONE();
        } else if (strcmp(g_case, "badtree") == 0) {
            Tree *kids = pool_alloc(pool, 2 * sizeof *kids);
            kids[0] = T_LEAF(1);
            kids[1] = T_LEAF(2);
            kids[1].tag = 9;
            out->as.declared.error.as.c1.v0 = OT_SOME(T_BRANCH((Trees){kids, 2}));
        } else {
            Tree *kids = pool_alloc(pool, 2 * sizeof *kids);
            kids[0] = T_LEAF(a0);
            kids[1] = T_BRANCH((Trees){NULL, 0});
            out->as.declared.error.as.c1.v0 = OT_SOME(T_BRANCH((Trees){kids, 2}));
        }
    } else if (strcmp(g_case, "broken") == 0) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 2;
        out->as.declared.error.as.c2.v0 = pool_view(pool, text("boom"), 0);
    } else {
        out->status = LM_STATUS_OK;
        out->as.ok.value = OT_SOME(T_LEAF(a0));
    }
    return out->status;
}

static lm_instance *start(void) {
    lm_host host = {0};
    host.host_h_hostOpt = h_hostOpt;
    host.host_h_hostNested = h_hostNested;
    host.host_h_hostRec = h_hostRec;
    host.host_h_hostTree = h_hostTree;
    host.host_h_hostFailing = h_hostFailing;
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    assert(lm_create(&host, &instance, &failure) == LM_STATUS_OK);
    return instance;
}
/* A successful entry leaves nothing allocated in the instance; a refused argument is checked too,
   where only the input conversion ran. The counting allocator covers the output arenas. */
static void settle_at(lm_instance *instance, lm_status status, int refused, int line) {
    if (!LM_POOLED && instance->allocations &&
        (status == LM_STATUS_OK || (refused && status == LM_STATUS_FATAL))) {
        fprintf(stderr, "leak: the instance still held runtime allocations (line %d)\n", line);
        abort();
    }
    assert(lm_destroy(instance) == LM_STATUS_OK);
    if (g_allocs != g_frees) { fprintf(stderr, "leak: %ld allocations, %ld frees (line %d)\n", g_allocs, g_frees, line); abort(); }
}
#define settle(instance, status) settle_at(instance, status, 0, __LINE__)
#define settle_input(instance, status) settle_at(instance, status, 1, __LINE__)
#define RELEASE(out) do { if ((out).owner.release) (out).owner.release((out).owner.context); } while (0)
#define EXPECT_FATAL(status, out, expected) do { \
    assert((status) == LM_STATUS_FATAL); \
    assert(strcmp((out).as.failure.code, expected) == 0); \
    RELEASE(out); } while (0)

/* One call of an export taking one parameter; N makes the names unique within a block. */
#define CALL(NAME, ARG, N) \
    lm_instance *instance##N = start(); \
    lm_app_##NAME##_args args##N = {ARG}; \
    lm_app_##NAME##_outcome out##N = {0}; \
    lm_status status##N = app_##NAME(instance##N, &args##N, &out##N);

int main(void) {
    int before;

    /* ---- Option(String): Some and None round trip; Some("") is not None ---- */
    {
        CALL(echoOpt, OS_SOME(text("hi")), 1)
        assert(status1 == LM_STATUS_OK && os_is(&out1.as.ok.value, "hi"));
        RELEASE(out1);
        settle(instance1, status1);
    }
    {
        CALL(echoOpt, OS_NONE(), 1)
        assert(status1 == LM_STATUS_OK && os_is(&out1.as.ok.value, NULL));
        RELEASE(out1);
        settle(instance1, status1);
    }
    {
        CALL(echoOpt, OS_SOME(text("")), 1)
        assert(status1 == LM_STATUS_OK && os_is(&out1.as.ok.value, "") && !OS_IS_NONE(&out1.as.ok.value));
        RELEASE(out1);
        settle(instance1, status1);
        CALL(echoOpt, OS_SOME(text("h\xc3\xa9llo")), 2)
        assert(status2 == LM_STATUS_OK && os_is(&out2.as.ok.value, "h\xc3\xa9llo"));
        RELEASE(out2);
        settle(instance2, status2);
    }

    /* ---- nested options: Some(None) is a value distinct from None ---- */
    {
        lm_view s = {0};
        CALL(echoNested, OOS_SOME(OS_NONE()), 1)
        assert(status1 == LM_STATUS_OK && oos_kind(&out1.as.ok.value, &s) == 1);
        RELEASE(out1);
        settle(instance1, status1);
        CALL(echoNested, OOS_NONE(), 2)
        assert(status2 == LM_STATUS_OK && oos_kind(&out2.as.ok.value, &s) == 0);
        RELEASE(out2);
        settle(instance2, status2);
        CALL(echoNested, OOS_SOME(OS_SOME(text("x"))), 3)
        assert(status3 == LM_STATUS_OK && oos_kind(&out3.as.ok.value, &s) == 2 && view_is(s, "x"));
        RELEASE(out3);
        settle(instance3, status3);
    }

    /* ---- options in a record and in a list; the host input is freed before the result is read ---- */
    {
        OptStr *kids = halloc(3 * sizeof *kids);
        kids[0] = OS_SOME(text("a"));
        kids[1] = OS_NONE();
        kids[2] = OS_SOME(text(""));
        Rec r = rec_of(OS_SOME(text("n")), -4, kids, 3);
        const char *const items[] = {"a", NULL, ""};
        CALL(echoRec, r, 1)
        hfree_all();
        assert(status1 == LM_STATUS_OK && rec_is(&out1.as.ok.value, "n", -4, items, 3));
        RELEASE(out1);
        settle(instance1, status1);
    }
    {
        Rec r = rec_of(OS_NONE(), 0, NULL, 0);
        CALL(echoRec, r, 1)
        assert(status1 == LM_STATUS_OK && rec_is(&out1.as.ok.value, NULL, 0, NULL, 0));
        RELEASE(out1);
        settle(instance1, status1);
    }
    {
        OptStr *xs = halloc(2 * sizeof *xs);
        xs[0] = OS_SOME(text("a"));
        xs[1] = OS_NONE();
        const char *const items[] = {"a", NULL};
        CALL(echoList, ((OptStrs){xs, 2}), 1)
        hfree_all();
        assert(status1 == LM_STATUS_OK && list_is(out1.as.ok.value, items, 2));
        RELEASE(out1);
        settle(instance1, status1);
        CALL(echoList, ((OptStrs){NULL, 0}), 2)
        assert(status2 == LM_STATUS_OK && list_is(out2.as.ok.value, NULL, 0));
        RELEASE(out2);
        settle(instance2, status2);
    }

    /* ---- Option(Tree): round trips, and at and over the depth cap (the option adds no level) ---- */
    {
        Tree input = sample_tree();
        CALL(echoTree, OT_SOME(input), 1)
        assert(status1 == LM_STATUS_OK && ot_is_some_tree(&out1.as.ok.value, &input, 0));
        RELEASE(out1);
        settle_input(instance1, status1);
        CALL(echoTree, OT_NONE(), 2)
        assert(status2 == LM_STATUS_OK && OT_IS_NONE(&out2.as.ok.value));
        RELEASE(out2);
        settle(instance2, status2);
    }
    for (size_t branches = MAX_DEPTH - 2; branches <= MAX_DEPTH + 1; branches++) {
        Tree t = tree_deep(branches, 5);
        CALL(echoTree, OT_SOME(t), 1)
        if (branches + 1 <= MAX_DEPTH) {
            assert(status1 == LM_STATUS_OK && ot_is_some_tree(&out1.as.ok.value, &t, 0));
            RELEASE(out1);
        } else EXPECT_FATAL(status1, out1, "invalid-value");
        settle_input(instance1, status1);
    }
    {
        /* Far over the cap: the converter stops at the cap, it never recurses to the host's depth. */
        Tree t = tree_deep(300000, 1);
        CALL(echoTree, OT_SOME(t), 1)
        EXPECT_FATAL(status1, out1, "invalid-value");
        settle_input(instance1, status1);
    }

    /* ---- options wrapping a recursive link: the successor is an option pointer ---- */
    for (size_t links = 0; links <= 3; links++)
        for (int tail = 0; tail <= 1; tail++) {
            Chain c = chain_build(links, 7, tail);
            CALL(echoChain, c, 1)
            assert(status1 == LM_STATUS_OK && chain_walk(&out1.as.ok.value, 7) == (long)links);
            RELEASE(out1);
            settle_input(instance1, status1);
        }

    /* ---- hosted operations: the host's outcome is released before the program's result is read ---- */
    {
        OptStr input = OS_SOME(text("hi"));
        before = g_releases;
        CALL(runOpt, input, 1)
        assert(g_releases == before + 1);
        assert(status1 == LM_STATUS_OK && os_is(&out1.as.ok.value, "hi!"));
        RELEASE(out1);
        settle(instance1, status1);
        before = g_releases;
        CALL(runOpt, OS_NONE(), 2)
        assert(g_releases == before + 1);
        assert(status2 == LM_STATUS_OK && os_is(&out2.as.ok.value, NULL));
        RELEASE(out2);
        settle(instance2, status2);
    }
    {
        OptOptStr input = OOS_SOME(OS_SOME(text("x")));
        CALL(runNested, input, 1)
        lm_view s = {0};
        assert(status1 == LM_STATUS_OK && oos_kind(&out1.as.ok.value, &s) == 2 && view_is(s, "x!"));
        RELEASE(out1);
        settle(instance1, status1);
    }
    {
        OptStr *kids = halloc(2 * sizeof *kids);
        kids[0] = OS_SOME(text("a"));
        kids[1] = OS_NONE();
        Rec r = rec_of(OS_SOME(text("n")), -4, kids, 2);
        const char *const items[] = {"a!", NULL};
        CALL(runRec, r, 1)
        hfree_all();
        assert(status1 == LM_STATUS_OK && rec_is(&out1.as.ok.value, "n!", -3, items, 2));
        RELEASE(out1);
        settle(instance1, status1);
    }
    /* Hosted Option(Tree) results at and over the depth cap. */
    for (size_t branches = MAX_DEPTH - 1; branches <= MAX_DEPTH; branches++) {
        g_case = "deep";
        g_n = branches;
        Tree leaf = T_LEAF(0);
        before = g_releases;
        CALL(runTree, OT_SOME(leaf), 1)
        g_case = "";
        assert(g_releases == before + 1);
        if (branches + 1 <= MAX_DEPTH) {
            Tree expected = tree_deep(branches, 1);
            assert(status1 == LM_STATUS_OK && ot_is_some_tree(&out1.as.ok.value, &expected, 0));
            RELEASE(out1);
        } else EXPECT_FATAL(status1, out1, "invalid-value");
        settle(instance1, status1);
    }

    /* ---- Option in a declared error payload ---- */
    {
        Tree leaf = T_LEAF(3);
        CALL(runFailing, 3, 1)
        assert(status1 == LM_STATUS_OK && ot_is_some_tree(&out1.as.ok.value, &leaf, 0));
        RELEASE(out1);
        settle(instance1, status1);
    }
    {
        g_case = "bad";
        CALL(runFailing, 3, 1)
        g_case = "";
        assert(status1 == LM_STATUS_DECLARED_ERROR && out1.as.declared.error.tag == 1);
        Tree got = {0};
        assert(OT_GET_SOME(&out1.as.declared.error.as.c1.v0, &got));
        Trees kids;
        assert(T_GET_BRANCH(&got, &kids) && kids.length == 2);
        int64_t leaf;
        assert(T_GET_LEAF(&kids.data[0], &leaf) && leaf == 3); /* the host stores its argument */
        RELEASE(out1);
        settle(instance1, status1);
    }
    {
        g_case = "badnone";
        CALL(runFailing, 3, 1)
        g_case = "";
        assert(status1 == LM_STATUS_DECLARED_ERROR && out1.as.declared.error.tag == 1);
        assert(OT_IS_NONE(&out1.as.declared.error.as.c1.v0));
        RELEASE(out1);
        settle(instance1, status1);
    }
    {
        g_case = "broken";
        CALL(runFailing, 3, 1)
        g_case = "";
        assert(status1 == LM_STATUS_DECLARED_ERROR && out1.as.declared.error.tag == 2);
        assert(view_is(out1.as.declared.error.as.c2.v0, "boom"));
        RELEASE(out1);
        settle(instance1, status1);
    }

    /* ---- invalid values: each is refused with invalid-value, and nothing is left allocated ---- */
    {
        OptStr bad = {0};
        bad.tag = 9;
        CALL(echoOpt, bad, 1)
        EXPECT_FATAL(status1, out1, "invalid-value");
        settle_input(instance1, status1);
    }
    {
        /* A Some whose string is not UTF-8, and a Some whose data is NULL with a length. */
        CALL(echoOpt, OS_SOME(((lm_view){BAD, 2})), 1)
        EXPECT_FATAL(status1, out1, "invalid-value");
        settle_input(instance1, status1);
        CALL(echoOpt, OS_SOME(((lm_view){NULL, 3})), 2)
        EXPECT_FATAL(status2, out2, "invalid-value");
        settle_input(instance2, status2);
    }
    {
        /* A Some with no payload: a Tree whose tag is zero (no case) is refused. */
        Tree empty = {0};
        CALL(echoTree, OT_SOME(empty), 1)
        EXPECT_FATAL(status1, out1, "invalid-value");
        settle_input(instance1, status1);
    }
    {
        /* An invalid value inside Option(Option(String)) is refused at its own level. */
        OptStr bad = {0};
        bad.tag = 9;
        CALL(echoNested, OOS_SOME(bad), 1)
        EXPECT_FATAL(status1, out1, "invalid-value");
        settle_input(instance1, status1);
    }
    {
        /* A bad leaf deep inside an option: the earlier parts are copied and must be released. */
        Tree *inner = tree_array(2);
        inner[0] = T_LEAF(1);
        inner[1] = T_LEAF(2);
        inner[1].tag = 9;
        Tree mid = tree_branch(2, inner);
        Tree top = tree_branch(1, &mid);
        CALL(echoTree, OT_SOME(top), 1)
        EXPECT_FATAL(status1, out1, "invalid-value");
        settle_input(instance1, status1);
    }
    {
        /* A bad string after two good ones in a list: the copied items are released. */
        OptStr *xs = halloc(3 * sizeof *xs);
        xs[0] = OS_SOME(text("a"));
        xs[1] = OS_SOME(text("b"));
        xs[2] = OS_SOME(((lm_view){BAD, 2}));
        CALL(echoList, ((OptStrs){xs, 3}), 1)
        EXPECT_FATAL(status1, out1, "invalid-value");
        settle_input(instance1, status1);
    }
    {
        /* A bad option in a record's list, after a good name: the record is refused whole. */
        OptStr *kids = halloc(2 * sizeof *kids);
        kids[0] = OS_SOME(text("a"));
        kids[1] = OS_SOME(((lm_view){BAD, 2}));
        Rec r = rec_of(OS_SOME(text("ok")), 1, kids, 2);
        CALL(echoRec, r, 1)
        EXPECT_FATAL(status1, out1, "invalid-value");
        settle_input(instance1, status1);
    }
    {
        /* NULL where a value is required: the link's option pointer is NULL. */
        Chain c = C_LINK(3, NULL);
        CALL(echoChain, c, 1)
        EXPECT_FATAL(status1, out1, "invalid-value");
        settle_input(instance1, status1);
        /* NULL data with a length: a list of options is refused, not read. */
        CALL(echoList, ((OptStrs){NULL, 2}), 2)
        EXPECT_FATAL(status2, out2, "invalid-value");
        settle_input(instance2, status2);
    }
    {
        /* A host result with an invalid tag or payload is refused after the call, and released. */
        g_case = "badtag";
        before = g_releases;
        CALL(runOpt, OS_SOME(text("hi")), 1)
        g_case = "";
        assert(g_releases == before + 1);
        EXPECT_FATAL(status1, out1, "invalid-value");
        settle(instance1, status1);
        g_case = "badutf8";
        before = g_releases;
        CALL(runOpt, OS_SOME(text("hi")), 2)
        g_case = "";
        assert(g_releases == before + 1);
        EXPECT_FATAL(status2, out2, "invalid-value");
        settle(instance2, status2);
        g_case = "badleaf";
        CALL(runTree, OT_SOME(T_LEAF(0)), 3)
        g_case = "";
        EXPECT_FATAL(status3, out3, "invalid-value");
        settle(instance3, status3);
        g_case = "badtree";
        CALL(runFailing, 3, 4)
        g_case = "";
        EXPECT_FATAL(status4, out4, "invalid-value");
        settle(instance4, status4);
    }

    /* ---- the output outlives the instance and the producer's storage ---- */
    {
        Tree input = sample_tree();
        CALL(runTree, OT_SOME(input), 1)
        assert(status1 == LM_STATUS_OK);
        OptTree copy = out1.as.ok.value;
        assert(lm_destroy(instance1) == LM_STATUS_OK);
        assert(ot_is_some_tree(&copy, &input, 1));
        RELEASE(out1);
        hfree_all();
        assert(g_allocs == g_frees);
    }

    assert(g_calls > 0);
    assert(g_allocs > 100);
    printf("OK asan counted=%ld\n", g_allocs);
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

describe('C options: generated declarations', () => {
    it('an Option is a generic nominal union with None as tag 1 and Some as tag 2', () => {
        const header = emitCorpus(true).files.find(
            (f) => f.path === 'laminar_generated/bindings.h',
        )!.text;
        // The declared cases are the nominal-sum cases in code-point order, and no
        // Option-named type or special-case layout is generated.
        expect(header).toContain('/* cases: 1=None, 2=Some */');
        expect(header).not.toMatch(/typedef struct Option_/);
        expect(declaredTypes(header).optStr).toMatch(/^lm_u_[0-9a-f]+$/);
    });
});

describe('C options: sanitizers are live', () => {
    // Built with the same flags as the conformance programs. A missing runtime fails the build,
    // and a runtime that is present but silent would let the conformance programs pass, so both
    // deliberate errors must be reported.
    const probe = (source: string, name: string) => {
        if (unavailable) return undefined;
        const root = mkdtempSync(join(tmpdir(), 'boundary-c-options-probe-'));
        roots.push(root);
        writeFileSync(join(root, `${name}.c`), source);
        run('clang', [...cFlags, '-O0', `${name}.c`, '-o', name], root);
        return spawnSync(join(root, name), [], {
            encoding: 'utf8',
            env: { ...process.env, ASAN_OPTIONS: 'abort_on_error=0' },
        });
    };
    it('AddressSanitizer reports a heap-buffer-overflow at run time', () => {
        const out = probe(
            '#include <stdlib.h>\nint main(void) { int *p = malloc(4); p[1] = 1; free(p); return 0; }\n',
            'asan-probe',
        );
        if (!out) return;
        expect(out.status).not.toBe(0);
        expect(out.stderr).toContain('AddressSanitizer: heap-buffer-overflow');
    });
    it('UndefinedBehaviorSanitizer reports a signed overflow at run time', () => {
        const out = probe(
            '#include <limits.h>\n#include <stdio.h>\nint main(int argc, char **argv) { (void)argv; int x = INT_MAX - (argc - 1); x += argc; printf("%d\\n", x); return 0; }\n',
            'ubsan-probe',
        );
        if (!out) return;
        expect(out.status).not.toBe(0);
        expect(out.stderr).toContain('runtime error');
    });
});

describe('C options: conformance under sanitizers', () => {
    for (const optimize of [false, true])
        it(`converts options in both directions (optimized=${optimize})`, () => {
            if (unavailable) {
                console.warn(`[c-options] UNAVAILABLE optimized=${optimize}: ${unavailable}`);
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
            ).toMatch(/^OK asan counted=\d+\n$/);
        });
});
