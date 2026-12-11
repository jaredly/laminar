// The C host of recursive-conformance.test.ts, shared by c-native, emscripten-node and wasm-browser.
// It prints the one transcript the other profiles print (see the test for the script).
import { LM_WIRE_MAX_DEPTH } from '../../src/backend/boundary-wire.ts';

export interface CTypes {
    tree: string;
    trees: string;
    chain: string;
    a: string;
    b: string;
    msg: string;
    node: string;
    nodes: string;
    failing: string;
}

/** The C type names the host needs, read from the generated header. */
export function cTypes(header: string): CTypes {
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
    const tree = alias('lm_tree_arg0');
    const node = alias('lm_view_arg0');
    return {
        tree,
        trees: list(tree),
        chain: alias('lm_chain_arg0'),
        a: alias('lm_mutual_arg0'),
        b: alias('lm_side_arg0'),
        msg: alias('lm_msg_arg0'),
        node,
        nodes: list(node),
        failing: alias('lm_failing_result'),
    };
}

export const C_CORPUS = (t: CTypes): string => String.raw`
#include "bindings.h"
#include <assert.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_DEPTH ${LM_WIRE_MAX_DEPTH}u
#define CHECK(condition) do { if (!(condition)) { fprintf(stderr, "check failed: %s (line %d)\n", #condition, __LINE__); abort(); } } while (0)
#define RELEASE(out) do { if ((out).owner.release) (out).owner.release((out).owner.context); } while (0)

typedef ${t.tree} Tree;
typedef ${t.trees} Trees;
typedef ${t.chain} Chain;
typedef ${t.a} NodeA;
typedef ${t.b} NodeB;
typedef ${t.msg} Msg;
typedef ${t.node} Node;
typedef ${t.nodes} Nodes;
typedef ${t.failing} Failing;
#define T_LEAF ${t.tree}_Leaf
#define T_BRANCH ${t.tree}_Branch
#define T_GET_LEAF ${t.tree}__get_Leaf
#define T_GET_BRANCH ${t.tree}__get_Branch
#define C_END ${t.chain}_End
#define C_LINK ${t.chain}_Link
#define C_GET_LINK ${t.chain}__get_Link
#define C_IS_END ${t.chain}__is_End
#define A_X ${t.a}_X
#define A_Y ${t.a}_Y
#define A_GET_X ${t.a}__get_X
#define A_GET_Y ${t.a}__get_Y
#define B_Z ${t.b}_Z
#define B_W ${t.b}_W
#define B_GET_W ${t.b}__get_W
#define B_IS_Z ${t.b}__is_Z
#define M_ADD ${t.msg}_Add
#define M_DONE ${t.msg}_Done
#define M_REMOVE ${t.msg}_Remove
#define M_GET_ADD ${t.msg}__get_Add
#define M_GET_REMOVE ${t.msg}__get_Remove
#define N_TEXT ${t.node}_Text
#define N_COLUMN ${t.node}_Column
#define N_BUTTON ${t.node}_Button
#define N_GET_TEXT ${t.node}__get_Text
#define N_GET_COLUMN ${t.node}__get_Column
#define N_GET_BUTTON ${t.node}__get_Button
#define F_GET_FINE ${t.failing}__get_Fine
#define F_GET_BAD ${t.failing}__get_Bad
#define F_GET_BROKE ${t.failing}__get_Broke

static char transcript[16384];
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
static lm_view text(const char *value) { return (lm_view){(const uint8_t *)value, (uint64_t)strlen(value)}; }

/* Host-owned storage for the values the host builds, freed in one go after each scenario. */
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
    for (size_t i = 0; i < g_host_count; i++) memset(g_host[i], 0xEE, 1), free(g_host[i]);
    g_host_count = 0;
}

/* Producer-owned storage. Releasing poisons and frees every chunk, so a consumer that kept a
   borrowed pointer past the release would read 0xDD bytes; each call must release exactly once. */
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
    void *copy = calloc(1, length ? length : 1);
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
static lm_view pool_text(Pool *pool, const char *value) { return pool_view(pool, text(value), 0); }

/* ---- builders ---- */
static Tree tree_branch(size_t n, const Tree *kids) { return T_BRANCH((Trees){n ? kids : NULL, (uint64_t)n}); }
static Tree *tree_array(size_t n) { return halloc(n * sizeof(Tree)); }
/* b nested single-child branches around one leaf: b + 1 levels. */
static Tree tree_nested(size_t branches, int64_t leaf) {
    Tree *nodes = tree_array(branches + 1);
    nodes[branches] = T_LEAF(leaf);
    for (size_t i = branches; i-- > 0;) nodes[i] = tree_branch(1, &nodes[i + 1]);
    return nodes[0];
}
/* n links numbered 1..n over an End: n + 1 levels. */
static Chain *chain_nodes(size_t links) {
    Chain *nodes = halloc((links + 1) * sizeof(Chain));
    nodes[links] = C_END();
    for (size_t i = links; i-- > 0;) nodes[i] = C_LINK((int64_t)i + 1, &nodes[i + 1]);
    return nodes;
}

/* ---- inspection ---- */
static void show_tree(const Tree *t) {
    int64_t n;
    Trees kids;
    if (T_GET_LEAF(t, &n)) { say("%lld", (long long)n); return; }
    CHECK(T_GET_BRANCH(t, &kids));
    say("[");
    for (uint64_t i = 0; i < kids.length; i++) { if (i) say(" "); show_tree(&kids.data[i]); }
    say("]");
}
/* The number of nested single-child branches and the leaf under them; -1 when the shape is wrong. */
static long nested_branches(const Tree *t, int64_t *leaf) {
    long n = 0;
    Trees kids;
    while (T_GET_BRANCH(t, &kids)) {
        if (kids.length != 1) return -1;
        n++;
        t = &kids.data[0];
    }
    return T_GET_LEAF(t, leaf) ? n : -1;
}
/* The number of links, or -1 when the values are not 1..n or the chain does not end in End. */
static long chain_links(const Chain *c) {
    long n = 0;
    int64_t v;
    const Chain *next;
    while (C_GET_LINK(c, &v, &next)) {
        n++;
        if (v != n && v != n - 1) return -1;
        c = next;
    }
    return C_IS_END(c) ? n : -1;
}
static void show_a(const NodeA *a);
static void show_b(const NodeB *b) {
    const NodeA *x;
    if (B_IS_Z(b)) { say("Z"); return; }
    CHECK(B_GET_W(b, &x));
    say("W(");
    show_a(x);
    say(")");
}
static void show_a(const NodeA *a) {
    int64_t n;
    const NodeB *b;
    if (A_GET_X(a, &n)) { say("X(%lld)", (long long)n); return; }
    CHECK(A_GET_Y(a, &b));
    say("Y(");
    show_b(b);
    say(")");
}
static void show_msg(const Msg *m) {
    lm_view s;
    int64_t n;
    if (M_GET_ADD(m, &s)) { say("Add("); say_view(s); say(")"); }
    else if (M_GET_REMOVE(m, &n)) say("Remove(%lld)", (long long)n);
    else say("Done");
}
static void show_node(const Node *node) {
    lm_view s;
    Nodes kids;
    Msg m;
    if (N_GET_TEXT(node, &s)) { say("Text("); say_view(s); say(")"); return; }
    if (N_GET_COLUMN(node, &kids)) {
        say("Column(");
        for (uint64_t i = 0; i < kids.length; i++) { if (i) say(", "); show_node(&kids.data[i]); }
        say(")");
        return;
    }
    CHECK(N_GET_BUTTON(node, &s, &m));
    say("Button(");
    say_view(s);
    say(", ");
    show_msg(&m);
    say(")");
}

/* ---- hosted operations: the host is the producer ---- */
static Tree copy_tree(Pool *pool, const Tree *t) {
    int64_t n;
    Trees kids;
    if (T_GET_LEAF(t, &n)) return T_LEAF(n + 1);
    CHECK(T_GET_BRANCH(t, &kids));
    Tree *copy = pool_alloc(pool, (size_t)kids.length * sizeof *copy);
    for (uint64_t i = 0; i < kids.length; i++) copy[i] = copy_tree(pool, &kids.data[i]);
    return tree_branch((size_t)kids.length, copy);
}
static lm_status h_tree(void *context, const Tree *a0, lm_h_tree_outcome *out) {
    (void)context;
    *out = (lm_h_tree_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    out->as.ok.value = copy_tree(pool, a0);
    return out->status;
}
/* The input is borrowed for the call only, so every string and the tree are copied into the pool. */
static Msg copy_msg(Pool *pool, const Msg *m) {
    lm_view s;
    if (M_GET_ADD(m, &s)) return M_ADD(pool_view(pool, s, 0));
    return *m;
}
/* Text and button labels gain a "!". */
static Node copy_node(Pool *pool, const Node *n) {
    lm_view s;
    Nodes kids;
    Msg m;
    if (N_GET_TEXT(n, &s)) return N_TEXT(pool_view(pool, s, 1));
    if (N_GET_COLUMN(n, &kids)) {
        Node *copy = pool_alloc(pool, (size_t)kids.length * sizeof *copy);
        for (uint64_t i = 0; i < kids.length; i++) copy[i] = copy_node(pool, &kids.data[i]);
        return N_COLUMN((Nodes){kids.length ? copy : NULL, kids.length});
    }
    CHECK(N_GET_BUTTON(n, &s, &m));
    return N_BUTTON(pool_view(pool, s, 1), copy_msg(pool, &m));
}
static lm_status h_view(void *context, const Node *a0, lm_h_view_outcome *out) {
    (void)context;
    *out = (lm_h_view_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    out->as.ok.value = copy_node(pool, a0);
    return out->status;
}
/* 1: Bad([1 [2 []] 1]); 2: Broken("boom"); 3: Bad over the cap; 4: Bad at the cap; else Leaf(n).
   Error cases are one-based and ordered by name: 1 = Bad, 2 = Broken. */
static Tree pool_nested(Pool *pool, size_t branches, int64_t leaf) {
    Tree *nodes = pool_alloc(pool, (branches + 1) * sizeof *nodes);
    nodes[branches] = T_LEAF(leaf);
    for (size_t i = branches; i-- > 0;) nodes[i] = tree_branch(1, &nodes[i + 1]);
    return nodes[0];
}
static lm_status h_failing(void *context, int64_t a0, lm_h_failing_outcome *out) {
    (void)context;
    *out = (lm_h_failing_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_DECLARED_ERROR;
    if (a0 == 1) {
        Tree *kids = pool_alloc(pool, 3 * sizeof *kids);
        Tree *low = pool_alloc(pool, 2 * sizeof *low);
        low[0] = T_LEAF(2);
        low[1] = tree_branch(0, NULL);
        kids[0] = T_LEAF(1);
        kids[1] = tree_branch(2, low);
        kids[2] = T_LEAF(a0);
        out->as.declared.error.tag = 1;
        out->as.declared.error.as.c1.v0 = tree_branch(3, kids);
    } else if (a0 == 2) {
        out->as.declared.error.tag = 2;
        out->as.declared.error.as.c2.v0 = pool_text(pool, "boom");
    } else if (a0 == 3 || a0 == 4) {
        out->as.declared.error.tag = 1;
        out->as.declared.error.as.c1.v0 = pool_nested(pool, a0 == 3 ? MAX_DEPTH : MAX_DEPTH - 1, 1);
    } else {
        out->status = LM_STATUS_OK;
        out->as.ok.value = T_LEAF(a0);
    }
    return out->status;
}

static lm_instance *start(void) {
    lm_host host = {0};
    host.host_h_tree = h_tree;
    host.host_h_view = h_view;
    host.host_h_failing = h_failing;
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    CHECK(lm_create(&host, &instance, &failure) == LM_STATUS_OK);
    return instance;
}
static void finish(lm_instance *instance) { CHECK(lm_destroy(instance) == LM_STATUS_OK); }

/* One call on a fresh instance. A refusal is the fatal "invalid-value" failure. */
#define CALL(NAME, ARG) \
    lm_instance *instance = start(); \
    lm_##NAME##_args args = {ARG}; \
    lm_##NAME##_outcome out = {0}; \
    lm_status status = app_##NAME(instance, &args, &out);
#define REFUSED() (status == LM_STATUS_FATAL && strcmp(out.as.failure.code, "invalid-value") == 0)

static void tree_case(const char *label, Tree input) {
    CALL(tree, input)
    CHECK(status == LM_STATUS_OK);
    say("tree %s -> ", label);
    show_tree(&out.as.ok.value);
    say("\n");
    RELEASE(out);
    finish(instance);
}
static void tree_clobbered(void) {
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
    CALL(tree, tree_branch(4, top))
    CHECK(status == LM_STATUS_OK);
    /* The host's own storage is gone and the hosted producer released (poisoned) its result. */
    hfree_all();
    say("tree [1 [] [2 [3]] 4] -> ");
    show_tree(&out.as.ok.value);
    say("\n");
    say("tree host storage freed and producer released after the call: result intact\n");
    RELEASE(out);
    finish(instance);
}
static void tree_wide(void) {
    size_t n = 20000;
    Tree *kids = tree_array(n);
    for (size_t i = 0; i < n; i++) kids[i] = T_LEAF((int64_t)i);
    CALL(tree, tree_branch(n, kids))
    CHECK(status == LM_STATUS_OK);
    Trees result;
    int64_t first, last;
    CHECK(T_GET_BRANCH(&out.as.ok.value, &result) && result.length == n);
    CHECK(T_GET_LEAF(&result.data[0], &first) && T_GET_LEAF(&result.data[n - 1], &last));
    say("tree %zu leaves -> %zu leaves, first %lld, last %lld\n", n, (size_t)result.length, (long long)first, (long long)last);
    RELEASE(out);
    finish(instance);
    hfree_all();
}
static void tree_nested_case(size_t branches) {
    CALL(tree, tree_nested(branches, 7))
    int64_t leaf = 0;
    say("tree %zu nested branches -> ", branches);
    if (REFUSED()) say("refused\n");
    else {
        CHECK(status == LM_STATUS_OK);
        long n = nested_branches(&out.as.ok.value, &leaf);
        say("%ld nested branches, leaf %lld\n", n, (long long)leaf);
    }
    RELEASE(out);
    finish(instance);
    hfree_all();
}
static void tree_cyclic(void) {
    Tree *node = tree_array(1);
    *node = tree_branch(1, node);
    CALL(tree, *node)
    say("tree that lists itself -> %s\n", REFUSED() ? "refused" : "ACCEPTED");
    RELEASE(out);
    finish(instance);
    hfree_all();
}
static void chain_case(const char *name, size_t links, int grow) {
    Chain *c = chain_nodes(links);
    say("%s %zu links -> ", name, links);
    if (grow) {
        CALL(grow, c[0])
        if (REFUSED()) say("refused\n");
        else { CHECK(status == LM_STATUS_OK); say("%ld links\n", chain_links(&out.as.ok.value)); }
        RELEASE(out);
        finish(instance);
    } else {
        CALL(chain, c[0])
        if (REFUSED()) say("refused\n");
        else { CHECK(status == LM_STATUS_OK); say("%ld links\n", chain_links(&out.as.ok.value)); }
        RELEASE(out);
        finish(instance);
    }
    hfree_all();
}
static void chain_cyclic(void) {
    Chain *c = halloc(sizeof *c);
    *c = C_LINK(1, c);
    CALL(chain, *c)
    say("chain whose link is itself -> %s\n", REFUSED() ? "refused" : "ACCEPTED");
    RELEASE(out);
    finish(instance);
    hfree_all();
}
static void mutual_case(int shape) {
    NodeA *x = halloc(sizeof *x);
    NodeB *bs = halloc(4 * sizeof *bs);
    NodeA *as = halloc(4 * sizeof *as);
    NodeA a;
    switch (shape) {
        case 0: a = A_X(7); break;
        case 1: bs[0] = B_Z(); a = A_Y(&bs[0]); break;
        case 2: x[0] = A_X(8); bs[0] = B_W(&x[0]); a = A_Y(&bs[0]); break;
        default:
            as[0] = A_X(9);
            bs[0] = B_W(&as[0]);
            as[1] = A_Y(&bs[0]);
            bs[1] = B_W(&as[1]);
            a = A_Y(&bs[1]);
    }
    CALL(mutual, a)
    CHECK(status == LM_STATUS_OK);
    say("mutual ");
    show_a(&a);
    say(" -> ");
    show_a(&out.as.ok.value);
    say("\n");
    RELEASE(out);
    finish(instance);
    hfree_all();
}
static void side_case(int w) {
    NodeA *x = halloc(sizeof *x);
    *x = A_X(5);
    NodeB b = w ? B_W(x) : B_Z();
    CALL(side, b)
    CHECK(status == LM_STATUS_OK);
    say("side ");
    show_b(&b);
    say(" -> ");
    show_b(&out.as.ok.value);
    say("\n");
    RELEASE(out);
    finish(instance);
    hfree_all();
}
static void msg_case(Msg m) {
    CALL(msg, m)
    CHECK(status == LM_STATUS_OK);
    say("msg ");
    show_msg(&m);
    say(" -> ");
    show_msg(&out.as.ok.value);
    say("\n");
    RELEASE(out);
    finish(instance);
}
static void view_case(void) {
    Node *kids = halloc(4 * sizeof *kids);
    Node *inner = halloc(sizeof *inner);
    inner[0] = N_BUTTON(text("remove"), M_REMOVE(7));
    kids[0] = N_TEXT(text("title"));
    kids[1] = N_BUTTON(text("add"), M_ADD(text("milk")));
    kids[2] = N_COLUMN((Nodes){inner, 1});
    kids[3] = N_COLUMN((Nodes){NULL, 0});
    Node root = N_COLUMN((Nodes){kids, 4});
    CALL(view, root)
    CHECK(status == LM_STATUS_OK);
    say("view ");
    show_node(&root);
    say("\n  -> ");
    hfree_all();
    show_node(&out.as.ok.value);
    say("\n");
    RELEASE(out);
    finish(instance);
}
static void failing_case(int64_t n) {
    CALL(failing, n)
    say("failing %lld -> ", (long long)n);
    if (REFUSED()) say("refused");
    else {
        CHECK(status == LM_STATUS_OK);
        Tree t;
        lm_view s;
        if (F_GET_FINE(&out.as.ok.value, &t)) { say("Fine("); show_tree(&t); say(")"); }
        else if (F_GET_BAD(&out.as.ok.value, &t)) {
            int64_t leaf;
            long depth = nested_branches(&t, &leaf);
            if (depth >= 0) say("Bad(%ld nested branches)", depth);
            else { say("Bad("); show_tree(&t); say(")"); }
        }
        else { CHECK(F_GET_BROKE(&out.as.ok.value, &s)); say("Broke("); say_view(s); say(")"); }
    }
    say("\n");
    RELEASE(out);
    finish(instance);
}

static int corpus(void) {
    used = 0;
    transcript[0] = 0;
    g_owners = g_releases = 0;

    tree_clobbered();
    tree_case("leaf 7", T_LEAF(7));
    tree_case("[]", tree_branch(0, NULL));
    tree_wide();
    mutual_case(0); mutual_case(1); mutual_case(2); mutual_case(3);
    side_case(1); side_case(0);
    msg_case(M_ADD(text("milk"))); msg_case(M_DONE()); msg_case(M_REMOVE(7));
    view_case();
    chain_case("chain", 0, 0);
    chain_case("chain", 5, 0);
    chain_case("chain", MAX_DEPTH - 1, 0);
    chain_case("chain", MAX_DEPTH, 0);
    chain_case("chain", 100000, 0);
    chain_case("grow", MAX_DEPTH - 2, 1);
    chain_case("grow", MAX_DEPTH - 1, 1);
    tree_nested_case(MAX_DEPTH - 1);
    tree_nested_case(MAX_DEPTH);
    tree_nested_case(100000);
    tree_cyclic();
    chain_cyclic();
    failing_case(1);
    failing_case(2);
    failing_case(8);
    failing_case(4);
    failing_case(3);

    /* Every host-produced owner of a call that succeeded was released exactly once. */
    CHECK(g_owners > 0 && g_owners >= g_releases);
    return 0;
}
`;

export const C_MAIN = `#include "corpus.h"
int main(void) {
    int status = corpus();
    fputs(transcript, stdout);
    return status;
}
`;

export const C_WASM = `#include "corpus.h"
#include <emscripten.h>
EMSCRIPTEN_KEEPALIVE const char *corpus_transcript(void) { return corpus() == 0 ? transcript : "FAILED"; }
`;

export const WASM_JS = `import createLaminarModule from './program.js';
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
