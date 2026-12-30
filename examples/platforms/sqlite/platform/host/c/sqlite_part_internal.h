/* Shared by the files that implement hosted operations on the SQLite part: sqlite_part.c, and
 * sqlite_open.c on a platform that binds `Db.open` and `Db.close`. Shells include sqlite_part.h
 * only. */
#ifndef SQLITE_PART_INTERNAL_H
#define SQLITE_PART_INTERNAL_H

#include "sqlite_part.h"
#include "sqlite3.h"
#include <stdlib.h>
#include <string.h>

/* ---- outcomes ----------------------------------------------------------------------------- */

/* `Db.Error` has one case, `Db`, around a `Db.Failure`. A union's tags number its cases by name. */
enum { E_DB = 1 };
/* The tags of `Db.Failure`. */
enum { E_BUSY = 1, E_CONSTRAINT = 2, E_IO = 3, E_MISUSE = 4, E_RANGE = 5, E_SYNTAX = 6 };

typedef __typeof__(((lm_sql_db_exec_outcome *)0)->as.declared.error) db_error;
typedef __typeof__(((db_error *)0)->as.c1.v0) db_failure;

/* `tag` is the `Db.Failure` case. */
lm_status sqlite_part_declare(db_error *e, lm_owner *owner, unsigned tag, const char *text);
lm_status sqlite_part_declare_f(db_error *e, lm_owner *owner, unsigned tag, const char *format,
                                ...);
/* Also keeps the message for `sqlite_part_fatal_message`. */
lm_status sqlite_part_fatal(sqlite_part *part, lm_failure *f, const char *code,
                            const char *message);
/* Maps an SQLite result code to a checked error, or to an unexpected failure. */
lm_status sqlite_part_sql_failure(sqlite_part *part, sqlite3 *db, int rc, db_error *e,
                                  lm_owner *owner, lm_failure *failure);

/* `ctx` is the operation's context, which is the part. */
#define BEGIN(out) memset((out), 0, sizeof *(out))
#define OK(out) ((out)->status = LM_STATUS_OK)
#define DECLARE(out, tag, text)                                                                    \
    ((out)->status = sqlite_part_declare(&(out)->as.declared.error, &(out)->owner, (tag), (text)))
#define MISUSE(out, text) DECLARE(out, E_MISUSE, text)
#define MISUSE_F(out, ...)                                                                         \
    ((out)->status =                                                                               \
         sqlite_part_declare_f(&(out)->as.declared.error, &(out)->owner, E_MISUSE, __VA_ARGS__))
#define FATAL(ctx, out, code, text)                                                                \
    ((out)->status = sqlite_part_fatal((ctx), &(out)->as.failure, (code), (text)))
#define SQL_FAIL(ctx, out, db, rc)                                                                 \
    ((out)->status = sqlite_part_sql_failure((ctx), (db), (rc), &(out)->as.declared.error,         \
                                             &(out)->owner, &(out)->as.failure))

/* A NUL-terminated copy; the caller frees it. */
char *sqlite_part_text(lm_view v);

/* ---- connections -------------------------------------------------------------------------- */

typedef enum { OPENED_BY_HOST, OPENED_BY_PROGRAM } db_opener;

/* Opens and configures a connection. As with `sqlite3_open_v2`, `*db` can be set on failure, to
 * read the error from; the caller closes it. */
int sqlite_part_connect(const char *path, sqlite3 **db);
/* Takes ownership of a connection and returns its handle; 0, with the connection closed, when the
 * table cannot grow. */
uint64_t sqlite_part_adopt(sqlite_part *part, sqlite3 *db, db_opener opener);

#endif
