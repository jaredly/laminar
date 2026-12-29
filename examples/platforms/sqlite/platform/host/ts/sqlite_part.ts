// The SQLite part (ts-node): the hosted operations of `Db` and `Stmt` that every SQLite platform
// binds, and the lifecycle a shell drives them with. It mirrors host/c/sqlite_part.h, which states
// the lifecycle and the handle scheme; the shell (host.ts and driver.ts) owns startup, the entries,
// the platform's other operations, what is printed and the exit status.
//
//     loadSqlite, { [lend] enter [unlend] entryEnd }*, destroy
//
// The state is module-level: one module is one instance, so one part serves one entry at a time.
//
// Handles are bigints: bit 63 tag, bit 62 resource kind (0 database, 1 statement), a 30-bit
// generation and a 32-bit table index. A slot's generation changes each time the slot is reused,
// so a stale handle never reaches a live object, and a handle of the wrong kind never answers as a
// database. A stale handle is a checked `Misuse` where the operation has an error channel.
//
// The part runs on Node's built-in `node:sqlite` (Node 24 or newer; the module is experimental and
// its warning is suppressed so stderr stays comparable with the C adapter). This file is written to
// be copied unchanged into other platforms that use the same part.
//
// ts-node specifics (platform-author guide, "64-bit integers on ts-node"): Laminar's `Int` is a
// JavaScript number here, so an integer the database holds outside +/-(2^53 - 1) cannot be
// returned as `Int`. `columnInt`, `lastInsertId` and the checked `Range` error report that;
// `columnText` on an integer column and `bindText` into an integer-affinity column carry exact
// 64-bit values as text instead.
import { LaminarThrow, Vector } from '../../laminar_generated/program.js';

declare const process: {
    versions: { node: string };
    emitWarning: (...args: unknown[]) => void;
    getBuiltinModule(name: string): unknown;
};

// ---- node:sqlite, described just enough for strict TypeScript without Node's type packages ----

type Row = unknown[];
type RowIterator = { next(): { done: boolean; value: Row | null }; return?(): unknown };
type Statement = {
    setReadBigInts(enabled: boolean): void;
    setReturnArrays(enabled: boolean): void;
    iterate(...params: unknown[]): RowIterator;
    columns(): { name: string }[];
    sourceSQL: string;
};
type Database = {
    exec(sql: string): void;
    prepare(sql: string): Statement;
    close(): void;
    readonly isTransaction: boolean;
};
type SqliteModule = { DatabaseSync: new (path: string) => Database };

let sqlite: SqliteModule | undefined;

/** Loads `node:sqlite` once, without the experimental-feature warning. Fails early and clearly. */
export function loadSqlite(): SqliteModule {
    if (sqlite) return sqlite;
    const major = Number(process.versions.node.split('.')[0]);
    if (!(major >= 24))
        throw Error(
            `the sqlite ts-node adapter needs Node 24 or newer (this is ${process.versions.node})`,
        );
    const original = process.emitWarning;
    process.emitWarning = (warning: unknown, ...rest: unknown[]) => {
        const text =
            typeof warning === 'string'
                ? warning
                : String((warning as { message?: string })?.message);
        if (text.includes('SQLite')) return;
        original.call(process, warning, ...rest);
    };
    try {
        const loaded = process.getBuiltinModule('node:sqlite') as SqliteModule | undefined;
        if (!loaded)
            throw Error('the sqlite ts-node adapter needs node:sqlite, which this Node lacks');
        sqlite = loaded;
    } finally {
        process.emitWarning = original;
    }
    return sqlite;
}

// ---- handles -------------------------------------------------------------------------------

const TAG = 1n << 63n;
const KIND_STMT = 1n << 62n;
const GEN_MASK = 0x3fffffffn;
const FRESH = 0;
const ROW = 1;
const DONE = 2;
const FAILED = 3;

/** Who opened a database: the host, which lends it to entries, or the program. */
type Opener = 'host' | 'program';

type DbSlot = {
    gen: bigint;
    db: Database;
    live: boolean;
    /** True while an entry holds the connection (a borrow in progress). */
    lent: boolean;
    opener: Opener;
    changes?: Statement;
    rowid?: Statement;
    /**
     * Statement objects that compiled to nothing, kept until the database closes. node:sqlite
     * (24.14) never removes one from the connection's list when it is garbage collected, and
     * `close` then crashes on the freed object.
     */
    empty: Statement[];
};
type StmtSlot = {
    gen: bigint;
    live: boolean;
    db: number;
    st: Statement;
    names: (string | null)[];
    bound: Map<number, unknown>;
    state: number;
    iterator: RowIterator | undefined;
    row: Row | undefined;
};

