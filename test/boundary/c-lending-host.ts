// The program and the C host of `c-lending.test.ts`, and the same calls as Laminar code for the
// reference evaluator. The host has only the generated header.

export const DEFINITIONS = `type Tree = [Leaf, Node(Tree, Int, Tree)]
type State = {cells: Vector(Int), count: Int, items: List(Int), name: String, note: Option(String), tree: Tree}
alias Parts = (List(Int), {at: Int, inner: (String, Tree)})

range :: (Int, mut List(Int)) => mut List(Int)
fn range(n, mut xs) { if n == 0 { xs } else { range(n - 1, [dup(n), ...xs]) } }

fresh :: (Int) => mut State
fn fresh(n) {
    dup(State.{cells: [:dup(n), n + 1:], count: n, items: range(n, []), name: "s\${n}", note: None, tree: Node(Leaf, n, Leaf)})
}

sum :: (List(Int), Int) => Int
fn sum(xs, by) {
    match xs {
        [] -> by
        [x, ...rest] -> sum(rest, by + x)
    }
}
nodes :: (Tree) => String
fn nodes(tree) {
    match tree {
        Leaf -> "."
        Node(left, n, right) -> "(\${nodes(left)}\${n}\${nodes(right)})"
    }
}
show :: (State) => String
fn show(s) {
    let note = match s.note {
        None -> "-"
        Some(text) -> text
    }
    let cells = try { "\${s.cells[0]} \${s.cells[1]}" } catch { _ -> "?" }
    "\${s.count} \${sum(s.items, 0)} \${s.name} \${note} \${nodes(s.tree)} \${cells}"
}

bump :: (mut ~List(Int)) => ()
fn bump(mut ~xs) {
    match ~xs {
        [] -> ()
        [x, ...rest] -> {
            x := x + 1
            bump(~rest)
        }
    }
}
// Writes scalars, a vector's element and a string, and adds boxes, all where the value is.
step :: (mut ~State, Int) => ()
fn step(mut ~s, by) {
    s.count := s.count + by
    s.name := "\${dup(~s.name)}+"
    s.note := Some("by\${by}")
    s.tree := Node(s.tree, dup(by), Leaf)
    s.items := [dup(by), ...s.items]
    let _ = try {
        s.cells[1] := dup(by)
        0
    } catch { _ -> 1 }
    bump(~s.items)
}
// Writes the same few places, however large the value is.
tick :: (mut ~State) => ()
fn tick(mut ~s) {
    s.count := s.count + 1
    match ~s.items {
        [] -> ()
        [x, ...rest] -> {
            x := x + 1
            ()
        }
    }
}
renew :: (mut ~State, Int) => ()
fn renew(mut ~s, n) {
    s := fresh(n)
    ()
}
stop :: (mut ~State, Int) ={[Stop(State), Zero]}> Int
fn stop(mut ~s, by) {
    step(~s, by)
    if by == 0 { throw Zero } else if by < 0 { throw Stop(dup(~s)) } else { s.count := 100
        by }
}

swapped :: (mut ~Parts, Int) ={[Zero]}> ()
fn swapped(mut ~p, by) {
    match ~p {
        (items, rest) -> {
            bump(~items)
            rest.at := rest.at + by
            match ~rest.inner {
                (name, tree) -> {
                    name := "\${dup(~name)}!"
                    tree := Node(tree, dup(by), Leaf)
                    ()
                }
            }
        }
    }
    if by == 0 { throw Zero } else { () }
}
whole :: (mut ~Parts) => ()
fn whole(mut ~p) {
    p := (range(3, []), {at: 7, inner: ("new", Leaf)})
    ()
}
showParts :: (Parts) => String
fn showParts(p) {
    match p {
        (items, rest) -> match rest.inner {
            (name, tree) -> "\${sum(items, 0)} \${rest.at} \${name} \${nodes(tree)}"
        }
    }
}

// Several variables, with a plain and a given argument among them.
move :: (mut ~Int, mut ~List(Int), mut List(Int), State, mut ~String) => mut List(Int)
fn move(mut ~n, mut ~xs, mut ys, s, mut ~text) {
    n := n + s.count
    text := "\${dup(~text)}\${s.name}"
    let mut old = xs
    xs := ys
    old
}
applied :: (mut ~a, (mut ~a) => ()) => ()
fn applied(mut ~x, f) { f(~x) }
through :: (mut ~Parts) => ()
fn through(mut ~p) { applied(~p, whole) }
`;

