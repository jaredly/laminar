// Spike host (TypeScript / ts-node): see host/c/main.c.
import { LaminarThrow } from '../../laminar_generated/program.js';

const TAG = 1n << 63n;
type Db = { gen: bigint; rollbackFails: boolean; log: string };
type Stmt = { gen: bigint; db: bigint; stepped: boolean };

const dbs = new Map<bigint, Db>();
const stmts = new Map<bigint, Stmt>();
let nextDb = 0n;
let nextStmt = 0n;
let gens = 0n;
let finalized = 0;

export const state = { dbs, stmts };

const mk = (idx: bigint, gen: bigint): bigint => TAG | (gen << 32n) | idx;
const split = (h: bigint): [bigint, bigint] | undefined =>
    (h & TAG) === 0n ? undefined : [h & 0xffffffffn, (h & ~TAG) >> 32n];
const fatal = (m: string): never => {
    throw new Error(m);
};
const raise = (tag: string, ...items: unknown[]): never => {
    throw new LaminarThrow({ tag, items });
};
const dbOf = (h: bigint): [bigint, Db] | undefined => {
    const s = split(h);
    if (!s) return undefined;
    const d = dbs.get(s[0]);
    return d && d.gen === s[1] ? [s[0], d] : undefined;
};
const stmtOf = (h: bigint): Stmt | undefined => {
    const s = split(h);
    if (!s) return undefined;
    const t = stmts.get(s[0]);
    return t && t.gen === s[1] ? t : undefined;
};
const liveCount = (idx: bigint): number => [...stmts.values()].filter((s) => s.db === idx).length;
const kill = (idx: bigint): number => {
    let n = 0;
    for (const [k, s] of [...stmts]) if (s.db === idx) (stmts.delete(k), finalized++, n++);
    dbs.delete(idx);
    return n;
};

declare const process: { stdout: { write(text: string): void } };

export function consoleLine(text: string): null {
    process.stdout.write(`${text}\n`);
    return null;
}
export function dbOpen(name: string): bigint {
    if (name === 'bad') raise('Io', `cannot open: ${name}`);
    nextDb++;
    const idx = nextDb % 8n;
    gens += 0xabcdn;
    const gen = gens & 0x7fffffffn;
    dbs.set(idx, { gen, rollbackFails: false, log: '' });
    return mk(idx, gen);
}
export function dbClose(h: bigint): null {
    const d = dbOf(h);
    if (!d) raise('Misuse', 'stale database handle');
    const n = liveCount(d![0]);
    if (n > 0) raise('Misuse', `statements outstanding: ${n}`);
    kill(d![0]);
    return null;
}
export function dbCloseForce(h: bigint): bigint | number {
    const d = dbOf(h);
    if (!d) fatal('closeForce: stale database handle');
    return kill(d![0]);
}
export function dbExec(h: bigint, sql: string): null {
    const d = dbOf(h);
    if (!d) raise('Misuse', 'stale database handle');
    d![1].log += `${sql}\n`;
    if (sql === 'FATAL') fatal('host exploded');
    if (sql === 'PIN-STMT') {
        nextStmt++;
        gens += 0x1357n;
        stmts.set(nextStmt % 32n, { gen: gens & 0x7fffffffn, db: d![0], stepped: false });
    } else if (sql === 'SET-ROLLBACK-FAIL') d![1].rollbackFails = true;
    else if (sql === 'ROLLBACK' && d![1].rollbackFails) raise('Io', 'rollback failed');
    else if (sql.includes('FAIL')) raise('Constraint', `CHECK constraint failed: ${sql}`);
    else if (sql.includes('SYNTAX')) raise('Syntax', `near "${sql}"`);
    else if (sql.includes('BUSY')) raise('Busy');
    return null;
}
export function dbLog(h: bigint): string {
    const d = dbOf(h);
    if (!d) fatal('log: stale database handle');
    return d![1].log;
}
export function dbLiveStatements(h: bigint): number {
    const d = dbOf(h);
    if (!d) fatal('liveStatements: stale database handle');
    return liveCount(d![0]);
}
export function dbEchoInt(_h: bigint, v: unknown): unknown {
    return v;
}
export function dbEchoU64(_h: bigint, v: unknown): unknown {
    return v;
}
export function dbMaxInt(_h: bigint): unknown {
    return 9223372036854775807n;
}
export function dbMinInt(_h: bigint): unknown {
    return -9223372036854775808n;
}
export function dbEchoText(_h: bigint, v: string): string {
    return v;
}
export function stmtPrepare(h: bigint, sql: string): bigint {
    const d = dbOf(h);
    if (!d) raise('Misuse', 'stale database handle');
    if (sql.includes('SYNTAX')) raise('Syntax', `near "${sql}"`);
    nextStmt++;
    const idx = nextStmt % 32n;
    gens += 0x1357n;
    const gen = gens & 0x7fffffffn;
    stmts.set(idx, { gen, db: d![0], stepped: false });
    return mk(idx, gen);
}
export function stmtSqlText(h: bigint): string {
    if (!stmtOf(h)) fatal('sqlText: stale statement handle');
    return 'stmt';
}
export function stmtBindInt(h: bigint, i: unknown, _v: unknown): null {
    if (!stmtOf(h)) raise('Misuse', 'stale statement handle');
    if (Number(i) < 1) raise('Misuse', 'bind index out of range');
    return null;
}
export function stmtStep(h: bigint): boolean {
    const s = stmtOf(h);
    if (!s) raise('Misuse', 'stale statement handle');
    const first = !s!.stepped;
    s!.stepped = true;
    return first;
}
export function stmtFinalize(h: bigint): null {
    const sp = split(h);
    const s = sp && stmts.get(sp[0]);
    if (!sp || !s || s.gen !== sp[1]) fatal('finalize: stale statement handle');
    stmts.delete(sp![0]);
    finalized++;
    return null;
}