const dbs: DbSlot[] = [];
const stmts: StmtSlot[] = [];
const generations = { db: 0n, stmt: 0n };

const makeHandle = (index: number, gen: bigint, kind: bigint = 0n): bigint =>
    TAG | kind | (gen << 32n) | BigInt(index);
const nextGeneration = (counter: 'db' | 'stmt'): bigint => {
    generations[counter] = (generations[counter] + 1n) & GEN_MASK || 1n;
    return generations[counter];
};
/** Splits a handle into [index, generation, kind]; a value without the tag bit is no handle. */
const split = (handle: bigint): [number, bigint, bigint] | undefined =>
    typeof handle !== 'bigint' || (handle & TAG) === 0n
        ? undefined
        : [Number(handle & 0xffffffffn), (handle >> 32n) & GEN_MASK, handle & KIND_STMT];
const findDb = (handle: bigint): [number, DbSlot] | undefined => {
    const parts = split(handle);
    const slot = parts && parts[2] === 0n && dbs[parts[0]];
    return parts && slot && slot.live && slot.gen === parts[1] ? [parts[0], slot] : undefined;
};
const findStmt = (handle: bigint): StmtSlot | undefined => {
    const parts = split(handle);
    const slot = parts && parts[2] === KIND_STMT && stmts[parts[0]];
    return parts && slot && slot.live && slot.gen === parts[1] ? slot : undefined;
};

// ---- errors --------------------------------------------------------------------------------

/**
 * Throws `Db.Error`: its one case `Db` around the `Db.Failure` case `tag`. The payload is an
 * ordinary union value, which has no `items` when the case has no payload (`Busy`).
 */
const raise = (tag: string, ...items: unknown[]): never => {
    const failure = items.length > 0 ? { tag, items } : { tag };
    throw new LaminarThrow({ tag: 'Db', items: [failure] });
};
export const misuse = (message: string): never => raise('Misuse', message);
const fatal = (message: string): never => {
    throw new Error(message);
};

/** The SQLite primary result codes the mapping distinguishes. */
const SQLITE = {
    ERROR: 1,
    INTERNAL: 2,
    BUSY: 5,
    LOCKED: 6,
    NOMEM: 7,
    CORRUPT: 11,
    CONSTRAINT: 19,
    MISUSE: 21,
    RANGE: 25,
};

/** Maps an error from `node:sqlite` as the C adapter maps a result code. */
function failure(error: unknown): never {
    const e = error as { code?: string; errcode?: number; message?: string };
    if (e.code !== 'ERR_SQLITE_ERROR' || typeof e.errcode !== 'number') throw error;
    const message = String(e.message);
    switch (e.errcode & 0xff) {
        case SQLITE.BUSY:
        case SQLITE.LOCKED:
            return raise('Busy');
        case SQLITE.CONSTRAINT:
            return raise('Constraint', message);
        case SQLITE.MISUSE:
        case SQLITE.RANGE:
            return raise('Misuse', message);
        case SQLITE.ERROR:
            return raise('Syntax', message);
        case SQLITE.NOMEM:
        case SQLITE.CORRUPT:
        case SQLITE.INTERNAL:
            return fatal(`sqlite: ${message}`);
        default:
            return raise('Io', message);
    }
}

/** Runs a node:sqlite call, mapping its errors. */
function guarded<T>(call: () => T): T {
    try {
        return call();
    } catch (error) {
        return failure(error);
    }
}

// ---- parameters ----------------------------------------------------------------------------

/**
 * The statement's parameters as `sqlite3_bind_parameter_name` reports them, one entry per index
 * (`null` for a plain `?` and for the unused slots below a `?NNN`). `node:sqlite` exposes neither
 * the count nor the names, so this scans the SQL text, skipping comments and quoted text, and
 * numbers `?`, `?NNN`, `:name`, `@name` and `$name` the way SQLite does. The conformance corpus
 * compares the count with the C adapter's real answer on the shapes it lists; Tcl-style
 * `$name(index)` and `$a::b` tokens are not modelled.
 */
