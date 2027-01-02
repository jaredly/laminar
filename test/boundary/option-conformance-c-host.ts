// The C host of option-conformance.test.ts, for the c-native profile. It prints the one transcript
// the other profiles print (see EXPECTED in option-conformance-corpus.ts). The host transforms are
// the ones the corpus documents: `maybe` (None becomes Some("from-host"), Some(s) gains a "!"),
// `record` (n + 1, and every Some in kids gains one), `failing` (the declared errors).
export interface OptionCTypes {
    str: string;
    optOpt: string;
    optInt: string;
    optTree: string;
    tree: string;
    trees: string;
    kids: string;
    rec: string;
    shape: string;
    chain: string;
    optChain: string;
    failing: string;
}

/** The C type names the host needs, read from the generated header. */
export function optionCTypes(header: string): OptionCTypes {
    const match = (pattern: string): string => {
        const found = new RegExp(pattern).exec(header);
        if (!found) throw Error(`No C type for ${pattern}`);
        return found[1]!;
    };
    const alias = (name: string): string => match(`typedef (lm_u_\\w+) ${name};`);
    const optTree = alias('lm_app_tree_arg0');
    // A union with a declared name is emitted under it; the others have aliases by position.
    const chain = 'lm_u_LookupChain';
    const tree = match(`${optTree}_Some\\((lm_u_\\w+) v0\\)`);
    const kids = match(`(lm_l_\\w+) f_6b696473;`);
    return {
        str: alias('lm_app_maybe_arg0'),
        optOpt: alias('lm_app_nested_arg0'),
        optInt: match(`typedef struct ${kids} \\{ const (lm_u_\\w+) \\*data;`),
        optTree,
        tree,
        trees: match(`${tree}_Branch\\((lm_l_\\w+) v0\\)`),
        kids,
        rec: match(`typedef struct lm_app_record_args \\{\\s*(lm_t_\\w+) a0;`),
        shape: 'lm_u_LookupShape',
        chain,
        optChain: match(`${chain}_Link\\(int64_t v0, const (lm_u_\\w+) \\*v1\\)`),
        failing: alias('lm_app_failing_result'),
    };
}

