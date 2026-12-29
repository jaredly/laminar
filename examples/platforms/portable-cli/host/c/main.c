#include "./laminar_generated/bindings.h"
#include <stdio.h>
#include <string.h>

/* One checked failure, shared with the Go host. Input views are call-borrowed. */
static lm_status line(void *context, lm_view text, lm_console_line_outcome *out) {
    *out = (lm_console_line_outcome){0};
    if (*(const int *)context || fwrite(text.data, 1, (size_t)text.length, stdout) != text.length ||
        fputc('\n', stdout) == EOF || fflush(stdout) == EOF) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1; /* OutputFailed */
        return out->status;
    }
    out->status = LM_STATUS_OK;
    return out->status;
}

int main(int argc, char **argv) {
    int fail_output = argc == 2 && strcmp(argv[1], "--fail-output") == 0;
    lm_host host = {.context = &fail_output, .console_line = line};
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
