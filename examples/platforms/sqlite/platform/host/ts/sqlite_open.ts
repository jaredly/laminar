// `Db.open` and `Db.close` for programs that open their own databases. Optional: a platform whose
// host owns the database leaves this file out and binds neither operation, as sqlite-repl does.
// `dbClose` reports the same `Misuse` messages as host/c/sqlite_open.c.
import { closeDatabase, connect, misuse } from './sqlite_part.js';

export function dbOpen(path: string): bigint {
    return connect(path, 'program');
}

export function dbClose(handle: bigint): null {
    const closed = closeDatabase(handle);
    if (closed === -1) return misuse('stale database handle');
    if (closed === -2) return misuse('connection in use');
    if (closed > 0) return misuse(`statements outstanding: ${closed}`);
    return null;
}
