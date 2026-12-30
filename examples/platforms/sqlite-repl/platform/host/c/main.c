/* Embedding host of `sqlite-repl` (C): the shell, a line-oriented repl that owns the database. It
 * opens the database once, lends it to the program as a borrowed handle for each request, and
 * closes it itself; the program never opens or closes anything. The protocol is documented in the
 * Readme and is the same as host/ts/driver.ts. The SQLite operations, the handle scheme and the
 * lending are in sqlite_part.c, an exact copy of the `sqlite` platform's.
 *
 * The entry policy is `repeatable`: after a request that ends normally (including one whose
 * checked error came back as data) the instance serves the next one. An unexpected failure
 * poisons the instance: the host destroys it, lets the part reclaim what the entry left behind (a
 * trap runs no cleanup) and continues with a fresh instance and the same database handle. An
 * entry started while one is running is refused by the instance (`LM_STATUS_LIFECYCLE_ERROR`,
 * "entry is not available"), and the host refuses to lend a connection that an entry already
 * holds ("connection in use"). Neither refused entry ran, so neither ends with
 * `sqlite_part_entry_end`.
 *
 * Exit status: 0; 71 when a request that ended normally left a statement live (the statement is
 * finalized when the request ends, and reported at exit as `leaks: db=0 stmt=N`); 70 for a failure
 * of the host itself.
 */
#include "sqlite_open.h"
#include "sqlite_part.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* ---- log ---------------------------------------------------------------------------------- */

/* The host's log channel. `log_hook` lets a test host act while an entry is running. */
static void (*log_hook)(void);

static lm_status log_line(void *ctx, lm_view text, lm_log_line_outcome *out) {
    (void)ctx;
    memset(out, 0, sizeof *out);
    fputs("log: ", stderr);
    fwrite(text.data, 1, text.length, stderr);
    fputc('\n', stderr);
    fflush(stderr);
    if (log_hook) log_hook();
    return out->status = LM_STATUS_OK;
}

/* ---- the repl ----------------------------------------------------------------------------- */

typedef struct {
    sqlite_part *part;
    lm_host host;
    lm_instance *instance;
    uint64_t handle;
    uint64_t closed; /* the most recently closed handle, kept for `!stale` */
    uint64_t other;  /* a second database, opened for `!hook other` */
    int hook;        /* 0 none, 1 same database, 2 other database */
    int nesting;
    sqlite_part_live leaked; /* by entries that ended normally */
    const char *path;
} repl;

static const char *const CASES[] = {"", "Syntax", "Constraint", "Busy", "Misuse", "Io", "Range"};

/* Reads one line of any length; NULL at end of input. The newline is dropped. */
static char *read_line(FILE *in) {
    size_t cap = 256, len = 0;
    char *buf = malloc(cap);
    int c;
    while ((c = fgetc(in)) != EOF && c != '\n') {
        if (len + 1 >= cap) buf = realloc(buf, cap *= 2);
        buf[len++] = (char)c;
    }
    if (c == EOF && len == 0) {
        free(buf);
        return NULL;
    }
    buf[len] = 0;
    return buf;
}

/* Request text arrives with `\n` and `\\` escapes; replies leave with the same two. */
static char *unescape_line(const char *in) {
    char *out = malloc(strlen(in) + 1);
    size_t n = 0;
    for (size_t i = 0; in[i]; i++) {
        if (in[i] == '\\' && in[i + 1] == 'n') {
            out[n++] = '\n';
            i++;
        } else if (in[i] == '\\' && in[i + 1] == '\\') {
            out[n++] = '\\';
            i++;
        } else
            out[n++] = in[i];
    }
    out[n] = 0;
    return out;
}

static void print_escaped(const char *data, size_t length) {
    for (size_t i = 0; i < length; i++) {
        if (data[i] == '\n')
            fputs("\\n", stdout);
        else if (data[i] == '\\')
            fputs("\\\\", stdout);
        else
            fputc(data[i], stdout);
    }
}

static void new_instance(repl *r) {
    lm_failure failure = {0};
    if (lm_create(&r->host, &r->instance, &failure) != LM_STATUS_OK) {
        fprintf(stderr, "fatal: %s: %s\n", failure.code ? failure.code : "?",
                failure.message ? failure.message : "?");
        exit(70);
    }
}

/* One entry, printed as one line. `dishonest` skips the host's own lend checks, so the program
 * itself meets a stale, foreign or busy handle. */
