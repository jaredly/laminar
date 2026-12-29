/* `Db.open` and `Db.close` for programs that open their own databases. Optional: a platform whose
 * host owns the database leaves these two files out and binds neither operation. */
#ifndef SQLITE_OPEN_H
#define SQLITE_OPEN_H

#include "./laminar_generated/bindings.h"

/* Adds the two operations to a table already bound with `sqlite_part_bind`. */
void sqlite_open_bind(lm_host *host);

#endif
