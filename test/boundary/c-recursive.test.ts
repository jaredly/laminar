// Platform unions 04 stage 7: recursive types and nominal sums across the C boundary. A real C host
// passes and receives tagged structs whose recursive members are pointers (a `Chain` link, a
// mutually recursive pair) or list elements (a `Tree`'s children, a `Node(Msg)`'s children), and
// the generated converters walk them with a depth counter against `LM_WIRE_MAX_DEPTH` (1000
// levels, the outermost recursive value being level 1), allocate output nodes from the outcome
// arena, and release a partly built input exactly once on any failure.
//
// Everything runs under the address and undefined-behavior sanitizers with optimization off and
// on. AddressSanitizer's leak check does not exist on every platform, so the program-side
// allocator (`program.c` and `bindings.c`, nothing else) is also compiled against counting
// wrappers: after every scenario the number of frees must equal the number of allocations.
// A missing C toolchain is reported as UNAVAILABLE (a visible skip), never as a pass; set
// `LAMINAR_REQUIRE_C_RECURSIVE` to turn it into a failure.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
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
import { LM_WASM_RECURSIVE_STACK_BYTES, LM_WIRE_MAX_DEPTH } from '@/src/backend/boundary-wire.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { wasm32Emscripten } from '@/src/backend/target.ts';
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
    if (process.env.LAMINAR_REQUIRE_C_RECURSIVE)
        throw Error(`LAMINAR_REQUIRE_C_RECURSIVE: c-native is unavailable (${unavailable})`);
    console.warn(
        `[c-recursive] UNAVAILABLE c-native: ${unavailable}. The conformance cases did not run.`,
    );
}

// Types declared in an impl are public. The checked-error alias names `Lookup.Tree`.
const HOST_MODULE = `type HostError = [Broken(String), Bad(Lookup.Tree)]
type Lookup := {}
impl Lookup {
    type Tree := [Leaf(Int), Branch(List(Tree))]
    type Chain := [End, Link(Int, Chain)]
    type Named := [Done, Then(String, Named)]
    type Dir := {name: String, kids: List(Dir)}
    type A := [X(Int), Y(B)]
    type B := [Z, W(A)]
    type Msg := [Add(String), Done, Remove(Int)]
    type Node(m) := [Text(String), Column(List(Node(m))), Button(String, m)]
    tree :: (Tree) => Tree
    fn tree(t) { t }
    chain :: (Chain) => Chain
    fn chain(c) { c }
    dir :: (Dir) => Dir
    fn dir(d) { d }
    mutual :: (A) => A
    fn mutual(a) { a }
    view :: (Node(Msg)) => Node(Msg)
    fn view(n) { n }
    failing :: (Int) ={HostError}> Tree
    fn failing(n) { Leaf(n) }
}

runTree :: (Lookup.Tree) => Lookup.Tree
fn runTree(t) { Lookup.tree(t) }
runChain :: (Lookup.Chain) => Lookup.Chain
fn runChain(c) { Lookup.chain(c) }
runDir :: (Lookup.Dir) => Lookup.Dir
fn runDir(d) { Lookup.dir(d) }
runMutual :: (Lookup.A) => Lookup.A
fn runMutual(a) { Lookup.mutual(a) }
runView :: (Lookup.Node(Lookup.Msg)) => Lookup.Node(Lookup.Msg)
fn runView(n) { Lookup.view(n) }
runFailing :: (Int) ={HostError}> Lookup.Tree
fn runFailing(n) { Lookup.failing(n) }
echoTree :: (Lookup.Tree) => Lookup.Tree
fn echoTree(t) { t }
echoChain :: (Lookup.Chain) => Lookup.Chain
fn echoChain(c) { c }
echoDir :: (Lookup.Dir) => Lookup.Dir
fn echoDir(d) { d }
echoMutual :: (Lookup.A) => Lookup.A
fn echoMutual(a) { a }
echoNamed :: (Lookup.Named) => Lookup.Named
fn echoNamed(n) { n }
echoView :: (Lookup.Node(Lookup.Msg)) => Lookup.Node(Lookup.Msg)
fn echoView(n) { n }
grow :: (Lookup.Chain) => Lookup.Chain
fn grow(c) { Lookup.Chain.Link(0, c) }
`;

const HOSTED = ['tree', 'chain', 'dir', 'mutual', 'view', 'failing'] as const;
const EXPORTS = [
    'runTree',
    'runChain',
    'runDir',
    'runMutual',
    'runView',
    'runFailing',
    'echoTree',
    'echoChain',
    'echoDir',
    'echoMutual',
    'echoNamed',
    'echoView',
    'grow',
];

