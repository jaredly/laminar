// The C host of `c-functions.test.ts`, which has only the generated header.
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

typedef lm_Fn_Int_to_Int Numbers;
typedef lm_Fn_Int_to_Int_outcome Number;
typedef lm_Fn_Int_to_String_outcome Text;
typedef lm_Fn_ref_Probe_State_to_Unit Handler;
typedef lm_Fn_mut_Probe_State_Probe_State_to_mut_Probe_State Merger;
typedef lm_Fn_mut_Probe_State_Probe_State_to_mut_Probe_State_outcome Merged;
typedef lm_Fn_ref_Tuple_List_Int_String_Int_to_Int Pusher;
typedef lm_Fn_Fn_Int_to_Int_to_Fn_Int_to_Int Wrapper;
typedef lm_Fn_Fn_Int_to_Int_to_Fn_Int_to_Int_outcome Wrapped;

typedef struct {
    lm_instance *self;
    bool holds;
    Numbers held;
} Context;

static bool quiet;
#define SAY(...) do { if (!quiet) printf(__VA_ARGS__); } while (0)
static void say(lm_String text) {
    SAY("%.*s", (int)lm_String_length(text), lm_String_bytes(text));
    lm_String_drop(text);
}
static lm_String text_of(const char *text) { return lm_String_make(text, strlen(text)); }

/* What the host keeps for each function that it makes. */
static long alive = 0;
typedef struct { int64_t n; int calls; lm_instance *self; } Own;
static Own *own(int64_t n) {
    Own *made = calloc(1, sizeof *made);
    made->n = n;
    alive++;
    return made;
}
static void release(void *context) { alive--; free(context); }

static lm_status add(void *context, int64_t a0, Number *out) {
    Own *mine = context;
    mine->calls++;
    out->as.ok.value = a0 + mine->n;
    return LM_STATUS_OK;
}
static Numbers adds_to(int64_t n) { return lm_Fn_Int_to_Int_make(add, own(n), release); }
static lm_status times(void *context, int64_t a0, Number *out) {
    (void)context;
    out->as.ok.value = a0 * 10;
    return LM_STATUS_OK;
}

static int64_t number(lm_instance *instance, Numbers f, int64_t n) {
    Number out;
    assert(lm_Fn_Int_to_Int_call(instance, f, n, &out) == LM_STATUS_OK);
    return out.as.ok.value;
}

/* The hosted operations. */
static lm_status probe_each(void *context, lm_Fn_Int_to_String a0, int64_t a1,
    lm_probe_each_outcome *out) {
    Context *host = context;
    char all[4096];
    size_t length = 0;
    for (int64_t n = 0; n < a1; n++) {
        Text part;
        lm_status status = lm_Fn_Int_to_String_call(host->self, a0, n, &part);
        if (status != LM_STATUS_OK) {
            out->as.failure = part.as.failure;
            return LM_STATUS_FATAL;
        }
        size_t more = lm_String_length(part.as.ok.value);
        assert(length + more + 1 < sizeof all);
        memcpy(all + length, lm_String_bytes(part.as.ok.value), more);
        length += more;
        all[length++] = ',';
        lm_String_drop(part.as.ok.value);
    }
    out->as.ok.value = lm_String_make(all, length);
    return LM_STATUS_OK;
}
static lm_status probe_edit(void *context, Handler a0, lm_Probe_State *a1,
    lm_probe_edit_outcome *out) {
    Context *host = context;
    lm_Fn_ref_Probe_State_to_Unit_outcome done;
    (void)out;
    assert(lm_Fn_ref_Probe_State_to_Unit_call(host->self, a0, a1, &done) == LM_STATUS_OK);
    assert(lm_Fn_ref_Probe_State_to_Unit_call(host->self, a0, a1, &done) == LM_STATUS_OK);
    return LM_STATUS_OK;
}
static lm_status probe_adding(void *context, int64_t a0, lm_probe_adding_outcome *out) {
    (void)context;
    out->as.ok.value = adds_to(a0);
    return LM_STATUS_OK;
}
static lm_status probe_swap(void *context, Numbers a0, lm_probe_swap_outcome *out) {
    Context *host = context;
    out->as.ok.value = lm_Fn_Int_to_Int_share(host->holds ? host->held : a0);
    if (host->holds) lm_Fn_Int_to_Int_drop(host->held);
    host->held = lm_Fn_Int_to_Int_share(a0);
    host->holds = false;
    lm_Fn_Int_to_Int_drop(host->held);
    return LM_STATUS_OK;
}
/* Its function faults for 0. */
static lm_status probe_stop(void *context, int64_t a0, lm_probe_stop_outcome *out) {
    (void)context;
    if (a0 == 0) {
        out->as.failure = (lm_failure){"panic", "stopped"};
        return LM_STATUS_FATAL;
    }
    out->as.ok.value = a0;
    return LM_STATUS_OK;
}
static lm_status probe_fault(void *context, Numbers a0, int64_t a1, lm_probe_fault_outcome *out) {
    Context *host = context;
    Number done;
    int64_t sum = number(host->self, a0, 1) + number(host->self, a0, 2);
    out->as.ok.value = sum;
    if (a1 == 0) return LM_STATUS_OK;
    if (a1 == 3) left = 0;
    assert(lm_Fn_Int_to_Int_call(host->self, a0, a1 == 3 ? 200000 : 0, &done) == LM_STATUS_FATAL);
    assert(!strcmp(done.as.failure.message, a1 == 3 ? "a heap allocation" : "stopped"));
    left = -1;
    /* This frame goes on, but no function can be called now. */
    assert(lm_Fn_Int_to_Int_call(host->self, a0, 1, &done) == LM_STATUS_LIFECYCLE_ERROR);
    /* Whatever it says now, the entry ends with the first fault. */
    if (a1 == 1) return LM_STATUS_OK;
    out->as.failure = (lm_failure){"host-fault", "another reason"};
    return LM_STATUS_FATAL;
}