/** A trap in the middle of an update. It is a type error, so it is only for a deferred check. */
export const BROKEN = `broken :: (mut ~State, Int) => ()
fn broken(mut ~s, by) {
    step(~s, by)
    let bad = by + "oops"
    s.count := 0
    ()
}
`;

export const EXPORTS = [
    ...['fresh', 'show', 'step', 'tick', 'renew', 'stop'],
    ...['swapped', 'whole', 'showParts', 'move', 'through', 'broken'],
];

/** Each scenario, as a block that gives what the host prints for it. */
export const SCENARIOS: Readonly<Record<string, string>> = {
    updates: `{
        let mut s = fresh(3)
        step(~s, 4)
        let first = show(dup(~s))
        step(~s, 5)
        "\${first}, \${show(s)}"
    }`,
    replaces: `{
        let mut s = fresh(3)
        renew(~s, 5)
        let first = show(dup(~s))
        step(~s, 1)
        "\${first}, \${show(s)}"
    }`,
    throws: `{
        let mut s = fresh(3)
        let first = try { "\${stop(~s, 0)}" } catch {
            Zero -> "zero"
            Stop(old) -> show(old)
        }
        let middle = show(dup(~s))
        let second = try { "\${stop(~s, 0 - 2)}" } catch {
            Zero -> "zero"
            Stop(old) -> show(old)
        }
        step(~s, 1)
        let last = try { "\${stop(~s, 2)}" } catch {
            Zero -> "zero"
            Stop(old) -> show(old)
        }
        "\${first}, \${middle}, \${second}, \${last}, \${show(s)}"
    }`,
    parts: `{
        let mut p = (range(2, []), {at: 1, inner: ("p", Tree.Node(Leaf, 9, Leaf))})
        let by = try { swapped(~p, 4)
            4 } catch { Zero -> 0 }
        let first = showParts(dup(~p))
        let thrown = try { swapped(~p, 0)
            4 } catch { Zero -> 0 }
        let second = showParts(dup(~p))
        through(~p)
        "\${by} \${first}, \${thrown} \${second}, \${showParts(p)}"
    }`,
    several: `{
        let s = fresh(2)
        let mut n = 40
        let mut xs = range(4, [])
        let mut text = "t"
        let mut old = move(~n, ~xs, range(2, []), s, ~text)
        "\${n} \${sum(xs, 0)} \${sum(old, 0)} \${text}"
    }`,
};

