/* Spike host: a fake "database" with generation-tagged handles, two resource tables, string
 * payload errors and a leak report at exit. Not SQLite; it only models lifetimes. */
#define _POSIX_C_SOURCE 200809L /* strdup, under -std=c11 on Linux */
#include "./laminar_generated/bindings.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>

#define TAG_BASE UINT64_C(0x8000000000000000)

typedef struct {
    int live;
    uint32_t gen;
    int db;
    int stepped;
} stmt_slot;
typedef struct {
    int live;
    uint32_t gen;
    int stmts;
    int rollback_fails;
    char log[4096];
} db_slot;

typedef struct {
    db_slot dbs[8];
    stmt_slot stmts[32];
    int stmts_total_finalized;
} state;

static uint64_t make(int index, uint32_t gen) {
    return TAG_BASE | ((uint64_t)gen << 32) | (uint32_t)index;
}

static db_slot *db_of(state *s, uint64_t h) {
    if (!(h & TAG_BASE)) return NULL;
    uint32_t idx = (uint32_t)h, gen = (uint32_t)((h & ~TAG_BASE) >> 32);
    if (idx >= 8 || !s->dbs[idx].live || s->dbs[idx].gen != gen) return NULL;
    return &s->dbs[idx];
}
static stmt_slot *stmt_of(state *s, uint64_t h) {
    if (!(h & TAG_BASE)) return NULL;
    uint32_t idx = (uint32_t)h, gen = (uint32_t)((h & ~TAG_BASE) >> 32);
    if (idx >= 32 || !s->stmts[idx].live || s->stmts[idx].gen != gen) return NULL;
    return &s->stmts[idx];
}

static lm_status fatal(lm_failure *f, const char *code, const char *message) {
    f->code = code;
    f->message = message;
    return LM_STATUS_FATAL;
}

static char *dup_view(lm_view v) {
    char *s = malloc(v.length + 1);
    memcpy(s, v.data, v.length);
    s[v.length] = 0;
    return s;
}

/* A string-payload checked error: tags are 1 Busy, 2 Constraint, 3 Io, 4 Misuse, 5 Syntax. */
#define ERR_BUSY 1
#define ERR_CONSTRAINT 2
#define ERR_IO 3
#define ERR_MISUSE 4
#define ERR_SYNTAX 5

typedef lm_e_62b2775265ee14710f06b09fa2ce4574b1396cb43aae6a14ab00ec08f400dcc3 dberr;

static void set_err(dberr *e, lm_owner *owner, int tag, const char *fmt, const char *arg) {
    e->tag = tag;
    if (tag == ERR_BUSY) {
        e->as.c1.reserved = 0;
        return;
    }
    char *msg = malloc(256);
    snprintf(msg, 256, fmt, arg);
    lm_view v = {(const uint8_t *)msg, strlen(msg)};
    switch (tag) {
    case ERR_CONSTRAINT:
        e->as.c2.v0 = v;
        break;
    case ERR_IO:
        e->as.c3.v0 = v;
        break;
    case ERR_MISUSE:
        e->as.c4.v0 = v;
        break;
    case ERR_SYNTAX:
        e->as.c5.v0 = v;
        break;
    }
    *owner = (lm_owner){msg, free};
}

static lm_status console_line(void *ctx, lm_view text, lm_console_line_outcome *out) {
    (void)ctx;
    *out = (lm_console_line_outcome){0};
    fwrite(text.data, 1, text.length, stdout);
    fputc('\n', stdout);
    fflush(stdout);
    out->status = LM_STATUS_OK;
    return out->status;
}

static lm_status db_open(void *ctx, lm_view name, lm_db_open_outcome *out) {
    state *s = ctx;
    *out = (lm_db_open_outcome){0};
    char *n = dup_view(name);
    if (!strcmp(n, "bad")) {
        set_err(&out->as.declared.error, &out->owner, ERR_IO, "cannot open: %s", n);
        free(n);
        out->status = LM_STATUS_DECLARED_ERROR;
        return out->status;
    }
    free(n);
    for (int i = 0; i < 8; i++)
        if (!s->dbs[i].live) {
            uint32_t gen = s->dbs[i].gen + 0xABCD;
            memset(&s->dbs[i], 0, sizeof s->dbs[i]);
            s->dbs[i].live = 1;
            s->dbs[i].gen = gen;
            out->as.ok.value = make(i, gen);
            out->status = LM_STATUS_OK;
            return out->status;
        }
    return out->status = fatal(&out->as.failure, "exhausted", "db table full");
}

static void kill_db(state *s, db_slot *d) {
    int idx = (int)(d - s->dbs);
    for (int i = 0; i < 32; i++)
        if (s->stmts[i].live && s->stmts[i].db == idx) {
            s->stmts[i].live = 0;
            s->stmts_total_finalized++;
        }
    d->live = 0;
    d->stmts = 0;
}

