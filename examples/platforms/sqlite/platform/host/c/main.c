/* Native `sqlite` host (C): the shell. Owns process startup, `Console`, `Diag`, the report on
 * stderr and the exit status. The SQLite operations are in sqlite_part.c and sqlite_open.c.
 *
 * Exit status: the application's `Int` result; 70 for an unexpected failure; 71 when a run that
 * otherwise succeeded left a database or statement open. A leak is reported on stderr as
 * `leaks: db=N stmt=M`, after the leaked objects are reclaimed (SQLite rolls back any open
 * transaction when the connection closes).
 */
#include "sqlite_open.h"
#include "sqlite_part.h"
#include <stdio.h>
#include <string.h>

/* ---- console and diagnostics -------------------------------------------------------------- */

static lm_status console_line(void *ctx, lm_view text, lm_console_line_outcome *out) {
    (void)ctx;
    memset(out, 0, sizeof *out);
    if (fwrite(text.data, 1, text.length, stdout) != text.length || fputc('\n', stdout) == EOF ||
        fflush(stdout) != 0) {
        out->as.declared.error.tag = 1; /* OutputFailed */
        out->as.declared.error.as.c1.reserved = 0;
        return out->status = LM_STATUS_DECLARED_ERROR;
    }
    return out->status = LM_STATUS_OK;
}

static lm_status diag_error(void *ctx, lm_view text, lm_diag_error_outcome *out) {
    (void)ctx;
    memset(out, 0, sizeof *out);
    fwrite(text.data, 1, text.length, stderr);
    fputc('\n', stderr);
    return out->status = LM_STATUS_OK;
}

/* ---- startup ------------------------------------------------------------------------------ */

static void report_fatal(const char *code, const char *message) {
    fprintf(stderr, "fatal: %s: %s\n", code ? code : "?", message ? message : "?");
}

/* Runs the program once, in an instance of its own, and returns its exit status. */
static int enter(sqlite_part *part, const lm_host *host, const char *target) {
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    if (lm_create(host, &instance, &failure) != LM_STATUS_OK) {
        report_fatal(failure.code, failure.message);
        return 70;
    }
    lm_platform_run_args args = {.a0 = {(const uint8_t *)target, (uint64_t)strlen(target)}};
    lm_platform_run_outcome out = {0};
    lm_status status = platform_run(instance, &args, &out);
    if (out.owner.release) out.owner.release(out.owner.context);
    int destroyed = lm_destroy(instance) == LM_STATUS_OK;

    if (status != LM_STATUS_OK) {
        const char *message = sqlite_part_fatal_message(part);
        if (message)
            fprintf(stderr, "fatal: %s\n", message);
        else
            report_fatal(out.as.failure.code, out.as.failure.message);
    }
    sqlite_part_live leaked = sqlite_part_entry_end(part, status != LM_STATUS_OK);
    if (leaked.dbs || leaked.stmts)
        fprintf(stderr, "leaks: db=%zu stmt=%zu\n", leaked.dbs, leaked.stmts);
    if (status != LM_STATUS_OK || !destroyed) return 70;
    if ((leaked.dbs || leaked.stmts) && out.as.ok.value == 0) return 71;
    return (int)out.as.ok.value;
}

int main(int argc, char **argv) {
    sqlite_part *part = sqlite_part_create();
    if (!part) {
        report_fatal("allocation", "cannot create the SQLite part");
        return 70;
    }
    lm_host host = {.console_line = console_line, .diag_error = diag_error};
    sqlite_part_bind(part, &host);
    sqlite_open_bind(&host);
    int code = enter(part, &host, argc > 1 ? argv[1] : ":memory:");
    sqlite_part_destroy(part);
    return code;
}
