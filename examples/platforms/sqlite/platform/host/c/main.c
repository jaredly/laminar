/* Native `sqlite` host (C). Owns process startup, the handle tables and the SQLite connection.
 *
 * Handles are `uint64`: bit 63 tag, bit 62 resource kind (0 database, 1 statement), a 30-bit
 * generation and a 32-bit table index. A slot's generation changes every time it is reused, so a
 * stale handle (a released statement, a closed database, a statement of a closed database) never
 * reaches a live object, and a handle of the wrong kind never answers as a database. A stale
 * handle is reported as a checked `Misuse` where the operation has an error channel, otherwise as
 * a distinct host failure.
 * Hosts are trusted foreign code; the handle checks catch mistakes and are not a sandbox.
 *
 * Contract shared with the ts-node adapter (the conformance corpus pins it):
 *  - error mapping: BUSY/LOCKED -> Busy; CONSTRAINT -> Constraint; MISUSE/RANGE -> Misuse;
 *    ERROR -> Syntax; NOMEM/CORRUPT/INTERNAL -> unexpected failure; anything else -> Io.
 *  - a statement is Fresh, Row, Done or Failed; binds need Fresh, `step` needs Fresh or Row,
 *    column reads need Row; `reset` returns to Fresh and keeps bindings.
 *  - column reads are strict about the storage class (see Stmt.lm); text is exact UTF-8.
 *
 * Exit status: the application's `Int` result; 70 for an unexpected failure; 71 when a run that
 * otherwise succeeded left a database or statement open. A leak is reported on stderr as
 * `leaks: db=N stmt=M` and the leaked objects are then reclaimed (SQLite rolls back any open
 * transaction when the connection closes).
 */
#include "bindings.h"
#include "sqlite3.h"
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>

#define TAG_BASE UINT64_C(0x8000000000000000)
#define KIND_STMT UINT64_C(0x4000000000000000)
#define GEN_MASK UINT32_C(0x3fffffff)

enum { E_BUSY = 1, E_CONSTRAINT = 2, E_IO = 3, E_MISUSE = 4, E_RANGE = 5, E_SYNTAX = 6 };
enum { S_FRESH = 0, S_ROW = 1, S_DONE = 2, S_FAILED = 3 };

typedef __typeof__(((lm_db_exec_outcome *)0)->as.declared.error) db_error;

typedef struct {
    sqlite3 *db;
    uint32_t gen;
    int live;
} db_slot;

typedef struct {
    sqlite3_stmt *stmt;
    uint32_t gen;
    int live;
    size_t db;
    int state;
} stmt_slot;

typedef struct {
    db_slot *dbs;
    size_t db_count;
    stmt_slot *stmts;
    size_t stmt_count;
} host_state;

/* ---- handles ------------------------------------------------------------------------------ */

static uint64_t make_handle(size_t index, uint32_t gen, uint64_t kind) {
    return TAG_BASE | kind | ((uint64_t)gen << 32) | (uint32_t)index;
}

static uint32_t next_gen(uint32_t gen) {
    gen = (gen + 1u) & GEN_MASK;
    return gen == 0 ? 1u : gen;
}

static db_slot *find_db(host_state *s, uint64_t h, size_t *index) {
    if (!(h & TAG_BASE) || (h & KIND_STMT)) return NULL;
    uint32_t idx = (uint32_t)h;
    uint32_t gen = (uint32_t)(h >> 32) & GEN_MASK;
    if (idx >= s->db_count || !s->dbs[idx].live || s->dbs[idx].gen != gen) return NULL;
    if (index) *index = idx;
    return &s->dbs[idx];
}

static stmt_slot *find_stmt(host_state *s, uint64_t h) {
    if (!(h & TAG_BASE) || !(h & KIND_STMT)) return NULL;
    uint32_t idx = (uint32_t)h;
    uint32_t gen = (uint32_t)(h >> 32) & GEN_MASK;
    if (idx >= s->stmt_count || !s->stmts[idx].live || s->stmts[idx].gen != gen) return NULL;
    return &s->stmts[idx];
}