function emitCorpus(
    optimize: boolean,
    profile: 'c-native' | 'emscripten-node' | 'wasm-browser' = 'c-native',
    assemble = false,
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
        target: assemble
            ? detectTarget('wasm32')
            : profile === 'c-native'
              ? cNativeTarget
              : wasm32Emscripten(
                    'test',
                    profile === 'wasm-browser' ? 'emscripten-browser' : 'emscripten-node',
                ),
        ...(assemble
            ? {
                  assembly: {
                      root: '/assembly',
                      profile,
                      declaration: { sources: ['host/c/main.c'] },
                  },
              }
            : {}),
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
    const root = mkdtempSync(join(tmpdir(), 'boundary-c-recursive-'));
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
    const alias = (name: string): string => {
        const match = new RegExp(`typedef (lm_u_[0-9a-f]+) ${name};`).exec(header);
        if (!match) throw Error(`No alias ${name}`);
        return match[1]!;
    };
    const list = (element: string): string => {
        const match = new RegExp(
            `typedef struct (lm_l_[0-9a-f]+) \\{ const ${element} \\*data; uint64_t length; \\}`,
        ).exec(header);
        if (!match) throw Error(`No list of ${element}`);
        return match[1]!;
    };
    const unionByCases = (cases: string): string => {
        const match = new RegExp(
            `/\\* wire union ([0-9a-f]+) \\*/\\n/\\* cases: ${cases} \\*/`,
        ).exec(header);
        if (!match) throw Error(`No union with cases ${cases}`);
        return `lm_u_${match[1]}`;
    };
    const tree = alias('lm_echoTree_arg0');
    const chain = alias('lm_echoChain_arg0');
    const a = alias('lm_echoMutual_arg0');
    const named = alias('lm_echoNamed_arg0');
    const node = alias('lm_echoView_arg0');
    const dirMatch =
        /field map: f_6b696473=kids, f_6e616d65=name \*\/\nstruct (lm_t_[0-9a-f]+) \{/.exec(header);
    if (!dirMatch) throw Error('No Dir record');
    const dir = dirMatch[1]!;
    const bMatch = new RegExp(
        `wire union ${a.slice('lm_u_'.length)} \\*/[\\s\\S]*?const (lm_u_[0-9a-f]+) \\*v0; \\} c2;/\\* Y \\*/`,
    ).exec(header);
    if (!bMatch) throw Error('No B union');
    return {
        tree,
        trees: list(tree),
        chain,
        named,
        dir,
        dirs: list(dir),
        a,
        b: bMatch[1]!,
        node,
        nodes: list(node),
        msg: unionByCases('1=Add, 2=Done, 3=Remove'),
    };
}

const MAX = LM_WIRE_MAX_DEPTH;

const HOST = (t: ReturnType<typeof declaredTypes>) => String.raw`
#include "bindings.h"
#include "bindings_internal.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_DEPTH ${MAX}u

/* ---- the counting allocator the program side is compiled against (see alloc_hook.h) ---- */
long g_allocs = 0, g_frees = 0;
void *lm_test_malloc(size_t n) { void *p = malloc(n); if (p) g_allocs++; return p; }
void *lm_test_calloc(size_t a, size_t b) { void *p = calloc(a, b); if (p) g_allocs++; return p; }
void *lm_test_realloc(void *p, size_t n) { void *q = realloc(p, n); if (!p && q) g_allocs++; return q; }
void lm_test_free(void *p) { if (p) g_frees++; free(p); }

typedef ${t.tree} Tree;
typedef ${t.trees} Trees;
typedef ${t.chain} Chain;
typedef ${t.named} Named;
typedef ${t.dir} Dir;
typedef ${t.dirs} Dirs;
typedef ${t.a} NodeA;
typedef ${t.b} NodeB;
typedef ${t.node} Node;
typedef ${t.nodes} Nodes;
typedef ${t.msg} Msg;

#define T_LEAF ${t.tree}_Leaf
#define T_BRANCH ${t.tree}_Branch
#define T_GET_LEAF ${t.tree}__get_Leaf
#define T_GET_BRANCH ${t.tree}__get_Branch
#define C_END ${t.chain}_End
#define C_LINK ${t.chain}_Link
#define C_GET_LINK ${t.chain}__get_Link
#define C_IS_END ${t.chain}__is_End
#define NM_DONE ${t.named}_Done
#define NM_THEN ${t.named}_Then
#define NM_GET_THEN ${t.named}__get_Then
#define NM_IS_DONE ${t.named}__is_Done
#define A_X ${t.a}_X
#define A_Y ${t.a}_Y
#define A_GET_X ${t.a}__get_X
#define A_GET_Y ${t.a}__get_Y
#define B_Z ${t.b}_Z
#define B_W ${t.b}_W
#define B_GET_W ${t.b}__get_W
#define B_IS_Z ${t.b}__is_Z
#define N_TEXT ${t.node}_Text
#define N_COLUMN ${t.node}_Column
#define N_BUTTON ${t.node}_Button
#define N_GET_TEXT ${t.node}__get_Text
#define N_GET_COLUMN ${t.node}__get_Column
#define N_GET_BUTTON ${t.node}__get_Button
#define M_ADD ${t.msg}_Add
#define M_DONE ${t.msg}_Done
#define M_REMOVE ${t.msg}_Remove
#define M_GET_ADD ${t.msg}__get_Add
#define M_GET_REMOVE ${t.msg}__get_Remove
#define M_IS_DONE ${t.msg}__is_Done
#define KIDS f_6b696473
#define NAME f_6e616d65

static const char *g_case = "";
static int g_releases = 0;
static int g_calls = 0;
static size_t g_n = 0;        /* a size the hosted operation uses to build its result */
static long g_poison = -1;    /* tree depth whose node gets an invalid tag in a hosted result */

static const uint8_t BAD[] = {0xC3, 0x28};
static lm_view text(const char *value) { return (lm_view){(const uint8_t *)value, (uint64_t)strlen(value)}; }
static int view_is(lm_view view, const char *expected) {
    return view.length == strlen(expected) && (view.length == 0 || memcmp(view.data, expected, (size_t)view.length) == 0);
}

/* ---- host-owned storage for the values the host builds: freed in one go after each call ---- */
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
static lm_view pool_text(Pool *pool, const char *value, size_t extra) {
    size_t length = strlen(value);
    unsigned char *copy = pool_alloc(pool, length + extra);
    memcpy(copy, value, length);
    for (size_t i = 0; i < extra; i++) copy[length + i] = '!';
    return (lm_view){copy, (uint64_t)(length + extra)};
}
static lm_view pool_view(Pool *pool, lm_view v, size_t extra) {
    unsigned char *copy = pool_alloc(pool, (size_t)v.length + extra);
    if (v.length) memcpy(copy, v.data, (size_t)v.length);
    for (size_t i = 0; i < extra; i++) copy[v.length + i] = '!';
    return (lm_view){copy, v.length + extra};
}

/* ---- builders (host side) ---- */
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
    Tree *top = tree_array(4);
    Tree *mid = tree_array(2);
    Tree *low = tree_array(1);
    low[0] = T_LEAF(3);
    mid[0] = T_LEAF(2);
    mid[1] = tree_branch(1, low);
    top[0] = T_LEAF(1);
    top[1] = tree_branch(0, NULL);
    top[2] = tree_branch(2, mid);
    top[3] = T_LEAF(4);
    return tree_branch(4, top);
}
static Chain *chain_nodes(size_t links, int64_t base) {
    Chain *nodes = halloc((links + 1) * sizeof(Chain));
    nodes[links] = C_END();
    for (size_t i = links; i-- > 0;) nodes[i] = C_LINK(base + (int64_t)i, &nodes[i + 1]);
    return nodes;
}
static int tree_eq(const Tree *a, const Tree *b, int64_t delta) {
    int64_t x, y;
    Trees ka, kb;
    if (T_GET_LEAF(a, &x)) return T_GET_LEAF(b, &y) && y == x + delta;
    if (!T_GET_BRANCH(a, &ka) || !T_GET_BRANCH(b, &kb) || ka.length != kb.length) return 0;
    for (uint64_t i = 0; i < ka.length; i++) if (!tree_eq(&ka.data[i], &kb.data[i], delta)) return 0;
    return 1;
}
/* Iterative: chains here are thousands long. Returns the number of links, or -1 on a malformed end. */
static long chain_check(const Chain *c, int64_t base, int64_t delta) {
    long n = 0;
    int64_t v;
    const Chain *next;
    while (C_GET_LINK(c, &v, &next)) {
        if (v != base + n + delta) return -1;
        n++;
        c = next;
    }
    return C_IS_END(c) ? n : -1;
}
static NodeA a_value(int shape) {
    /* shape 0: X(7); 1: Y(Z); 2: Y(W(X(8))); 3: Y(W(Y(W(X(9))))) */
    NodeA *x = halloc(sizeof *x);
    NodeB *bs = halloc(4 * sizeof *bs);
    NodeA *as = halloc(4 * sizeof *as);
    switch (shape) {
        case 0: return A_X(7);
        case 1: bs[0] = B_Z(); return A_Y(&bs[0]);
        case 2: x[0] = A_X(8); bs[0] = B_W(&x[0]); return A_Y(&bs[0]);
        default:
            as[0] = A_X(9);
            bs[0] = B_W(&as[0]);
            as[1] = A_Y(&bs[0]);
            bs[1] = B_W(&as[1]);
            return A_Y(&bs[1]);
    }
}
static int a_eq(const NodeA *a, const NodeA *b, int64_t delta);
static int b_eq(const NodeB *a, const NodeB *b, int64_t delta) {
    const NodeA *x, *y;
    if (B_IS_Z(a)) return B_IS_Z(b);
    return B_GET_W(a, &x) && B_GET_W(b, &y) && a_eq(x, y, delta);
}
static int a_eq(const NodeA *a, const NodeA *b, int64_t delta) {
    int64_t x, y;
    const NodeB *p, *q;
    if (A_GET_X(a, &x)) return A_GET_X(b, &y) && y == x + delta;
    return A_GET_Y(a, &p) && A_GET_Y(b, &q) && b_eq(p, q, delta);
}

/* Copies a value (for the hosted operations that return a new value); delta is added to numbers. */
static Tree copy_tree(Pool *pool, const Tree *t, long depth) {
    int64_t n;
    Trees kids;
    Tree out;
    if (T_GET_LEAF(t, &n)) out = T_LEAF(n + 1);
    else {
        assert(T_GET_BRANCH(t, &kids));
        Tree *copy = pool_alloc(pool, (size_t)kids.length * sizeof *copy);
        for (uint64_t i = 0; i < kids.length; i++) copy[i] = copy_tree(pool, &kids.data[i], depth + 1);
        out = T_BRANCH((Trees){kids.length ? copy : NULL, kids.length});
    }
    if (depth == g_poison) out.tag = 9;
    return out;
}
static lm_status h_tree(void *context, const Tree *a0, lm_h_tree_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_h_tree_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    if (strcmp(g_case, "deep") == 0) {
        Tree *nodes = pool_alloc(pool, (g_n + 1) * sizeof *nodes);
        nodes[g_n] = T_LEAF(1);
        for (size_t i = g_n; i-- > 0;) nodes[i] = T_BRANCH((Trees){&nodes[i + 1], 1});
        out->as.ok.value = nodes[0];
        return out->status;
    }
    if (strcmp(g_case, "cyclic") == 0) {
        Tree *node = pool_alloc(pool, sizeof *node);
        *node = T_BRANCH((Trees){node, 1});
        out->as.ok.value = *node;
        return out->status;
    }
    if (strcmp(g_case, "nulldata") == 0) { out->as.ok.value = T_BRANCH((Trees){NULL, 2}); return out->status; }
    out->as.ok.value = copy_tree(pool, a0, 0);
    return out->status;
}
static lm_status h_chain(void *context, const Chain *a0, lm_h_chain_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_h_chain_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    size_t links = 0;
    if (strcmp(g_case, "deep") == 0) links = g_n;
    else {
        int64_t v;
        const Chain *next, *cur = a0;
        while (C_GET_LINK(cur, &v, &next)) { links++; cur = next; }
    }
    Chain *nodes = pool_alloc(pool, (links + 1) * sizeof *nodes);
    nodes[links] = C_END();
    for (size_t i = links; i-- > 0;) nodes[i] = C_LINK((int64_t)i + 1, &nodes[i + 1]);
    if (strcmp(g_case, "cyclic") == 0 && links) nodes[links - 1] = C_LINK(5, &nodes[0]);
    if (strcmp(g_case, "nullref") == 0 && links) nodes[links - 1] = C_LINK(5, NULL);
    out->as.ok.value = nodes[0];
    return out->status;
}
static Dir copy_dir(Pool *pool, const Dir *d) {
    Dir out = {0};
    out.NAME = pool_view(pool, d->NAME, 1);
    if (d->KIDS.length) {
        Dir *kids = pool_alloc(pool, (size_t)d->KIDS.length * sizeof *kids);
        for (uint64_t i = 0; i < d->KIDS.length; i++) kids[i] = copy_dir(pool, &d->KIDS.data[i]);
        out.KIDS = (Dirs){kids, d->KIDS.length};
    }
    return out;
}
static lm_status h_dir(void *context, const Dir *a0, lm_h_dir_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_h_dir_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    out->as.ok.value = copy_dir(pool, a0);
    return out->status;
}
static NodeA copy_a(Pool *pool, const NodeA *a);
static NodeB copy_b(Pool *pool, const NodeB *b) {
    const NodeA *x;
    if (B_IS_Z(b)) return B_Z();
    assert(B_GET_W(b, &x));
    NodeA *copy = pool_alloc(pool, sizeof *copy);
    *copy = copy_a(pool, x);
    return B_W(copy);
}
static NodeA copy_a(Pool *pool, const NodeA *a) {
    int64_t n;
    const NodeB *b;
    if (A_GET_X(a, &n)) return A_X(n + 1);
    assert(A_GET_Y(a, &b));
    NodeB *copy = pool_alloc(pool, sizeof *copy);
    *copy = copy_b(pool, b);
    return A_Y(copy);
}
static lm_status h_mutual(void *context, const NodeA *a0, lm_h_mutual_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_h_mutual_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    out->as.ok.value = copy_a(pool, a0);
    return out->status;
}
/* The input is borrowed for the call only: a string in a message is copied into the pool. */
static Msg copy_msg(Pool *pool, const Msg *m) {
    lm_view s;
    if (M_GET_ADD(m, &s)) return M_ADD(pool_view(pool, s, 0));
    return *m;
}
static Node copy_node(Pool *pool, const Node *n) {
    lm_view s, label;
    Nodes kids;
    Msg m;
    if (N_GET_TEXT(n, &s)) return N_TEXT(pool_view(pool, s, 1));
    if (N_GET_COLUMN(n, &kids)) {
        Node *copy = pool_alloc(pool, (size_t)kids.length * sizeof *copy);
        for (uint64_t i = 0; i < kids.length; i++) copy[i] = copy_node(pool, &kids.data[i]);
        return N_COLUMN((Nodes){kids.length ? copy : NULL, kids.length});
    }
    assert(N_GET_BUTTON(n, &label, &m));
    return N_BUTTON(pool_view(pool, label, 1), copy_msg(pool, &m));
}
static lm_status h_view(void *context, const Node *a0, lm_h_view_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_h_view_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    out->as.ok.value = copy_node(pool, a0);
    return out->status;
}
/* Error row: 1=Bad(Tree), 2=Broken(String). */
static lm_status h_failing(void *context, int64_t a0, lm_h_failing_outcome *out) {
    (void)context;
    g_calls++;
    *out = (lm_h_failing_outcome){0};
    Pool *pool = pool_new(&out->owner);
    if (strcmp(g_case, "bad") == 0 || strcmp(g_case, "badbad") == 0) {
        Tree *kids = pool_alloc(pool, 3 * sizeof *kids);
        Tree *low = pool_alloc(pool, 2 * sizeof *low);
        low[0] = T_LEAF(2);
        low[1] = T_BRANCH((Trees){NULL, 0});
        kids[0] = T_LEAF(1);
        kids[1] = T_BRANCH((Trees){low, 2});
        kids[2] = T_LEAF(a0);
        if (strcmp(g_case, "badbad") == 0) low[1].tag = 9;
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1;
        out->as.declared.error.as.c1.v0 = T_BRANCH((Trees){kids, 3});
    } else if (strcmp(g_case, "broken") == 0) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 2;
        out->as.declared.error.as.c2.v0 = pool_text(pool, "boom", 0);
    } else {
        out->status = LM_STATUS_OK;
        out->as.ok.value = T_LEAF(a0);
    }
    return out->status;
}

static lm_instance *start(void) {
    lm_host host = {0};
    host.host_h_tree = h_tree;
    host.host_h_chain = h_chain;
    host.host_h_dir = h_dir;
    host.host_h_mutual = h_mutual;
    host.host_h_view = h_view;
    host.host_h_failing = h_failing;
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    assert(lm_create(&host, &instance, &failure) == LM_STATUS_OK);
    return instance;
}
/* Every program-side allocation made during a scenario is freed once its outcome is released.
   The instance tracks each runtime allocation and frees what is left when it is destroyed, so a
   leak is only visible BEFORE the destroy. A program's own result is never released by the entry
   (it stays on the instance until destroy, by design), so the check "the instance holds nothing"
   is made where only the input conversion ran: an export whose argument was refused. The counting
   allocator (see alloc_hook.h) also covers what the instance does not track, the output arenas. */
static void settle_at(lm_instance *instance, lm_status status, int checked, int line) {
    if (checked && status == LM_STATUS_FATAL && instance->allocations) {
        fprintf(stderr, "leak: a refused argument left runtime allocations (line %d)\n", line);
        abort();
    }
    assert(lm_destroy(instance) == LM_STATUS_OK);
    if (g_allocs != g_frees) { fprintf(stderr, "leak: %ld allocations, %ld frees\n", g_allocs, g_frees); abort(); }
}
#define settle(instance) settle_at(instance, LM_STATUS_OK, 0, __LINE__)
#define settle_input(instance, status) settle_at(instance, status, 1, __LINE__)
#define RELEASE(out) do { if ((out).owner.release) (out).owner.release((out).owner.context); } while (0)
#define EXPECT_FATAL(status, out, expected) do { \
    assert((status) == LM_STATUS_FATAL); \
    assert(strcmp((out).as.failure.code, expected) == 0); \
    RELEASE(out); } while (0)

/* One call of an export taking one parameter; N makes the names unique within a block. */
#define CALL(NAME, ARG, N) \
    lm_instance *instance##N = start(); \
    lm_##NAME##_args args##N = {ARG}; \
    lm_##NAME##_outcome out##N = {0}; \
    lm_status status##N = app_##NAME(instance##N, &args##N, &out##N);

int main(void) {
    int before;

    /* ---- Tree: a recursive union through a list, both directions ---- */
    {
        CALL(echoTree, sample_tree(), 1)
        assert(status1 == LM_STATUS_OK);
        Tree input = sample_tree();
        assert(tree_eq(&input, &out1.as.ok.value, 0));
        RELEASE(out1);
        settle_input(instance1, status1);
    }
    {
        /* The hosted operation copies the tree: the program's value goes out as pointers and
           lists, the host's result comes back, and the producer's storage is released (poisoned
           and freed) before the host reads what the program returned. */
        before = g_releases;
        CALL(runTree, sample_tree(), 1)
        assert(status1 == LM_STATUS_OK);
        assert(g_releases == before + 1);
        Tree input = sample_tree();
        assert(tree_eq(&input, &out1.as.ok.value, 1));
        RELEASE(out1);
        settle(instance1);
    }
    {
        /* A leaf, an empty branch and a wide branch. */
        Tree leaf = T_LEAF(-5);
        CALL(echoTree, leaf, 1)
        assert(status1 == LM_STATUS_OK && tree_eq(&leaf, &out1.as.ok.value, 0));
        RELEASE(out1);
        settle_input(instance1, status1);
        Tree empty = tree_branch(0, NULL);
        CALL(echoTree, empty, 2)
        assert(status2 == LM_STATUS_OK && tree_eq(&empty, &out2.as.ok.value, 0));
        assert(out2.as.ok.value.as.c1.v0.length == 0);
        RELEASE(out2);
        settle_input(instance2, status2);
    }
    {
        size_t n = 20000;
        Tree *kids = tree_array(n);
        for (size_t i = 0; i < n; i++) kids[i] = T_LEAF((int64_t)i);
        Tree wide = tree_branch(n, kids);
        CALL(runTree, wide, 1)
        assert(status1 == LM_STATUS_OK && tree_eq(&wide, &out1.as.ok.value, 1));
        RELEASE(out1);
        settle(instance1);
    }

    /* ---- Chain: direct recursion is a pointer field ---- */
    for (size_t links = 0; links <= 12; links += (links < 3 ? 1 : 9)) {
        Chain *c = chain_nodes(links, 100);
        CALL(echoChain, c[0], 1)
        assert(status1 == LM_STATUS_OK);
        assert(chain_check(&out1.as.ok.value, 100, 0) == (long)links);
        RELEASE(out1);
        settle_input(instance1, status1);
        Chain *d = chain_nodes(links, 0);
        CALL(runChain, d[0], 2)
        assert(status2 == LM_STATUS_OK);
        assert(chain_check(&out2.as.ok.value, 1, 0) == (long)links); /* the host returned 1..n */
        RELEASE(out2);
        settle(instance2);
    }

    /* ---- a case with owned items before the recursive one: a failure releases the earlier items ---- */
    {
        const char *names[] = {"alpha", "beta", "gamma", "delta"};
        Named *nodes = halloc(5 * sizeof *nodes);
        nodes[4] = NM_DONE();
        for (int i = 3; i >= 0; i--) nodes[i] = NM_THEN(text(names[i]), &nodes[i + 1]);
        CALL(echoNamed, nodes[0], 1)
        assert(status1 == LM_STATUS_OK);
        const Named *cur = &out1.as.ok.value;
        for (int i = 0; i < 4; i++) {
            lm_view s;
            const Named *next;
            assert(NM_GET_THEN(cur, &s, &next) && view_is(s, names[i]));
            cur = next;
        }
        assert(NM_IS_DONE(cur));
        RELEASE(out1);
        settle_input(instance1, status1);
        /* The far end is invalid: three strings were copied by then. */
        nodes[4].tag = 9;
        CALL(echoNamed, nodes[0], 2)
        EXPECT_FATAL(status2, out2, "invalid-value");
        settle_input(instance2, status2);
        /* The recursive slot is NULL after a string that copied fine. */
        nodes[4] = NM_DONE();
        nodes[3] = NM_THEN(text("delta"), NULL);
        CALL(echoNamed, nodes[0], 3)
        EXPECT_FATAL(status3, out3, "invalid-value");
        settle_input(instance3, status3);
        /* A bad string at the third level: the first two were copied and are released. */
        nodes[3] = NM_THEN(text("delta"), &nodes[4]);
        nodes[2] = NM_THEN((lm_view){BAD, 2}, &nodes[3]);
        CALL(echoNamed, nodes[0], 4)
        EXPECT_FATAL(status4, out4, "invalid-value");
        settle_input(instance4, status4);
    }

    /* ---- a recursive record with a list of itself ---- */
    {
        Dir *kids = halloc(3 * sizeof *kids);
        Dir *deeper = halloc(sizeof *deeper);
        deeper[0] = (Dir){0};
        deeper[0].NAME = text("leaf");
        kids[0].NAME = text("a");
        kids[1].NAME = text("b");
        kids[1].KIDS = (Dirs){deeper, 1};
        kids[2].NAME = text("");
        Dir root = {0};
        root.NAME = text("root");
        root.KIDS = (Dirs){kids, 3};
        CALL(echoDir, root, 1)
        assert(status1 == LM_STATUS_OK);
        Dir back = out1.as.ok.value;
        assert(view_is(back.NAME, "root") && back.KIDS.length == 3);
        assert(view_is(back.KIDS.data[0].NAME, "a") && back.KIDS.data[0].KIDS.length == 0);
        assert(view_is(back.KIDS.data[1].NAME, "b") && back.KIDS.data[1].KIDS.length == 1);
        assert(view_is(back.KIDS.data[1].KIDS.data[0].NAME, "leaf"));
        assert(view_is(back.KIDS.data[2].NAME, ""));
        RELEASE(out1);
        settle_input(instance1, status1);
        CALL(runDir, root, 2)
        assert(status2 == LM_STATUS_OK);
        back = out2.as.ok.value;
        assert(view_is(back.NAME, "root!") && view_is(back.KIDS.data[1].KIDS.data[0].NAME, "leaf!"));
        RELEASE(out2);
        settle(instance2);
    }

    /* ---- mutual recursion: each member is a pointer to the other ---- */
    for (int shape = 0; shape < 4; shape++) {
        NodeA a = a_value(shape);
        CALL(echoMutual, a, 1)
        assert(status1 == LM_STATUS_OK && a_eq(&a, &out1.as.ok.value, 0));
        RELEASE(out1);
        settle_input(instance1, status1);
        CALL(runMutual, a, 2)
        assert(status2 == LM_STATUS_OK && a_eq(&a, &out2.as.ok.value, 1));
        RELEASE(out2);
        settle(instance2);
    }

    /* ---- Node(Msg): a generic recursive sum with a nominal sum payload ---- */
    {
        Node *kids = halloc(4 * sizeof *kids);
        Node *inner = halloc(2 * sizeof *inner);
        Msg add = M_ADD(text("milk"));
        inner[0] = N_TEXT(text("deep"));
        inner[1] = N_BUTTON(text("remove"), M_REMOVE(7));
        kids[0] = N_TEXT(text("title"));
        kids[1] = N_BUTTON(text("add"), add);
        kids[2] = N_COLUMN((Nodes){inner, 2});
        kids[3] = N_COLUMN((Nodes){NULL, 0});
        Node root = N_COLUMN((Nodes){kids, 4});
        CALL(echoView, root, 1)
        assert(status1 == LM_STATUS_OK);
        Nodes top, nested;
        lm_view s, label;
        Msg m;
        int64_t number;
        assert(N_GET_COLUMN(&out1.as.ok.value, &top) && top.length == 4);
        assert(N_GET_TEXT(&top.data[0], &s) && view_is(s, "title"));
        assert(N_GET_BUTTON(&top.data[1], &label, &m) && view_is(label, "add"));
        assert(M_GET_ADD(&m, &s) && view_is(s, "milk"));
        assert(N_GET_COLUMN(&top.data[2], &nested) && nested.length == 2);
        assert(N_GET_BUTTON(&nested.data[1], &label, &m) && view_is(label, "remove"));
        assert(M_GET_REMOVE(&m, &number) && number == 7);
        assert(N_GET_COLUMN(&top.data[3], &nested) && nested.length == 0);
        RELEASE(out1);
        settle_input(instance1, status1);
        CALL(runView, root, 2)
        assert(status2 == LM_STATUS_OK);
        assert(N_GET_COLUMN(&out2.as.ok.value, &top) && N_GET_TEXT(&top.data[0], &s) && view_is(s, "title!"));
        assert(N_GET_BUTTON(&top.data[1], &label, &m) && view_is(label, "add!"));
        assert(M_GET_ADD(&m, &s) && view_is(s, "milk"));
        RELEASE(out2);
        settle(instance2);
        /* A bad string in a button deep in the tree. */
        inner[1] = N_BUTTON((lm_view){BAD, 2}, M_DONE());
        CALL(echoView, root, 3)
        EXPECT_FATAL(status3, out3, "invalid-value");
        settle_input(instance3, status3);
    }

    /* ---- the depth cap: LM_WIRE_MAX_DEPTH levels, the outermost recursive value being level 1 ---- */
    /* A chain of n links is n + 1 levels. */
    for (size_t links = MAX_DEPTH - 2; links <= MAX_DEPTH + 1; links++) {
        Chain *c = chain_nodes(links, 0);
        CALL(echoChain, c[0], 1)
        if (links + 1 <= MAX_DEPTH) {
            assert(status1 == LM_STATUS_OK && chain_check(&out1.as.ok.value, 0, 0) == (long)links);
            RELEASE(out1);
        } else EXPECT_FATAL(status1, out1, "invalid-value");
        settle_input(instance1, status1);
    }
    /* A tree of b nested branches around one leaf is b + 1 levels. */
    for (size_t branches = MAX_DEPTH - 2; branches <= MAX_DEPTH + 1; branches++) {
        Tree t = tree_deep(branches, 5);
        CALL(echoTree, t, 1)
        if (branches + 1 <= MAX_DEPTH) {
            assert(status1 == LM_STATUS_OK && tree_eq(&t, &out1.as.ok.value, 0));
            RELEASE(out1);
        } else EXPECT_FATAL(status1, out1, "invalid-value");
        settle_input(instance1, status1);
    }
    /* Far over the cap: the converter stops at the cap, it never recurses to the host's depth. */
    {
        Chain *c = chain_nodes(300000, 0);
        CALL(echoChain, c[0], 1)
        EXPECT_FATAL(status1, out1, "invalid-value");
        settle_input(instance1, status1);
        Tree t = tree_deep(300000, 1);
        CALL(echoTree, t, 2)
        EXPECT_FATAL(status2, out2, "invalid-value");
        settle_input(instance2, status2);
    }
    /* Hosted results at and over the cap (the result is converted into the program). */
    for (size_t links = MAX_DEPTH - 1; links <= MAX_DEPTH; links++) {
        g_case = "deep"; g_n = links;
        CALL(runChain, C_END(), 1)
        g_case = "";
        if (links + 1 <= MAX_DEPTH) {
            assert(status1 == LM_STATUS_OK && chain_check(&out1.as.ok.value, 1, 0) == (long)links);
            RELEASE(out1);
        } else EXPECT_FATAL(status1, out1, "invalid-value");
        settle(instance1);
    }
    for (size_t branches = MAX_DEPTH - 1; branches <= MAX_DEPTH; branches++) {
        g_case = "deep"; g_n = branches;
        before = g_releases;
        CALL(runTree, T_LEAF(0), 1)
        g_case = "";
        assert(g_releases == before + 1); /* the producer's outcome is released either way */
        if (branches + 1 <= MAX_DEPTH) {
            assert(status1 == LM_STATUS_OK);
            Tree expected = tree_deep(branches, 1);
            assert(tree_eq(&expected, &out1.as.ok.value, 0));
            RELEASE(out1);
        } else EXPECT_FATAL(status1, out1, "invalid-value");
        settle(instance1);
    }
    /* The depth is checked on the way out too: the program makes the value one level deeper. */
    for (size_t links = MAX_DEPTH - 2; links <= MAX_DEPTH - 1; links++) {
        Chain *c = chain_nodes(links, 1);
        CALL(grow, c[0], 1)
        if (links + 2 <= MAX_DEPTH) {
            assert(status1 == LM_STATUS_OK);
            long n = 0;
            int64_t v;
            const Chain *next, *cur = &out1.as.ok.value;
            while (C_GET_LINK(cur, &v, &next)) { assert(v == (n == 0 ? 0 : n)); n++; cur = next; }
            assert(n == (long)links + 1 && C_IS_END(cur));
            RELEASE(out1);
        } else EXPECT_FATAL(status1, out1, "invalid-value");
        settle(instance1);
    }

    /* ---- a host-built cyclic pointer graph is rejected at the cap, not looped on ---- */
    {
        Chain self = {0};
        self = C_LINK(1, &self);
        CALL(echoChain, self, 1)
        EXPECT_FATAL(status1, out1, "invalid-value");
        settle_input(instance1, status1);
        Tree t;
        t = T_BRANCH((Trees){&t, 1});
        CALL(echoTree, t, 2)
        EXPECT_FATAL(status2, out2, "invalid-value");
        settle_input(instance2, status2);
        Dir d = {0};
        d.NAME = text("loop");
        d.KIDS = (Dirs){&d, 1};
        CALL(echoDir, d, 3)
        EXPECT_FATAL(status3, out3, "invalid-value");
        settle_input(instance3, status3);
        NodeA a = {0};
        NodeB b = {0};
        a = A_Y(&b);
        b = B_W(&a);
        CALL(echoMutual, a, 4)
        EXPECT_FATAL(status4, out4, "invalid-value");
        settle_input(instance4, status4);
        /* A hosted result that is cyclic, too. */
        Chain *nodes = chain_nodes(3, 0);
        g_case = "cyclic";
        CALL(runChain, nodes[0], 5)
        g_case = "";
        EXPECT_FATAL(status5, out5, "invalid-value");
        settle(instance5);
        g_case = "cyclic";
        CALL(runTree, T_LEAF(0), 6)
        g_case = "";
        EXPECT_FATAL(status6, out6, "invalid-value");
        settle(instance6);
    }

    /* ---- invalid input anywhere in the value releases the partly built copy exactly once ---- */
    {
        /* A bad tag at the end of a chain, after fifty good links (each link boxed a tuple). */
        Chain *c = chain_nodes(50, 0);
        c[50].tag = 9;
        CALL(echoChain, c[0], 1)
        EXPECT_FATAL(status1, out1, "invalid-value");
        settle_input(instance1, status1);
        /* A NULL where the recursive value is required, deep in the chain. */
        Chain *d = chain_nodes(40, 0);
        d[39] = C_LINK(39, NULL);
        CALL(echoChain, d[0], 2)
        EXPECT_FATAL(status2, out2, "invalid-value");
        settle_input(instance2, status2);
        /* A bad tag in the third child of a branch deep in a tree, after siblings that built. */
        Tree *top = tree_array(3);
        Tree *mid = tree_array(3);
        Tree *low = tree_array(2);
        low[0] = T_LEAF(1);
        low[1] = tree_branch(1, &low[0]);
        mid[0] = T_LEAF(2);
        mid[1] = tree_branch(2, low);
        mid[2] = T_LEAF(3);
        mid[2].tag = 9;
        top[0] = T_LEAF(4);
        top[1] = tree_branch(3, mid);
        top[2] = T_LEAF(5);
        Tree t = tree_branch(3, top);
        CALL(echoTree, t, 3)
        EXPECT_FATAL(status3, out3, "invalid-value");
        settle_input(instance3, status3);
        /* A NULL list with a length inside a branch. */
        Tree *wrap = tree_array(2);
        wrap[0] = T_LEAF(1);
        wrap[1] = T_BRANCH((Trees){NULL, 3});
        Tree bad = tree_branch(2, wrap);
        CALL(echoTree, bad, 4)
        EXPECT_FATAL(status4, out4, "invalid-value");
        settle_input(instance4, status4);
        /* A zero tag: no case at all. */
        Tree zero = {0};
        CALL(echoTree, zero, 5)
        EXPECT_FATAL(status5, out5, "invalid-value");
        settle_input(instance5, status5);
        /* A mutual pair whose far end is invalid. */
        NodeA a = a_value(3);
        ((NodeA *)a.as.c2.v0->as.c1.v0)->tag = 9;
        CALL(echoMutual, a, 6)
        EXPECT_FATAL(status6, out6, "invalid-value");
        settle_input(instance6, status6);
        /* A recursive record with a bad name in a nested child. */
        Dir *kids = halloc(2 * sizeof *kids);
        Dir *deeper = halloc(sizeof *deeper);
        deeper[0].NAME = (lm_view){BAD, 2};
        kids[0].NAME = text("ok");
        kids[1].NAME = text("holder");
        kids[1].KIDS = (Dirs){deeper, 1};
        Dir root = {0};
        root.NAME = text("root");
        root.KIDS = (Dirs){kids, 2};
        CALL(echoDir, root, 7)
        EXPECT_FATAL(status7, out7, "invalid-value");
        settle_input(instance7, status7);
    }
    {
        /* The host's own result is invalid at some depth: the hosted outcome is still released
           exactly once, and nothing the conversion built is left behind. */
        for (long depth = 0; depth <= 2; depth++) {
            g_poison = depth;
            before = g_releases;
            CALL(runTree, sample_tree(), 1)
            g_poison = -1;
            assert(g_releases == before + 1);
            EXPECT_FATAL(status1, out1, "invalid-value");
            settle(instance1);
        }
        g_case = "nulldata";
        CALL(runTree, sample_tree(), 2)
        g_case = "";
        EXPECT_FATAL(status2, out2, "invalid-value");
        settle(instance2);
        Chain *c = chain_nodes(5, 0);
        g_case = "nullref";
        CALL(runChain, c[0], 3)
        g_case = "";
        EXPECT_FATAL(status3, out3, "invalid-value");
        settle(instance3);
    }

    /* ---- a recursive value in a checked-error payload ---- */
    {
        g_case = "bad";
        CALL(runFailing, 9, 1)
        g_case = "";
        assert(status1 == LM_STATUS_DECLARED_ERROR);
        assert(out1.as.declared.error.tag == 1);
        Tree payload = out1.as.declared.error.as.c1.v0;
        Trees kids, low;
        int64_t leaf;
        assert(T_GET_BRANCH(&payload, &kids) && kids.length == 3);
        assert(T_GET_LEAF(&kids.data[0], &leaf) && leaf == 1);
        assert(T_GET_LEAF(&kids.data[2], &leaf) && leaf == 9);
        assert(T_GET_BRANCH(&kids.data[1], &low) && low.length == 2);
        assert(T_GET_LEAF(&low.data[0], &leaf) && leaf == 2);
        assert(T_GET_BRANCH(&low.data[1], &low) && low.length == 0);
        RELEASE(out1);
        settle(instance1);
        g_case = "broken";
        CALL(runFailing, 9, 2)
        g_case = "";
        assert(status2 == LM_STATUS_DECLARED_ERROR && out2.as.declared.error.tag == 2);
        assert(view_is(out2.as.declared.error.as.c2.v0, "boom"));
        RELEASE(out2);
        settle(instance2);
        CALL(runFailing, 9, 3)
        assert(status3 == LM_STATUS_OK);
        Tree nine = T_LEAF(9);
        assert(tree_eq(&nine, &out3.as.ok.value, 0));
        RELEASE(out3);
        settle(instance3);
        /* A malformed recursive payload in the error: the host's outcome is rejected. */
        g_case = "badbad";
        CALL(runFailing, 9, 4)
        g_case = "";
        EXPECT_FATAL(status4, out4, "invalid-value");
        settle(instance4);
    }

    /* ---- the output outlives the instance and the producer's storage ---- */
    {
        CALL(runTree, sample_tree(), 1)
        assert(status1 == LM_STATUS_OK);
        Tree copy = out1.as.ok.value;
        assert(lm_destroy(instance1) == LM_STATUS_OK);
        Tree input = sample_tree();
        assert(tree_eq(&input, &copy, 1));
        RELEASE(out1);
        hfree_all();
        assert(g_allocs == g_frees);
    }

    assert(g_calls > 0);
    /* Only the sanitizer builds link the counting allocator; then the counts must be real. */
    if (g_allocs) { assert(g_allocs > 1000); puts("OK counted"); }
    else puts("OK");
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

describe('C recursive types: generated declarations', () => {
    it('forward-declares every recursive type, and members are pointers or list elements', () => {
        const emitted = emitCorpus(true);
        const header = emitted.files.find((f) => f.path === 'generated/bindings.h')!.text;
        const types = declaredTypes(header);
        const forward = (name: string) => `typedef struct ${name} ${name};`;
        for (const name of [types.tree, types.chain, types.dir, types.a, types.b, types.node])
            expect(header).toContain(forward(name));
        // A direct recursive field is a pointer; a list element is not.
        expect(header).toContain(`const ${types.chain} *v1;`);
        expect(header).toMatch(new RegExp(`${types.trees} v0;`));
        expect(header).toContain(`typedef struct ${types.trees} { const ${types.tree} *data;`);
        // The recursion helpers carry the depth, and the cap is defined once.
        const program = emitted.files.find((f) => f.path === 'generated/program.c')!.text;
        expect(program).toContain(`#define LM_WIRE_MAX_DEPTH ${LM_WIRE_MAX_DEPTH}u`);
        expect(program).toContain('if (depth >= LM_WIRE_MAX_DEPTH)');
        expect(program).toContain('_Alignas(max_align_t) unsigned char bytes[]');
    });

    it('a boundary without recursion carries no depth machinery', () => {
        const fixture = buildBoundaryFixture({
            root: '/main.lm',
            modules: {
                '/main.lm': 'import Lookup\n()',
                '/Lookup.lm': `type Lookup := {}
impl Lookup {
    step :: (Int) => Int
    fn step(n) { n }
}
run :: (Int) => Int
fn run(n) { Lookup.step(n) }
`,
            },
            operations: [{ module: '/Lookup.lm', name: 'Lookup.step', ownerId: 'fixture' }],
            exports: [{ name: 'run' }],
            profile: 'c-native',
            target: cNativeTarget,
        });
        fixture.spec.bindings = {
            kind: 'parsed',
            file: {
                schemaVersion: 1,
                abiVersion: 1,
                hosted: fixture.operations.map((operation) => ({
                    operation: operation.id,
                    symbol: 'host_h_step',
                })),
                exports: fixture.exports.map((entry) => ({
                    definition: entry.definition,
                    symbol: 'app_run',
                })),
            },
        };
        const checked = fixture.validate();
        if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
        const program = emitBoundary(checked.value, defaultBoundaryTargets).files.find(
            (f) => f.path === 'generated/program.c',
        )!.text;
        expect(program).not.toContain('LM_WIRE_MAX_DEPTH');
        expect(program).not.toContain('uint32_t depth');
    });
});