static lm_instance *create(Context *context) {
    lm_host host = {
        .context = context,
        .probe_each = probe_each,
        .probe_edit = probe_edit,
        .probe_adding = probe_adding,
        .probe_swap = probe_swap,
        .probe_fault = probe_fault,
        .probe_stop = probe_stop,
    };
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    assert(lm_create(&host, &instance, &failure) == LM_STATUS_OK);
    context->self = instance;
    return instance;
}
static void begin(lm_instance *instance) { assert(lm_begin(instance) == LM_STATUS_OK); }
static void end(lm_instance *instance) { assert(lm_end(instance) == LM_STATUS_OK); }

/* The result of an entry, which has to succeed. The names of locals here are not used by others. */
#define DO(name, result, ...) \
    do { \
        lm_##name##_outcome done_; \
        assert(name(instance, __VA_ARGS__ &done_) == LM_STATUS_OK); \
        result = done_.as.ok.value; \
    } while (0)

/* An entry that gives a text, and what to print after it. */
#define TEXT(after, name, ...) \
    do { \
        lm_String text_; \
        DO(name, text_, __VA_ARGS__); \
        begin(instance); \
        say(text_); \
        end(instance); \
        SAY("%s", after); \
    } while (0)

static lm_String string(lm_instance *instance, const char *text) {
    begin(instance);
    lm_String made = text_of(text);
    end(instance);
    return made;
}

static void after(lm_instance *instance) {
    lm_String name = string(instance, "a");
    lm_Fn_Int_to_String greet, unused;
    DO(greeter, greet, name,);
    DO(greeter, unused, name,);
    begin(instance);
    lm_String_drop(name);
    lm_Fn_Int_to_String_drop(unused);
    end(instance);
    for (int64_t n = 0; n < 3; n++) {
        Text out;
        assert(lm_Fn_Int_to_String_call(instance, greet, n, &out) == LM_STATUS_OK);
        /* A call can be made in a span too. */
        begin(instance);
        say(out.as.ok.value);
        assert(lm_Fn_Int_to_String_call(instance, greet, n, &out) == LM_STATUS_OK);
        lm_String_drop(out.as.ok.value);
        end(instance);
        SAY(" ");
    }
    Numbers sum, doubled;
    DO(adder, sum, 5,);
    DO(plain, doubled,);
    SAY("%lld %lld", (long long)number(instance, sum, 6), (long long)number(instance, doubled, 4));
    begin(instance);
    lm_Fn_Int_to_String_drop(greet);
    lm_Fn_Int_to_Int_drop(sum);
    lm_Fn_Int_to_Int_drop(doubled);
    end(instance);
}