static lm_status db_close(void *ctx, uint64_t h, lm_db_close_outcome *out) {
    state *s = ctx;
    *out = (lm_db_close_outcome){0};
    db_slot *d = db_of(s, h);
    if (!d) {
        set_err(&out->as.declared.error, &out->owner, ERR_MISUSE, "%s", "stale database handle");
        return out->status = LM_STATUS_DECLARED_ERROR;
    }
    int live = 0;
    for (int i = 0; i < 32; i++)
        if (s->stmts[i].live && s->stmts[i].db == (int)(d - s->dbs)) live++;
    if (live) {
        char n[16];
        snprintf(n, 16, "%d", live);
        set_err(&out->as.declared.error, &out->owner, ERR_MISUSE, "statements outstanding: %s", n);
        return out->status = LM_STATUS_DECLARED_ERROR; /* host keeps the Db open */
    }
    kill_db(s, d);
    out->status = LM_STATUS_OK;
    return out->status;
}

static lm_status db_close_force(void *ctx, uint64_t h, lm_db_close_force_outcome *out) {
    state *s = ctx;
    *out = (lm_db_close_force_outcome){0};
    db_slot *d = db_of(s, h);
    if (!d)
        return out->status =
                   fatal(&out->as.failure, "stale-handle", "closeForce: stale database handle");
    int before = s->stmts_total_finalized;
    kill_db(s, d);
    out->as.ok.value = s->stmts_total_finalized - before;
    return out->status = LM_STATUS_OK;
}

static lm_status db_exec(void *ctx, uint64_t h, lm_view sql, lm_db_exec_outcome *out) {
    state *s = ctx;
    *out = (lm_db_exec_outcome){0};
    db_slot *d = db_of(s, h);
    if (!d) {
        set_err(&out->as.declared.error, &out->owner, ERR_MISUSE, "%s", "stale database handle");
        return out->status = LM_STATUS_DECLARED_ERROR;
    }
    char *q = dup_view(sql);
    size_t used = strlen(d->log);
    if (used + strlen(q) + 2 < sizeof d->log) {
        strcat(d->log, q);
        strcat(d->log, "\n");
    }
    lm_status st = LM_STATUS_OK;
    if (!strcmp(q, "FATAL")) {
        free(q);
        return out->status = fatal(&out->as.failure, "host-fault", "host exploded");
    }
    if (!strcmp(q, "PIN-STMT")) {
        for (int i = 0; i < 32; i++)
            if (!s->stmts[i].live) {
                s->stmts[i] = (stmt_slot){1, 5, (int)(d - s->dbs), 0};
                break;
            }
    } else if (!strcmp(q, "SET-ROLLBACK-FAIL"))
        d->rollback_fails = 1;
    else if (!strcmp(q, "ROLLBACK") && d->rollback_fails) {
        set_err(&out->as.declared.error, &out->owner, ERR_IO, "%s", "rollback failed");
        st = LM_STATUS_DECLARED_ERROR;
    } else if (strstr(q, "FAIL")) {
        set_err(&out->as.declared.error, &out->owner, ERR_CONSTRAINT, "CHECK constraint failed: %s",
                q);
        st = LM_STATUS_DECLARED_ERROR;
    } else if (strstr(q, "SYNTAX")) {
        set_err(&out->as.declared.error, &out->owner, ERR_SYNTAX, "near \"%s\"", q);
        st = LM_STATUS_DECLARED_ERROR;
    } else if (strstr(q, "BUSY")) {
        set_err(&out->as.declared.error, &out->owner, ERR_BUSY, "", "");
        st = LM_STATUS_DECLARED_ERROR;
    }
    free(q);
    return out->status = st;
}

static lm_status db_log(void *ctx, uint64_t h, lm_db_log_outcome *out) {
    state *s = ctx;
    *out = (lm_db_log_outcome){0};
    db_slot *d = db_of(s, h);
    if (!d)
        return out->status = fatal(&out->as.failure, "stale-handle", "log: stale database handle");
    char *copy = strdup(d->log);
    out->as.ok.value = (lm_view){(const uint8_t *)copy, strlen(copy)};
    out->owner = (lm_owner){copy, free};
    return out->status = LM_STATUS_OK;
}

static lm_status db_live_statements(void *ctx, uint64_t h, lm_db_live_statements_outcome *out) {
    state *s = ctx;
    *out = (lm_db_live_statements_outcome){0};
    db_slot *d = db_of(s, h);
    if (!d)
        return out->status =
                   fatal(&out->as.failure, "stale-handle", "liveStatements: stale database handle");
    int n = 0;
    for (int i = 0; i < 32; i++)
        if (s->stmts[i].live && s->stmts[i].db == (int)(d - s->dbs)) n++;
    out->as.ok.value = n;
    return out->status = LM_STATUS_OK;
}