export const OPTION_C_CORPUS = (t: OptionCTypes): string => String.raw`
#include "./laminar_generated/bindings.h"
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define CHECK(condition) do { if (!(condition)) { fprintf(stderr, "check failed: %s (line %d)\n", #condition, __LINE__); abort(); } } while (0)
#define RELEASE(out) do { if ((out).owner.release) (out).owner.release((out).owner.context); } while (0)

typedef ${t.str} OptStr;
typedef ${t.optOpt} OptOptStr;
typedef ${t.optInt} OptInt;
typedef ${t.optTree} OptTree;
typedef ${t.tree} Tree;
typedef ${t.trees} Trees;
typedef ${t.kids} Kids;
typedef ${t.rec} Rec;
typedef ${t.shape} Shape;
typedef ${t.chain} Chain;
typedef ${t.optChain} OptChain;
typedef ${t.failing} Failing;

#define S_NONE ${t.str}_None
#define S_SOME ${t.str}_Some
#define S_GET_NONE ${t.str}__get_None
#define S_GET_SOME ${t.str}__get_Some
#define OO_NONE ${t.optOpt}_None
#define OO_SOME ${t.optOpt}_Some
#define OO_GET_NONE ${t.optOpt}__get_None
#define OO_GET_SOME ${t.optOpt}__get_Some
#define I_NONE ${t.optInt}_None
#define I_SOME ${t.optInt}_Some
#define I_GET_NONE ${t.optInt}__get_None
#define I_GET_SOME ${t.optInt}__get_Some
#define OT_NONE ${t.optTree}_None
#define OT_SOME ${t.optTree}_Some
#define OT_GET_NONE ${t.optTree}__get_None
#define OT_GET_SOME ${t.optTree}__get_Some
#define OC_NONE ${t.optChain}_None
#define OC_SOME ${t.optChain}_Some
#define OC_GET_NONE ${t.optChain}__get_None
#define OC_GET_SOME ${t.optChain}__get_Some
#define T_LEAF ${t.tree}_Leaf
#define T_BRANCH ${t.tree}_Branch
#define T_GET_LEAF ${t.tree}__get_Leaf
#define T_GET_BRANCH ${t.tree}__get_Branch
#define C_END ${t.chain}_End
#define C_LINK ${t.chain}_Link
#define C_IS_END ${t.chain}__is_End
#define C_GET_LINK ${t.chain}__get_Link
#define SH_PLAIN ${t.shape}_Plain
#define SH_BOXED ${t.shape}_Boxed
#define SH_EMPTY ${t.shape}_Empty
#define SH_GET_PLAIN ${t.shape}__get_Plain
#define SH_GET_BOXED ${t.shape}__get_Boxed
#define SH_GET_EMPTY ${t.shape}__get_Empty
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

/* Host-owned storage for the values the host builds, poisoned and freed after each scenario. */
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
    for (size_t i = 0; i < g_host_count; i++) { memset(g_host[i], 0xEE, 1); free(g_host[i]); }
    g_host_count = 0;
}

/* Producer-owned storage. Releasing poisons and frees every chunk, so a consumer that kept a
   borrowed pointer past the release would read 0xDD bytes; each call must release exactly once. */
typedef struct { void **chunks; size_t *sizes; int count, capacity; } Pool;
static void pool_release(void *context) {
    Pool *pool = context;
    for (int i = 0; i < pool->count; i++) { memset(pool->chunks[i], 0xDD, pool->sizes[i]); free(pool->chunks[i]); }
    free(pool->chunks);
    free(pool->sizes);
    free(pool);
}
static Pool *pool_new(lm_owner *owner) {
    Pool *pool = calloc(1, sizeof *pool);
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

/* ---- builders ---- */
static Tree tree_branch(size_t n, const Tree *kids) { return T_BRANCH((Trees){n ? kids : NULL, (uint64_t)n}); }
static Tree *tree_array(size_t n) { return halloc(n * sizeof(Tree)); }
/* n links numbered 1..n; the last link's next is None, every other next is Some(the following link). */
static Chain *chain_nodes(size_t n, OptChain **opts_out) {
    Chain *nodes = halloc(n * sizeof(Chain));
    OptChain *opts = halloc(n * sizeof(OptChain));
    for (size_t j = n; j-- > 0;) {
        opts[j] = j + 1 == n ? OC_NONE() : OC_SOME(&nodes[j + 1]);
        nodes[j] = C_LINK((int64_t)j + 1, &opts[j]);
    }
    *opts_out = opts;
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
static void show_opt_tree(const OptTree *o) {
    Tree t;
    if (OT_GET_NONE(o)) { say("None"); return; }
    CHECK(OT_GET_SOME(o, &t));
    say("Some(");
    show_tree(&t);
    say(")");
}
static void show_str(const OptStr *o) {
    lm_view s;
    if (S_GET_NONE(o)) { say("None"); return; }
    CHECK(S_GET_SOME(o, &s));
    say("Some(");
    say_view(s);
    say(")");
}
static void show_opt_opt(const OptOptStr *o) {
    OptStr inner;
    if (OO_GET_NONE(o)) { say("None"); return; }
    CHECK(OO_GET_SOME(o, &inner));
    say("Some(");
    show_str(&inner);
    say(")");
}
static void show_opt_int(const OptInt *o) {
    int64_t v;
    if (I_GET_NONE(o)) { say("None"); return; }
    CHECK(I_GET_SOME(o, &v));
    say("Some(%lld)", (long long)v);
}
static void show_chain(const Chain *c);
static void show_opt_chain(const OptChain *o) {
    const Chain *inner;
    if (OC_GET_NONE(o)) { say("None"); return; }
    CHECK(OC_GET_SOME(o, &inner));
    say("Some(");
    show_chain(inner);
    say(")");
}
static void show_chain(const Chain *c) {
    int64_t v;
    const OptChain *next;
    if (C_IS_END(c)) { say("End"); return; }
    CHECK(C_GET_LINK(c, &v, &next));
    say("Link(%lld, ", (long long)v);
    show_opt_chain(next);
    say(")");
}
static void show_rec(const Rec *r) {
    say("{name: ");
    show_str(&r->f_6e616d65);
    say(", n: %lld, kids: [", (long long)r->f_6e);
    for (uint64_t i = 0; i < r->f_6b696473.length; i++) { if (i) say(", "); show_opt_int(&r->f_6b696473.data[i]); }
    say("]}");
}
static void show_shape(const Shape *s) {
    OptStr p;
    OptOptStr b;
    if (SH_GET_PLAIN(s, &p)) { say("Plain("); show_str(&p); say(")"); return; }
    if (SH_GET_BOXED(s, &b)) { say("Boxed("); show_opt_opt(&b); say(")"); return; }
    CHECK(SH_GET_EMPTY(s));
    say("Empty");
}
static void show_failing(const Failing *f) {
    OptTree t;
    OptStr m;
    if (F_GET_FINE(f, &t)) { say("Fine("); show_opt_tree(&t); say(")"); return; }
    if (F_GET_BAD(f, &t)) { say("Bad("); show_opt_tree(&t); say(")"); return; }
    CHECK(F_GET_BROKE(f, &m));
    say("Broke(");
    show_str(&m);
    say(")");
}

/* ---- copies into producer storage ---- */
static Tree copy_tree(Pool *pool, const Tree *t) {
    int64_t n;
    Trees kids;
    if (T_GET_LEAF(t, &n)) return T_LEAF(n);
    CHECK(T_GET_BRANCH(t, &kids));
    Tree *copy = pool_alloc(pool, (size_t)kids.length * sizeof *copy);
    for (uint64_t i = 0; i < kids.length; i++) copy[i] = copy_tree(pool, &kids.data[i]);
    return tree_branch((size_t)kids.length, copy);
}
static OptTree copy_opt_tree(Pool *pool, const OptTree *o) {
    Tree t;
    if (OT_GET_NONE(o)) return OT_NONE();
    CHECK(OT_GET_SOME(o, &t));
    return OT_SOME(copy_tree(pool, &t));
}
static OptStr copy_str(Pool *pool, const OptStr *o) {
    lm_view s;
    if (S_GET_NONE(o)) return S_NONE();
    CHECK(S_GET_SOME(o, &s));
    return S_SOME(pool_view(pool, s, 0));
}
static OptOptStr copy_opt_opt(Pool *pool, const OptOptStr *o) {
    OptStr inner;
    if (OO_GET_NONE(o)) return OO_NONE();
    CHECK(OO_GET_SOME(o, &inner));
    return OO_SOME(copy_str(pool, &inner));
}
static OptChain copy_opt_chain(Pool *pool, const OptChain *o);
static Chain copy_chain(Pool *pool, const Chain *c) {
    int64_t v;
    const OptChain *next;
    if (C_IS_END(c)) return C_END();
    CHECK(C_GET_LINK(c, &v, &next));
    OptChain *copy = pool_alloc(pool, sizeof *copy);
    *copy = copy_opt_chain(pool, next);
    return C_LINK(v, copy);
}
static OptChain copy_opt_chain(Pool *pool, const OptChain *o) {
    const Chain *inner;
    if (OC_GET_NONE(o)) return OC_NONE();
    CHECK(OC_GET_SOME(o, &inner));
    Chain *copy = pool_alloc(pool, sizeof *copy);
    *copy = copy_chain(pool, inner);
    return OC_SOME(copy);
}
/* The record with the host's transform: n + 1, and every Some in kids gains one. */
static Rec host_record(Pool *pool, const Rec *r) {
    Rec out;
    out.f_6e616d65 = copy_str(pool, &r->f_6e616d65);
    out.f_6e = r->f_6e + 1;
    OptInt *items = pool_alloc(pool, (size_t)r->f_6b696473.length * sizeof *items);
    for (uint64_t i = 0; i < r->f_6b696473.length; i++) {
        const OptInt *src = &r->f_6b696473.data[i];
        int64_t v;
        if (I_GET_NONE(src)) items[i] = I_NONE();
        else { CHECK(I_GET_SOME(src, &v)); items[i] = I_SOME(v + 1); }
    }
    out.f_6b696473 = (Kids){items, r->f_6b696473.length};
    return out;
}
static Shape copy_shape(Pool *pool, const Shape *s) {
    OptStr p;
    OptOptStr b;
    if (SH_GET_PLAIN(s, &p)) return SH_PLAIN(copy_str(pool, &p));
    if (SH_GET_BOXED(s, &b)) return SH_BOXED(copy_opt_opt(pool, &b));
    CHECK(SH_GET_EMPTY(s));
    return SH_EMPTY();
}

/* ---- hosted operations: the host is the producer ---- */
static lm_status h_maybe(void *context, const OptStr *a0, lm_host_h_maybe_outcome *out) {
    (void)context;
    *out = (lm_host_h_maybe_outcome){0};
    Pool *pool = pool_new(&out->owner);
    lm_view s;
    out->status = LM_STATUS_OK;
    if (S_GET_NONE(a0)) out->as.ok.value = S_SOME(pool_view(pool, text("from-host"), 0));
    else { CHECK(S_GET_SOME(a0, &s)); out->as.ok.value = S_SOME(pool_view(pool, s, 1)); }
    return out->status;
}
static lm_status h_nested(void *context, const OptOptStr *a0, lm_host_h_nested_outcome *out) {
    (void)context;
    *out = (lm_host_h_nested_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    out->as.ok.value = copy_opt_opt(pool, a0);
    return out->status;
}
static lm_status h_record(void *context, const Rec *a0, lm_host_h_record_outcome *out) {
    (void)context;
    *out = (lm_host_h_record_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    out->as.ok.value = host_record(pool, a0);
    return out->status;
}
static lm_status h_shape(void *context, const Shape *a0, lm_host_h_shape_outcome *out) {
    (void)context;
    *out = (lm_host_h_shape_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    out->as.ok.value = copy_shape(pool, a0);
    return out->status;
}
static lm_status h_tree(void *context, const OptTree *a0, lm_host_h_tree_outcome *out) {
    (void)context;
    *out = (lm_host_h_tree_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    out->as.ok.value = copy_opt_tree(pool, a0);
    return out->status;
}
static lm_status h_chain(void *context, const Chain *a0, lm_host_h_chain_outcome *out) {
    (void)context;
    *out = (lm_host_h_chain_outcome){0};
    Pool *pool = pool_new(&out->owner);
    out->status = LM_STATUS_OK;
    out->as.ok.value = copy_chain(pool, a0);
    return out->status;
}
/* The tree [1 [2 []] 1] the host raises in its Bad errors. */
static Tree sample_tree(Pool *pool) {
    Tree *kids = pool_alloc(pool, 3 * sizeof *kids);
    Tree *low = pool_alloc(pool, 2 * sizeof *low);
    low[0] = T_LEAF(2);
    low[1] = tree_branch(0, NULL);
    kids[0] = T_LEAF(1);
    kids[1] = tree_branch(2, low);
    kids[2] = T_LEAF(1);
    return tree_branch(3, kids);
}
/* 0: Fine(None); 1: Bad(Some(sample)); 2: Broken(Some("boom")); 3: Broken(None); 4: Bad(None);
   otherwise Fine(Some(n)). The error tags follow the sorted case names: Bad = 1, Broken = 2. */
static lm_status h_failing(void *context, int64_t a0, lm_host_h_failing_outcome *out) {
    (void)context;
    *out = (lm_host_h_failing_outcome){0};
    Pool *pool = pool_new(&out->owner);
    if (a0 == 1) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1;
        out->as.declared.error.as.c1.v0 = OT_SOME(sample_tree(pool));
    } else if (a0 == 2) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 2;
        out->as.declared.error.as.c2.v0 = S_SOME(pool_view(pool, text("boom"), 0));
    } else if (a0 == 3) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 2;
        out->as.declared.error.as.c2.v0 = S_NONE();
    } else if (a0 == 4) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1;
        out->as.declared.error.as.c1.v0 = OT_NONE();
    } else {
        out->status = LM_STATUS_OK;
        out->as.ok.value = a0 == 0 ? OT_NONE() : OT_SOME(T_LEAF(a0));
    }
    return out->status;
}

static lm_instance *start(void) {
    lm_host host = {0};
    host.host_h_maybe = h_maybe;
    host.host_h_nested = h_nested;
    host.host_h_record = h_record;
    host.host_h_shape = h_shape;
    host.host_h_tree = h_tree;
    host.host_h_chain = h_chain;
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
    lm_app_##NAME##_args args = {ARG}; \
    lm_app_##NAME##_outcome out = {0}; \
    lm_status status = app_##NAME(instance, &args, &out);
#define REFUSED() (status == LM_STATUS_FATAL && strcmp(out.as.failure.code, "invalid-value") == 0)

static void maybe_case(OptStr input) {
    CALL(maybe, input)
    CHECK(status == LM_STATUS_OK);
    say("maybe ");
    show_str(&input);
    say(" -> ");
    show_str(&out.as.ok.value);
    say("\n");
    RELEASE(out);
    finish(instance);
    hfree_all();
}
static void nested_case(const char *label, OptOptStr input) {
    CALL(nested, input)
    say("nested %s -> ", label);
    if (REFUSED()) say("refused");
    else { CHECK(status == LM_STATUS_OK); show_opt_opt(&out.as.ok.value); }
    say("\n");
    RELEASE(out);
    finish(instance);
    hfree_all();
}
static void nested_valid(OptOptStr input) {
    say("nested ");
    show_opt_opt(&input);
    say(" -> ");
    CALL(nested, input)
    CHECK(status == LM_STATUS_OK);
    show_opt_opt(&out.as.ok.value);
    say("\n");
    RELEASE(out);
    finish(instance);
    hfree_all();
}
static void record_case(Rec input) {
    say("record ");
    show_rec(&input);
    say(" -> ");
    CALL(record, input)
    CHECK(status == LM_STATUS_OK);
    show_rec(&out.as.ok.value);
    say("\n");
    RELEASE(out);
    finish(instance);
    hfree_all();
}
static void shape_case(Shape input) {
    say("shape ");
    show_shape(&input);
    say(" -> ");
    CALL(shape, input)
    CHECK(status == LM_STATUS_OK);
    show_shape(&out.as.ok.value);
    say("\n");
    RELEASE(out);
    finish(instance);
    hfree_all();
}
static void tree_valid(OptTree input) {
    say("tree ");
    show_opt_tree(&input);
    say(" -> ");
    CALL(tree, input)
    CHECK(status == LM_STATUS_OK);
    show_opt_tree(&out.as.ok.value);
    say("\n");
    RELEASE(out);
    finish(instance);
    hfree_all();
}
/* The host's own storage is freed and the producer released before the result is read. */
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
    CALL(tree, OT_SOME(tree_branch(4, top)))
    CHECK(status == LM_STATUS_OK);
    hfree_all();
    say("tree Some([1 [] [2 [3]] 4]) -> ");
    show_opt_tree(&out.as.ok.value);
    say("\n");
    say("tree host storage freed and producer released after the call: result intact\n");
    RELEASE(out);
    finish(instance);
    hfree_all();
}
static void tree_cyclic(void) {
    Tree *node = tree_array(1);
    *node = tree_branch(1, node);
    CALL(tree, OT_SOME(*node))
    say("tree that lists itself -> %s\n", REFUSED() ? "refused" : "ACCEPTED");
    RELEASE(out);
    finish(instance);
    hfree_all();
}
static void chain_end(void) {
    CALL(chain, C_END())
    CHECK(status == LM_STATUS_OK);
    say("chain End -> ");
    show_chain(&out.as.ok.value);
    say("\n");
    RELEASE(out);
    finish(instance);
    hfree_all();
}
static void chain_three(void) {
    OptChain *opts;
    Chain *nodes = chain_nodes(3, &opts);
    CALL(chain, nodes[0])
    CHECK(status == LM_STATUS_OK);
    say("chain 3 links -> ");
    show_chain(&out.as.ok.value);
    say("\n");
    RELEASE(out);
    finish(instance);
    hfree_all();
}
static void failing_case(int64_t n) {
    CALL(failing, n)
    CHECK(status == LM_STATUS_OK);
    say("failing %lld -> ", (long long)n);
    show_failing(&out.as.ok.value);
    say("\n");
    RELEASE(out);
    finish(instance);
    hfree_all();
}

int main(void) {
    maybe_case(S_NONE());
    maybe_case(S_SOME(text("hi")));
    maybe_case(S_SOME(text("")));

    nested_valid(OO_NONE());
    nested_valid(OO_SOME(S_NONE()));
    nested_valid(OO_SOME(S_SOME(text("inner"))));
    {
        OptStr bad;
        memset(&bad, 0, sizeof bad);
        bad.tag = 9;
        nested_case("Some(invalid inner tag)", OO_SOME(bad));
    }
    {
        OptOptStr bad;
        memset(&bad, 0, sizeof bad);
        bad.tag = 9;
        nested_case("invalid outer tag", bad);
    }

    {
        OptInt *kids = halloc(2 * sizeof *kids);
        kids[0] = I_NONE();
        kids[1] = I_SOME(2);
        Rec r;
        r.f_6e616d65 = S_SOME(text("x"));
        r.f_6e = 1;
        r.f_6b696473 = (Kids){kids, 2};
        record_case(r);
    }
    {
        Rec r;
        r.f_6e616d65 = S_NONE();
        r.f_6e = 0;
        r.f_6b696473 = (Kids){NULL, 0};
        record_case(r);
    }

    shape_case(SH_PLAIN(S_SOME(text("p"))));
    shape_case(SH_PLAIN(S_NONE()));
    shape_case(SH_BOXED(OO_SOME(S_NONE())));
    shape_case(SH_BOXED(OO_NONE()));
    shape_case(SH_EMPTY());

    tree_valid(OT_NONE());
    tree_clobbered();
    tree_valid(OT_SOME(T_LEAF(7)));
    tree_valid(OT_SOME(tree_branch(0, NULL)));
    tree_cyclic();

    chain_end();
    chain_three();

    for (int64_t n = 0; n <= 5; n++) failing_case(n);

    fputs(transcript, stdout);
    return 0;
}
`;