static int alloc_db(host_state *s, sqlite3 *db, uint64_t *handle) {
    size_t i = 0;
    while (i < s->db_count && s->dbs[i].live)
        i++;
    if (i == s->db_count) {
        db_slot *grown = realloc(s->dbs, (s->db_count + 8) * sizeof *grown);
        if (!grown) return 0;
        memset(grown + s->db_count, 0, 8 * sizeof *grown);
        s->dbs = grown;
        s->db_count += 8;
    }
    s->dbs[i].db = db;
    s->dbs[i].live = 1;
    s->dbs[i].gen = next_gen(s->dbs[i].gen);
    *handle = make_handle(i, s->dbs[i].gen, 0);
    return 1;
}

static int alloc_stmt(host_state *s, sqlite3_stmt *stmt, size_t db, uint64_t *handle) {
    size_t i = 0;
    while (i < s->stmt_count && s->stmts[i].live)
        i++;
    if (i == s->stmt_count) {
        stmt_slot *grown = realloc(s->stmts, (s->stmt_count + 32) * sizeof *grown);
        if (!grown) return 0;
        memset(grown + s->stmt_count, 0, 32 * sizeof *grown);
        s->stmts = grown;
        s->stmt_count += 32;
    }
    s->stmts[i].stmt = stmt;
    s->stmts[i].live = 1;
    s->stmts[i].db = db;
    s->stmts[i].state = S_FRESH;
    s->stmts[i].gen = next_gen(s->stmts[i].gen);
    *handle = make_handle(i, s->stmts[i].gen, KIND_STMT);
    return 1;
}

static size_t live_statements(host_state *s, size_t db) {
    size_t n = 0;
    for (size_t i = 0; i < s->stmt_count; i++)
        if (s->stmts[i].live && s->stmts[i].db == db) n++;
    return n;
}

/* ---- outcomes ----------------------------------------------------------------------------- */

static lm_view own_bytes(const void *data, size_t length, lm_owner *owner) {
    uint8_t *copy = malloc(length ? length : 1);
    if (length && data) memcpy(copy, data, length);
    *owner = (lm_owner){copy, free};
    return (lm_view){copy, (uint64_t)length};
}

static lm_status declare(db_error *e, lm_owner *owner, unsigned tag, const char *text) {
    memset(e, 0, sizeof *e);
    e->tag = tag;
    if (tag == E_BUSY) {
        e->as.c1.reserved = 0;
        return LM_STATUS_DECLARED_ERROR;
    }
    lm_view v = own_bytes(text, strlen(text), owner);
    switch (tag) {
    case E_CONSTRAINT:
        e->as.c2.v0 = v;
        break;
    case E_IO:
        e->as.c3.v0 = v;
        break;
    case E_MISUSE:
        e->as.c4.v0 = v;
        break;
    case E_RANGE:
        e->as.c5.v0 = v;
        break;
    default:
        e->as.c6.v0 = v;
        break;
    }
    return LM_STATUS_DECLARED_ERROR;
}

static lm_status declare_f(db_error *e, lm_owner *owner, unsigned tag, const char *format, ...) {
    char text[256];
    va_list args;
    va_start(args, format);
    vsnprintf(text, sizeof text, format, args);
    va_end(args);
    return declare(e, owner, tag, text);
}

/* The runtime reports a host failure to `main` without its message, so the host keeps the last one
 * for the `fatal:` line (the ts-node adapter reports the message of its exception the same way). */
static char last_fatal[256];

static lm_status fatal(lm_failure *f, const char *code, const char *message) {
    snprintf(last_fatal, sizeof last_fatal, "%s", message);
    f->code = code;
    f->message = message;
    return LM_STATUS_FATAL;
}

/* Maps an SQLite result code to a checked error, or to an unexpected failure. */
static lm_status sql_failure(sqlite3 *db, int rc, db_error *e, lm_owner *owner,
                             lm_failure *failure) {
    const char *message = db ? sqlite3_errmsg(db) : sqlite3_errstr(rc);
    switch (rc & 0xff) {
    case SQLITE_BUSY:
    case SQLITE_LOCKED:
        return declare(e, owner, E_BUSY, "");
    case SQLITE_CONSTRAINT:
        return declare(e, owner, E_CONSTRAINT, message);
    case SQLITE_MISUSE:
    case SQLITE_RANGE:
        return declare(e, owner, E_MISUSE, message);
    case SQLITE_ERROR:
        return declare(e, owner, E_SYNTAX, message);
    case SQLITE_NOMEM:
    case SQLITE_CORRUPT:
    case SQLITE_INTERNAL:
        return fatal(failure, "sqlite", sqlite3_errstr(rc));
    default:
        return declare(e, owner, E_IO, message);
    }
}

