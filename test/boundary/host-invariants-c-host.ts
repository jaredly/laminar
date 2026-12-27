// A C host that works on the program's own values through the published types, helpers and entries.
// Entries cannot lend data or give functions yet, so this one is compiled with `program.c` and calls
// the functions that do: `ENTER` does what a generated entry has to.
export const C_HOST = String.raw`
#include "program.c"
#include <assert.h>
#include <pthread.h>

static lm_instance *create(void) {
    lm_host host = {0};
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    assert(lm_create(&host, &instance, &failure) == LM_STATUS_OK);
    return instance;
}
static void begin(lm_instance *instance) {
    assert(lm_begin(instance) == LM_STATUS_OK);
}
static void end(lm_instance *instance) {
    assert(lm_end(instance) == LM_STATUS_OK);
}
/* Calls the entry NAME, with the instance first, and sets VARIABLE to its result. */
#define ENTRY(variable, name, ...) \
    do { \
        lm_##name##_outcome out; \
        assert(name(__VA_ARGS__, &out) == LM_STATUS_OK); \
        variable = out.as.ok.value; \
    } while (0)
/* Runs CALL as an entry, and sets STATUS to whether a fault stopped it. */
#define ENTER(instance, status, CALL) \
    do { \
        jmp_buf jump; \
        assert(!lm_current() && lm_enter(instance)); \
        lm_set_current(instance); \
        (instance)->jump = &jump; \
        if (setjmp(jump)) { \
            lm_set_current(NULL); \
            lm_complete(instance, 1); \
            status = LM_STATUS_FATAL; \
        } else { \
            CALL; \
            lm_set_current(NULL); \
            lm_complete(instance, 0); \
            status = LM_STATUS_OK; \
        } \
        (instance)->jump = NULL; \
    } while (0)
#define ENTERED(instance, CALL) \
    do { \
        lm_status entered; \
        ENTER(instance, entered, CALL); \
        assert(entered == LM_STATUS_OK); \
    } while (0)

/* Every drop was made: with the pool off, each value is an allocation of its own. */
static void finish(lm_instance *instance) {
    if (!LM_POOLED) assert(!instance->allocations);
    assert(lm_destroy(instance) == LM_STATUS_OK);
}

/* Reading needs no hold of its own and no instance. */
static int64_t total_of(lm_List_Int list) {
    int64_t sum = 0;
    for (; list.tag == LM_List_Int_cons; list = list.as.cons->item1) sum += list.as.cons->item0;
    return sum;
}
static int64_t sum_of(lm_Tree tree) {
    if (tree.tag == LM_Tree_Leaf) return 0;
    return sum_of(tree.as.Node->item0) + tree.as.Node->item1 + sum_of(tree.as.Node->item2);
}
static void put(lm_State s) {
    lm_String name = *lm_State_at_name(&s);
    printf("%lld %lld %.*s %lld", (long long)*lm_State_at_count(&s),
        (long long)total_of(*lm_State_at_items(&s)), (int)lm_String_length(name),
        lm_String_bytes(name), (long long)sum_of(*lm_State_at_tree(&s)));
}

static void holds(void) {
    lm_instance *instance = create();
    lm_State a, b, c;
    ENTRY(a, made, instance, 3);
    /* A shared argument is only lent, and what comes back is a hold of its own. */
    ENTRY(b, same_state, instance, a);
    begin(instance);
    c = lm_State_share(a);
    lm_State_drop(a);
    end(instance);
    put(c);
    printf(", ");
    put(b);
    begin(instance);
    lm_State_drop(b);
    lm_State_drop(c);
    end(instance);
    finish(instance);
}

static void gives(void) {
    lm_instance *instance = create();
    lm_State s;
    ENTRY(s, fresh, instance, 3);
    /* The argument is gone, and the result is alone. */
    ENTRY(s, prepend, instance, s, 10);
    put(s);
    begin(instance);
    lm_State_drop(s);
    end(instance);
    finish(instance);
}

static void writes(void) {
    lm_instance *instance = create();
    lm_State before, s;
    ENTRY(before, made, instance, 3);
    begin(instance);
    s = lm_State_dup(before);
    end(instance);
    /* The host is the only holder of what it copied, so it may write it too. */
    *lm_State_at_count(&s) = 100;
    for (int i = 0; i < 2; i++) ENTERED(instance, step(NULL, (Lens_State){.read = &s}, 5));
    put(before);
    printf(", ");
    put(s);
    begin(instance);
    lm_State_drop(before);
    lm_State_drop(s);
    end(instance);
    finish(instance);
}

static void constants(void) {
    lm_instance *instance = create();
    lm_List_Int shared, xs;
    ENTRY(shared, constant, instance);
    begin(instance);
    assert(!unique_context(shared.as.cons));
    xs = lm_List_Int_dup(shared);
    end(instance);
    ENTERED(instance, bumpList(NULL, (Lens_List_Int){.read = &xs}));
    printf("%lld %lld", (long long)total_of(shared), (long long)total_of(xs));
    begin(instance);
    lm_List_Int_drop(shared);
    lm_List_Int_drop(xs);
    end(instance);
    finish(instance);
}

static void replaces(void) {
    lm_instance *instance = create();
    lm_State s;
    ENTRY(s, fresh, instance, 3);
    ENTERED(instance, renew(NULL, (Lens_State){.read = &s}, 20));
    /* Read again from the variable: the old boxes are gone. */
    ENTERED(instance, step(NULL, (Lens_State){.read = &s}, 1));
    put(s);
    begin(instance);
    lm_State_drop(s);
    end(instance);
    finish(instance);
}

static void throws(void) {
    lm_instance *instance = create();
    lm_State s;
    Outcome0 outcome;
    ENTRY(s, fresh, instance, 3);
    ENTERED(instance, outcome = stop(NULL, (Lens_State){.read = &s}, 5));
    assert(outcome.failed);
    printf("%lld ", (long long)outcome.as.error.as.v0);
    ENTERED(instance, step(NULL, (Lens_State){.read = &s}, 1));
    put(s);
    begin(instance);
    lm_State_drop(s);
    end(instance);
    finish(instance);
}

typedef struct { lm_instance *instance; lm_State state; } Job;
static void *elsewhere(void *context) {
    Job *job = context;
    ENTRY(job->state, made, job->instance, 2);
    return NULL;
}
static void instances(void) {
    lm_instance *one = create();
    /* An instance and its values may move to another thread, one at a time. */
    Job two = {.instance = create()};
    lm_State s;
    ENTRY(s, made, one, 1);
    pthread_t thread;
    assert(!pthread_create(&thread, NULL, elsewhere, &two));
    assert(!pthread_join(thread, NULL));
    put(s);
    printf(", ");
    put(two.state);
    begin(two.instance);
    lm_State_drop(two.state);
    end(two.instance);
    begin(one);
    lm_State_drop(s);
    end(one);
    finish(two.instance);
    finish(one);
}

static void faults(void) {
    lm_instance *instance = create();
    lm_State kept, s;
    ENTRY(kept, made, instance, 3);
    begin(instance);
    s = lm_State_dup(kept);
    end(instance);
    lm_status status;
    ENTER(instance, status, fault(NULL, (Lens_State){.read = &s}, 5));
    assert(status == LM_STATUS_FATAL);
    /* Nothing more can begin, so nothing is dropped: the instance frees all of it. */
    assert(lm_begin(instance) == LM_STATUS_LIFECYCLE_ERROR);
    put(kept);
    assert(lm_destroy(instance) == LM_STATUS_OK);
}

static void ends(void) {
    lm_instance *instance = create();
    lm_State s;
    ENTRY(s, made, instance, 6);
    lm_String name = *lm_State_at_name(&s);
    size_t length = lm_String_length(name);
    char *copy = malloc(length);
    assert(copy);
    memcpy(copy, lm_String_bytes(name), length);
    /* Dropping what is left first is allowed, and not needed. */
    assert(lm_destroy(instance) == LM_STATUS_OK);
    printf("%.*s", (int)length, copy);
    free(copy);
}

static void functions(void) {
    lm_instance *instance = create();
    lm_State s;
    ENTRY(s, made, instance, 3);
    __typeof__(adder(NULL, s)) f, held;
    __typeof__(once(NULL, 1)) g, unused;
    ENTERED(instance, f = adder(NULL, s));
    int64_t n[2];
    /* A call gives up one hold, so a function that is called again is held again first. */
    ENTERED(instance, retain_context(f.environment); held = f; n[0] = held.invoke0(held.environment, 1));
    ENTERED(instance, n[1] = f.invoke0(f.environment, 2));
    ENTERED(instance, g = once(NULL, 4));
    ENTERED(instance, unused = once(NULL, 5));
    lm_String text;
    ENTERED(instance, text = g.invoke0(g.environment));
    printf("%lld %lld %.*s", (long long)n[0], (long long)n[1], (int)lm_String_length(text),
        lm_String_bytes(text));
    begin(instance);
    lm_String_drop(text);
    /* One that is never called is released instead. */
    unused.dispose(unused.environment);
    lm_State_drop(s);
    end(instance);
    finish(instance);
}

/* ---- hosts that break a rule, to show what checks it ---- */

/* Lends a value that something else holds: the write reaches that holder too. */
static void lends_shared(void) {
    lm_instance *instance = create();
    lm_State s, other;
    ENTRY(s, fresh, instance, 3);
    begin(instance);
    other = lm_State_share(s);
    end(instance);
    assert(!unique_context(s.as.State));
    ENTERED(instance, step(NULL, (Lens_State){.read = &s}, 5));
    put(other);
    begin(instance);
    lm_State_drop(s);
    lm_State_drop(other);
    end(instance);
    finish(instance);
}

/* Gives away an owned argument that something else holds: its tail is freed under that holder. */
static void gives_shared(void) {
    lm_instance *instance = create();
    lm_List_Int xs, other;
    ENTRY(other, constant, instance);
    begin(instance);
    xs = lm_List_Int_dup(other);
    lm_List_Int_drop(other);
    other = lm_List_Int_share(xs);
    end(instance);
    ENTRY(xs, rest, instance, xs);
    begin(instance);
    lm_List_Int_drop(xs);
    end(instance);
    printf("%lld", (long long)total_of(other));
}

/* Drops with no instance begun. */
static void drops_outside(void) {
    lm_instance *instance = create();
    lm_State s;
    ENTRY(s, fresh, instance, 3);
    lm_State_drop(s);
    printf("dropped");
    assert(lm_destroy(instance) == LM_STATUS_OK);
}

int main(int argc, char **argv) {
    static const struct { const char *name; void (*run)(void); } scenarios[] = {
#define SCENARIO(name) {#name, name}
        SCENARIO(holds), SCENARIO(gives), SCENARIO(writes), SCENARIO(constants), SCENARIO(replaces),
        SCENARIO(throws), SCENARIO(instances), SCENARIO(faults), SCENARIO(ends), SCENARIO(functions),
        SCENARIO(lends_shared), SCENARIO(gives_shared), SCENARIO(drops_outside),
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
