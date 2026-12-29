// The program and the C host of `c-reference-entries.test.ts`. The host has only the generated
// header, and what the program allocates goes through its counting allocator.

/** Exposed by the platform, with no hosted operation: those have no glue on ABI 3 yet. */
export const SHAPES = `type Shapes = {}
impl Shapes {
    type opaque Token = [Hidden(List(Int)), Shown]
    type Color = [Red, Green]
    type Tree = [Leaf, Node(Tree, Int, Tree)]
    type Model = {count: Int, items: Vector(Int), name: String, note: Option(String), token: Token, tree: Tree}
    alias Failure = [Bad(Model), Worse]
    token :: (Int) => Token
    fn token(n) { Token.Hidden([n, n + 1]) }
}
`;

export const APP = `import pf.Shapes

alias Tree = Shapes.Tree
alias Model = Shapes.Model

made :: (Int) => Model
fn made(n) {
    {count: n, items: [:dup(n), dup(n + 1):], name: "s\${n}", note: Some("note\${n}"), token: Shapes.token(n), tree: Node(Leaf, n, Node(Leaf, n + 1, Leaf))}
}
fresh :: (Int) => mut Model
fn fresh(n) { dup(made(n)) }
same :: (Model) => Model
fn same(m) { m }
through :: (mut Model) => mut Model
fn through(mut m) { m }
parts :: (Model) => (Vector(Int), String, Option(String), Shapes.Token, Tree)
fn parts(m) { (m.items, m.name, m.note, m.token, m.tree) }
sameParts :: ((Vector(Int), String, Option(String), Shapes.Token, Tree)) => (Vector(Int), String, Option(String), Shapes.Token, Tree)
fn sameParts(p) { p }
sameList :: (List(String)) => List(String)
fn sameList(xs) { xs }
pick :: (Bool, Model, Model) => Model
fn pick(first, a, b) { if first { a } else { b } }
sum :: (Tree) => Int
fn sum(tree) {
    match tree {
        Leaf -> 0
        Node(left, n, right) -> sum(left) + n + sum(right)
    }
}
grow :: (mut Model, Int) => mut Model
fn grow(mut m, by) {
    m.count := m.count + by
    m.tree := Node(Leaf, dup(by), m.tree)
    m
}
const table = ["one", "two"]
constant :: () => List(String)
fn constant() { table }
scalars :: (Int, Float, Bool, U8, Shapes.Color) => (Int, Float, Bool, U8, Shapes.Color)
fn scalars(n, x, b, byte, color) { (n, x, b, byte, color) }
nothing :: (Model) => ()
fn nothing(m) { () }
check :: (Int, Model) ={Shapes.Failure}> Model
fn check(n, m) {
    if n < 0 { throw Bad(m) } else if n == 0 { throw Worse } else { m }
}
divide :: (Int, mut Model) => Int
fn divide(n, mut m) { m.count / n }
range :: (Int, List(Int)) => List(Int)
fn range(n, xs) { if n == 0 { xs } else { range(n - 1, [n, ...xs]) } }
filled :: (Int) => List(Int)
fn filled(n) { range(n, []) }
// Named as what an entry has around its call.
instance :: (Int) => Int
fn instance(n) { if n == 0 { 0 } else { instance(n - 1) } }
out :: (Int) => Int
fn out(n) { n + 1 }
made_2 :: (Int, Int) => Int
fn made_2(a0, a1) { out(a0) - a1 }
main :: () => Int
fn main() { 0 }
`;

export const EXPORTS = [
    ...['made', 'fresh', 'same', 'through', 'parts', 'sameParts', 'sameList', 'pick', 'sum'],
    ...['grow', 'constant', 'scalars', 'nothing', 'check', 'divide', 'filled'],
    ...['instance', 'out', 'made_2'],
];

/** Included before the generated files, so that the host sees and can refuse each allocation. */
export const ALLOC_HOOK = `#include <stdlib.h>
void *test_malloc(size_t size);
void *test_calloc(size_t count, size_t size);
void *test_realloc(void *pointer, size_t size);
void test_free(void *pointer);
#define malloc test_malloc
#define calloc test_calloc
#define realloc test_realloc
#define free test_free
`;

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