export function scanParameters(sql: string): (string | null)[] {
    const names: (string | null)[] = [];
    const word = /[A-Za-z0-9_$\u0080-\uffff]/;
    const slot = (index: number, name: string | null): void => {
        while (names.length < index) names.push(null);
        if (name !== null) names[index - 1] = name;
    };
    for (let i = 0; i < sql.length;) {
        const c = sql[i]!;
        const next = sql[i + 1];
        if (c === '-' && next === '-') {
            while (i < sql.length && sql[i] !== '\n') i++;
        } else if (c === '/' && next === '*') {
            const end = sql.indexOf('*/', i + 2);
            i = end < 0 ? sql.length : end + 2;
        } else if (c === "'" || c === '"' || c === '`') {
            i++;
            while (i < sql.length) {
                if (sql[i] === c) {
                    if (sql[i + 1] === c) i += 2;
                    else break;
                } else i++;
            }
            i++;
        } else if (c === '[') {
            const end = sql.indexOf(']', i + 1);
            i = end < 0 ? sql.length : end + 1;
        } else if (c === '?') {
            let j = i + 1;
            while (j < sql.length && sql[j]! >= '0' && sql[j]! <= '9') j++;
            if (j > i + 1) slot(Number(sql.slice(i + 1, j)), sql.slice(i, j));
            else slot(names.length + 1, null);
            i = j;
        } else if (c === ':' || c === '@' || c === '$') {
            let j = i + 1;
            while (j < sql.length && word.test(sql[j]!)) j++;
            const name = sql.slice(i, j);
            if (j > i + 1 && !names.includes(name)) slot(names.length + 1, name);
            i = j;
        } else i++;
    }
    return names;
}

/** What `iterate` receives: named parameters as one object first, then the plain ones in order. */
function bindingArguments(s: StmtSlot): unknown[] {
    const named: Record<string, unknown> = {};
    const plain: unknown[] = [];
    let hasNamed = false;
    s.names.forEach((name, at) => {
        const value = s.bound.has(at + 1) ? s.bound.get(at + 1) : null;
        if (name === null) plain.push(value);
        else {
            named[name] = value;
            hasNamed = true;
        }
    });
    return hasNamed ? [named, ...plain] : plain;
}

// ---- Db ------------------------------------------------------------------------------------

/** Connects to `path` and returns a handle for it. A failure is mapped as the other operations are. */
export function connect(path: string, opener: Opener): bigint {
    const { DatabaseSync } = loadSqlite();
    const db = guarded(() => new DatabaseSync(path));
    let index = dbs.findIndex((slot) => !slot.live);
    const slot: DbSlot = {
        gen: nextGeneration('db'),
        db,
        live: true,
        lent: false,
        opener,
        empty: [],
    };
    if (index < 0) index = dbs.push(slot) - 1;
    else dbs[index] = slot;
    return makeHandle(index, slot.gen);
}

/** Host-side: opens `path` and returns the handle the host lends to entries. */
export const openDatabase = (path: string): bigint => connect(path, 'host');

/** Drops a statement's iterator (which resets it) and marks it released. */
function release(s: StmtSlot): void {
    stopIterator(s);
    s.live = false;
}

function stopIterator(s: StmtSlot): void {
    const iterator = s.iterator;
    s.iterator = undefined;
    s.row = undefined;
    try {
        iterator?.return?.();
    } catch {
        // resetting a statement that already failed reports that failure again; ignore it
    }
}

export function dbExec(handle: bigint, sql: string): null {
    const found = findDb(handle);
    if (!found) return misuse('stale database handle');
    guarded(() => found[1].db.exec(sql));
    return null;
}

const SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const inSafeRange = (value: bigint): boolean => value <= SAFE && value >= -SAFE;

function scalar(slot: DbSlot, which: 'changes' | 'rowid'): bigint {
    const cached = which === 'changes' ? slot.changes : slot.rowid;
    const statement =
        cached ??
        guarded(() => {
            const made = slot.db.prepare(
                which === 'changes' ? 'SELECT changes()' : 'SELECT last_insert_rowid()',
            );
            made.setReadBigInts(true);
            made.setReturnArrays(true);
            return made;
        });
    if (which === 'changes') slot.changes = statement;
    else slot.rowid = statement;
    const iterator = guarded(() => statement.iterate());
    const row = guarded(() => iterator.next());
    iterator.return?.();
    return row.value![0] as bigint;
}

export function dbChanges(handle: bigint): number {
    const found = findDb(handle);
    if (!found) return fatal('changes: stale database handle');
    return Number(scalar(found[1], 'changes'));
}

export function dbLastInsertId(handle: bigint): number {
    const found = findDb(handle);
    if (!found) return misuse('stale database handle') as never;
    const value = scalar(found[1], 'rowid');
    if (!inSafeRange(value)) return raise('Range', `integer out of the safe range: ${value}`);
    return Number(value);
}

export function dbInTransaction(handle: bigint): boolean {
    const found = findDb(handle);
    if (!found) return fatal('inTransaction: stale database handle');
    return found[1].db.isTransaction;
}

export function dbLiveStatements(handle: bigint): number {
    const found = findDb(handle);
    if (!found) return fatal('liveStatements: stale database handle');
    return stmts.filter((s) => s.live && s.db === found[0]).length;
}

