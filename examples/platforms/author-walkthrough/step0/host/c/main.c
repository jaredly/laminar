#include "./laminar_generated/bindings.h"
#include <stdio.h>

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

int main(void) {
    lm_host host = {.context = NULL, .console_line = line};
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
