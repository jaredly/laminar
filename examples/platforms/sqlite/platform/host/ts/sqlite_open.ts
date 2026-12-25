// `Db.open` and `Db.close` for programs that open their own databases. Optional: a platform whose
// host owns the database leaves this file out and binds neither operation, as sqlite-repl does.
// `close` reports the same `Misuse` messages as host/c/sqlite_open.c.
import { closeDatabase, connect, misuse } from './sqlite_part.js';

export function open(path: string): bigint {
    return connect(path, 'program');
}

export function close(handle: bigint): null {
    const closed = closeDatabase(handle);
    if (closed === -1) return misuse('stale database handle');
    if (closed === -2) return misuse('connection in use');
    if (closed > 0) return misuse(`statements outstanding: ${closed}`);
    return null;
}