#define BEGIN(out) memset((out), 0, sizeof *(out))
#define OK(out) ((out)->status = LM_STATUS_OK)
#define MISUSE(out, text)                                                                          \
    ((out)->status = declare(&(out)->as.declared.error, &(out)->owner, E_MISUSE, (text)))
#define MISUSE_F(out, ...)                                                                         \
    ((out)->status = declare_f(&(out)->as.declared.error, &(out)->owner, E_MISUSE, __VA_ARGS__))
#define DECLARE(out, tag, text)                                                                    \
    ((out)->status = declare(&(out)->as.declared.error, &(out)->owner, (tag), (text)))
#define FATAL(out, code, text) ((out)->status = fatal(&(out)->as.failure, (code), (text)))
#define SQL_FAIL(out, db, rc)                                                                      \
    ((out)->status =                                                                               \
         sql_failure((db), (rc), &(out)->as.declared.error, &(out)->owner, &(out)->as.failure))

static char *dup_view(lm_view v) {
    char *s = malloc(v.length + 1);
    if (v.length) memcpy(s, v.data, v.length);
    s[v.length] = 0;
    return s;
}

static int valid_utf8(const uint8_t *s, size_t n) {
    size_t i = 0;
    while (i < n) {
        uint8_t c = s[i];
        size_t extra;
        uint32_t min, cp;
        if (c < 0x80) {
            i++;
            continue;
        }
        if (c >= 0xc2 && c <= 0xdf) {
            extra = 1;
            min = 0x80;
            cp = c & 0x1f;
        } else if (c >= 0xe0 && c <= 0xef) {
            extra = 2;
            min = 0x800;
            cp = c & 0x0f;
        } else if (c >= 0xf0 && c <= 0xf4) {
            extra = 3;
            min = 0x10000;
            cp = c & 0x07;
        } else
            return 0;
        if (i + extra >= n) return 0;
        for (size_t k = 1; k <= extra; k++) {
            if ((s[i + k] & 0xc0) != 0x80) return 0;
            cp = (cp << 6) | (s[i + k] & 0x3f);
        }
        if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return 0;
        i += extra + 1;
    }
    return 1;
}

/* ---- console and diagnostics -------------------------------------------------------------- */

static lm_status host_line(void *ctx, lm_view text, lm_line_outcome *out) {
    (void)ctx;
    BEGIN(out);
    if (fwrite(text.data, 1, text.length, stdout) != text.length || fputc('\n', stdout) == EOF ||
        fflush(stdout) != 0) {
        out->as.declared.error.tag = 1; /* OutputFailed */
        out->as.declared.error.as.c1.reserved = 0;
        return out->status = LM_STATUS_DECLARED_ERROR;
    }
    return OK(out);
}

static lm_status host_diag_error(void *ctx, lm_view text, lm_diag_error_outcome *out) {
    (void)ctx;
    BEGIN(out);
    fwrite(text.data, 1, text.length, stderr);
    fputc('\n', stderr);
    return OK(out);
}

/* ---- Db ----------------------------------------------------------------------------------- */

static lm_status host_db_open(void *ctx, lm_view name, lm_db_open_outcome *out) {
    host_state *s = ctx;
    BEGIN(out);
    char *path = dup_view(name);
    sqlite3 *db = NULL;
    int rc = sqlite3_open_v2(path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, NULL);
    free(path);
    if (rc != SQLITE_OK) {
        lm_status status = SQL_FAIL(out, db, rc);
        if (db) sqlite3_close_v2(db);
        return status;
    }
    sqlite3_db_config(db, SQLITE_DBCONFIG_ENABLE_FKEY, 1, (int *)0);
    uint64_t handle;
    if (!alloc_db(s, db, &handle)) {
        sqlite3_close_v2(db);
        return FATAL(out, "allocation", "database table allocation failed");
    }
    out->as.ok.value = handle;
    return OK(out);
}

static lm_status host_db_close(void *ctx, uint64_t h, lm_db_close_outcome *out) {
    host_state *s = ctx;
    size_t index = 0;
    BEGIN(out);
    db_slot *d = find_db(s, h, &index);
    if (!d) return MISUSE(out, "stale database handle");
    size_t outstanding = 0;
    for (size_t i = 0; i < s->stmt_count; i++)
        if (s->stmts[i].live && s->stmts[i].db == index) {
            sqlite3_finalize(s->stmts[i].stmt);
            s->stmts[i].live = 0;
            outstanding++;
        }
    sqlite3_close_v2(d->db);
    d->db = NULL;
    d->live = 0;
    if (outstanding) return MISUSE_F(out, "statements outstanding: %zu", outstanding);
    return OK(out);
}