static void given(lm_instance *instance) {
    begin(instance);
    Own *mine = own(10);
    Numbers f = lm_Fn_Int_to_Int_make(add, mine, release);
    end(instance);
    int64_t applied, ignored, own_function;
    DO(apply, applied, f, 1,);
    assert(mine->calls == 3);
    DO(ignore, ignored, f,);
    /* The host can call its own function as any other. */
    assert(number(instance, f, 1) == 11 && mine->calls == 4);
    begin(instance);
    lm_Fn_Int_to_Int_drop(lm_Fn_Int_to_Int_share(f));
    assert(alive == 1);
    lm_Fn_Int_to_Int_drop(f);
    assert(alive == 0);
    end(instance);
    Numbers theirs;
    DO(adder, theirs, 3,);
    DO(apply, own_function, theirs, 1,);
    SAY("%lld %lld %lld", (long long)applied, (long long)ignored, (long long)own_function);
    begin(instance);
    lm_Fn_Int_to_Int_drop(theirs);
    end(instance);
}

/* The handler of the button with this label, which stays the tree's. */
static Handler *button(lm_Probe_View_Probe_State *tree, const char *label) {
    if (tree->tag == LM_Probe_View_Probe_State_Button) {
        lm_String text = tree->as.Button.item0;
        return lm_String_length(text) == strlen(label) &&
                !memcmp(lm_String_bytes(text), label, strlen(label))
            ? &tree->as.Button.item1
            : NULL;
    }
    if (tree->tag != LM_Probe_View_Probe_State_Column) return NULL;
    for (lm_List_Probe_View_Probe_State *at = tree->as.Column;
         at->tag == LM_List_Probe_View_Probe_State_cons; at = &at->as.cons->item1) {
        Handler *found = button(&at->as.cons->item0, label);
        if (found) return found;
    }
    return NULL;
}
static void tree(lm_instance *instance) {
    lm_Probe_State state;
    DO(start, state, 0,);
    static const char *const presses[] = {"add", "log", "add", "log"};
    lm_Probe_View_Probe_State shown;
    for (size_t n = 0; n < 4; n++) {
        /* The label says what the state was when it was shown. */
        if (n % 2 == 0) DO(view, shown, state,);
        Handler *handler = button(&shown, presses[n]);
        lm_Fn_ref_Probe_State_to_Unit_outcome done;
        assert(handler);
        assert(lm_Fn_ref_Probe_State_to_Unit_call(instance, *handler, &state, &done) ==
            LM_STATUS_OK);
        if (n % 2 == 0) continue;
        begin(instance);
        lm_Probe_View_Probe_State_drop(shown);
        end(instance);
    }
    TEXT("", describe, state,);
    begin(instance);
    lm_Probe_State_drop(state);
    end(instance);
}

static void shelf(lm_instance *instance) {
    lm_Probe_Shelf shelf;
    Numbers two, doubled;
    lm_Unit unit;
    int64_t worked;
    DO(empty, shelf,);
    DO(adder, two, 2,);
    DO(plain, doubled,);
    begin(instance);
    Numbers tens = lm_Fn_Int_to_Int_make(times, own(0), release);
    end(instance);
    DO(put, unit, &shelf, two,);
    DO(put, unit, &shelf, tens,);
    begin(instance);
    lm_Fn_Int_to_Int_drop(two);
    lm_Fn_Int_to_Int_drop(tens);
    /* A copy of a value shares its functions. */
    lm_Probe_Shelf copy = lm_Probe_Shelf_dup(shelf);
    lm_Probe_Shelf_drop(shelf);
    end(instance);
    assert(alive == 1);
    DO(put, unit, &copy, doubled,);
    (void)unit;
    DO(work, worked, copy, 3,);
    SAY("%lld", (long long)worked);
    begin(instance);
    lm_Fn_Int_to_Int_drop(doubled);
    lm_Probe_Shelf_drop(copy);
    end(instance);
    assert(alive == 0);
}