static lm_status db_echo_int(void *ctx, uint64_t h, int64_t v, lm_db_echo_int_outcome *out) {
    (void)ctx;
    (void)h;
    *out = (lm_db_echo_int_outcome){0};
    out->as.ok.value = v;
    return out->status = LM_STATUS_OK;
}
static lm_status db_echo_u64(void *ctx, uint64_t h, uint64_t v, lm_db_echo_u64_outcome *out) {
    (void)ctx;
    (void)h;
    *out = (lm_db_echo_u64_outcome){0};
    out->as.ok.value = v;
    return out->status = LM_STATUS_OK;
}
static lm_status db_max_int(void *ctx, uint64_t h, lm_db_max_int_outcome *out) {
    (void)ctx;
    (void)h;
    *out = (lm_db_max_int_outcome){0};
    out->as.ok.value = INT64_MAX;
    return out->status = LM_STATUS_OK;
}
static lm_status db_min_int(void *ctx, uint64_t h, lm_db_min_int_outcome *out) {
    (void)ctx;
    (void)h;
    *out = (lm_db_min_int_outcome){0};
    out->as.ok.value = INT64_MIN;
    return out->status = LM_STATUS_OK;
}
static lm_status db_echo_text(void *ctx, uint64_t h, lm_view v, lm_db_echo_text_outcome *out) {
    (void)ctx;
    (void)h;
    *out = (lm_db_echo_text_outcome){0};
    char *copy = malloc(v.length + 1);
    memcpy(copy, v.data, v.length);
    out->as.ok.value = (lm_view){(const uint8_t *)copy, v.length};
    out->owner = (lm_owner){copy, free};
    return out->status = LM_STATUS_OK;
}

static lm_status stmt_prepare(void *ctx, uint64_t h, lm_view sql, lm_stmt_prepare_outcome *out) {
    state *s = ctx;
    *out = (lm_stmt_prepare_outcome){0};
    db_slot *d = db_of(s, h);
    if (!d) {
        set_err(&out->as.declared.error, &out->owner, ERR_MISUSE, "%s", "stale database handle");
        return out->status = LM_STATUS_DECLARED_ERROR;
    }
    char *q = dup_view(sql);
    if (strstr(q, "SYNTAX")) {
        set_err(&out->as.declared.error, &out->owner, ERR_SYNTAX, "near \"%s\"", q);
        free(q);
        return out->status = LM_STATUS_DECLARED_ERROR;
    }
    free(q);
    for (int i = 0; i < 32; i++)
        if (!s->stmts[i].live) {
            uint32_t gen = s->stmts[i].gen + 0x1357;
            s->stmts[i] = (stmt_slot){1, gen, (int)(d - s->dbs), 0};
            out->as.ok.value = make(i, gen);
            return out->status = LM_STATUS_OK;
        }
    return out->status = fatal(&out->as.failure, "exhausted", "stmt table full");
}

static lm_status stmt_sql_text(void *ctx, uint64_t h, lm_stmt_sql_text_outcome *out) {
    state *s = ctx;
    *out = (lm_stmt_sql_text_outcome){0};
    stmt_slot *t = stmt_of(s, h);
    if (!t)
        return out->status =
                   fatal(&out->as.failure, "stale-handle", "sqlText: stale statement handle");
    char *copy = strdup("stmt");
    out->as.ok.value = (lm_view){(const uint8_t *)copy, strlen(copy)};
    out->owner = (lm_owner){copy, free};
    return out->status = LM_STATUS_OK;
}

static lm_status stmt_bind_int(void *ctx, uint64_t h, int64_t i, int64_t v,
                               lm_stmt_bind_int_outcome *out) {
    state *s = ctx;
    (void)v;
    *out = (lm_stmt_bind_int_outcome){0};
    stmt_slot *t = stmt_of(s, h);
    if (!t) {
        set_err(&out->as.declared.error, &out->owner, ERR_MISUSE, "%s", "stale statement handle");
        return out->status = LM_STATUS_DECLARED_ERROR;
    }
    if (i < 1) {
        set_err(&out->as.declared.error, &out->owner, ERR_MISUSE, "%s", "bind index out of range");
        return out->status = LM_STATUS_DECLARED_ERROR;
    }
    return out->status = LM_STATUS_OK;
}