static void enter(repl *r, uint64_t handle, const char *request, int dishonest) {
    if (!dishonest) {
        int lent = sqlite_part_lend(r->part, handle);
        if (lent == SQLITE_PART_STALE) {
            puts("refused stale database handle");
            return;
        }
        if (lent == SQLITE_PART_IN_USE) {
            puts("refused connection in use");
            return;
        }
    }
    lm_platform_handle_args args = {.a0 = handle,
                                    .a1 = {(const uint8_t *)request, (uint64_t)strlen(request)}};
    lm_platform_handle_outcome out;
    memset(&out, 0, sizeof out);
    lm_status status = platform_handle(r->instance, &args, &out);
    if (status == LM_STATUS_OK) {
        sqlite_part_live left = sqlite_part_entry_end(r->part, 0);
        r->leaked.dbs += left.dbs;
        r->leaked.stmts += left.stmts;
        int64_t code = out.as.ok.value.f_636f6465;
        lm_view body = out.as.ok.value.f_626f6479;
        if (code == 0)
            fputs("ok ", stdout);
        else
            printf("error %s ", code >= 1 && code <= 6 ? CASES[code] : "?");
        print_escaped((const char *)body.data, (size_t)body.length);
        fputc('\n', stdout);
    } else if (status == LM_STATUS_LIFECYCLE_ERROR) {
        /* The entry did not run: the statements that are live belong to the one that is running. */
        printf("lifecycle %s\n",
               out.as.failure.message ? out.as.failure.message : "entry is not available");
    } else {
        /* Unexpected failure: the instance is poisoned. Replace it, reclaim, roll back. */
        const char *message = sqlite_part_fatal_message(r->part);
        if (message)
            fprintf(stderr, "fatal: %s\n", message);
        else
            fprintf(stderr, "fatal: %s: %s\n", out.as.failure.code ? out.as.failure.code : "?",
                    out.as.failure.message ? out.as.failure.message : "?");
        if (out.owner.release) out.owner.release(out.owner.context);
        memset(&out, 0, sizeof out);
        lm_destroy(r->instance);
        new_instance(r);
        size_t reclaimed = sqlite_part_entry_end(r->part, 1).stmts;
        if (reclaimed) fprintf(stderr, "reclaimed: %zu statement(s)\n", reclaimed);
        puts("fatal");
        fflush(stdout);
    }
    if (status == LM_STATUS_OK && out.owner.release) out.owner.release(out.owner.context);
    if (!dishonest) sqlite_part_unlend(r->part, handle);
    fflush(stdout);
}

/* The log hook of `!hook same|other`: while an entry runs, the host tries a nested one. */
static repl *active_repl;
static void nested_entry(void) {
    repl *r = active_repl;
    if (!r || !r->hook || r->nesting) return;
    r->nesting = 1;
    uint64_t target = r->handle;
    if (r->hook == 2) {
        if (!r->other) r->other = sqlite_part_open(r->part, ":memory:");
        target = r->other;
    }
    fputs("nested ", stdout);
    enter(r, target, "!ping", 0);
    r->nesting = 0;
}

int main(int argc, char **argv) {
    repl r;
    memset(&r, 0, sizeof r);
    r.part = sqlite_part_create();
    if (!r.part) {
        fputs("fatal: allocation: cannot create the SQLite part\n", stderr);
        return 70;
    }
    r.host = (lm_host){.log_line = log_line};
    sqlite_part_bind(r.part, &r.host);
    sqlite_open_bind(&r.host);
    r.path = argc > 1 ? argv[1] : ":memory:";
    new_instance(&r);
    r.handle = sqlite_part_open(r.part, r.path);
    if (!r.handle) return 70;
    active_repl = &r;
    log_hook = nested_entry;

    char *raw;
    while ((raw = read_line(stdin)) != NULL) {
        char *line = unescape_line(raw);
        free(raw);
        if (strcmp(line, "!quit") == 0) {
            free(line);
            break;
        } else if (strcmp(line, "!close") == 0) {
            long result = sqlite_part_close(r.part, r.handle);
            if (result == SQLITE_PART_STALE)
                puts("refused stale database handle");
            else if (result == SQLITE_PART_IN_USE)
                puts("refused connection in use");
            else {
                r.closed = r.handle;
                printf("closed %ld\n", result);
            }
        } else if (strcmp(line, "!open") == 0) {
            r.handle = sqlite_part_open(r.part, r.path);
            puts(r.handle ? "opened" : "refused cannot open");
        } else if (strcmp(line, "!live") == 0) {
            sqlite_part_live live = sqlite_part_count(r.part);
            printf("live db=%zu stmt=%zu\n", live.dbs, live.stmts);
        } else if (strncmp(line, "!hook ", 6) == 0) {
            r.hook = strcmp(line + 6, "same") == 0 ? 1 : strcmp(line + 6, "other") == 0 ? 2 : 0;
            printf("hook %s\n", r.hook == 1 ? "same" : r.hook == 2 ? "other" : "none");
        } else if (strncmp(line, "!stale ", 7) == 0) {
            enter(&r, r.closed ? r.closed : r.handle, line + 7, 1);
        } else if (strncmp(line, "!wrongkind ", 11) == 0) {
            enter(&r, r.handle ^ SQLITE_PART_STMT_BIT, line + 11, 1);
        } else {
            enter(&r, r.handle, line, 0);
        }
        fflush(stdout);
        free(line);
    }

    int leaked = r.leaked.dbs || r.leaked.stmts;
    if (leaked) fprintf(stderr, "leaks: db=%zu stmt=%zu\n", r.leaked.dbs, r.leaked.stmts);
    int destroyed = lm_destroy(r.instance) == LM_STATUS_OK;
    /* The host closes what it opened. */
    sqlite_part_destroy(r.part);
    if (!destroyed) return 70;
    return leaked ? 71 : 0;
}
