/* `Db.open` and `Db.close`: see sqlite_open.h. A database opened here belongs to the program, so
 * `sqlite_part_entry_end` closes it when the entry did not. */
#include "sqlite_open.h"
#include "sqlite_part_internal.h"

static lm_status host_db_open(void *ctx, lm_view name, lm_db_open_outcome *out) {
    BEGIN(out);
    char *path = sqlite_part_text(name);
    sqlite3 *db = NULL;
    int rc = sqlite_part_connect(path, &db);
    free(path);
    if (rc != SQLITE_OK) {
        lm_status status = SQL_FAIL(ctx, out, db, rc);
        sqlite3_close_v2(db);
        return status;
    }
    uint64_t handle = sqlite_part_adopt(ctx, db, OPENED_BY_PROGRAM);
    if (!handle) return FATAL(ctx, out, "allocation", "database table allocation failed");
    out->as.ok.value = handle;
    return OK(out);
}

static lm_status host_db_close(void *ctx, uint64_t h, lm_db_close_outcome *out) {
    BEGIN(out);
    long outstanding = sqlite_part_close(ctx, h);
    if (outstanding == SQLITE_PART_STALE) return MISUSE(out, "stale database handle");
    if (outstanding == SQLITE_PART_IN_USE) return MISUSE(out, "connection in use");
    if (outstanding) return MISUSE_F(out, "statements outstanding: %ld", outstanding);
    return OK(out);
}

/* ---- binding ------------------------------------------------------------------------------ */

void sqlite_open_bind(lm_host *host) {
    host->host_db_open = host_db_open;
    host->host_db_close = host_db_close;
}