// ---- Stmt ----------------------------------------------------------------------------------

export function stmtPrepareRaw(handle: bigint, sql: string): bigint {
    const found = findDb(handle);
    if (!found) return misuse('stale database handle') as never;
    // Text after the first statement is ignored, as on the C adapter. Whitespace or comments
    // alone compile to no statement, which the C adapter reports as the same `Syntax` error.
    // Newer releases of node:sqlite refuse such text, and older ones return an already-finalized
    // statement object.
    const st = guarded(() => {
        try {
            return found[1].db.prepare(sql);
        } catch (error) {
            if ((error as { code?: string }).code === 'ERR_INVALID_ARG_VALUE')
                return raise('Syntax', 'no SQL statement') as never;
            throw error;
        }
    });
    try {
        st.columns();
    } catch (error) {
        if ((error as { code?: string }).code === 'ERR_INVALID_STATE') {
            found[1].empty.push(st);
            return raise('Syntax', 'no SQL statement');
        }
        throw error;
    }
    st.setReadBigInts(true);
    st.setReturnArrays(true);
    const slot: StmtSlot = {
        gen: nextGeneration('stmt'),
        live: true,
        db: found[0],
        st,
        names: scanParameters(st.sourceSQL),
        bound: new Map(),
        state: FRESH,
        iterator: undefined,
        row: undefined,
    };
    let index = stmts.findIndex((s) => !s.live);
    if (index < 0) index = stmts.push(slot) - 1;
    else stmts[index] = slot;
    return makeHandle(index, slot.gen, KIND_STMT);
}

function bindable(handle: bigint, index: number): StmtSlot {
    const s = findStmt(handle);
    if (!s) return misuse('stale statement handle');
    if (s.state !== FRESH) return misuse('statement must be reset before binding');
    if (index < 1 || index > s.names.length) return misuse('bind index out of range');
    return s;
}

function bind(handle: bigint, index: number, value: unknown): null {
    const s = bindable(handle, index);
    s.bound.set(index, value);
    return null;
}

export const stmtBindNull = (handle: bigint, index: number): null => bind(handle, index, null);
export const stmtBindInt = (handle: bigint, index: number, value: number): null =>
    bind(handle, index, BigInt(value));
export const stmtBindFloat = (handle: bigint, index: number, value: number): null =>
    bind(handle, index, value);
export const stmtBindText = (handle: bigint, index: number, value: string): null =>
    bind(handle, index, value);
export function stmtBindBlob(handle: bigint, index: number, value: Vector<number>): null {
    return bind(handle, index, Uint8Array.from(value.items.map(Number)));
}

export function stmtParameterCount(handle: bigint): number {
    const s = findStmt(handle);
    if (!s) return fatal('parameterCount: stale statement handle');
    return s.names.length;
}

export function stmtStep(handle: bigint): boolean {
    const s = findStmt(handle);
    if (!s) return misuse('stale statement handle') as never;
    if (s.state === DONE || s.state === FAILED)
        return misuse('statement is finished; reset it first') as never;
    try {
        s.iterator ??= s.st.iterate(...bindingArguments(s));
        const next = s.iterator.next();
        if (next.done) {
            s.state = DONE;
            s.row = undefined;
            return false;
        }
        s.state = ROW;
        s.row = next.value as Row;
        return true;
    } catch (error) {
        s.state = FAILED;
        s.row = undefined;
        return failure(error);
    }
}

export function stmtColumnCount(handle: bigint): number {
    const s = findStmt(handle);
    if (!s) return fatal('columnCount: stale statement handle');
    return s.st.columns().length;
}

export function stmtColumnName(handle: bigint, index: number): string {
    const s = findStmt(handle);
    if (!s) return misuse('stale statement handle');
    const columns = s.st.columns();
    if (index < 0 || index >= columns.length) return misuse('column index out of range');
    return columns[index]!.name;
}

/** The current row's value, after the checks every column read makes. */
function cell(handle: bigint, index: number): unknown {
    const s = findStmt(handle);
    if (!s) return misuse('stale statement handle');
    if (s.state !== ROW || !s.row) return misuse('no current row');
    if (index < 0 || index >= s.row.length) return misuse('column index out of range');
    return s.row[index];
}

/** SQLite's storage class codes: 1 integer, 2 float, 3 text, 4 blob, 5 null. */
function storageClass(value: unknown): number {
    if (typeof value === 'bigint') return 1;
    if (typeof value === 'number') return 2;
    if (typeof value === 'string') return 3;
    if (value instanceof Uint8Array) return 4;
    return 5;
}

