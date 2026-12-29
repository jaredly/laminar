// The program and the C host of `c-hosted-operations.test.ts`. The reference evaluator runs the same
// program with the operations written in Laminar, which is what each one of the host's has to match.

const TYPES = `    type Tree = [Leaf, Node(Tree, Int, Tree)]
    type State = {cells: Vector(Int), count: Int, items: List(Int), name: String, note: Option(String), tree: Tree}
    alias Parts = (List(Int), String)
    alias Trouble = [Full(State), Named(String, Int), Zero]
`;

const HOSTED = `    hosted echo :: (State) => State
    hosted make :: (Int) => mut State
    hosted give :: (mut State) => mut State
    hosted sink :: (mut State, mut List(Int)) => ()
    hosted bump :: (mut ~State, Int) => ()
    hosted renew :: (mut ~State, Int) => ()
    hosted join :: (mut ~Parts, Int) => Int
    hosted nest :: (mut ~(Parts, Int), mut ~Int) => ()
    hosted risky :: (mut ~State, mut State, State, Int) ={Trouble}> mut State
    hosted sever :: (mut ~Parts) ={[Zero]}> ()
    hosted many :: (Int, Bool, Float, U8, U32, (), String, Vector(Int), Tree) => Float
    hosted pick :: (Option((Int, String))) => Option((Int, String))
    hosted keep :: (State) => ()
    hosted recall :: () => State
    hosted fail :: (Int) => Int
`;

const REFERENCE = `    echo :: (State) => State
    fn echo(s) { s }
    make :: (Int) => mut State
    fn make(n) {
        dup(State.{cells: [:dup(n), n + 1:], count: n, items: [n, n + 1], name: "h", note: None, tree: Node(Leaf, n, Leaf)})
    }
    give :: (mut State) => mut State
    fn give(mut s) { s }
    sink :: (mut State, mut List(Int)) => ()
    fn sink(mut s, mut xs) { () }
    bump :: (mut ~State, Int) => ()
    fn bump(mut ~s, by) {
        s.count := s.count + by
        s.items := [dup(by), ...s.items]
        s.name := "bumped"
        s.note := Some("by host")
        s.tree := Node(s.tree, dup(by), Leaf)
        ()
    }
    renew :: (mut ~State, Int) => ()
    fn renew(mut ~s, n) {
        s := make(n)
        ()
    }
    join :: (mut ~Parts, Int) => Int
    fn join(mut ~p, by) {
        match ~p {
            (xs, text) -> {
                xs := [dup(by), ...xs]
                text := "joined"
                ()
            }
        }
        by + 1
    }
    nest :: (mut ~(Parts, Int), mut ~Int) => ()
    fn nest(mut ~p, mut ~n) {
        match ~p {
            (parts, m) -> {
                let k = join(~parts, m)
                m := dup(k)
                n := k + 1
                ()
            }
        }
    }
    risky :: (mut ~State, mut State, State, Int) ={Trouble}> mut State
    fn risky(mut ~s, mut other, third, by) {
        bump(~s, by)
        if by == 0 {
            throw Zero
        } else if by == 1 {
            throw Full(third)
        } else if by == 2 {
            throw Named("two", by)
        } else {
            other
        }
    }
    sever :: (mut ~Parts) ={[Zero]}> ()
    fn sever(mut ~p) {
        let _ = join(~p, 9)
        throw Zero
    }
    many :: (Int, Bool, Float, U8, U32, (), String, Vector(Int), Tree) => Float
    fn many(a, b, c, d, e, _, text, cells, tree) { 21.5 }
    pick :: (Option((Int, String))) => Option((Int, String))
    fn pick(x) {
        match x {
            None -> Some((1, "none"))
            Some((n, text)) -> if n == 0 { None } else { Some((n + 1, text)) }
        }
    }
`;