static lm_instance *create(void) {
    lm_host host = {0};
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    assert(lm_create(&host, &instance, &failure) == LM_STATUS_OK);
    return instance;
}
static void begin(lm_instance *instance) { assert(lm_begin(instance) == LM_STATUS_OK); }
static void end(lm_instance *instance) { assert(lm_end(instance) == LM_STATUS_OK); }

static lm_Shapes_Model made_of(lm_instance *instance, int64_t n) {
    lm_made_outcome out;
    assert(made(instance, n, &out) == LM_STATUS_OK && out.status == LM_STATUS_OK);
    return out.as.ok.value;
}
static int is(lm_String s, const char *text) {
    return lm_String_length(s) == strlen(text) && !memcmp(lm_String_bytes(s), text, strlen(text));
}
static void check_model(lm_Shapes_Model m, int64_t n) {
    char text[32];
    snprintf(text, sizeof text, "s%lld", (long long)n);
    assert(*lm_Shapes_Model_at_count(&m) == n);
    assert(is(*lm_Shapes_Model_at_name(&m), text));
    assert(lm_Shapes_Model_at_items(&m)->length == 2);
    assert(lm_Shapes_Model_at_items(&m)->elements[1] == n + 1);
    snprintf(text, sizeof text, "note%lld", (long long)n);
    assert(is(lm_Shapes_Model_at_note(&m)->as.Some, text));
}

/* What goes in and comes back is the same value: its boxes are where they were. */
static void unchanged(void) {
    lm_instance *instance = create();
    lm_Shapes_Model m = made_of(instance, 3);
    check_model(m, 3);
    lm_same_outcome echoed;
    assert(same(instance, m, &echoed) == LM_STATUS_OK);
    assert(echoed.as.ok.value.as.Model == m.as.Model);

    lm_parts_outcome taken;
    lm_same_parts_outcome back;
    assert(parts(instance, m, &taken) == LM_STATUS_OK);
    assert(taken.as.ok.value.item0.elements == lm_Shapes_Model_at_items(&m)->elements);
    assert(taken.as.ok.value.item1 == *lm_Shapes_Model_at_name(&m));
    assert(taken.as.ok.value.item2.as.Some == lm_Shapes_Model_at_note(&m)->as.Some);
    assert(taken.as.ok.value.item4.as.Node == lm_Shapes_Model_at_tree(&m)->as.Node);
    assert(same_parts(instance, taken.as.ok.value, &back) == LM_STATUS_OK);
    assert(!memcmp(&back.as.ok.value.item0, &taken.as.ok.value.item0, sizeof(lm_Vector_Int)));
    assert(back.as.ok.value.item1 == taken.as.ok.value.item1);
    assert(back.as.ok.value.item4.as.Node == taken.as.ok.value.item4.as.Node);

    /* The host's own values too, whether lent or given. */
    begin(instance);
    lm_List_String xs = lm_List_String_make_cons(lm_String_make("x", 1), lm_List_String_make_nil());
    lm_Shapes_Model own = lm_Shapes_Model_dup(m);
    end(instance);
    lm_same_list_outcome list;
    assert(same_list(instance, xs, &list) == LM_STATUS_OK);
    assert(list.as.ok.value.as.cons == xs.as.cons);
    void *box = own.as.Model;
    lm_through_outcome moved;
    assert(through(instance, own, &moved) == LM_STATUS_OK);
    assert(moved.as.ok.value.as.Model == box);

    begin(instance);
    /* Each result was a hold of its own. */
    lm_Shapes_Model_drop(m);
    check_model(echoed.as.ok.value, 3);
    lm_Shapes_Model_drop(echoed.as.ok.value);
    lm_Shapes_Model_drop(moved.as.ok.value);
    __typeof__(taken.as.ok.value) held[] = {taken.as.ok.value, back.as.ok.value};
    for (int i = 0; i < 2; i++) {
        lm_Vector_Int_drop(held[i].item0);
        lm_String_drop(held[i].item1);
        lm_Option_String_drop(held[i].item2);
        lm_Shapes_Token_drop(held[i].item3);
        lm_Shapes_Tree_drop(held[i].item4);
    }
    lm_List_String_drop(xs);
    lm_List_String_drop(list.as.ok.value);
    end(instance);
    assert(lm_destroy(instance) == LM_STATUS_OK && !live);
}