export const stmtColumnType = (handle: bigint, index: number): number =>
    storageClass(cell(handle, index));

export function stmtColumnInt(handle: bigint, index: number): number {
    const value = cell(handle, index);
    if (typeof value !== 'bigint') return misuse(`column ${index} is not an integer`);
    if (!inSafeRange(value)) return raise('Range', `integer out of the safe range: ${value}`);
    return Number(value);
}

export function stmtColumnFloat(handle: bigint, index: number): number {
    const value = cell(handle, index);
    if (typeof value === 'bigint') return Number(value);
    if (typeof value !== 'number') return misuse(`column ${index} is not a float`);
    return value;
}

export function stmtColumnText(handle: bigint, index: number): string {
    const value = cell(handle, index);
    if (typeof value === 'bigint') return value.toString();
    if (typeof value !== 'string') return misuse(`column ${index} is not text`);
    return value;
}

export function stmtColumnBlob(handle: bigint, index: number): Vector<number> {
    const value = cell(handle, index);
    if (!(value instanceof Uint8Array)) return misuse(`column ${index} is not a blob`);
    return new Vector(Array.from(value));
}

export function stmtReset(handle: bigint): null {
    const s = findStmt(handle);
    if (!s) return fatal('reset: stale statement handle');
    stopIterator(s);
    s.state = FRESH;
    return null;
}

export function stmtFinalize(handle: bigint): null {
    const s = findStmt(handle);
    if (!s) return fatal('finalize: stale statement handle');
    release(s);
    return null;
}

// ---- lifecycle -----------------------------------------------------------------------------

/**
 * Closes the connection, finalizing any statement still live on it, and returns how many there
 * were. Returns -1 for a handle that is not a live database (stale, foreign or of the wrong kind)
 * and -2 while an entry holds it.
 */
export function closeDatabase(handle: bigint): number {
    const found = findDb(handle);
    if (!found) return -1;
    const [index, slot] = found;
    if (slot.lent) return -2;
    let outstanding = 0;
    for (const s of stmts)
        if (s.live && s.db === index) {
            release(s);
            outstanding++;
        }
    slot.live = false;
    try {
        slot.db.close();
    } catch {
        // already unusable; the handle is released either way
    }
    return outstanding;
}

/** Host-side: marks the connection lent to one entry, unless it is stale or already lent. */
export function lend(handle: bigint): 'ok' | 'stale' | 'in-use' {
    const found = findDb(handle);
    if (!found) return 'stale';
    if (found[1].lent) return 'in-use';
    found[1].lent = true;
    return 'ok';
}

/** Host-side: the entry returned (or failed); the connection can be lent again. */
export function unlend(handle: bigint): void {
    const found = findDb(handle);
    if (found) found[1].lent = false;
}

/**
 * Reclaims what an entry left behind and returns how much: every live statement, and every
 * database the program opened (closing rolls back its open transaction). Statements go first: a
 * statement still reading would keep its connection's transaction open. Databases the host opened
 * stay open; after a failed entry their open transaction is rolled back and they are no longer
 * lent, because a trap runs no cleanup.
 *
 * Call it once for each entry that ran, and never for one refused with a lifecycle error: that
 * would reclaim the statements of the entry still running. It does not throw: a close or finalize
 * that fails is ignored, since the handle is released either way.
 */
export function entryEnd(failed: boolean): { dbs: number; stmts: number } {
    const reclaimed = { dbs: 0, stmts: 0 };
    for (const s of stmts)
        if (s.live) {
            release(s);
            reclaimed.stmts++;
        }
    for (const slot of dbs) {
        if (!slot.live) continue;
        if (slot.opener === 'program') {
            slot.live = false;
            try {
                slot.db.close();
            } catch {
                // already unusable; the handle is released either way
            }
            reclaimed.dbs++;
        } else if (failed) {
            try {
                if (slot.db.isTransaction) slot.db.exec('ROLLBACK');
            } catch {
                // the transaction is unusable; the connection is lent again either way
            }
            slot.lent = false;
        }
    }
    return reclaimed;
}

/** What is open now, whoever opened it. */
export function count(): { dbs: number; stmts: number } {
    return {
        dbs: dbs.filter((slot) => slot.live).length,
        stmts: stmts.filter((s) => s.live).length,
    };
}

/** Closes whatever is still open. The part is not usable afterwards. */
export function destroy(): void {
    for (const s of stmts) if (s.live) release(s);
    for (const slot of dbs)
        if (slot.live) {
            slot.live = false;
            try {
                slot.db.close();
            } catch {
                // already unusable; the process is ending
            }
        }
}
