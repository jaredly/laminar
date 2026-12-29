#include "./laminar_generated/bindings.h"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Host state lives behind the context pointer the host hands to lm_create. */
typedef struct {
    uint32_t random_state;
} walkthrough;

/* Env.Error case tags are one-based and alphabetical: 1 Invalid, 2 NotFound. */
#define ENV_INVALID 1
#define ENV_NOT_FOUND 2

/* Input views are call-borrowed: write them out before returning. */
static lm_status line(void *context, lm_view text, lm_console_line_outcome *out) {
    (void)context;
    *out = (lm_console_line_outcome){0};
    if (fwrite(text.data, 1, (size_t)text.length, stdout) != text.length ||
        fputc('\n', stdout) == EOF || fflush(stdout) == EOF) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1; /* OutputFailed */
        return out->status;
    }
    out->status = LM_STATUS_OK;
    return out->status;
}

/* Random.nextU32 :: () ={!Draw}> U32, deterministic xorshift32. */
static lm_status next_u32(void *context, lm_random_next_u32_outcome *out) {
    walkthrough *state = context;
    uint32_t x = state->random_state;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    state->random_state = x;
    *out = (lm_random_next_u32_outcome){0};
    out->as.ok.value = x;
    out->status = LM_STATUS_OK;
    return out->status;
}

static int valid_utf8(const unsigned char *s, size_t n) {
    for (size_t i = 0; i < n;) {
        unsigned char c = s[i];
        size_t extra = c < 0x80                   ? 0
                       : (c >= 0xc2 && c <= 0xdf) ? 1
                       : (c >= 0xe0 && c <= 0xef) ? 2
                       : (c >= 0xf0 && c <= 0xf4) ? 3
                                                  : (size_t)-1;
        if (extra == (size_t)-1 || (extra && i + extra >= n)) return 0;
        for (size_t k = 1; k <= extra; k++)
            if ((s[i + k] & 0xc0) != 0x80) return 0;
        if (extra == 2 && ((c == 0xe0 && s[i + 1] < 0xa0) || (c == 0xed && s[i + 1] >= 0xa0)))
            return 0;
        if (extra == 3 && ((c == 0xf0 && s[i + 1] < 0x90) || (c == 0xf4 && s[i + 1] >= 0x90)))
            return 0;
        i += extra + 1;
    }
    return 1;
}

/* A checked error whose payload is a static message (no ownership to transfer). */
static lm_status invalid(lm_env_get_outcome *out, const char *message) {
    out->status = LM_STATUS_DECLARED_ERROR;
    out->as.declared.error.tag = ENV_INVALID;
    out->as.declared.error.as.c1.v0 = (lm_view){(const uint8_t *)message, strlen(message)};
    return out->status;
}

/* Env.get :: (String) ={Error, !Read}> String. A result string is owned by the host until the
 * generated code releases it through `owner`; an input view is only valid during the call. */
static lm_status env_get(void *context, lm_view name, lm_env_get_outcome *out) {
    (void)context;
    *out = (lm_env_get_outcome){0};
    if (name.length == 0) return invalid(out, "name must not be empty");
    if (memchr(name.data, '=', name.length) || memchr(name.data, 0, name.length))
        return invalid(out, "name must not contain = or NUL");
    char *key = malloc(name.length + 1);
    if (!key) return LM_STATUS_FATAL;
    memcpy(key, name.data, name.length);
    key[name.length] = 0;
    const char *value = getenv(key);
    free(key);
    if (!value) {
        /* NotFound carries a copy of the requested name, owned until the error is consumed. */
        uint8_t *copy = malloc(name.length);
        if (!copy) return LM_STATUS_FATAL;
        memcpy(copy, name.data, name.length);
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = ENV_NOT_FOUND;
        out->as.declared.error.as.c2.v0 = (lm_view){copy, name.length};
        out->owner = (lm_owner){copy, free};
        return out->status;
    }
    size_t length = strlen(value);
    if (!valid_utf8((const unsigned char *)value, length))
        return invalid(out, "value is not valid UTF-8");
    uint8_t *copy = malloc(length ? length : 1);
    if (!copy) return LM_STATUS_FATAL;
    memcpy(copy, value, length);
    out->as.ok.value = (lm_view){copy, length};
    out->owner = (lm_owner){copy, free};
    out->status = LM_STATUS_OK;
    return out->status;
}