static lm_status host_db_exec(void *ctx, uint64_t h, lm_view sql, lm_db_exec_outcome *out) {
    host_state *s = ctx;
    BEGIN(out);
    db_slot *d = find_db(s, h, NULL);
    if (!d) return MISUSE(out, "stale database handle");
    char *text = dup_view(sql);
    int rc = sqlite3_exec(d->db, text, NULL, NULL, NULL);
    free(text);
    if (rc != SQLITE_OK) return SQL_FAIL(out, d->db, rc);
    return OK(out);
}

static lm_status host_db_changes(void *ctx, uint64_t h, lm_db_changes_outcome *out) {
    BEGIN(out);
    db_slot *d = find_db(ctx, h, NULL);
    if (!d) return FATAL(out, "stale-handle", "changes: stale database handle");
    out->as.ok.value = sqlite3_changes64(d->db);
    return OK(out);
}

static lm_status host_db_last_insert_id(void *ctx, uint64_t h, lm_db_last_insert_id_outcome *out) {
    BEGIN(out);
    db_slot *d = find_db(ctx, h, NULL);
    if (!d) return MISUSE(out, "stale database handle");
    out->as.ok.value = sqlite3_last_insert_rowid(d->db);
    return OK(out);
}

static lm_status host_db_in_transaction(void *ctx, uint64_t h, lm_db_in_transaction_outcome *out) {
    BEGIN(out);
    db_slot *d = find_db(ctx, h, NULL);
    if (!d) return FATAL(out, "stale-handle", "inTransaction: stale database handle");
    out->as.ok.value = sqlite3_get_autocommit(d->db) ? 0 : 1;
    return OK(out);
}

static lm_status host_db_live_statements(void *ctx, uint64_t h,
                                         lm_db_live_statements_outcome *out) {
    size_t index = 0;
    BEGIN(out);
    db_slot *d = find_db(ctx, h, &index);
    if (!d) return FATAL(out, "stale-handle", "liveStatements: stale database handle");
    out->as.ok.value = (int64_t)live_statements(ctx, index);
    return OK(out);
}

/* ---- Stmt --------------------------------------------------------------------------------- */

static lm_status host_stmt_prepare(void *ctx, uint64_t h, lm_view sql,
                                   lm_stmt_prepare_outcome *out) {
    host_state *s = ctx;
    size_t index = 0;
    BEGIN(out);
    db_slot *d = find_db(s, h, &index);
    if (!d) return MISUSE(out, "stale database handle");
    char *text = dup_view(sql);
    sqlite3_stmt *stmt = NULL;
    /* Text after the first statement is ignored, as on the ts-node adapter. */
    int rc = sqlite3_prepare_v3(d->db, text, -1, 0, &stmt, NULL);
    free(text);
    if (rc != SQLITE_OK) return SQL_FAIL(out, d->db, rc);
    if (!stmt) return DECLARE(out, E_SYNTAX, "no SQL statement");
    uint64_t handle;
    if (!alloc_stmt(s, stmt, index, &handle)) {
        sqlite3_finalize(stmt);
        return FATAL(out, "allocation", "statement table allocation failed");
    }
    out->as.ok.value = handle;
    return OK(out);
}

/* Binding needs a fresh statement and an index within the parameter count. Returns a message or
 * NULL. */
static const char *bind_problem(stmt_slot *t, int64_t index) {
    if (t->state != S_FRESH) return "statement must be reset before binding";
    if (index < 1 || index > sqlite3_bind_parameter_count(t->stmt))
        return "bind index out of range";
    return NULL;
}

#define BIND_PROLOGUE(out, ctx, h, index)                                                          \
    BEGIN(out);                                                                                    \
    stmt_slot *t = find_stmt((ctx), (h));                                                          \
    if (!t) return MISUSE((out), "stale statement handle");                                        \
    {                                                                                              \
        const char *problem = bind_problem(t, (index));                                            \
        if (problem) return MISUSE((out), problem);                                                \
    }                                                                                              \
    sqlite3 *db = sqlite3_db_handle(t->stmt);                                                      \
    (void)db

