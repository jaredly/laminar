// A C host that works on the program's own values, as a host of ABI 3 will. The generated header
// does not declare them yet, so this one is compiled with `program.c` and stands in for the glue:
// `begin`, `end` and `ENTER` do what `lm_begin`, `lm_end` and a generated entry have to.
export const C_HOST = String.raw`
#include "program.c"
#include <assert.h>
#include <pthread.h>

static lm_status check(void *context, int64_t by, lm_probe_check_outcome *out) {
    (void)context;
    (void)by;
    out->status = LM_STATUS_FATAL;
    out->as.failure = (lm_failure){"host-fault", "the host gave up"};
    return out->status;
}
static lm_instance *create(void) {
    lm_host host = {.probe_check = check};
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    assert(lm_create(&host, &instance, &failure) == LM_STATUS_OK);
    return instance;
}
static void begin(lm_instance *instance) {
    assert(!lm_current());
    assert(lm_enter(instance));
    lm_set_current(instance);
}
static void end(lm_instance *instance) {
    lm_set_current(NULL);
    lm_complete(instance, 0);
}
/* Runs CALL as an entry, and sets STATUS to whether a fault stopped it. */
#define ENTER(instance, status, CALL) \
    do { \
        jmp_buf jump; \
        begin(instance); \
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
static int64_t total_of(List_Int list) {
    int64_t sum = 0;
    for (; list.tag == List_Int_cons; list = list.as.v1->item1) sum += list.as.v1->item0;
    return sum;
}
static int64_t sum_of(Tree tree) {
    if (tree.tag == Tree_Leaf) return 0;
    return sum_of(tree.as.v1->item0) + tree.as.v1->item1 + sum_of(tree.as.v1->item2);
}
static void put(State s) {
    String name = s.as.v0->item3;
    printf("%lld %lld %.*s %lld", (long long)s.as.v0->item1, (long long)total_of(s.as.v0->item2),
        name ? (int)name->length : 0, name ? (const char *)name->bytes : "",
        (long long)sum_of(s.as.v0->item4));
}

static void holds(void) {
    lm_instance *instance = create();
    State a, b, c;
    ENTERED(instance, a = made(NULL, 3));
    /* A shared argument is only lent, and what comes back is a hold of its own. */
    ENTERED(instance, b = sameState(NULL, a));
    begin(instance);
    c = share_State(a);
    drop_State(a);
    end(instance);
    put(c);
    printf(", ");
    put(b);
    begin(instance);
    drop_State(b);
    drop_State(c);
    end(instance);
    finish(instance);
}

static void gives(void) {
    lm_instance *instance = create();
    State s;
    ENTERED(instance, s = fresh(NULL, 3));
    /* The argument is gone, and the result is alone. */
    ENTERED(instance, s = prepend(NULL, s, 10));
    put(s);
    begin(instance);
    drop_State(s);
    end(instance);
    finish(instance);
}

static void writes(void) {
    lm_instance *instance = create();
    State before, s;
    ENTERED(instance, before = made(NULL, 3));
    begin(instance);
    s = dup_State(before);
    end(instance);
    /* The host is the only holder of what it copied, so it may write it too. */
    s.as.v0->item1 = 100;
    for (int i = 0; i < 2; i++) ENTERED(instance, step(NULL, (Lens_State){.read = &s}, 5));
    put(before);
    printf(", ");
    put(s);
    begin(instance);
    drop_State(before);
    drop_State(s);
    end(instance);
    finish(instance);
}

static void constants(void) {
    lm_instance *instance = create();
    List_Int shared, xs;
    ENTERED(instance, shared = constant(NULL));
    begin(instance);
    assert(!unique_context(shared.as.v1));
    xs = dup_List_Int(shared);
    end(instance);
    ENTERED(instance, bumpList(NULL, (Lens_List_Int){.read = &xs}));
    printf("%lld %lld", (long long)total_of(shared), (long long)total_of(xs));
    begin(instance);
    drop_List_Int(shared);
    drop_List_Int(xs);
    end(instance);
    finish(instance);
}

static void replaces(void) {
    lm_instance *instance = create();
    State s;
    ENTERED(instance, s = fresh(NULL, 3));
    ENTERED(instance, renew(NULL, (Lens_State){.read = &s}, 20));
    /* Read again from the variable: the old boxes are gone. */
    ENTERED(instance, step(NULL, (Lens_State){.read = &s}, 1));
    put(s);
    begin(instance);
    drop_State(s);
    end(instance);
    finish(instance);
}

static void throws(void) {
    lm_instance *instance = create();
    State s;
    Outcome0 outcome;
    ENTERED(instance, s = fresh(NULL, 3));
    ENTERED(instance, outcome = stop(NULL, (Lens_State){.read = &s}, 5));
    assert(outcome.failed);
    printf("%lld ", (long long)outcome.as.error.as.v0);
    ENTERED(instance, step(NULL, (Lens_State){.read = &s}, 1));
    put(s);
    begin(instance);
    drop_State(s);
    end(instance);
    finish(instance);
}

typedef struct { lm_instance *instance; State state; } Job;
static void *elsewhere(void *context) {
    Job *job = context;
    ENTERED(job->instance, job->state = made(NULL, 2));
    return NULL;
}
static void instances(void) {
    lm_instance *one = create();
    /* An instance and its values may move to another thread, one at a time. */
    Job two = {.instance = create()};
    State s;
    ENTERED(one, s = made(NULL, 1));
    pthread_t thread;
    assert(!pthread_create(&thread, NULL, elsewhere, &two));
    assert(!pthread_join(thread, NULL));
    put(s);
    printf(", ");
    put(two.state);
    begin(two.instance);
    drop_State(two.state);
    end(two.instance);
    begin(one);
    drop_State(s);
    end(one);
    finish(two.instance);
    finish(one);
}

static void faults(void) {
    lm_instance *instance = create();
    State kept, s;
    ENTERED(instance, kept = made(NULL, 3));
    begin(instance);
    s = dup_State(kept);
    end(instance);
    lm_status status;
    ENTER(instance, status, fault(NULL, (Lens_State){.read = &s}, 5));
    assert(status == LM_STATUS_FATAL);
    free(instance->failure_message);
    instance->failure_message = NULL;
    /* Nothing more can begin, so nothing is dropped: the instance frees all of it. */
    assert(!lm_enter(instance));
    put(kept);
    assert(lm_destroy(instance) == LM_STATUS_OK);
}

static void ends(void) {
    lm_instance *instance = create();
    State s;
    ENTERED(instance, s = made(NULL, 6));
    String name = s.as.v0->item3;
    size_t length = name->length;
    char *copy = malloc(length);
    assert(copy);
    memcpy(copy, name->bytes, length);
    /* Dropping what is left first is allowed, and not needed. */
    assert(lm_destroy(instance) == LM_STATUS_OK);
    printf("%.*s", (int)length, copy);
    free(copy);
}

static void functions(void) {
    lm_instance *instance = create();
    State s;
    ENTERED(instance, s = made(NULL, 3));
    __typeof__(adder(NULL, s)) f, held;
    __typeof__(once(NULL, 1)) g, unused;
    ENTERED(instance, f = adder(NULL, s));
    int64_t n[2];
    /* A call gives up one hold, so a function that is called again is held again first. */
    ENTERED(instance, retain_context(f.environment); held = f; n[0] = held.invoke0(held.environment, 1));
    ENTERED(instance, n[1] = f.invoke0(f.environment, 2));
    ENTERED(instance, g = once(NULL, 4));
    ENTERED(instance, unused = once(NULL, 5));
    String text;
    ENTERED(instance, text = g.invoke0(g.environment));
    printf("%lld %lld %.*s", (long long)n[0], (long long)n[1], (int)text->length,
        (const char *)text->bytes);
    begin(instance);
    string_drop(text);
    /* One that is never called is released instead. */
    unused.dispose(unused.environment);
    drop_State(s);
    end(instance);
    finish(instance);
}

/* ---- hosts that break a rule, to show what checks it ---- */

/* Lends a value that something else holds: the write reaches that holder too. */
static void lends_shared(void) {
    lm_instance *instance = create();
    State s, other;
    ENTERED(instance, s = fresh(NULL, 3));
    begin(instance);
    other = share_State(s);
    end(instance);
    assert(!unique_context(s.as.v0));
    ENTERED(instance, step(NULL, (Lens_State){.read = &s}, 5));
    put(other);
    begin(instance);
    drop_State(s);
    drop_State(other);
    end(instance);
    finish(instance);
}

/* Gives away an owned argument that something else holds: its tail is freed under that holder. */
static void gives_shared(void) {
    lm_instance *instance = create();
    List_Int xs, other;
    begin(instance);
    xs = dup_List_Int(constant(NULL));
    other = share_List_Int(xs);
    end(instance);
    ENTERED(instance, xs = rest(NULL, xs));
    begin(instance);
    drop_List_Int(xs);
    end(instance);
    printf("%lld", (long long)total_of(other));
}

/* Drops with no instance begun. */
static void drops_outside(void) {
    lm_instance *instance = create();
    State s;
    ENTERED(instance, s = fresh(NULL, 3));
    drop_State(s);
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