describe('C recursive types: profiles generated from C', () => {
    it('emscripten-node and wasm-browser publish the same API as c-native', () => {
        const native = emitCorpus(true);
        const text = (e: EmittedBoundary, path: string) =>
            e.files.find((f) => f.path === path)!.text;
        for (const profile of ['emscripten-node', 'wasm-browser'] as const) {
            const emitted = emitCorpus(true, profile);
            expect(text(emitted, 'generated/bindings.h')).toBe(
                text(native, 'generated/bindings.h'),
            );
            expect(text(emitted, 'generated/program.c')).toContain(
                'if (depth >= LM_WIRE_MAX_DEPTH)',
            );
        }
    });
});

describe('C recursive types: conformance under sanitizers', () => {
    for (const optimize of [false, true])
        it(`converts recursive values in both directions (optimized=${optimize})`, () => {
            if (unavailable) {
                console.warn(`[c-recursive] UNAVAILABLE optimized=${optimize}: ${unavailable}`);
                return;
            }
            const emitted = emitCorpus(optimize);
            const header = emitted.files.find((f) => f.path === 'generated/bindings.h')!.text;
            const root = stage(emitted);
            writeFileSync(join(root, 'main.c'), HOST(declaredTypes(header)));
            writeFileSync(join(root, 'alloc_hook.h'), HOOK);
            const level = optimize ? '-O2' : '-O0';
            const compile = (sources: string[], out: string, extra: string[] = []) =>
                run(
                    'clang',
                    [...cFlags, level, '-Igenerated', '-I.', ...extra, '-c', ...sources, '-o', out],
                    root,
                );
            // Only the generated sources see the counting allocator.
            compile(['generated/program.c'], 'program.o', ['-include', 'alloc_hook.h']);
            compile(['generated/bindings.c'], 'bindings.o', ['-include', 'alloc_hook.h']);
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
            ).toBe('OK counted\n');
        });
});