static lm_status last_words(void *context, int64_t a0, lm_Once_Int_to_String_outcome *out) {
    char text[32];
    (void)context;
    snprintf(text, sizeof text, "host %lld", (long long)a0);
    out->as.ok.value = text_of(text);
    return LM_STATUS_OK;
}
static void once(lm_instance *instance) {
    lm_Once_Int_to_String_outcome said;
    lm_Once_Int_to_String function, unused;
    lm_String name = string(instance, "one"), other = string(instance, "two");
    lm_Unit unit;
    DO(ending, function, name,);
    assert(lm_Once_Int_to_String_call(instance, function, 3, &said) == LM_STATUS_OK);
    DO(ending, function, other,);
    DO(ending, unused, other,);
    begin(instance);
    say(said.as.ok.value);
    lm_String_drop(name);
    lm_String_drop(other);
    lm_Once_Int_to_String_drop(unused);
    end(instance);
    SAY(" ");
    TEXT(" ", finish, function,);
    begin(instance);
    function = lm_Once_Int_to_String_make(last_words, own(0), release);
    unused = lm_Once_Int_to_String_make(last_words, own(0), release);
    end(instance);
    TEXT("", finish, function,);
    assert(alive == 1);
    DO(abandon, unit, unused,);
    (void)unit;
    assert(alive == 0);
}

static lm_status grow(void *context, lm_Probe_State a0, lm_Probe_State a1, Merged *out) {
    (void)context;
    (void)a1;
    *lm_Probe_State_at_count(&a0) *= 10;
    out->as.ok.value = a0;
    return LM_STATUS_OK;
}
static void merges(lm_instance *instance) {
    lm_String name = string(instance, "m"), other = string(instance, "p");
    Merger merger_, second;
    lm_Probe_State into, from;
    Merged merged;
    DO(merger, merger_, name,);
    DO(merger, second, other,);
    DO(start, into, 2,);
    DO(start, from, 3,);
    assert(lm_Fn_mut_Probe_State_Probe_State_to_mut_Probe_State_call(
               instance, merger_, into, from, &merged) == LM_STATUS_OK);
    TEXT(" ", describe, merged.as.ok.value,);
    TEXT(" ", merge, second, 4,);
    begin(instance);
    lm_Fn_mut_Probe_State_Probe_State_to_mut_Probe_State_drop(merger_);
    lm_Fn_mut_Probe_State_Probe_State_to_mut_Probe_State_drop(second);
    lm_Probe_State_drop(merged.as.ok.value);
    lm_Probe_State_drop(from);
    lm_String_drop(name);
    lm_String_drop(other);
    second = lm_Fn_mut_Probe_State_Probe_State_to_mut_Probe_State_make(grow, NULL, NULL);
    end(instance);
    TEXT("", merge, second, 5,);
    begin(instance);
    lm_Fn_mut_Probe_State_Probe_State_to_mut_Probe_State_drop(second);
    end(instance);
}

static lm_status push_two(void *context, lm_Tuple_List_Int_String *a0, int64_t a1,
    lm_Fn_ref_Tuple_List_Int_String_Int_to_Int_outcome *out) {
    (void)context;
    a0->item0 = lm_List_Int_make_cons(a1, a0->item0);
    out->as.ok.value = a1 * 2;
    return LM_STATUS_OK;
}
static void parts(lm_instance *instance) {
    Pusher push_;
    lm_Fn_ref_Tuple_List_Int_String_Int_to_Int_outcome made;
    begin(instance);
    lm_Tuple_List_Int_String pair = lm_Tuple_List_Int_String_make(
        lm_List_Int_make_cons(1, lm_List_Int_make_nil()), text_of("x"));
    end(instance);
    DO(pusher, push_, 2,);
    assert(lm_Fn_ref_Tuple_List_Int_String_Int_to_Int_call(instance, push_, &pair, 5, &made) ==
        LM_STATUS_OK);
    int64_t total = 0;
    for (lm_List_Int *at = &pair.item0; at->tag == LM_List_Int_cons; at = &at->as.cons->item1)
        total += at->as.cons->item0;
    SAY("%lld %lld ", (long long)made.as.ok.value, (long long)total);
    begin(instance);
    say(pair.item1);
    lm_List_Int_drop(pair.item0);
    lm_Fn_ref_Tuple_List_Int_String_Int_to_Int_drop(push_);
    Pusher mine = lm_Fn_ref_Tuple_List_Int_String_Int_to_Int_make(push_two, NULL, NULL);
    end(instance);
    SAY(" ");
    DO(pusher, push_, 1,);
    TEXT(" ", push, push_,);
    TEXT("", push, mine,);
    begin(instance);
    lm_Fn_ref_Tuple_List_Int_String_Int_to_Int_drop(push_);
    lm_Fn_ref_Tuple_List_Int_String_Int_to_Int_drop(mine);
    end(instance);
}