static lm_status stmt_step(void *ctx, uint64_t h, lm_stmt_step_outcome *out) {
    state *s = ctx;
    *out = (lm_stmt_step_outcome){0};
    stmt_slot *t = stmt_of(s, h);
    if (!t) {
        set_err(&out->as.declared.error, &out->owner, ERR_MISUSE, "%s", "stale statement handle");
        return out->status = LM_STATUS_DECLARED_ERROR;
    }
    out->as.ok.value = t->stepped == 0;
    t->stepped = 1;
    return out->status = LM_STATUS_OK;
}

static lm_status stmt_finalize(void *ctx, uint64_t h, lm_stmt_finalize_outcome *out) {
    state *s = ctx;
    *out = (lm_stmt_finalize_outcome){0};
    stmt_slot *t = stmt_of(s, h);
    if (!t)
        return out->status =
                   fatal(&out->as.failure, "stale-handle", "finalize: stale statement handle");
    t->live = 0;
    s->stmts_total_finalized++;
    return out->status = LM_STATUS_OK;
}

static int two_instances(void) {
    state a, b;
    memset(&a, 0, sizeof a);
    memset(&b, 0, sizeof b);
    lm_host ha = {.context = &a,
                  .console_line = console_line,
                  .db_open = db_open,
                  .db_close = db_close,
                  .db_close_force = db_close_force,
                  .db_exec = db_exec,
                  .db_log = db_log,
                  .db_live_statements = db_live_statements,
                  .db_echo_int = db_echo_int,
                  .db_echo_u64 = db_echo_u64,
                  .db_max_int = db_max_int,
                  .db_min_int = db_min_int,
                  .db_echo_text = db_echo_text,
                  .stmt_prepare = stmt_prepare,
                  .stmt_sql_text = stmt_sql_text,
                  .stmt_bind_int = stmt_bind_int,
                  .stmt_step = stmt_step,
                  .stmt_finalize = stmt_finalize};
    lm_host hb = ha;
    hb.context = &b;
    lm_instance *ia = NULL, *ib = NULL;
    lm_failure f = {0};
    if (lm_create(&ha, &ia, &f) || lm_create(&hb, &ib, &f)) return 70;
    lm_platform_run_outcome oa = {0}, ob = {0};
    lm_status sa = platform_run(ia, &oa), sb = platform_run(ib, &ob);
    fprintf(stderr, "two instances: %u/%lld %u/%lld\n", sa, (long long)oa.as.ok.value, sb,
            (long long)ob.as.ok.value);
    lm_destroy(ia);
    lm_destroy(ib);
    return 0;
}

int main(void) {
    if (getenv("SPIKE_TWO")) return two_instances();
    state st;
    memset(&st, 0, sizeof st);
    lm_host host = {
        .context = &st,
        .console_line = console_line,
        .db_open = db_open,
        .db_close = db_close,
        .db_close_force = db_close_force,
        .db_exec = db_exec,
        .db_log = db_log,
        .db_live_statements = db_live_statements,
        .db_echo_int = db_echo_int,
        .db_echo_u64 = db_echo_u64,
        .db_max_int = db_max_int,
        .db_min_int = db_min_int,
        .db_echo_text = db_echo_text,
        .stmt_prepare = stmt_prepare,
        .stmt_sql_text = stmt_sql_text,
        .stmt_bind_int = stmt_bind_int,
        .stmt_step = stmt_step,
        .stmt_finalize = stmt_finalize,
    };
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    if (lm_create(&host, &instance, &failure) != LM_STATUS_OK) return 70;
    lm_platform_run_outcome out = {0};
    lm_status status = platform_run(instance, &out);
    if (out.owner.release) out.owner.release(out.owner.context);
    if (getenv("SPIKE_TWICE")) {
        lm_platform_run_outcome again = {0};
        lm_status s2 = platform_run(instance, &again);
        fprintf(stderr, "second entry status=%u (lifecycle=%u)\n", s2, LM_STATUS_LIFECYCLE_ERROR);
    }
    if (lm_destroy(instance) != LM_STATUS_OK) return 70;
    int leaked_db = 0, leaked_stmt = 0;
    for (int i = 0; i < 8; i++)
        leaked_db += st.dbs[i].live;
    for (int i = 0; i < 32; i++)
        leaked_stmt += st.stmts[i].live;
    if (status != LM_STATUS_OK) {
        fprintf(stderr, "fatal: %s: %s\n", out.as.failure.code ? out.as.failure.code : "?",
                out.as.failure.message ? out.as.failure.message : "?");
        fprintf(stderr, "leaks: db=%d stmt=%d\n", leaked_db, leaked_stmt);
        return 70;
    }
    fprintf(stderr, "leaks: db=%d stmt=%d\n", leaked_db, leaked_stmt);
    if ((leaked_db || leaked_stmt) && out.as.ok.value == 0) return 71;
    return (int)out.as.ok.value;
}
