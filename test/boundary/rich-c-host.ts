// C host used by the rich boundary fixture test. Wire fingerprints come from the emitted
// `bindings.h`; the plan's contract is that those names are stable for this fixture.
export const C_HOST = String.raw`
#include "./laminar_generated/bindings.h"
#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>

typedef lm_t_9d7a0656824e97a11c625ede021b1dfe5bc411beb97407ecbfd8cbd1d014a6ef Payload;
typedef lm_t_a966c74a671706d74413b1329574a16e8494a0943ff0c6d51706a1ba89fa973c Inner;
typedef lm_t_0d27eeeb5deb86b652b904e0a83a5589d7f95c2bfba9f832f5d5e8faf1966773 EmptyWire;
typedef lm_t_e27b468166077de2e3e6f2b73b2153355076cd6ac84ac06c39efe36d42b56f65 BadRecordWire;
typedef lm_e_2060a03ab919beb118334fde5c007ae440e23fb2b4fbf6e6ff6a189d6827ba76 ErrorWire;
typedef lm_t_6ead5d285ca9b9c314d9f81f094f610241cc019195255009ed18f2206f67184a RecoverWire;
typedef lm_t_d6aa2249489a402c33843c07aaf48531bf38a6578efbff2c080fc0f8b590b6bd RevealWire;

typedef struct {
    lm_instance *instance;
    int releases;
    int reentry_status;
    int destroy_status;
    int host_calls;
    unsigned char s_out[256];
    unsigned char bytes_out[256];
    size_t s_length;
    size_t bytes_length;
} Context;

/* Inputs are borrowed only for the call: echo them through producer-owned storage. */
static Payload echo_payload(Context *context, const Payload *input) {
    Payload value = *input;
    context->s_length = input->f_73.length > sizeof context->s_out
                            ? sizeof context->s_out
                            : (size_t)input->f_73.length;
    if (context->s_length) memcpy(context->s_out, input->f_73.data, context->s_length);
    value.f_73 = (lm_view){context->s_out, context->s_length};
    context->bytes_length = input->f_6279746573.length > sizeof context->bytes_out
                                ? sizeof context->bytes_out
                                : (size_t)input->f_6279746573.length;
    if (context->bytes_length)
        memcpy(context->bytes_out, input->f_6279746573.data, context->bytes_length);
    value.f_6279746573 = (lm_view){context->bytes_out, context->bytes_length};
    return value;
}

static int same(lm_view view, const char *text) {
    size_t length = strlen(text);
    return view.length == length && (length == 0 || memcmp(view.data, text, length) == 0);
}

static void release_counted(void *context) {
    ((Context *)context)->releases++;
}

static const unsigned char BOUNDARY_BYTES[] = {0, 1, 2, 255};
static const unsigned char UNICODE[] = {'h', 0xC3, 0xA9, 'l', 'l', 'o', 0, 'w', 'o', 'r', 'l', 'd'};
static const unsigned char MALFORMED[] = {0xFF, 0xFE};
static const unsigned char HOST_MESSAGE[] = {'h', 'o', 's', 't', '-', 'e', 'r', 'r', 'o', 'r'};
static const unsigned char REENTRY[] = {'r', 'e', 'e', 'n', 't', 'r', 'y'};
static const unsigned char BAD_OUTPUT[] = {'b', 'a', 'd', '-', 'o', 'u', 't', 'p', 'u', 't'};

static int view_equals(lm_view view, const unsigned char *data, size_t length) {
    return view.length == length && (length == 0 || memcmp(view.data, data, length) == 0);
}

static lm_status host_transform(void *raw, const Payload *a0, lm_host_0_outcome *out) {
    Context *context = raw;
    context->host_calls++;
    *out = (lm_host_0_outcome){0};
    if (view_equals(a0->f_73, REENTRY, sizeof REENTRY)) {
        lm_app_0_args inner = {0};
        lm_app_0_outcome ignored = {0};
        inner.a0 = *a0;
        context->reentry_status = app_0(context->instance, &inner, &ignored);
        out->as.ok.value = echo_payload(context, a0);
        out->status = LM_STATUS_OK;
        return LM_STATUS_OK;
    }
    if (same(a0->f_73, "destroy")) {
        context->destroy_status = lm_destroy(context->instance);
        out->as.ok.value = echo_payload(context, a0);
        out->status = LM_STATUS_OK;
        return LM_STATUS_OK;
    }
    if (same(a0->f_73, "owned-fatal")) {
        char *failure = malloc(64);
        assert(failure);
        strcpy(failure, "host-fault");
        strcpy(failure + 16, "owned failure");
        out->status = LM_STATUS_FATAL;
        out->as.failure = (lm_failure){failure, failure + 16};
        out->owner = (lm_owner){failure, free};
        return LM_STATUS_FATAL;
    }
    if (same(a0->f_73, "bad-error")) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 9;
        out->owner = (lm_owner){context, release_counted};
        return LM_STATUS_DECLARED_ERROR;
    }
    if (same(a0->f_73, "error")) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1;
        out->as.declared.error.as.c1.v0.f_636f6465 = 7;
        out->as.declared.error.as.c1.v0.f_6d657373616765 = (lm_view){HOST_MESSAGE, sizeof HOST_MESSAGE};
        out->owner = (lm_owner){context, release_counted};
        return LM_STATUS_DECLARED_ERROR;
    }
    if (same(a0->f_73, "empty")) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 2;
        out->as.declared.error.as.c2.reserved = 0;
        return LM_STATUS_DECLARED_ERROR;
    }
    if (same(a0->f_73, "bad-output")) {
        out->as.ok.value = echo_payload(context, a0);
        out->as.ok.value.f_73 = (lm_view){MALFORMED, sizeof MALFORMED};
        out->status = LM_STATUS_OK;
        out->owner = (lm_owner){context, release_counted};
        return LM_STATUS_OK;
    }
    if (same(a0->f_73, "bad-bool")) {
        out->as.ok.value = echo_payload(context, a0);
        out->as.ok.value.f_62 = 2;
        out->status = LM_STATUS_OK;
        return LM_STATUS_OK;
    }
    if (same(a0->f_73, "nan")) {
        out->as.ok.value = echo_payload(context, a0);
        out->as.ok.value.f_66 = NAN;
        out->status = LM_STATUS_OK;
        return LM_STATUS_OK;
    }
    if (same(a0->f_73, "inf")) {
        out->as.ok.value = echo_payload(context, a0);
        out->as.ok.value.f_66 = INFINITY;
        out->status = LM_STATUS_OK;
        return LM_STATUS_OK;
    }
    if (same(a0->f_73, "ninf")) {
        out->as.ok.value = echo_payload(context, a0);
        out->as.ok.value.f_66 = -INFINITY;
        out->status = LM_STATUS_OK;
        return LM_STATUS_OK;
    }
    if (a0->f_7538 == 255 && a0->f_753332 == UINT32_MAX) {
        assert(a0->f_7538 == 255);
        assert(a0->f_753332 == UINT32_MAX);
        assert(a0->f_69 == INT64_MIN);
        assert(a0->f_753634 == UINT64_MAX);
        assert(a0->f_66 == 0.0 && signbit(a0->f_66));
        assert(a0->f_62 == 1);
        assert(view_equals(a0->f_73, UNICODE, sizeof UNICODE));
        assert(view_equals(a0->f_6279746573, BOUNDARY_BYTES, sizeof BOUNDARY_BYTES));
        assert(a0->f_696e6e6572.f_78 == UINT32_MAX);
        assert(a0->f_656d707479.reserved == 0);
        out->as.ok.value = echo_payload(context, a0);
        out->as.ok.value.f_753332 = 42;
        out->status = LM_STATUS_OK;
        return LM_STATUS_OK;
    }
    out->as.ok.value = echo_payload(context, a0);
    out->status = LM_STATUS_OK;
    return LM_STATUS_OK;
}

static lm_status host_fail(void *raw, uint32_t n, lm_host_1_outcome *out) {
    Context *context = raw;
    context->host_calls++;
    *out = (lm_host_1_outcome){0};
    if (n == 1) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 2;
        out->as.declared.error.as.c2.reserved = 0;
        return LM_STATUS_DECLARED_ERROR;
    }
    if (n == 2) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1;
        out->as.declared.error.as.c1.v0.f_636f6465 = 2;
        out->as.declared.error.as.c1.v0.f_6d657373616765 = (lm_view){HOST_MESSAGE, sizeof HOST_MESSAGE};
        out->owner = (lm_owner){context, release_counted};
        return LM_STATUS_DECLARED_ERROR;
    }
    if (n == 3) {
        out->status = LM_STATUS_FATAL;
        out->as.failure = (lm_failure){"host-fault", "host failed"};
        return LM_STATUS_FATAL;
    }
    out->status = LM_STATUS_OK;
    out->as.ok.value = 0;
    return LM_STATUS_OK;
}

static int noop_status = LM_STATUS_FATAL;
static int noop_bad_fatal = 0;
static const char BAD_FAILURE_MESSAGE[] = {(char)0xFF, (char)0xFE, 0};
static lm_status host_noop(void *raw, lm_host_2_outcome *out) {
    Context *context = raw;
    context->host_calls++;
    *out = (lm_host_2_outcome){0};
    if (noop_status == LM_STATUS_OK) {
        out->status = LM_STATUS_OK;
        out->as.ok.value = 0;
        return LM_STATUS_OK;
    }
    out->status = (lm_status)noop_status;
    if (noop_bad_fatal)
        out->as.failure = (lm_failure){"bogus", BAD_FAILURE_MESSAGE};
    else
        out->as.failure = (lm_failure){"host-fault", "noop failed"};
    return (lm_status)noop_status;
}

static Payload boundary_payload(void) {
    Payload value = {0};
    value.f_62 = 1;
    value.f_6279746573 = (lm_view){BOUNDARY_BYTES, sizeof BOUNDARY_BYTES};
    value.f_656d707479.reserved = 0;
    value.f_66 = -0.0;
    value.f_69 = INT64_MIN;
    value.f_696e6e6572.f_78 = UINT32_MAX;
    value.f_73 = (lm_view){UNICODE, sizeof UNICODE};
    value.f_753332 = UINT32_MAX;
    value.f_753634 = UINT64_MAX;
    value.f_7538 = 255;
    return value;
}

static Context *make_instance(lm_instance **instance) {
    static Context context;
    context = (Context){0};
    lm_host host = {0};
    host.context = &context;
    host.host_0 = host_transform;
    host.host_1 = host_fail;
    host.host_2 = host_noop;
    lm_failure failure = {0};
    lm_status status = lm_create(&host, instance, &failure);
    assert(status == LM_STATUS_OK && *instance != NULL);
    context.instance = *instance;
    return &context;
}

static void expect_destroy(lm_instance *instance) {
    assert(lm_destroy(instance) == LM_STATUS_OK);
}

int main(void) {
    /* Creation rejects incomplete host tables and leaves out NULL. */
    {
        lm_host missing = {0};
        lm_instance *instance = (lm_instance *)(void *)1;
        lm_failure failure = {0};
        assert(lm_create(&missing, &instance, &failure) == LM_STATUS_FATAL);
        assert(instance == NULL);
        assert(failure.code != NULL && strcmp(failure.code, "invalid-value") == 0);
    }

    /* The host table and context are copied at creation. */
    {
        Context context = {0};
        lm_host table = {0};
        table.context = &context;
        table.host_0 = host_transform;
        table.host_1 = host_fail;
        table.host_2 = host_noop;
        lm_instance *instance = NULL;
        lm_failure failure = {0};
        assert(lm_create(&table, &instance, &failure) == LM_STATUS_OK);
        context.instance = instance;
        memset(&table, 0, sizeof table);
        lm_app_0_args args = {boundary_payload()};
        lm_app_0_outcome out = {0};
        assert(app_0(instance, &args, &out) == LM_STATUS_OK);
        assert(context.host_calls == 1);
        out.owner.release(out.owner.context);
        if (out.status == LM_STATUS_FATAL && out.owner.release) out.owner.release(out.owner.context);
        expect_destroy(instance);
    }

    /* Exact boundary values in both directions. */
    {
        lm_instance *instance = NULL;
        Context *context = make_instance(&instance);
        Payload input = boundary_payload();
        lm_app_0_args args = {input};
        lm_app_0_outcome out = {0};
        assert(app_0(instance, &args, &out) == LM_STATUS_OK);
        assert(out.status == LM_STATUS_OK);
        assert(context->host_calls == 1);
        assert(out.as.ok.value.f_7538 == 255);
        assert(out.as.ok.value.f_753332 == 42);
        assert(out.as.ok.value.f_69 == INT64_MIN);
        assert(out.as.ok.value.f_753634 == UINT64_MAX);
        assert(out.as.ok.value.f_66 == 0.0 && signbit(out.as.ok.value.f_66));
        assert(out.as.ok.value.f_62 == 1);
        assert(view_equals(out.as.ok.value.f_73, UNICODE, sizeof UNICODE));
        assert(view_equals(out.as.ok.value.f_6279746573, BOUNDARY_BYTES, sizeof BOUNDARY_BYTES));
        assert(out.as.ok.value.f_696e6e6572.f_78 == UINT32_MAX);
        assert(out.as.ok.value.f_656d707479.reserved == 0);
        assert(out.owner.release != NULL);
        out.owner.release(out.owner.context);
        /* Non-finite floats. */
        for (int kind = 0; kind < 3; kind++) {
            lm_instance *fresh = NULL;
            make_instance(&fresh);
            Payload p = boundary_payload();
            p.f_73 = kind == 0 ? (lm_view){ (const uint8_t *)"nan", 3 }
                     : kind == 1 ? (lm_view){ (const uint8_t *)"inf", 3 }
                                 : (lm_view){ (const uint8_t *)"ninf", 4 };
            lm_app_0_args a = {p};
            lm_app_0_outcome o = {0};
            assert(app_0(fresh, &a, &o) == LM_STATUS_OK);
            if (kind == 0) assert(isnan(o.as.ok.value.f_66));
            else if (kind == 1) assert(isinf(o.as.ok.value.f_66) && o.as.ok.value.f_66 > 0);
            else assert(isinf(o.as.ok.value.f_66) && o.as.ok.value.f_66 < 0);
            o.owner.release(o.owner.context);
            expect_destroy(fresh);
        }
        /* Repeated entry on a finished instance is a lifecycle error. */
        lm_app_0_outcome again = {0};
        assert(app_0(instance, &args, &again) == LM_STATUS_LIFECYCLE_ERROR);
        assert(again.status == LM_STATUS_LIFECYCLE_ERROR);
        if (out.status == LM_STATUS_FATAL && out.owner.release) out.owner.release(out.owner.context);
        expect_destroy(instance);
    }

    /* Returned outcome storage survives destruction of the instance. */
    {
        lm_instance *instance = NULL;
        make_instance(&instance);
        lm_app_0_args args = {boundary_payload()};
        lm_app_0_outcome out = {0};
        assert(app_0(instance, &args, &out) == LM_STATUS_OK);
        if (out.status == LM_STATUS_FATAL && out.owner.release) out.owner.release(out.owner.context);
        expect_destroy(instance);
        out.owner.release(out.owner.context);
    }

    /* Host-declared errors propagate through the exported wrapper both ways. */
    {
        lm_instance *instance = NULL;
        Context *context = make_instance(&instance);
        Payload p = boundary_payload();
        p.f_73 = (lm_view){(const uint8_t *)"error", 5};
        lm_app_0_args args = {p};
        lm_app_0_outcome out = {0};
        assert(app_0(instance, &args, &out) == LM_STATUS_DECLARED_ERROR);
        assert(out.status == LM_STATUS_DECLARED_ERROR);
        assert(out.as.declared.error.tag == 1);
        assert(out.as.declared.error.as.c1.v0.f_636f6465 == 7);
        assert(view_equals(out.as.declared.error.as.c1.v0.f_6d657373616765, HOST_MESSAGE, sizeof HOST_MESSAGE));
        assert(context->releases == 1);
        out.owner.release(out.owner.context);
        if (out.status == LM_STATUS_FATAL && out.owner.release) out.owner.release(out.owner.context);
        expect_destroy(instance);
    }

    /* recover catches both error cases from the host. */
    {
        for (uint32_t arg = 1; arg <= 2; arg++) {
            lm_instance *instance = NULL;
            make_instance(&instance);
            lm_app_1_args args = {arg};
            lm_app_1_outcome out = {0};
            assert(app_1(instance, &args, &out) == LM_STATUS_OK);
            assert(out.status == LM_STATUS_OK);
            assert(out.as.ok.value.f_6f6b == 0);
            if (arg == 1) {
                assert(out.as.ok.value.f_636f6465 == 999);
                assert(same(out.as.ok.value.f_6d657373616765, "empty"));
            } else {
                assert(out.as.ok.value.f_636f6465 == 2);
                assert(view_equals(out.as.ok.value.f_6d657373616765, HOST_MESSAGE, sizeof HOST_MESSAGE));
            }
            out.owner.release(out.owner.context);
            if (out.status == LM_STATUS_FATAL && out.owner.release) out.owner.release(out.owner.context);
            expect_destroy(instance);
        }
    }

    /* The exported wrapper itself throws a declared error. */
    {
        lm_instance *instance = NULL;
        make_instance(&instance);
        lm_app_2_args okArgs = {0};
        lm_app_2_outcome okOut = {0};
        assert(app_2(instance, &okArgs, &okOut) == LM_STATUS_OK);
        assert(okOut.as.ok.value == 0);
        okOut.owner.release(okOut.owner.context);
        expect_destroy(instance);

        lm_instance *throwing = NULL;
        make_instance(&throwing);
        lm_app_2_args args = {5};
        lm_app_2_outcome out = {0};
        assert(app_2(throwing, &args, &out) == LM_STATUS_DECLARED_ERROR);
        assert(out.as.declared.error.tag == 1);
        assert(out.as.declared.error.as.c1.v0.f_636f6465 == 5);
        assert(same(out.as.declared.error.as.c1.v0.f_6d657373616765, "own"));
        out.owner.release(out.owner.context);
        expect_destroy(throwing);
    }

    /* Opaque conversion wrapper preserves its owner-imposed invariant. */
    {
        lm_instance *instance = NULL;
        make_instance(&instance);
        lm_app_4_args args = {-5};
        lm_app_4_outcome out = {0};
        assert(app_4(instance, &args, &out) == LM_STATUS_OK);
        assert(out.as.ok.value.f_78 == 0);
        out.owner.release(out.owner.context);
        if (out.status == LM_STATUS_FATAL && out.owner.release) out.owner.release(out.owner.context);
        expect_destroy(instance);
    }

    /* Invalid inputs are fatal before user code runs; failed instances only destroy. */
    {
        static const struct {
            uint8_t b;
            lm_view s;
            int bad_empty;
        } cases[] = {
            {1, {(const uint8_t *)"x", 1}, 1},
            {2, {(const uint8_t *)"x", 1}, 0},
            {1, {MALFORMED, sizeof MALFORMED}, 0},
        };
        for (size_t i = 0; i < sizeof cases / sizeof cases[0]; i++) {
            lm_instance *instance = NULL;
            Context *context = make_instance(&instance);
            Payload p = boundary_payload();
            p.f_62 = cases[i].b;
            p.f_73 = cases[i].s;
            p.f_656d707479.reserved = (uint8_t)cases[i].bad_empty;
            lm_app_0_args args = {p};
            lm_app_0_outcome out = {0};
            lm_status status = app_0(instance, &args, &out);
            assert(status == LM_STATUS_FATAL);
            assert(status == LM_STATUS_FATAL && out.status == LM_STATUS_FATAL);
            assert(strcmp(out.as.failure.code, "invalid-value") == 0);
            assert(context->host_calls == 0);
            lm_app_0_outcome again = {0};
            assert(app_0(instance, &args, &again) == LM_STATUS_LIFECYCLE_ERROR);
            if (out.status == LM_STATUS_FATAL && out.owner.release) out.owner.release(out.owner.context);
            expect_destroy(instance);
        }
    }

    /* A host that throws a fatal poisons the instance; only destruction remains. */
    {
        lm_instance *instance = NULL;
        make_instance(&instance);
        lm_app_3_outcome out = {0};
        assert(app_3(instance, &out) == LM_STATUS_FATAL);
        assert(strcmp(out.as.failure.code, "host-fault") == 0);
        lm_app_3_outcome again = {0};
        assert(app_3(instance, &again) == LM_STATUS_LIFECYCLE_ERROR);
        if (out.status == LM_STATUS_FATAL && out.owner.release) out.owner.release(out.owner.context);
        expect_destroy(instance);
    }

    /* Malformed host failure data is replaced with fixed generated data. */
    {
        noop_bad_fatal = 1;
        lm_instance *instance = NULL;
        make_instance(&instance);
        lm_app_3_outcome out = {0};
        assert(app_3(instance, &out) == LM_STATUS_FATAL);
        assert(strcmp(out.as.failure.code, "host-fault") == 0);
        assert(strcmp(out.as.failure.message, "host operation failed") == 0);
        noop_bad_fatal = 0;
        if (out.status == LM_STATUS_FATAL && out.owner.release) out.owner.release(out.owner.context);
        expect_destroy(instance);
    }

    /* An invalid host outcome status is a fatal protocol failure. */
    {
        noop_status = 9;
        lm_instance *instance = NULL;
        make_instance(&instance);
        lm_app_3_outcome out = {0};
        assert(app_3(instance, &out) == LM_STATUS_FATAL);
        assert(strcmp(out.as.failure.code, "invalid-value") == 0);
        noop_status = LM_STATUS_FATAL;
        if (out.status == LM_STATUS_FATAL && out.owner.release) out.owner.release(out.owner.context);
        expect_destroy(instance);
    }

    /* A malformed host output releases the producer payload exactly once. */
    {
        lm_instance *instance = NULL;
        Context *context = make_instance(&instance);
        Payload p = boundary_payload();
        p.f_73 = (lm_view){BAD_OUTPUT, sizeof BAD_OUTPUT};
        lm_app_0_args args = {p};
        lm_app_0_outcome out = {0};
        assert(app_0(instance, &args, &out) == LM_STATUS_FATAL);
        assert(strcmp(out.as.failure.code, "invalid-value") == 0);
        assert(context->releases == 1);
        if (out.status == LM_STATUS_FATAL && out.owner.release) out.owner.release(out.owner.context);
        expect_destroy(instance);
    }

    /* The exported wrapper rejects an unknown host error discriminator. */
    {
        lm_instance *instance = NULL;
        Context *context = make_instance(&instance);
        Payload p = boundary_payload();
        p.f_73 = (lm_view){(const uint8_t *)"bad-error", 9};
        lm_app_0_args args = {p};
        lm_app_0_outcome out = {0};
        assert(app_0(instance, &args, &out) == LM_STATUS_FATAL);
        assert(strcmp(out.as.failure.code, "invalid-value") == 0);
        assert(context->releases == 1);
        if (out.status == LM_STATUS_FATAL && out.owner.release) out.owner.release(out.owner.context);
        expect_destroy(instance);
    }

    /* Destruction from a host callback is rejected while the entry is running. */
    {
        lm_instance *instance = NULL;
        Context *context = make_instance(&instance);
        Payload p = boundary_payload();
        p.f_73 = (lm_view){(const uint8_t *)"destroy", 7};
        lm_app_0_args args = {p};
        lm_app_0_outcome out = {0};
        assert(app_0(instance, &args, &out) == LM_STATUS_OK);
        assert(context->destroy_status == LM_STATUS_LIFECYCLE_ERROR);
        out.owner.release(out.owner.context);
        if (out.status == LM_STATUS_FATAL && out.owner.release) out.owner.release(out.owner.context);
        expect_destroy(instance);
    }

    /* Nested entry from a host callback is rejected without changing the outer call. */
    {
        lm_instance *instance = NULL;
        Context *context = make_instance(&instance);
        Payload p = boundary_payload();
        p.f_73 = (lm_view){REENTRY, sizeof REENTRY};
        lm_app_0_args args = {p};
        lm_app_0_outcome out = {0};
        assert(app_0(instance, &args, &out) == LM_STATUS_OK);
        assert(context->reentry_status == LM_STATUS_LIFECYCLE_ERROR);
        out.owner.release(out.owner.context);
        if (out.status == LM_STATUS_FATAL && out.owner.release) out.owner.release(out.owner.context);
        expect_destroy(instance);
    }

    /* Repeated fresh instances reclaim abandoned runtime allocations and stable view arenas. */
    for (int n = 0; n < 100; n++) {
        lm_instance *instance = NULL;
        make_instance(&instance);
        Payload p = boundary_payload();
        p.f_7538 = 1;
        unsigned char large[200];
        memset(large, 'x', sizeof large);
        p.f_73 = (lm_view){large, sizeof large};
        p.f_6279746573 = (lm_view){large, sizeof large};
        lm_app_0_args args = {p};
        lm_app_0_outcome out = {0};
        assert(app_0(instance, &args, &out) == LM_STATUS_OK);
        assert(view_equals(out.as.ok.value.f_73, large, sizeof large));
        assert(view_equals(out.as.ok.value.f_6279746573, large, sizeof large));
        expect_destroy(instance);
        out.owner.release(out.owner.context);
    }
    {
        lm_instance *instance = NULL;
        make_instance(&instance);
        Payload p = boundary_payload();
        p.f_73 = (lm_view){(const uint8_t *)"owned-fatal", 11};
        lm_app_0_args args = {p};
        lm_app_0_outcome out = {0};
        assert(app_0(instance, &args, &out) == LM_STATUS_FATAL);
        expect_destroy(instance);
        assert(strcmp(out.as.failure.code, "host-fault") == 0);
        assert(strcmp(out.as.failure.message, "owned failure") == 0);
        out.owner.release(out.owner.context);
    }
    /* Destruction while running is rejected: the host attempts it re-entrantly. */
    printf("OK\n");
    return 0;
}
`;