typedef lm_Fn_ref_Tuple_String_Int_to_Unit Offer;
static lm_status shout(void *context, lm_Tuple_String_Int *a0,
    lm_Fn_ref_Tuple_String_Int_to_Unit_outcome *out) {
    char text[32];
    size_t length = lm_String_length(a0->item0);
    (void)context;
    (void)out;
    memcpy(text, lm_String_bytes(a0->item0), length);
    text[length] = '!';
    lm_String_drop(a0->item0);
    a0->item0 = lm_String_make(text, length + 1);
    a0->item1 *= 2;
    return LM_STATUS_OK;
}
static void offers(lm_instance *instance) {
    lm_Fn_ref_Tuple_String_Int_to_Unit_outcome done;
    begin(instance);
    Offer mine = lm_Fn_ref_Tuple_String_Int_to_Unit_make(shout, own(0), release);
    lm_Tuple_String_Int pair = lm_Tuple_String_Int_make(text_of("own"), 4);
    end(instance);
    assert(lm_Fn_ref_Tuple_String_Int_to_Unit_call(instance, mine, &pair, &done) == LM_STATUS_OK);
    assert(pair.item1 == 8 && !memcmp(lm_String_bytes(pair.item0), "own!", 4));
    TEXT("", offer, mine,);
    begin(instance);
    lm_String_drop(pair.item0);
    lm_Fn_ref_Tuple_String_Int_to_Unit_drop(mine);
    end(instance);
}

/* Calls its argument, and makes a function with what came of it. */
static lm_status flattened(void *context, Numbers a0, Wrapped *out) {
    Context *host = context;
    out->as.ok.value = adds_to(number(host->self, a0, 0));
    return LM_STATUS_OK;
}
static void higher(lm_instance *instance, Context *context) {
    Wrapper wrap;
    Numbers ten;
    Wrapped twenty;
    int64_t first, second;
    DO(twice, wrap,);
    DO(adder, ten, 10,);
    assert(lm_Fn_Fn_Int_to_Int_to_Fn_Int_to_Int_call(instance, wrap, ten, &twenty) == LM_STATUS_OK);
    begin(instance);
    lm_Fn_Int_to_Int_drop(ten);
    Wrapper mine = lm_Fn_Fn_Int_to_Int_to_Fn_Int_to_Int_make(flattened, context, NULL);
    end(instance);
    int64_t called = number(instance, twenty.as.ok.value, 1);
    DO(over, first, wrap, 3,);
    DO(over, second, mine, 3,);
    assert(alive == 0);
    SAY("%lld %lld %lld", (long long)called, (long long)first, (long long)second);
    begin(instance);
    lm_Fn_Int_to_Int_drop(twenty.as.ok.value);
    lm_Fn_Fn_Int_to_Int_to_Fn_Int_to_Int_drop(wrap);
    lm_Fn_Fn_Int_to_Int_to_Fn_Int_to_Int_drop(mine);
    end(instance);
}

static lm_status quarter(void *context, int64_t a0, lm_Fn_Int_to_Float_outcome *out) {
    (void)context;
    (void)a0;
    out->as.ok.value = 4.25;
    return LM_STATUS_OK;
}
static void natives(lm_instance *instance) {
    lm_Fn_Int_to_Float native;
    lm_Fn_Int_to_Float_outcome out;
    double theirs, mine;
    DO(floating, native,);
    assert(lm_Fn_Int_to_Float_call(instance, native, 2, &out) == LM_STATUS_OK);
    DO(floats, theirs, native, 3,);
    begin(instance);
    lm_Fn_Int_to_Float_drop(native);
    native = lm_Fn_Int_to_Float_make(quarter, NULL, NULL);
    end(instance);
    DO(floats, mine, native, 3,);
    SAY("%g %g %g", out.as.ok.value, theirs, mine);
    begin(instance);
    lm_Fn_Int_to_Float_drop(native);
    end(instance);
}

static void hidden(lm_instance *instance) {
    lm_Probe_Secret secret;
    DO(hide, secret, 3,);
    TEXT(" ", reveal, secret, 3,);
    TEXT("", reveal, secret, 4,);
    begin(instance);
    lm_Probe_Secret_drop(secret);
    end(instance);
}