/* One round of calls that leaves nothing behind but what was there. */
static void round_of(lm_instance *instance, lm_Shapes_Model kept, int64_t n) {
    lm_Shapes_Model a = made_of(instance, n);
    lm_pick_outcome picked;
    assert(pick(instance, n % 2 == 0, a, kept, &picked) == LM_STATUS_OK);
    assert(picked.as.ok.value.as.Model == (n % 2 == 0 ? a : kept).as.Model);
    lm_fresh_outcome alone;
    assert(fresh(instance, n, &alone) == LM_STATUS_OK);
    /* The result of one call is given to the next, whose outcome is the same variable. */
    lm_grow_outcome grown = {.as.ok.value = alone.as.ok.value};
    for (int i = 0; i < 3; i++)
        assert(grow(instance, grown.as.ok.value, 1, &grown) == LM_STATUS_OK);
    lm_sum_outcome total;
    assert(sum(instance, *lm_Shapes_Model_at_tree(&grown.as.ok.value), &total) == LM_STATUS_OK);
    assert(total.as.ok.value == 2 * n + 1 + 3);
    lm_constant_outcome table;
    assert(constant(instance, &table) == LM_STATUS_OK);
    assert(is(table.as.ok.value.as.cons->item0, "one"));
    lm_nothing_outcome none;
    assert(nothing(instance, a, &none) == LM_STATUS_OK);

    lm_check_outcome checked;
    assert(check(instance, 1, a, &checked) == LM_STATUS_OK);
    assert(checked.as.ok.value.as.Model == a.as.Model);
    lm_check_outcome bad;
    assert(check(instance, -1, a, &bad) == LM_STATUS_DECLARED_ERROR);
    assert(bad.status == LM_STATUS_DECLARED_ERROR);
    assert(bad.as.declared.error.tag == LM_Union_Bad_Shapes_Model_Worse_Bad);
    lm_check_outcome worse;
    assert(check(instance, 0, a, &worse) == LM_STATUS_DECLARED_ERROR);
    assert(worse.as.declared.error.tag == LM_Union_Bad_Shapes_Model_Worse_Worse);
    /* An argument that was given is gone after an error as well. */
    lm_divide_outcome divided;
    assert(fresh(instance, n, &alone) == LM_STATUS_OK);
    assert(divide(instance, 0, alone.as.ok.value, &divided) == LM_STATUS_DECLARED_ERROR);

    begin(instance);
    lm_Union_Bad_Shapes_Model_Worse_drop(bad.as.declared.error);
    lm_Union_Bad_Shapes_Model_Worse_drop(worse.as.declared.error);
    lm_Shapes_Model_drop(checked.as.ok.value);
    lm_Shapes_Model_drop(picked.as.ok.value);
    lm_Shapes_Model_drop(grown.as.ok.value);
    lm_List_String_drop(table.as.ok.value);
    check_model(a, n);
    lm_Shapes_Model_drop(a);
    end(instance);
}
static void flat(void) {
    lm_instance *instance = create();
    lm_Shapes_Model kept = made_of(instance, 7);
    for (int64_t n = 0; n < 8; n++) round_of(instance, kept, n);
    long before = live;
    for (int64_t n = 0; n < 5000; n++) round_of(instance, kept, n);
    assert(live == before);
    check_model(kept, 7);
    begin(instance);
    lm_Shapes_Model_drop(kept);
    end(instance);
    assert(lm_destroy(instance) == LM_STATUS_OK && !live);
}

