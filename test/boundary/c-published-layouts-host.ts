// A C host that has only the generated header of `c-published-layouts.test.ts`. It builds a value of
// every shape with the constructors, reads each member, counts and copies, and has the program's own
// code read what it built.
export const C_HOST = String.raw`
#include "./laminar_generated/bindings.h"
#include <assert.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* The program's functions, called between lm_begin and lm_end, where no entry can run. */
lm_String show(void *environment, lm_Probe_Model model);
lm_Probe_Model sample(void *environment);
int64_t sizeOf(void *environment, lm_Probe_View_Probe_Msg view);
/* How many blocks the instance has, with the pool off. */
size_t live_blocks(lm_instance *instance);

/* The program calls no operation, but the table needs them all. */
static lm_status Host0(void *context, lm_Probe_Model *a0, lm_Probe_Msg a1, lm_Probe_Model a2,
    lm_Host0_outcome *out) {
    (void)context, (void)a0, (void)a1, (void)a2, (void)out;
    return LM_STATUS_FATAL;
}
static lm_status Host1(void *context, lm_Probe_Secret a0, lm_Record_left_right a1, lm_Record_b a2,
    lm_Host1_outcome *out) {
    (void)context, (void)a0, (void)a1, (void)a2, (void)out;
    return LM_STATUS_FATAL;
}
static lm_instance *create(void) {
    lm_host host = {.Host0 = Host0, .Host1 = Host1};
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    assert(lm_create(&host, &instance, &failure) == LM_STATUS_OK);
    return instance;
}
static void begin(lm_instance *instance) { assert(lm_begin(instance) == LM_STATUS_OK); }
static void end(lm_instance *instance) { assert(lm_end(instance) == LM_STATUS_OK); }
static void finish(lm_instance *instance) {
    assert(!live_blocks(instance));
    assert(lm_destroy(instance) == LM_STATUS_OK);
}
static lm_String text(const char *bytes) { return lm_String_make(bytes, strlen(bytes)); }
static void put(lm_String s) { printf("%.*s\n", (int)lm_String_length(s), lm_String_bytes(s)); }

static lm_Probe_Tree leaf(void) { return lm_Probe_Tree_make_Leaf(); }
static lm_Probe_Tree node(lm_Probe_Tree left, int64_t n, lm_Probe_Tree right) {
    return lm_Probe_Tree_make_Node(left, n, right);
}
static lm_Probe_Model model(void) {
    int64_t items[] = {3, 4, 5};
    uint8_t raw[] = {0, 255};
    lm_List_String tags = lm_List_String_make_nil();
    tags = lm_List_String_make_cons(text("b"), tags);
    tags = lm_List_String_make_cons(text("a"), tags);
    /* An opaque value comes from the program: a host cannot make one. */
    lm_Probe_Model from = sample(NULL);
    lm_Probe_Token token = lm_Probe_Token_share(*lm_Probe_Model_at_token(&from));
    lm_Probe_Model_drop(from);
    return lm_Probe_Model_make(lm_Probe_Pos_make(1.5, 2.5), lm_Probe_Color_make_EOF(), true,
        lm_Vector_Int_make(items, 3), lm_Option_Probe_Id_make_Some(lm_Probe_Id_make(7)),
        lm_Tuple_Int_String_make(8, text("eight")), lm_Vector_U8_make(raw, 2), tags, token,
        node(node(leaf(), 1, leaf()), 2, leaf()));
}
static int64_t sum(lm_Probe_Tree tree) {
    if (tree.tag == LM_Probe_Tree_Leaf) return 0;
    assert(tree.tag == LM_Probe_Tree_Node);
    return sum(tree.as.Node->item0) + tree.as.Node->item1 + sum(tree.as.Node->item2);
}

/* Every member of a model, read from the structs. */
static void reads(void) {
    lm_instance *instance = create();
    begin(instance);
    lm_Probe_Model m = model();
    put(lm_String_share(lm_Tuple_Int_String_share(*lm_Probe_Model_at_pair(&m)).item1));
    lm_String_drop(m.as.Model->item5.item1);
    lm_String_drop(m.as.Model->item5.item1);
    end(instance);

    lm_Probe_Pos *at = lm_Probe_Model_at_at(&m);
    assert(*lm_Probe_Pos_at_x(at) == 1.5 && at->as.Pos.item1 == 2.5);
    assert(lm_Probe_Model_at_color(&m)->tag == LM_Probe_Color_EOF);
    assert(*lm_Probe_Model_at_double(&m));
    lm_Vector_Int *items = lm_Probe_Model_at_items(&m);
    assert(items->length == 3 && items->capacity >= 3 && items->elements[2] == 5);
    lm_Option_Probe_Id *note = lm_Probe_Model_at_note(&m);
    assert(note->tag == LM_Option_Probe_Id_Some && *lm_Probe_Id_at_n(&note->as.Some) == 7);
    assert(lm_Probe_Model_at_pair(&m)->item0 == 8);
    assert(lm_Probe_Model_at_raw(&m)->elements[1] == 255);
    size_t count = 0;
    for (lm_List_String l = *lm_Probe_Model_at_tags(&m); l.tag == LM_List_String_cons;
         l = l.as.cons->item1)
        assert(lm_String_length(l.as.cons->item0) == 1 &&
               lm_String_bytes(l.as.cons->item0)[0] == "ab"[count++]);
    assert(count == 2);
    assert(sum(*lm_Probe_Model_at_tree(&m)) == 3);

    begin(instance);
    lm_Probe_Model_drop(m);
    end(instance);
    finish(instance);
}

/* The program reads what the host built as it reads its own. */
static void shows(void) {
    lm_instance *instance = create();
    begin(instance);
    lm_Probe_Model own = sample(NULL), built = model();
    lm_String a = show(NULL, own), b = show(NULL, built);
    assert(lm_String_length(a) == lm_String_length(b));
    assert(!memcmp(lm_String_bytes(a), lm_String_bytes(b), lm_String_length(a)));
    put(b);
    lm_String_drop(a);
    lm_String_drop(b);
    lm_Probe_Model_drop(own);

    /* A copy may be written, in every box, and the original keeps what it had. */
    lm_Probe_Model shared = lm_Probe_Model_share(built);
    lm_Probe_Model copy = lm_Probe_Model_dup(built);
    assert(shared.as.Model == built.as.Model && copy.as.Model != built.as.Model);
    lm_Probe_Model_at_items(&copy)->elements[0] = 30;
    lm_Probe_Model_at_tree(&copy)->as.Node->item0.as.Node->item1 = 10;
    lm_List_String *tags = lm_Probe_Model_at_tags(&copy);
    lm_String_drop(tags->as.cons->item1.as.cons->item0);
    tags->as.cons->item1.as.cons->item0 = text("z");
    *lm_Probe_Model_at_color(&copy) = lm_Probe_Color_make_Red();
    *lm_Probe_Model_at_note(&copy) = lm_Option_Probe_Id_make_None();
    lm_Probe_Model_drop(built);
    lm_String c = show(NULL, copy), d = show(NULL, shared);
    put(c);
    put(d);
    lm_String_drop(c);
    lm_String_drop(d);
    lm_Probe_Model_drop(copy);
    lm_Probe_Model_drop(shared);
    end(instance);
    finish(instance);
}

/* A recursive tree with lists, messages in it, and the types of operations that nothing calls. */
static void views(void) {
    lm_instance *instance = create();
    begin(instance);
    lm_List_Probe_View_Probe_Msg children = lm_List_Probe_View_Probe_Msg_make_nil();
    children = lm_List_Probe_View_Probe_Msg_make_cons(
        lm_Probe_View_Probe_Msg_make_Button(text("go"),
            lm_Probe_Msg_make_Move(2, lm_Probe_Pos_make(0, 1))), children);
    children = lm_List_Probe_View_Probe_Msg_make_cons(
        lm_Probe_View_Probe_Msg_make_Button(text("add"), lm_Probe_Msg_make_Add(text("x"))),
        children);
    children = lm_List_Probe_View_Probe_Msg_make_cons(
        lm_Probe_View_Probe_Msg_make_Text(text("hello")), children);
    lm_Probe_View_Probe_Msg view = lm_Probe_View_Probe_Msg_make_Column(children);
    assert(sizeOf(NULL, view) == 4);
    lm_Probe_View_Probe_Msg copy = lm_Probe_View_Probe_Msg_dup(view);
    lm_Probe_View_Probe_Msg_drop(view);
    lm_Tuple_String_Probe_Msg last =
        copy.as.Column->as.cons->item1.as.cons->item1.as.cons->item0.as.Button;
    assert(last.item1.tag == LM_Probe_Msg_Move && last.item1.as.Move->item0 == 2);
    assert(*lm_Probe_Pos_at_y(&last.item1.as.Move->item1) == 1);
    put(last.item0);
    lm_Probe_View_Probe_Msg_drop(copy);

    lm_Probe_Msg_drop(lm_Probe_Msg_make_Done());
    lm_Probe_Msg remove = lm_Probe_Msg_make_Remove(3);
    assert(remove.as.Remove == 3);
    lm_Record_left_right r = lm_Record_left_right_make(5, text("right"));
    *lm_Record_left_right_at_left(&r) += 1;
    lm_Record_left_right again = lm_Record_left_right_dup(r);
    lm_Record_left_right_drop(r);
    assert(again.item0 == 6);
    put(*lm_Record_left_right_at_right(&again));
    lm_Record_left_right_drop(again);
    lm_Record_b b = lm_Record_b_make(lm_Union_A_Int_B_make_A(9));
    assert(lm_Record_b_at_b(&b)->as.A == 9);
    lm_Option_Tuple_Int_Probe_Pos pick = lm_Option_Tuple_Int_Probe_Pos_make_Some(
        lm_Tuple_Int_Probe_Pos_make(4, lm_Probe_Pos_make(0, 0)));
    assert(pick.as.Some.item0 == 4);
    lm_Union_Bad_Probe_Model_Worse error = lm_Union_Bad_Probe_Model_Worse_make_Bad(model());
    assert(*lm_Probe_Model_at_double(&error.as.Bad));
    lm_Union_Bad_Probe_Model_Worse_drop(error);
    /* A host holds an opaque value by value. */
    assert(sizeof(lm_Probe_Secret) >= sizeof(uint32_t) + sizeof(void *));
    lm_String empty = lm_String_make("", 0);
    assert(!empty && !lm_String_length(empty) && !*lm_String_bytes(empty));
    lm_String_drop(lm_String_dup(lm_String_share(empty)));
    lm_Vector_Int none = lm_Vector_Int_make(NULL, 0);
    lm_Vector_Int_drop(lm_Vector_Int_dup(lm_Vector_Int_share(none)));
    end(instance);
    finish(instance);
}

/* A list far longer than the stack has frames for. */
static void *longer(void *context) {
    lm_instance *instance = context;
    begin(instance);
    lm_List_String list = lm_List_String_make_nil();
    for (int i = 0; i < 1000000; i++) list = lm_List_String_make_cons(text("x"), list);
    lm_List_String copy = lm_List_String_dup(list);
    assert(copy.as.cons != list.as.cons && copy.as.cons->item0 != list.as.cons->item0);
    lm_List_String held = lm_List_String_share(copy);
    lm_List_String_drop(list);
    lm_List_String_drop(copy);
    size_t count = 0;
    for (lm_List_String l = held; l.tag == LM_List_String_cons; l = l.as.cons->item1) count++;
    /* The rest of a tree's right side is as long as a list, too. */
    lm_Probe_Tree tree = leaf();
    for (int i = 0; i < 1000000; i++) tree = node(leaf(), 1, tree);
    lm_Probe_Tree other = lm_Probe_Tree_dup(tree);
    lm_Probe_Tree_drop(tree);
    lm_Probe_Tree_drop(other);
    lm_List_String_drop(held);
    end(instance);
    printf("%zu\n", count);
    return NULL;
}
static void lengths(void) {
    lm_instance *instance = create();
    pthread_attr_t small;
    pthread_t thread;
    assert(!pthread_attr_init(&small) && !pthread_attr_setstacksize(&small, 256 * 1024));
    assert(!pthread_create(&thread, &small, longer, instance) && !pthread_join(thread, NULL));
    finish(instance);
}

/* When a host may count, and in which instance. */
static void spans(void) {
    lm_instance *one = create(), *two = create();
    assert(lm_begin(NULL) == LM_STATUS_LIFECYCLE_ERROR);
    assert(lm_end(one) == LM_STATUS_LIFECYCLE_ERROR);
    begin(one);
    assert(lm_begin(one) == LM_STATUS_LIFECYCLE_ERROR);
    assert(lm_destroy(one) == LM_STATUS_LIFECYCLE_ERROR);
    lm_String a = text("one");
    begin(two);
    lm_String b = text("two");
    assert(lm_end(one) == LM_STATUS_LIFECYCLE_ERROR);
    lm_String_drop(b);
    end(two);
    /* The first is current again. */
    lm_String_drop(a);
    end(one);
    finish(two);
    begin(one);
    end(one);
    finish(one);
}

/* No entry runs, so there is nothing to go back to. */
static void exhausted(void) {
    lm_instance *instance = create();
    begin(instance);
    lm_Vector_Int_make((int64_t[]){0}, SIZE_MAX);
}

int main(int argc, char **argv) {
    static const struct { const char *name; void (*run)(void); } scenarios[] = {
        {"reads", reads}, {"shows", shows}, {"views", views}, {"lengths", lengths},
        {"spans", spans}, {"exhausted", exhausted},
    };
    assert(argc == 2);
    for (size_t i = 0; i < sizeof scenarios / sizeof *scenarios; i++)
        if (!strcmp(argv[1], scenarios[i].name)) {
            scenarios[i].run();
            return 0;
        }
    return 2;
}
`;

/** What the host asks of the generated files that no host has. */
export const C_PROBE = String.raw`
#include "./laminar_generated/bindings_internal.h"
size_t live_blocks(lm_instance *instance);
size_t live_blocks(lm_instance *instance) { return !LM_POOLED && instance->allocations; }
`;