static void run(lm_instance *instance, Context *context, const char *name) {
    if (!strcmp(name, "after")) after(instance);
    else if (!strcmp(name, "given")) given(instance);
    else if (!strcmp(name, "inside")) {
        lm_String text = string(instance, "i");
        TEXT("", inside, text,);
        begin(instance);
        lm_String_drop(text);
        end(instance);
    } else if (!strcmp(name, "edits")) TEXT("", edits, 3,);
    else if (!strcmp(name, "adds")) {
        int64_t made;
        DO(adds, made, 4,);
        SAY("%lld", (long long)made);
        assert(alive == 0);
    } else if (!strcmp(name, "tree")) tree(instance);
    else if (!strcmp(name, "shelf")) shelf(instance);
    else if (!strcmp(name, "once")) once(instance);
    else if (!strcmp(name, "merges")) merges(instance);
    else if (!strcmp(name, "parts")) parts(instance);
    else if (!strcmp(name, "offers")) offers(instance);
    else if (!strcmp(name, "higher")) higher(instance, context);
    else if (!strcmp(name, "natives")) natives(instance);
    else if (!strcmp(name, "hidden")) hidden(instance);
    else assert(0);
}

/* The heap is as large after many rounds as after a few. */
static void flat(void) {
    static const char *const names[] = {"after", "given", "inside", "edits", "adds", "tree",
        "shelf", "once", "merges", "parts", "offers", "higher", "natives", "hidden"};
    Context context = {0};
    lm_instance *instance = create(&context);
    long before = 0;
    quiet = true;
    for (int i = 0; i < 500; i++) {
        for (size_t n = 0; n < sizeof names / sizeof *names; n++) run(instance, &context, names[n]);
        if (i == 2) before = live;
    }
    assert(live == before);
    assert(lm_destroy(instance) == LM_STATUS_OK && !live);
}

/* A fault in a call that an operation makes stops there, and ends the entry once it returned. */
static void faults(int64_t how) {
    Context context = {0};
    lm_instance *instance = create(&context);
    lm_faulting_outcome out;
    lm_status status = faulting(instance, 1, how, &out);
    if (how == 0) {
        assert(status == LM_STATUS_OK);
        printf("%lld", (long long)out.as.ok.value);
    } else {
        assert(status == LM_STATUS_FATAL);
        printf("%s: %s", out.as.failure.code, out.as.failure.message);
        assert(faulting(instance, 1, 0, &out) == LM_STATUS_LIFECYCLE_ERROR);
        assert(lm_begin(instance) == LM_STATUS_LIFECYCLE_ERROR);
    }
    assert(lm_destroy(instance) == LM_STATUS_OK && !live);
}

/* A fault in a call between entries, or in a span, ends the instance. */
static void breaks(bool span) {
    Context context = {0};
    lm_instance *instance = create(&context);
    Numbers stop;
    Number out;
    DO(stopper, stop, 1,);
    assert(number(instance, stop, 4) == 5);
    /* Neither the function nor the outcome is touched without an instance or an outcome. */
    assert(lm_Fn_Int_to_Int_call(NULL, stop, 4, &out) == LM_STATUS_LIFECYCLE_ERROR);
    assert(lm_Fn_Int_to_Int_call(instance, stop, 4, NULL) == LM_STATUS_LIFECYCLE_ERROR);
    if (span) begin(instance);
    assert(lm_Fn_Int_to_Int_call(instance, stop, 0, &out) == LM_STATUS_FATAL);
    printf("%s: %s", out.as.failure.code, out.as.failure.message);
    assert(lm_Fn_Int_to_Int_call(instance, stop, 4, &out) == LM_STATUS_LIFECYCLE_ERROR);
    if (span) end(instance);
    assert(lm_begin(instance) == LM_STATUS_LIFECYCLE_ERROR);
    assert(lm_destroy(instance) == LM_STATUS_OK && !live);
}