const PROGRAM = `sum :: (List(Int)) => Int
fn sum(xs) {
    match xs {
        [] -> 0
        [x, ...rest] -> x + sum(rest)
    }
}
nodes :: (Probe.Tree) => String
fn nodes(tree) {
    match tree {
        Leaf -> "."
        Node(left, n, right) -> "(\${nodes(left)}\${n}\${nodes(right)})"
    }
}
show :: (Probe.State) => String
fn show(s) {
    let note = match s.note {
        None -> "-"
        Some(text) -> text
    }
    "\${s.count} \${sum(s.items)} \${s.name} \${note} \${nodes(s.tree)} \${Vector.size(~s.cells)}"
}
showPick :: (Option((Int, String))) => String
fn showPick(x) {
    match x {
        None -> "none"
        Some((n, text)) -> "\${n}\${text}"
    }
}
// Runs one operation that may throw, and says what came of it.
attempt :: (mut ~Probe.State, Int) => String
fn attempt(mut ~s, by) {
    let result = try {
        let third = Probe.make(40)
        let mut made = Probe.risky(~s, Probe.make(30), third, by)
        show(made)
    } catch {
        Full(state) -> "full \${show(state)}"
        Named(name, n) -> "\${name} \${n}"
        Zero -> "zero"
    }
    "\${result}, \${show(dup(~s))}"
}

echoes :: (Int) => String
fn echoes(n) {
    let s = Probe.make(n)
    let same = Probe.echo(s)
    let again = Probe.echo(Probe.echo(same))
    let mut own = Probe.give(dup(again))
    own.count := own.count + 1
    Probe.sink(Probe.make(5), [1, 2, 3])
    "\${show(s)}, \${show(again)}, \${show(own)}"
}
writes :: (Int) => String
fn writes(n) {
    let mut s = Probe.make(n)
    let before = dup(~s)
    Probe.bump(~s, 7)
    s.count := s.count + 1
    Probe.bump(~s, 8)
    let first = show(dup(~s))
    Probe.renew(~s, n + 1)
    Probe.bump(~s, 9)
    "\${show(before)}, \${first}, \${show(s)}"
}
// The two parts are variables of their own, one of them inside a record.
apart :: (Int) => String
fn apart(n) {
    let mut s = Probe.make(n)
    let mut xs = [dup(n)]
    let mut m = 4
    let k = Probe.join(~(xs, s.name), 3)
    let first = "\${k} \${sum(dup(~xs))} \${dup(~s.name)}"
    Probe.nest(~((s.items, s.name), m), ~s.count)
    let mut whole = ([1], "whole")
    let j = Probe.join(~whole, 5)
    let (ys, text) = whole
    "\${first}, \${show(s)}, \${m}, \${j} \${sum(ys)} \${text}"
}
split :: (mut ~List(Int), mut ~String) => String
fn split(mut ~xs, mut ~text) {
    let how = try {
        Probe.sever(~(xs, text))
        "whole"
    } catch { Zero -> "zero" }
    "\${how} \${sum(dup(~xs))} \${dup(~text)}"
}
throws :: (Int) => String
fn throws(n) {
    let mut s = Probe.make(n)
    let zero = attempt(~s, 0)
    let full = attempt(~s, 1)
    let named = attempt(~s, 2)
    let fine = attempt(~s, 3)
    let mut xs = [1]
    let mut text = "t"
    "\${zero}; \${full}; \${named}; \${fine}; \${split(~xs, ~text)}"
}
shapes :: () => String
fn shapes() {
    let x = Probe.many(1, true, 2.5, 3, 4, (), "text", [:5, 6:], Node(Leaf, 7, Leaf))
    "\${x} \${showPick(Probe.pick(None))} \${showPick(Probe.pick(Some((0, "a"))))} \${showPick(Probe.pick(Some((4, "b"))))}"
}
`;

/** What needs a host that keeps something or fails, so the reference evaluator has none of it. */
const HOST_ONLY = `
store :: (Int) => ()
fn store(n) {
    let s = Probe.make(n)
    Probe.keep(s)
}
recalled :: () => String
fn recalled() { show(Probe.recall()) }
broke :: (Int) => Int
fn broke(n) {
    let mut s = Probe.make(n)
    Probe.bump(~s, 1)
    s.count + Probe.fail(n)
}
// An entry whose error is the one of the operation, as it is.
rethrow :: (mut ~Probe.State, Int) ={Probe.Trouble}> mut Probe.State
fn rethrow(mut ~s, by) { Probe.risky(~s, Probe.make(1), Probe.make(2), by) }
`;