static lm_status host_stmt_bind_null(void *ctx, uint64_t h, int64_t i,
                                     lm_stmt_bind_null_outcome *out) {
    BIND_PROLOGUE(out, ctx, h, i);
    int rc = sqlite3_bind_null(t->stmt, (int)i);
    if (rc != SQLITE_OK) return SQL_FAIL(out, db, rc);
    return OK(out);
}

static lm_status host_stmt_bind_int(void *ctx, uint64_t h, int64_t i, int64_t v,
                                    lm_stmt_bind_int_outcome *out) {
    BIND_PROLOGUE(out, ctx, h, i);
    int rc = sqlite3_bind_int64(t->stmt, (int)i, v);
    if (rc != SQLITE_OK) return SQL_FAIL(out, db, rc);
    return OK(out);
}

static lm_status host_stmt_bind_float(void *ctx, uint64_t h, int64_t i, double v,
                                      lm_stmt_bind_float_outcome *out) {
    BIND_PROLOGUE(out, ctx, h, i);
    int rc = sqlite3_bind_double(t->stmt, (int)i, v);
    if (rc != SQLITE_OK) return SQL_FAIL(out, db, rc);
    return OK(out);
}

static lm_status host_stmt_bind_text(void *ctx, uint64_t h, int64_t i, lm_view v,
                                     lm_stmt_bind_text_outcome *out) {
    BIND_PROLOGUE(out, ctx, h, i);
    /* A NULL pointer binds NULL, and an empty view may carry one: bind a real empty string. */
    const char *text = v.length ? (const char *)v.data : "";
    int rc = sqlite3_bind_text64(t->stmt, (int)i, text, v.length, SQLITE_TRANSIENT, SQLITE_UTF8);
    if (rc != SQLITE_OK) return SQL_FAIL(out, db, rc);
    return OK(out);
}

static lm_status host_stmt_bind_blob(void *ctx, uint64_t h, int64_t i, lm_view v,
                                     lm_stmt_bind_blob_outcome *out) {
    BIND_PROLOGUE(out, ctx, h, i);
    int rc = v.length == 0
                 ? sqlite3_bind_zeroblob(t->stmt, (int)i, 0)
                 : sqlite3_bind_blob64(t->stmt, (int)i, v.data, v.length, SQLITE_TRANSIENT);
    if (rc != SQLITE_OK) return SQL_FAIL(out, db, rc);
    return OK(out);
}

static lm_status host_stmt_parameter_count(void *ctx, uint64_t h,
                                           lm_stmt_parameter_count_outcome *out) {
    BEGIN(out);
    stmt_slot *t = find_stmt(ctx, h);
    if (!t) return FATAL(out, "stale-handle", "parameterCount: stale statement handle");
    out->as.ok.value = sqlite3_bind_parameter_count(t->stmt);
    return OK(out);
}

static lm_status host_stmt_step(void *ctx, uint64_t h, lm_stmt_step_outcome *out) {
    BEGIN(out);
    stmt_slot *t = find_stmt(ctx, h);
    if (!t) return MISUSE(out, "stale statement handle");
    if (t->state == S_DONE || t->state == S_FAILED)
        return MISUSE(out, "statement is finished; reset it first");
    int rc = sqlite3_step(t->stmt);
    if (rc == SQLITE_ROW) {
        t->state = S_ROW;
        out->as.ok.value = 1;
        return OK(out);
    }
    if (rc == SQLITE_DONE) {
        t->state = S_DONE;
        out->as.ok.value = 0;
        return OK(out);
    }
    t->state = S_FAILED;
    return SQL_FAIL(out, sqlite3_db_handle(t->stmt), rc);
}

static lm_status host_stmt_column_count(void *ctx, uint64_t h, lm_stmt_column_count_outcome *out) {
    BEGIN(out);
    stmt_slot *t = find_stmt(ctx, h);
    if (!t) return FATAL(out, "stale-handle", "columnCount: stale statement handle");
    out->as.ok.value = sqlite3_column_count(t->stmt);
    return OK(out);
}

