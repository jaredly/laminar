#include "./laminar_generated/bindings.h"
#include <stdio.h>

/* Console.print :: (String) -> () */
static lm_status console_print(void *context, lm_view text, lm_console_print_outcome *out) {
    (void)context;
    *out = (lm_console_print_outcome){0};
    if (fwrite(text.data, 1, (size_t)text.length, stdout) != text.length ||
        fputc('\n', stdout) == EOF || fflush(stdout) == EOF) {
        out->status = LM_STATUS_FATAL;
        out->as.failure = (lm_failure){"print-failed", "stdout write failed"};
        return out->status;
    }
    out->status = LM_STATUS_OK;
    return out->status;
}

int main(void) {
    lm_host host = {.context = NULL, .console_print = console_print};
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
