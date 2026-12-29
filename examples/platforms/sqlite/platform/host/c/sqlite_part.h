/* The SQLite part (C): the hosted operations of `Db` and `Stmt`, except `Db.open` and `Db.close`,
 * and the lifecycle a shell drives them with. The shell is the rest of the host: it owns `main`,
 * the entries, what is printed and the exit status.
 *
 *     create, bind, { [lend] enter [unlend] entry_end }*, destroy
 *
 * One part serves one entry at a time; a host with concurrent entries creates one part for each.
 *
 * Handles are `uint64`: bit 63 tag, bit 62 resource kind (0 database, 1 statement), a 30-bit
 * generation and a 32-bit table index. A slot's generation changes every time it is reused, so a
 * stale handle (a released statement, a closed database, a statement of a closed database) never
 * reaches a live object, and a handle of the wrong kind never answers as a database. A stale
 * handle is reported as a checked `Misuse` where the operation has an error channel, otherwise as
 * a distinct host failure.
 * Hosts are trusted foreign code; the handle checks catch mistakes and are not a sandbox.
 */
#ifndef SQLITE_PART_H
#define SQLITE_PART_H

#include "./laminar_generated/bindings.h"
#include <stddef.h>
#include <stdint.h>

#define SQLITE_PART_STMT_BIT UINT64_C(0x4000000000000000)

typedef struct sqlite_part sqlite_part;

/* NULL when out of memory. */
sqlite_part *sqlite_part_create(void);
/* Closes whatever is still open and frees the part. Accepts NULL. */
void sqlite_part_destroy(sqlite_part *part);
/* Fills in `host->context` and the part's own operations. The part owns `context`: operations the
 * shell adds to the table must not rely on it. */
void sqlite_part_bind(sqlite_part *part, lm_host *host);

/* ---- databases the host owns -------------------------------------------------------------- */

enum { SQLITE_PART_STALE = -1, SQLITE_PART_IN_USE = -2 };

/* Opens `path` and returns a handle to lend to entries; 0 on failure, reported on stderr. */
uint64_t sqlite_part_open(sqlite_part *part, const char *path);
/* Closes a database, finalizing the statements still live on it, and returns how many there were;
 * SQLITE_PART_STALE when the handle is not a live database, SQLITE_PART_IN_USE when it is lent. */
long sqlite_part_close(sqlite_part *part, uint64_t db);
/* Marks a database as held by an entry: 0, SQLITE_PART_STALE or SQLITE_PART_IN_USE. */
int sqlite_part_lend(sqlite_part *part, uint64_t db);
void sqlite_part_unlend(sqlite_part *part, uint64_t db);

/* ---- entries ------------------------------------------------------------------------------ */

typedef struct {
    size_t dbs, stmts;
} sqlite_part_live;

/* What is open now, whoever opened it. */
sqlite_part_live sqlite_part_count(const sqlite_part *part);

/* The message of the host failure that ended the current entry, or NULL. The runtime reports such
 * a failure without its message. Valid until `sqlite_part_entry_end`. */
const char *sqlite_part_fatal_message(const sqlite_part *part);

/* Reclaims what the entry left behind and returns how much that was: every live statement, and
 * every database the program opened (SQLite rolls back its open transaction). Databases the host
 * opened stay open; after a failed entry their open transaction is rolled back and they are no
 * longer lent, because a trap runs no Laminar cleanup.
 *
 * Call it once for each entry that ran, and never for one refused with
 * `LM_STATUS_LIFECYCLE_ERROR`: that would reclaim the statements of the entry still running. */
sqlite_part_live sqlite_part_entry_end(sqlite_part *part, int failed);

#endif