const module = (operations: string) => `type Probe = {}\nimpl Probe {\n${TYPES}${operations}}\n`;
export const PROBE = module(HOSTED);
export const APP = `import pf.Probe\n${PROGRAM}${HOST_ONLY}fn main() { 0 }\n`;
export const DEFINITIONS = module(REFERENCE) + PROGRAM;

/** The scenarios that the reference evaluator runs too, and the call that each is. */
export const SCENARIOS: Readonly<Record<string, string>> = {
    echoes: 'echoes(3)',
    writes: 'writes(3)',
    apart: 'apart(3)',
    throws: 'throws(3)',
    shapes: 'shapes()',
};
export const EXPORTS = [...Object.keys(SCENARIOS), 'store', 'recalled', 'broke', 'rethrow'];

export const HOST = String.raw`
#include "./laminar_generated/bindings.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

void *test_malloc(size_t size);
void *test_calloc(size_t count, size_t size);
void *test_realloc(void *pointer, size_t size);
void test_free(void *pointer);
static long live = 0;
/* How many more allocations succeed, if not negative. */
static long left = -1;
void *test_malloc(size_t size) {
    if (left == 0) return NULL;
    if (left > 0) left--;
    live++;
    return malloc(size);
}
void *test_calloc(size_t count, size_t size) { live++; return calloc(count, size); }
void *test_realloc(void *pointer, size_t size) {
    live += !pointer;
    return realloc(pointer, size);
}
void test_free(void *pointer) { if (pointer) live--; free(pointer); }

/* The functions for what probe_risky throws. */
#define RISKY(helper) lm_Union_Full_Probe_State_Named_String_Int_Zero_##helper

typedef struct {
    lm_Probe_State kept;
    bool keeps;
    lm_instance *self;
    /* Another instance, which an operation of this one enters. */
    lm_instance *other;
    char text[64];
} Context;

static lm_String text_of(const char *text) { return lm_String_make(text, strlen(text)); }

static lm_Probe_State make_state(int64_t n) {
    lm_List_Int items = lm_List_Int_make_cons(
        n, lm_List_Int_make_cons(n + 1, lm_List_Int_make_nil()));
    int64_t cells[] = {n, n + 1};
    return lm_Probe_State_make(lm_Vector_Int_make(cells, 2), n, items, text_of("h"),
        lm_Option_String_make_None(),
        lm_Probe_Tree_make_Node(lm_Probe_Tree_make_Leaf(), n, lm_Probe_Tree_make_Leaf()));
}

static lm_status probe_echo(void *context, lm_Probe_State a0, lm_probe_echo_outcome *out) {
    (void)context;
    out->as.ok.value = lm_Probe_State_share(a0);
    return LM_STATUS_OK;
}
static lm_status probe_make(void *context, int64_t a0, lm_probe_make_outcome *out) {
    (void)context;
    out->as.ok.value = make_state(a0);
    return LM_STATUS_OK;
}
static lm_status probe_give(void *context, lm_Probe_State a0, lm_probe_give_outcome *out) {
    (void)context;
    out->as.ok.value = a0;
    return LM_STATUS_OK;
}
static lm_status probe_sink(void *context, lm_Probe_State a0, lm_List_Int a1,
    lm_probe_sink_outcome *out) {
    (void)context;
    (void)out;
    lm_Probe_State_drop(a0);
    lm_List_Int_drop(a1);
    return LM_STATUS_OK;
}
static void bump_state(lm_Probe_State *s, int64_t by) {
    *lm_Probe_State_at_count(s) += by;
    lm_List_Int *items = lm_Probe_State_at_items(s);
    *items = lm_List_Int_make_cons(by, *items);
    lm_String *name = lm_Probe_State_at_name(s);
    lm_String_drop(*name);
    *name = text_of("bumped");
    lm_Option_String *note = lm_Probe_State_at_note(s);
    lm_Option_String_drop(*note);
    *note = lm_Option_String_make_Some(text_of("by host"));
    lm_Probe_Tree *tree = lm_Probe_State_at_tree(s);
    *tree = lm_Probe_Tree_make_Node(*tree, by, lm_Probe_Tree_make_Leaf());
}
static lm_status probe_bump(void *context, lm_Probe_State *a0, int64_t a1,
    lm_probe_bump_outcome *out) {
    (void)context;
    (void)out;
    bump_state(a0, a1);
    return LM_STATUS_OK;
}
static lm_status probe_renew(void *context, lm_Probe_State *a0, int64_t a1,
    lm_probe_renew_outcome *out) {
    (void)context;
    (void)out;
    lm_Probe_State_drop(*a0);
    *a0 = make_state(a1);
    return LM_STATUS_OK;
}
static void join_parts(lm_Tuple_List_Int_String *parts, int64_t by) {
    parts->item0 = lm_List_Int_make_cons(by, parts->item0);
    lm_String_drop(parts->item1);
    parts->item1 = text_of("joined");
}
static lm_status probe_join(void *context, lm_Tuple_List_Int_String *a0, int64_t a1,
    lm_probe_join_outcome *out) {
    (void)context;
    join_parts(a0, a1);
    out->as.ok.value = a1 + 1;
    return LM_STATUS_OK;
}
static lm_status probe_nest(void *context, lm_Tuple_Tuple_List_Int_String_Int *a0, int64_t *a1,
    lm_probe_nest_outcome *out) {
    (void)context;
    (void)out;
    join_parts(&a0->item0, a0->item1);
    a0->item1++;
    *a1 = a0->item1 + 1;
    return LM_STATUS_OK;
}
static lm_status probe_risky(void *context, lm_Probe_State *a0, lm_Probe_State a1,
    lm_Probe_State a2, int64_t a3, lm_probe_risky_outcome *out) {
    (void)context;
    bump_state(a0, a3);
    if (a3 > 2) {
        out->as.ok.value = a1;
        return LM_STATUS_OK;
    }
    /* It was given, so it is the host's to end however the operation ends. */
    lm_Probe_State_drop(a1);
    lm_Union_Full_Probe_State_Named_String_Int_Zero *error = &out->as.declared.error;
    if (a3 == 0) *error = RISKY(make_Zero)();
    else if (a3 == 1) *error = RISKY(make_Full)(lm_Probe_State_share(a2));
    else *error = RISKY(make_Named)(text_of("two"), a3);
    return LM_STATUS_DECLARED_ERROR;
}
static lm_status probe_sever(void *context, lm_Tuple_List_Int_String *a0,
    lm_probe_sever_outcome *out) {
    (void)context;
    join_parts(a0, 9);
    out->as.declared.error = lm_Union_Zero_make_Zero();
    return LM_STATUS_DECLARED_ERROR;
}
static lm_status probe_many(void *context, int64_t a0, bool a1, double a2, uint8_t a3, uint32_t a4,
    lm_Unit a5, lm_String a6, lm_Vector_Int a7, lm_Probe_Tree a8, lm_probe_many_outcome *out) {
    (void)context;
    (void)a5;
    assert(a1 && a7.length == 2);
    out->as.ok.value = (double)(a0 + a3 + a4 + a7.elements[1] + a8.as.Node->item1) + a2 +
        (double)lm_String_length(a6) - 6.0;
    return LM_STATUS_OK;
}
static lm_status probe_pick(void *context, lm_Option_Tuple_Int_String a0,
    lm_probe_pick_outcome *out) {
    (void)context;
    if (a0.tag == LM_Option_Tuple_Int_String_None)
        out->as.ok.value =
            lm_Option_Tuple_Int_String_make_Some(lm_Tuple_Int_String_make(1, text_of("none")));
    else {
        lm_Tuple_Int_String held = a0.as.Some;
        out->as.ok.value = held.item0 == 0
            ? lm_Option_Tuple_Int_String_make_None()
            : lm_Option_Tuple_Int_String_make_Some(
                  lm_Tuple_Int_String_make(held.item0 + 1, lm_String_share(held.item1)));
    }
    return LM_STATUS_OK;
}
static lm_status probe_keep(void *context, lm_Probe_State a0, lm_probe_keep_outcome *out) {
    Context *host = context;
    (void)out;
    if (host->keeps) lm_Probe_State_drop(host->kept);
    host->kept = lm_Probe_State_share(a0);
    host->keeps = true;
    return LM_STATUS_OK;
}
static lm_status probe_recall(void *context, lm_probe_recall_outcome *out) {
    Context *host = context;
    assert(host->keeps);
    out->as.ok.value = lm_Probe_State_share(host->kept);
    return LM_STATUS_OK;
}
static const char large[100000];
static lm_status probe_fail(void *context, int64_t a0, lm_probe_fail_outcome *out) {
    Context *host = context;
    switch (a0) {
    case 0:
        snprintf(host->text, sizeof host->text, "no %s", "luck");
        out->as.failure = (lm_failure){"panic", host->text};
        return LM_STATUS_FATAL;
    case 1:
        out->as.failure = (lm_failure){"mine", "a code of the host"};
        return LM_STATUS_FATAL;
    case 2:
        out->as.failure = (lm_failure){NULL, NULL};
        return LM_STATUS_FATAL;
    case 3:
        return LM_STATUS_DECLARED_ERROR;
    case 4:
        return LM_STATUS_LIFECYCLE_ERROR;
    case 5:
        /* A helper has nowhere to go back to. The text is too long for the pool. */
        left = 0;
        (void)lm_String_make(large, sizeof large);
        break;
    default: {
        /* The instance is busy, and needs no span. Another one can be entered, and may fail. */
        lm_broke_outcome failed;
        lm_shapes_outcome shaped;
        assert(shapes(host->self, &shaped) == LM_STATUS_LIFECYCLE_ERROR);
        assert(lm_begin(host->self) == LM_STATUS_LIFECYCLE_ERROR);
        assert(lm_destroy(host->self) == LM_STATUS_LIFECYCLE_ERROR);
        assert(shapes(host->other, &shaped) == LM_STATUS_OK);
        assert(lm_begin(host->other) == LM_STATUS_OK);
        lm_String_drop(shaped.as.ok.value);
        assert(lm_end(host->other) == LM_STATUS_OK);
        assert(broke(host->other, 0, &failed) == LM_STATUS_FATAL);
        assert(!strcmp(failed.as.failure.message, "no luck"));
        lm_String_drop(text_of("still inside"));
        out->as.ok.value = a0;
    }
    }
    return LM_STATUS_OK;
}

static lm_instance *create(Context *context) {
    lm_host host = {
        .context = context,
        .probe_echo = probe_echo,
        .probe_make = probe_make,
        .probe_give = probe_give,
        .probe_sink = probe_sink,
        .probe_bump = probe_bump,
        .probe_renew = probe_renew,
        .probe_join = probe_join,
        .probe_nest = probe_nest,
        .probe_risky = probe_risky,
        .probe_sever = probe_sever,
        .probe_many = probe_many,
        .probe_pick = probe_pick,
        .probe_keep = probe_keep,
        .probe_recall = probe_recall,
    };
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    /* The whole table is needed, also what the program never calls. */
    assert(lm_create(&host, &instance, &failure) == LM_STATUS_FATAL && !instance);
    assert(!strcmp(failure.code, "invalid-value"));
    host.probe_fail = probe_fail;
    assert(lm_create(&host, &instance, &failure) == LM_STATUS_OK);
    context->self = instance;
    return instance;
}
static void begin(lm_instance *instance) { assert(lm_begin(instance) == LM_STATUS_OK); }
static void end(lm_instance *instance) { assert(lm_end(instance) == LM_STATUS_OK); }

/* Calls an entry that gives a text, and prints it unless quiet. */
#define TEXT(name, ...) \
    do { \
        lm_##name##_outcome done; \
        assert(name(__VA_ARGS__, &done) == LM_STATUS_OK); \
        lm_String text = done.as.ok.value; \
        if (!quiet) printf("%.*s", (int)lm_String_length(text), lm_String_bytes(text)); \
        begin(instance); \
        lm_String_drop(text); \
        end(instance); \
    } while (0)

static void run(lm_instance *instance, const char *name, bool quiet) {
    if (!strcmp(name, "echoes")) TEXT(echoes, instance, 3);
    else if (!strcmp(name, "writes")) TEXT(writes, instance, 3);
    else if (!strcmp(name, "apart")) TEXT(apart, instance, 3);
    else if (!strcmp(name, "throws")) TEXT(throws, instance, 3);
    else if (!strcmp(name, "shapes")) TEXT(shapes, instance);
    else assert(0);
}

/* A value that the host keeps outlives the entry that made it, and the ones after. */
static void keeps(void) {
    Context context = {0};
    lm_instance *instance = create(&context);
    bool quiet = false;
    lm_store_outcome kept;
    long before = 0;
    for (int i = 0; i < 2000; i++) {
        assert(store(instance, i, &kept) == LM_STATUS_OK);
        if (i == 100) before = live;
    }
    assert(live == before);
    TEXT(recalled, instance);
    TEXT(recalled, instance);
    begin(instance);
    lm_Probe_State_drop(context.kept);
    end(instance);
    assert(lm_destroy(instance) == LM_STATUS_OK && !live);
}

/* The heap is as large after thousands of calls as after a few. */
static void flat(void) {
    Context context = {0};
    lm_instance *instance = create(&context);
    static const char *const names[] = {"echoes", "writes", "apart", "throws", "shapes"};
    long before = 0;
    for (int i = 0; i < 3000; i++) {
        for (size_t n = 0; n < sizeof names / sizeof *names; n++) run(instance, names[n], true);
        if (i == 2) before = live;
    }
    assert(live == before);
    assert(lm_destroy(instance) == LM_STATUS_OK && !live);
}

/* An entry gives the host the very error that its operation threw, and its variable is whole. */
static void raises(void) {
    Context context = {0};
    lm_instance *instance = create(&context);
    begin(instance);
    lm_Probe_State state = make_state(6);
    end(instance);
    lm_rethrow_outcome raised;
    assert(rethrow(instance, &state, 1, &raised) == LM_STATUS_DECLARED_ERROR);
    begin(instance);
    RISKY(drop)(raised.as.declared.error);
    end(instance);
    assert(rethrow(instance, &state, 3, &raised) == LM_STATUS_OK);
    printf("%lld %lld", (long long)*lm_Probe_State_at_count(&state),
        (long long)*lm_Probe_State_at_count(&raised.as.ok.value));
    begin(instance);
    lm_Probe_State_drop(state);
    lm_Probe_State_drop(raised.as.ok.value);
    end(instance);
    assert(lm_destroy(instance) == LM_STATUS_OK && !live);
}

static void fails(int64_t how) {
    Context context = {0};
    lm_instance *instance = create(&context);
    lm_broke_outcome failed;
    assert(broke(instance, how, &failed) == LM_STATUS_FATAL);
    /* The text is the instance's own. */
    memset(context.text, 'x', sizeof context.text - 1);
    printf("%s: %s", failed.as.failure.code, failed.as.failure.message);
    assert(broke(instance, 9, &failed) == LM_STATUS_LIFECYCLE_ERROR);
    assert(lm_destroy(instance) == LM_STATUS_OK && !live);
}

static void nests(void) {
    Context inner = {0}, outer = {0};
    outer.other = create(&inner);
    lm_instance *instance = create(&outer);
    lm_broke_outcome done;
    assert(broke(instance, 10, &done) == LM_STATUS_OK);
    printf("%lld", (long long)done.as.ok.value);
    assert(lm_destroy(outer.other) == LM_STATUS_OK);
    assert(lm_destroy(instance) == LM_STATUS_OK && !live);
}

int main(int argc, char **argv) {
    assert(argc > 1);
    const char *name = argv[1];
    if (!strcmp(name, "keeps")) keeps();
    else if (!strcmp(name, "flat")) flat();
    else if (!strcmp(name, "raises")) raises();
    else if (!strcmp(name, "nests")) nests();
    else if (!strcmp(name, "fails")) fails(atoi(argv[2]));
    else {
        Context context = {0};
        lm_instance *instance = create(&context);
        run(instance, name, false);
        assert(lm_destroy(instance) == LM_STATUS_OK && !live);
    }
    return 0;
}
`;