static lm_status host_stmt_column_name(void *ctx, uint64_t h, int64_t i,
                                       lm_stmt_column_name_outcome *out) {
    BEGIN(out);
    stmt_slot *t = find_stmt(ctx, h);
    if (!t) return MISUSE(out, "stale statement handle");
    if (i < 0 || i >= sqlite3_column_count(t->stmt))
        return MISUSE(out, "column index out of range");
    const char *name = sqlite3_column_name(t->stmt, (int)i);
    if (!name) return FATAL(out, "allocation", "column name allocation failed");
    out->as.ok.value = own_bytes(name, strlen(name), &out->owner);
    return OK(out);
}

/* The common checks of every column read: a live statement, a current row and an index. */
#define COLUMN_PROLOGUE(out, ctx, h, i)                                                            \
    BEGIN(out);                                                                                    \
    stmt_slot *t = find_stmt((ctx), (h));                                                          \
    if (!t) return MISUSE((out), "stale statement handle");                                        \
    if (t->state != S_ROW) return MISUSE((out), "no current row");                                 \
    if ((i) < 0 || (i) >= sqlite3_column_count(t->stmt))                                           \
    return MISUSE((out), "column index out of range")

static lm_status host_stmt_column_type(void *ctx, uint64_t h, int64_t i,
                                       lm_stmt_column_type_outcome *out) {
    COLUMN_PROLOGUE(out, ctx, h, i);
    out->as.ok.value = sqlite3_column_type(t->stmt, (int)i);
    return OK(out);
}

static lm_status host_stmt_column_int(void *ctx, uint64_t h, int64_t i,
                                      lm_stmt_column_int_outcome *out) {
    COLUMN_PROLOGUE(out, ctx, h, i);
    if (sqlite3_column_type(t->stmt, (int)i) != SQLITE_INTEGER)
        return MISUSE_F(out, "column %lld is not an integer", (long long)i);
    out->as.ok.value = sqlite3_column_int64(t->stmt, (int)i);
    return OK(out);
}

static lm_status host_stmt_column_float(void *ctx, uint64_t h, int64_t i,
                                        lm_stmt_column_float_outcome *out) {
    COLUMN_PROLOGUE(out, ctx, h, i);
    int type = sqlite3_column_type(t->stmt, (int)i);
    if (type != SQLITE_FLOAT && type != SQLITE_INTEGER)
        return MISUSE_F(out, "column %lld is not a float", (long long)i);
    out->as.ok.value = sqlite3_column_double(t->stmt, (int)i);
    return OK(out);
}

static lm_status host_stmt_column_text(void *ctx, uint64_t h, int64_t i,
                                       lm_stmt_column_text_outcome *out) {
    COLUMN_PROLOGUE(out, ctx, h, i);
    int type = sqlite3_column_type(t->stmt, (int)i);
    if (type == SQLITE_INTEGER) {
        /* Formatted here rather than by `sqlite3_column_text`, which would change the value's
         * reported type for later reads of the same column. */
        char digits[32];
        snprintf(digits, sizeof digits, "%lld", (long long)sqlite3_column_int64(t->stmt, (int)i));
        out->as.ok.value = own_bytes(digits, strlen(digits), &out->owner);
        return OK(out);
    }
    if (type != SQLITE_TEXT) return MISUSE_F(out, "column %lld is not text", (long long)i);
    const uint8_t *text = sqlite3_column_text(t->stmt, (int)i);
    size_t length = (size_t)sqlite3_column_bytes(t->stmt, (int)i);
    if (!valid_utf8(text, length)) return DECLARE(out, E_RANGE, "text is not valid UTF-8");
    out->as.ok.value = own_bytes(text, length, &out->owner);
    return OK(out);
}

static lm_status host_stmt_column_blob(void *ctx, uint64_t h, int64_t i,
                                       lm_stmt_column_blob_outcome *out) {
    COLUMN_PROLOGUE(out, ctx, h, i);
    if (sqlite3_column_type(t->stmt, (int)i) != SQLITE_BLOB)
        return MISUSE_F(out, "column %lld is not a blob", (long long)i);
    const void *bytes = sqlite3_column_blob(t->stmt, (int)i);
    size_t length = (size_t)sqlite3_column_bytes(t->stmt, (int)i);
    out->as.ok.value = own_bytes(bytes, length, &out->owner);
    return OK(out);
}

static lm_status host_stmt_reset(void *ctx, uint64_t h, lm_stmt_reset_outcome *out) {
    BEGIN(out);
    stmt_slot *t = find_stmt(ctx, h);
    if (!t) return FATAL(out, "stale-handle", "reset: stale statement handle");
    /* The result repeats the error of the last step, which `step` already reported. */
    sqlite3_reset(t->stmt);
    t->state = S_FRESH;
    return OK(out);
}