export const HOST = String.raw`
#include "./laminar_generated/bindings.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

void *test_malloc(size_t size);
void *test_calloc(size_t count, size_t size);
void *test_realloc(void *pointer, size_t size);
void test_free(void *pointer);
static long live = 0, made = 0;
void *test_malloc(size_t size) { live++; made++; return malloc(size); }
void *test_calloc(size_t count, size_t size) { live++; made++; return calloc(count, size); }
void *test_realloc(void *pointer, size_t size) {
    live += !pointer;
    made++;
    return realloc(pointer, size);
}
void test_free(void *pointer) { if (pointer) live--; free(pointer); }

static lm_instance *create(void) {
    lm_host host = {0};
    lm_instance *instance = NULL;
    assert(lm_create(&host, &instance, NULL) == LM_STATUS_OK);
    return instance;
}
static void begin(lm_instance *instance) { assert(lm_begin(instance) == LM_STATUS_OK); }
static void end(lm_instance *instance) { assert(lm_end(instance) == LM_STATUS_OK); }
static void finish(lm_instance *instance) { assert(lm_destroy(instance) == LM_STATUS_OK && !live); }

/* Calls the entry NAME, which gives a result of STATUS. */
#define CALL(status, name, ...) \
    do { \
        lm_##name##_outcome out; \
        assert(name(__VA_ARGS__, &out) == status); \
    } while (0)

static lm_State fresh_of(lm_instance *instance, int64_t n) {
    lm_fresh_outcome out;
    assert(fresh(instance, n, &out) == LM_STATUS_OK);
    return out.as.ok.value;
}
static void put_text(lm_String text) {
    printf("%.*s", (int)lm_String_length(text), lm_String_bytes(text));
}
static void put(lm_instance *instance, lm_State s) {
    lm_show_outcome out;
    assert(show(instance, s, &out) == LM_STATUS_OK);
    put_text(out.as.ok.value);
    begin(instance);
    lm_String_drop(out.as.ok.value);
    end(instance);
}
static void drop(lm_instance *instance, lm_State s) {
    begin(instance);
    lm_State_drop(s);
    end(instance);
}

static void updates(void) {
    lm_instance *instance = create();
    lm_State s = fresh_of(instance, 3);
    void *box = s.as.State;
    void *cell = lm_State_at_items(&s)->as.cons;
    int64_t *cells = lm_State_at_cells(&s)->elements;
    CALL(LM_STATUS_OK, step, instance, &s, 4);
    put(instance, s);
    printf(", ");
    CALL(LM_STATUS_OK, step, instance, &s, 5);
    put(instance, s);
    /* It is the same value: what it had is where it was, behind what was added. */
    assert(s.as.State == box && lm_State_at_cells(&s)->elements == cells);
    assert(lm_State_at_items(&s)->as.cons->item1.as.cons->item1.as.cons == cell);
    drop(instance, s);
    finish(instance);
}

static void replaces(void) {
    lm_instance *instance = create();
    lm_State s = fresh_of(instance, 3);
    CALL(LM_STATUS_OK, renew, instance, &s, 5);
    put(instance, s);
    printf(", ");
    CALL(LM_STATUS_OK, step, instance, &s, 1);
    put(instance, s);
    drop(instance, s);
    finish(instance);
}

static void throws(void) {
    lm_instance *instance = create();
    lm_State s = fresh_of(instance, 3);
    lm_stop_outcome out;
    assert(stop(instance, &s, 0, &out) == LM_STATUS_DECLARED_ERROR);
    assert(out.as.declared.error.tag == LM_Union_Stop_State_Zero_Zero);
    printf("zero, ");
    put(instance, s);
    printf(", ");
    assert(stop(instance, &s, -2, &out) == LM_STATUS_DECLARED_ERROR);
    assert(out.as.declared.error.tag == LM_Union_Stop_State_Zero_Stop);
    /* What was thrown is apart from what was lent. */
    CALL(LM_STATUS_OK, step, instance, &s, 1);
    put(instance, out.as.declared.error.as.Stop);
    begin(instance);
    lm_Union_Stop_State_Zero_drop(out.as.declared.error);
    end(instance);
    assert(stop(instance, &s, 2, &out) == LM_STATUS_OK);
    printf(", %lld, ", (long long)out.as.ok.value);
    put(instance, s);
    drop(instance, s);
    finish(instance);
}

typedef lm_Tuple_List_Int_Tuple_Int_Tuple_String_Tree Parts;
static void put_parts(lm_instance *instance, Parts p) {
    lm_show_parts_outcome out;
    assert(show_parts(instance, p, &out) == LM_STATUS_OK);
    put_text(out.as.ok.value);
    begin(instance);
    lm_String_drop(out.as.ok.value);
    end(instance);
}
/* A variable whose items the program reaches one by one. */
static void parts(void) {
    lm_instance *instance = create();
    begin(instance);
    lm_List_Int items = lm_List_Int_make_cons(1, lm_List_Int_make_cons(2, lm_List_Int_make_nil()));
    lm_Tree tree = lm_Tree_make_Node(lm_Tree_make_Leaf(), 9, lm_Tree_make_Leaf());
    Parts p = {items, {1, {lm_String_make("p", 1), tree}}};
    end(instance);
    CALL(LM_STATUS_OK, swapped, instance, &p, 4);
    printf("4 ");
    put_parts(instance, p);
    CALL(LM_STATUS_DECLARED_ERROR, swapped, instance, &p, 0);
    printf(", 0 ");
    put_parts(instance, p);
    assert(p.item0.as.cons == items.as.cons);
    CALL(LM_STATUS_OK, through, instance, &p);
    printf(", ");
    put_parts(instance, p);
    begin(instance);
    lm_List_Int_drop(p.item0);
    lm_String_drop(p.item1.item1.item0);
    lm_Tree_drop(p.item1.item1.item1);
    end(instance);
    finish(instance);
}

static int64_t sum_of(lm_List_Int xs) {
    int64_t sum = 0;
    for (; xs.tag == LM_List_Int_cons; xs = xs.as.cons->item1) sum += xs.as.cons->item0;
    return sum;
}
static lm_List_Int range_of(int64_t n) {
    lm_List_Int xs = lm_List_Int_make_nil();
    for (; n; n--) xs = lm_List_Int_make_cons(n, xs);
    return xs;
}
static void several(void) {
    lm_instance *instance = create();
    lm_State s = fresh_of(instance, 2);
    int64_t n = 40;
    begin(instance);
    lm_List_Int xs = range_of(4), ys = range_of(2);
    lm_String text = lm_String_make("t", 1);
    end(instance);
    void *lent = xs.as.cons, *given = ys.as.cons;
    /* What is refused is not touched, and nothing is taken. */
    lm_move_outcome out;
    assert(move(instance, &n, &xs, ys, s, NULL, &out) == LM_STATUS_LIFECYCLE_ERROR);
    assert(!strcmp(out.as.failure.code, "lifecycle"));
    assert(move(instance, NULL, &xs, ys, s, &text, &out) == LM_STATUS_LIFECYCLE_ERROR);
    begin(instance);
    assert(move(instance, &n, &xs, ys, s, &text, &out) == LM_STATUS_LIFECYCLE_ERROR);
    end(instance);
    assert(n == 40 && xs.as.cons == lent && sum_of(ys) == 3);
    assert(move(instance, &n, &xs, ys, s, &text, &out) == LM_STATUS_OK);
    assert(xs.as.cons == given && out.as.ok.value.as.cons == lent);
    printf("%lld %lld %lld ", (long long)n, (long long)sum_of(xs),
        (long long)sum_of(out.as.ok.value));
    put_text(text);
    begin(instance);
    lm_List_Int_drop(xs);
    lm_List_Int_drop(out.as.ok.value);
    lm_String_drop(text);
    lm_State_drop(s);
    end(instance);
    finish(instance);
}

/* A trap in the middle of an update ends the instance. What was held apart from it is as it was. */
static void traps(void) {
    lm_instance *instance = create();
    lm_State kept = fresh_of(instance, 3);
    begin(instance);
    lm_State s = lm_State_dup(kept);
    end(instance);
    int64_t *cells = lm_State_at_cells(&kept)->elements;
    lm_broken_outcome out;
    assert(broken(instance, &s, 5, &out) == LM_STATUS_FATAL);
    printf("%s: %s", out.as.failure.code, out.as.failure.message);
    assert(*lm_State_at_count(&kept) == 3 && cells[0] == 3 && cells[1] == 4);
    assert(sum_of(*lm_State_at_items(&kept)) == 6);
    lm_tick_outcome refused;
    assert(tick(instance, &kept, &refused) == LM_STATUS_LIFECYCLE_ERROR);
    assert(*lm_State_at_count(&kept) == 3);
    finish(instance);
}

static void flat(void) {
    lm_instance *instance = create();
    lm_State s = fresh_of(instance, 3);
    long before = 0;
    for (int i = 0; i < 5000; i++) {
        if (i == 100) before = live;
        CALL(LM_STATUS_OK, renew, instance, &s, 6);
        CALL(LM_STATUS_OK, step, instance, &s, 2);
        CALL(LM_STATUS_DECLARED_ERROR, stop, instance, &s, 0);
    }
    assert(live == before);
    drop(instance, s);
    finish(instance);
}

static double seconds(void) {
    struct timespec now;
    timespec_get(&now, TIME_UTC);
    return (double)now.tv_sec + (double)now.tv_nsec * 1e-9;
}
/* The best time of a call that writes the same few places in a list of N, in nanoseconds. */
static double ticks(int64_t n) {
    enum { ROUNDS = 20, CALLS = 2000 };
    lm_instance *instance = create();
    lm_State s = fresh_of(instance, 3);
    begin(instance);
    lm_List_Int_drop(*lm_State_at_items(&s));
    *lm_State_at_items(&s) = range_of(n);
    end(instance);
    long before = made;
    double best = 1e9;
    for (int round = 0; round < ROUNDS; round++) {
        double start = seconds();
        for (int i = 0; i < CALLS; i++) CALL(LM_STATUS_OK, tick, instance, &s);
        double time = (seconds() - start) / CALLS;
        if (time < best) best = time;
    }
    assert(made == before);
    assert(*lm_State_at_count(&s) == 3 + ROUNDS * CALLS);
    assert(lm_State_at_items(&s)->as.cons->item0 == 1 + ROUNDS * CALLS);
    finish(instance);
    return best * 1e9;
}
static void grows(void) {
    double small = ticks(10), large = ticks(100000);
    /* Ten thousand times the value. A copy, or a walk along it, would be far beyond this. */
    if (large > 20 * small + 200) {
        fprintf(stderr, "%.0f ns, then %.0f ns\n", small, large);
        exit(1);
    }
}

int main(int argc, char **argv) {
    static const struct { const char *name; void (*run)(void); } scenarios[] = {
        {"updates", updates}, {"replaces", replaces}, {"throws", throws}, {"parts", parts},
        {"several", several}, {"traps", traps}, {"flat", flat}, {"grows", grows},
    };
    assert(argc == 2);
    /* The program's constants were made when it was loaded, and stay. */
    live = 0;
    for (size_t i = 0; i < sizeof scenarios / sizeof *scenarios; i++)
        if (!strcmp(argv[1], scenarios[i].name)) {
            scenarios[i].run();
            return 0;
        }
    return 2;
}
`;