const hasEmcc = spawnSync('emcc', ['--version']).status === 0;
if (!hasEmcc) {
    if (process.env.LAMINAR_REQUIRE_C_RECURSIVE)
        throw Error(
            'LAMINAR_REQUIRE_C_RECURSIVE: emscripten-node is unavailable (no emcc on PATH)',
        );
    console.warn('[c-recursive] UNAVAILABLE emscripten-node: no emcc on PATH. Not run.');
}

describe('C recursive types: Emscripten (the same converters, 32-bit, an assembled artifact)', () => {
    it('links with a stack that holds the depth cap, only for a recursive boundary', () => {
        for (const profile of ['emscripten-node', 'wasm-browser'] as const) {
            const recipe = emitCorpus(true, profile).recipe;
            expect(recipe.stackBytes).toBe(LM_WASM_RECURSIVE_STACK_BYTES);
        }
        expect(emitCorpus(true, 'c-native').recipe.stackBytes).toBeUndefined();
    });

    for (const optimize of [false, true])
        it(`runs the corpus under Node (optimized=${optimize})`, () => {
            if (!hasEmcc) return;
            const emitted = emitCorpus(optimize, 'emscripten-node', true);
            const header = emitted.files.find((f) => f.path === 'generated/bindings.h')!.text;
            const destination = join(
                mkdtempSync(join(tmpdir(), 'boundary-c-recursive-em-')),
                'artifact',
            );
            roots.push(dirname(destination));
            const result = assembleArtifact(emitted, {
                destination,
                inputs: memoryInputMaterializer({
                    files: [
                        {
                            path: 'host/c/main.c',
                            bytes: new TextEncoder().encode(HOST(declaredTypes(header))),
                        },
                    ],
                }),
                resolver: localToolchainResolver,
                environment: {
                    PATH: process.env.PATH ?? '',
                    HOME: process.env.HOME ?? '',
                    TMPDIR: process.env.TMPDIR ?? tmpdir(),
                } as NodeJS.ProcessEnv,
                optimization: optimize ? 2 : 0,
            });
            if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
            const ran = runArtifact(result.value, { environment: process.env });
            if (!ran.ok) throw Error(JSON.stringify(ran.diagnostics, null, 2));
            if (ran.status !== 0) throw Error(`exit ${ran.status}\n${ran.stdout}\n${ran.stderr}`);
            expect(ran.stdout).toBe('OK\n');
        });
});