static lm_status host_stmt_finalize(void *ctx, uint64_t h, lm_stmt_finalize_outcome *out) {
    BEGIN(out);
    stmt_slot *t = find_stmt(ctx, h);
    if (!t) return FATAL(out, "stale-handle", "finalize: stale statement handle");
    sqlite3_finalize(t->stmt);
    t->stmt = NULL;
    t->live = 0;
    return OK(out);
}

/* ---- startup ------------------------------------------------------------------------------ */

int main(int argc, char **argv) {
    host_state st;
    memset(&st, 0, sizeof st);
    lm_host host = {
        .context = &st,
        .host_line = host_line,
        .host_diag_error = host_diag_error,
        .host_db_open = host_db_open,
        .host_db_close = host_db_close,
        .host_db_exec = host_db_exec,
        .host_db_changes = host_db_changes,
        .host_db_last_insert_id = host_db_last_insert_id,
        .host_db_in_transaction = host_db_in_transaction,
        .host_db_live_statements = host_db_live_statements,
        .host_stmt_prepare = host_stmt_prepare,
        .host_stmt_bind_null = host_stmt_bind_null,
        .host_stmt_bind_int = host_stmt_bind_int,
        .host_stmt_bind_float = host_stmt_bind_float,
        .host_stmt_bind_text = host_stmt_bind_text,
        .host_stmt_bind_blob = host_stmt_bind_blob,
        .host_stmt_parameter_count = host_stmt_parameter_count,
        .host_stmt_step = host_stmt_step,
        .host_stmt_column_count = host_stmt_column_count,
        .host_stmt_column_name = host_stmt_column_name,
        .host_stmt_column_type = host_stmt_column_type,
        .host_stmt_column_int = host_stmt_column_int,
        .host_stmt_column_float = host_stmt_column_float,
        .host_stmt_column_text = host_stmt_column_text,
        .host_stmt_column_blob = host_stmt_column_blob,
        .host_stmt_reset = host_stmt_reset,
        .host_stmt_finalize = host_stmt_finalize,
    };
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    if (lm_create(&host, &instance, &failure) != LM_STATUS_OK) {
        fprintf(stderr, "fatal: %s: %s\n", failure.code ? failure.code : "?",
                failure.message ? failure.message : "?");
        return 70;
    }
    const char *target = argc > 1 ? argv[1] : ":memory:";
    lm_run_args args = {.a0 = {(const uint8_t *)target, (uint64_t)strlen(target)}};
    lm_run_outcome out = {0};
    lm_status status = app_run(instance, &args, &out);
    if (out.owner.release) out.owner.release(out.owner.context);
    int destroyed = lm_destroy(instance) == LM_STATUS_OK;

    size_t leaked_db = 0, leaked_stmt = 0;
    for (size_t i = 0; i < st.db_count; i++)
        leaked_db += st.dbs[i].live ? 1u : 0u;
    for (size_t i = 0; i < st.stmt_count; i++)
        leaked_stmt += st.stmts[i].live ? 1u : 0u;
    if (status != LM_STATUS_OK) {
        if (last_fatal[0])
            fprintf(stderr, "fatal: %s\n", last_fatal);
        else
            fprintf(stderr, "fatal: %s: %s\n", out.as.failure.code ? out.as.failure.code : "?",
                    out.as.failure.message ? out.as.failure.message : "?");
    }
    if (leaked_db || leaked_stmt)
        fprintf(stderr, "leaks: db=%zu stmt=%zu\n", leaked_db, leaked_stmt);
    /* Reclaim what a trap or a dishonest declaration left behind; closing rolls back. */
    for (size_t i = 0; i < st.stmt_count; i++)
        if (st.stmts[i].live) sqlite3_finalize(st.stmts[i].stmt);
    for (size_t i = 0; i < st.db_count; i++)
        if (st.dbs[i].live) sqlite3_close_v2(st.dbs[i].db);
    free(st.stmts);
    free(st.dbs);
    if (status != LM_STATUS_OK || !destroyed) return 70;
    if ((leaked_db || leaked_stmt) && out.as.ok.value == 0) return 71;
    return (int)out.as.ok.value;
}
