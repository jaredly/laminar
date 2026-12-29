#include "./laminar_generated/bindings.h"
#include <stdint.h>
#include <stdio.h>

/* Host state lives behind the context pointer the host hands to lm_create. */
typedef struct {
    uint32_t random_state;
} walkthrough;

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

int main(void) {
    walkthrough state = {.random_state = 2463534242u};
    lm_host host = {.context = &state, .console_line = line, .random_next_u32 = next_u32};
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