/* Entries whose names are those of an entry's own locals. */
static lm_status instance_entry(lm_instance *i, int64_t n, lm_instance_outcome *o) {
    return instance(i, n, o);
}
static lm_status out_entry(lm_instance *i, int64_t n, lm_out_outcome *o) { return out(i, n, o); }

static void scalar(void) {
    lm_instance *instance = create();
    lm_scalars_outcome out;
    assert(scalars(instance, -5, 1.5, true, 255, lm_Shapes_Color_make_Green(), &out) == LM_STATUS_OK);
    assert(out.as.ok.value.item0 == -5 && out.as.ok.value.item1 == 1.5 && out.as.ok.value.item2);
    assert(out.as.ok.value.item3 == 255 && out.as.ok.value.item4.tag == LM_Shapes_Color_Green);
    lm_instance_outcome a;
    lm_out_outcome b;
    lm_made_2_outcome c;
    assert(instance_entry(instance, 9, &a) == LM_STATUS_OK && a.as.ok.value == 0);
    assert(out_entry(instance, 9, &b) == LM_STATUS_OK && b.as.ok.value == 10);
    assert(made_2(instance, 9, 4, &c) == LM_STATUS_OK && c.as.ok.value == 6);
    assert(lm_destroy(instance) == LM_STATUS_OK);
}

/* An entry that is refused takes nothing, and says why where it can. */
static void lifecycle(void) {
    lm_instance *instance = create();
    lm_fresh_outcome own;
    assert(fresh(instance, 1, &own) == LM_STATUS_OK);
    lm_through_outcome out;
    begin(instance);
    assert(through(instance, own.as.ok.value, &out) == LM_STATUS_LIFECYCLE_ERROR);
    assert(out.status == LM_STATUS_LIFECYCLE_ERROR && !strcmp(out.as.failure.code, "lifecycle"));
    /* Another instance may be entered meanwhile, and this one is current again after it. */
    lm_instance *other = create();
    lm_Shapes_Model theirs = made_of(other, 2);
    lm_Shapes_Model_drop(own.as.ok.value);
    end(instance);
    assert(through(NULL, theirs, &out) == LM_STATUS_LIFECYCLE_ERROR);
    assert(same(other, theirs, NULL) == LM_STATUS_LIFECYCLE_ERROR);
    check_model(theirs, 2);
    begin(other);
    lm_Shapes_Model_drop(theirs);
    end(other);
    assert(lm_destroy(other) == LM_STATUS_OK && lm_destroy(instance) == LM_STATUS_OK && !live);
}

/* A fault ends the instance, and nothing else: what was held apart is read until the end. */
static void fault(void) {
    lm_instance *instance = create();
    lm_Shapes_Model kept = made_of(instance, 5);
    lm_filled_outcome out;
    left = 2;
    assert(filled(instance, 100000, &out) == LM_STATUS_FATAL && out.status == LM_STATUS_FATAL);
    left = -1;
    assert(!strcmp(out.as.failure.code, "allocation"));
    check_model(kept, 5);
    lm_same_outcome again;
    assert(same(instance, kept, &again) == LM_STATUS_LIFECYCLE_ERROR);
    assert(lm_begin(instance) == LM_STATUS_LIFECYCLE_ERROR);
    printf("%s\n", out.as.failure.message);
    assert(lm_destroy(instance) == LM_STATUS_OK && !live);
}

/* Under the policy of a single entry, its result can still be read, counted and dropped. */
static void once(void) {
    lm_instance *instance = create();
    lm_Shapes_Model m = made_of(instance, 5);
    lm_same_outcome again;
    assert(same(instance, m, &again) == LM_STATUS_LIFECYCLE_ERROR);
    begin(instance);
    lm_Shapes_Model_drop(m);
    end(instance);
    assert(lm_destroy(instance) == LM_STATUS_OK && !live);
}

int main(int argc, char **argv) {
    static const struct { const char *name; void (*run)(void); } scenarios[] = {
        {"unchanged", unchanged}, {"flat", flat}, {"scalar", scalar}, {"lifecycle", lifecycle},
        {"fault", fault}, {"once", once},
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