/* The host's own function fails, inside an entry and in a call of the host. */
static lm_status refuse(void *context, int64_t a0, Number *out) {
    int64_t how = *(int64_t *)context;
    if (a0 < 5) {
        out->as.ok.value = a0 + 4;
        return LM_STATUS_OK;
    }
    out->as.failure = (lm_failure){"mine", "no more"};
    return how ? LM_STATUS_DECLARED_ERROR : LM_STATUS_FATAL;
}
static void refuses(int64_t how) {
    Context context = {0};
    lm_instance *instance = create(&context);
    begin(instance);
    Numbers f = lm_Fn_Int_to_Int_make(refuse, &how, NULL);
    /* The instance still holds these, so destroying it releases them. */
    Numbers more[] = {adds_to(1), adds_to(2), adds_to(3)};
    lm_Fn_Int_to_Int_drop(more[1]);
    end(instance);
    assert(alive == 2);
    lm_apply_outcome out;
    assert(apply(instance, f, 1, &out) == LM_STATUS_FATAL);
    printf("%s: %s", out.as.failure.code, out.as.failure.message);
    assert(lm_destroy(instance) == LM_STATUS_OK && !live && !alive);
}

/* A function of the host's that holds one of the program's, and drops it when it is released. */
typedef struct { Numbers inner; lm_instance *self; } Chain;
static lm_status follow(void *context, int64_t a0, Number *out) {
    Chain *chain = context;
    return lm_Fn_Int_to_Int_call(chain->self, chain->inner, a0, out);
}
static void unchain(void *context) {
    Chain *chain = context;
    lm_Fn_Int_to_Int_drop(chain->inner);
    release(chain);
}
static Numbers chained(lm_instance *instance, Numbers inner) {
    Chain *chain = calloc(1, sizeof *chain);
    *chain = (Chain){inner, instance};
    alive++;
    return lm_Fn_Int_to_Int_make(follow, chain, unchain);
}
static void chains(bool kept) {
    Context context = {0};
    lm_instance *instance = create(&context);
    Numbers f;
    int64_t applied;
    DO(adder, f, 1,);
    begin(instance);
    /* Host in program in host, 200 deep. */
    for (int n = 0; n < 200; n++) f = chained(instance, f);
    end(instance);
    DO(apply, applied, f, 1,);
    printf("%lld", (long long)applied);
    long before = 0;
    for (int n = 0; n < 100; n++) {
        DO(apply, applied, f, 1,);
        if (n == 2) before = live;
    }
    assert(live == before && alive == 200);
    if (!kept) {
        begin(instance);
        lm_Fn_Int_to_Int_drop(f);
        end(instance);
        assert(!alive);
    }
    assert(lm_destroy(instance) == LM_STATUS_OK && !live && !alive);
}

/* The program calls a handler of the host on what the host lent, which calls the program's. */
typedef struct { Handler inner; lm_instance *self; } Twice;
static lm_status both(void *context, lm_Probe_State *a0,
    lm_Fn_ref_Probe_State_to_Unit_outcome *out) {
    Twice *twice = context;
    *lm_Probe_State_at_count(a0) += 100;
    return lm_Fn_ref_Probe_State_to_Unit_call(twice->self, twice->inner, a0, out);
}
static void crosses(void) {
    Context context = {0};
    lm_instance *instance = create(&context);
    lm_Probe_State state;
    lm_Probe_View_Probe_State shown;
    int64_t count;
    DO(start, state, 1,);
    DO(view, shown, state,);
    Twice twice = {*button(&shown, "add"), instance};
    begin(instance);
    Handler handler = lm_Fn_ref_Probe_State_to_Unit_make(both, &twice, NULL);
    end(instance);
    DO(crossing, count, &state, handler,);
    printf("%lld %lld", (long long)count, (long long)*lm_Probe_State_at_count(&state));
    assert(lm_destroy(instance) == LM_STATUS_OK && !live);
}

int main(int argc, char **argv) {
    assert(argc > 1);
    const char *name = argv[1];
    int64_t how = argc > 2 ? atoi(argv[2]) : 0;
    if (!strcmp(name, "flat")) flat();
    else if (!strcmp(name, "faults")) faults(how);
    else if (!strcmp(name, "breaks")) breaks(how);
    else if (!strcmp(name, "refuses")) refuses(how);
    else if (!strcmp(name, "chains")) chains(how);
    else if (!strcmp(name, "crosses")) crosses();
    else {
        Context context = {0};
        lm_instance *instance = create(&context);
        run(instance, &context, name);
        assert(lm_destroy(instance) == LM_STATUS_OK && !live && !alive);
    }
    return 0;
}
`;