/* Env.lookup :: (String) ={!Read}> [Found(String), Missing]. A union is built with the generated
 * constructors, never by hand: `lm_env_lookup_result_Found(view)` and `lm_env_lookup_result_Missing()`
 * (the readable aliases of the fingerprint-named wire union). Constructors only assemble a value;
 * they do not copy. The text inside `Found` is borrowed from this host until the generated code
 * releases `owner`, exactly like a String result. This operation has no checked error, so every
 * unusable name or value is `Missing`. */
static lm_status env_lookup(void *context, lm_view name, lm_env_lookup_outcome *out) {
    (void)context;
    *out = (lm_env_lookup_outcome){0};
    out->status = LM_STATUS_OK;
    out->as.ok.value = lm_env_lookup_result_Missing();
    if (name.length == 0 || memchr(name.data, '=', name.length) ||
        memchr(name.data, 0, name.length))
        return out->status;
    char *key = malloc(name.length + 1);
    if (!key) return LM_STATUS_FATAL;
    memcpy(key, name.data, name.length);
    key[name.length] = 0;
    const char *value = getenv(key);
    free(key);
    if (!value) return out->status;
    size_t length = strlen(value);
    if (!valid_utf8((const unsigned char *)value, length)) return out->status;
    uint8_t *copy = malloc(length ? length : 1);
    if (!copy) return LM_STATUS_FATAL;
    memcpy(copy, value, length);
    out->as.ok.value = lm_env_lookup_result_Found((lm_view){copy, length});
    out->owner = (lm_owner){copy, free};
    return out->status;
}

/* Env.describe :: ([Found(String), Missing]) ={!Read}> String. A union parameter arrives by
 * pointer and is call-borrowed. Inspect it with the generated helpers: `__get_<Case>` returns
 * whether the case is active and, only then, writes the payload; `__is_<Case>` only tests. The
 * case tags are numbered (1 Found, 2 Missing) but a host should use the helpers or the
 * `LM_ENV_DESCRIBE_ARG0_TAG_<Case>` constants rather than the numbers. */
static lm_status env_describe(void *context, const lm_env_describe_arg0 *value,
                              lm_env_describe_outcome *out) {
    (void)context;
    *out = (lm_env_describe_outcome){0};
    lm_view found;
    const char *prefix = "Found(";
    size_t length;
    uint8_t *text;
    if (lm_env_describe_arg0__get_Found(value, &found)) {
        length = strlen(prefix) + (size_t)found.length + 1;
        text = malloc(length);
        if (!text) return LM_STATUS_FATAL;
        memcpy(text, prefix, strlen(prefix));
        memcpy(text + strlen(prefix), found.data, (size_t)found.length);
        text[length - 1] = ')';
    } else {
        const char *missing = "Missing";
        length = strlen(missing);
        text = malloc(length);
        if (!text) return LM_STATUS_FATAL;
        memcpy(text, missing, length);
    }
    out->as.ok.value = (lm_view){text, length};
    out->owner = (lm_owner){text, free};
    out->status = LM_STATUS_OK;
    return out->status;
}

int main(void) {
    walkthrough state = {.random_state = 2463534242u};
    lm_host host = {
        .context = &state,
        .console_line = line,
        .random_next_u32 = next_u32,
        .env_get = env_get,
        .env_lookup = env_lookup,
        .env_describe = env_describe,
    };
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    if (lm_create(&host, &instance, &failure) != LM_STATUS_OK) return 70;
    lm_platform_run_outcome out = {0};
    lm_status status = platform_run(instance, &out);
    int code = status == LM_STATUS_OK ? (int)out.as.ok.value : 70;
    if (out.owner.release) out.owner.release(out.owner.context);
    if (lm_destroy(instance) != LM_STATUS_OK) return 70;
    return code;
}
