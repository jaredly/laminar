// The embedding host for the ts-node adapter: a line-oriented repl. It owns the database (opens
// it once, lends it to every entry, closes it at the end) and calls the program's `platformHandle`
// once per request line. The C host (host/c/main.c) speaks exactly the same protocol; the Readme
// documents it. Standard input is read whole before the first request (Node has no synchronous
// line reader); the C host reads line by line.
import { LifecycleError, platformHandle } from './laminar_generated/program.js';
import {
    closeDatabase,
    count,
    destroy,
    entryEnd,
    lend,
    loadSqlite,
    openDatabase,
    unlend,
} from './laminar_generated/operations/sql.js';
import { logging } from './host.js';

declare const process: {
    argv: readonly string[];
    stdout: { write(text: string): void };
    stderr: { write(text: string): void };
    exitCode: number;
    getBuiltinModule(name: string): unknown;
};

const KIND_STMT = 1n << 62n;
const CASES = ['', 'Syntax', 'Constraint', 'Busy', 'Misuse', 'Io', 'Range'];

const escape = (text: string): string => text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n');
const unescape = (text: string): string =>
    text.replace(/\\(n|\\)/g, (_, c: string) => (c === 'n' ? '\n' : '\\'));
const out = (text: string): void => process.stdout.write(`${text}\n`);

type Reply = { code: number; body: string };

/** What the entries that ended normally left live, reported when the session ends. */
const leaked = { dbs: 0, stmts: 0 };

/** One entry. The host's own checks (`lend`) come first; `dishonest` skips them. */
function enter(handle: bigint, request: string, dishonest = false): string {
    if (!dishonest) {
        const lent = lend(handle);
        if (lent === 'stale') return 'refused stale database handle';
        if (lent === 'in-use') return 'refused connection in use';
    }
    try {
        const reply = platformHandle(handle, request) as Reply;
        const left = entryEnd(false);
        leaked.dbs += left.dbs;
        leaked.stmts += left.stmts;
        return reply.code === 0
            ? `ok ${escape(reply.body)}`
            : `error ${CASES[reply.code]} ${escape(reply.body)}`;
    } catch (error) {
        // This entry did not run: the statements that are live belong to the one that is running.
        if (error instanceof LifecycleError) return `lifecycle ${error.message}`;
        // An unexpected failure ends the entry without cleanup: reclaim what it left behind.
        process.stderr.write(`fatal: ${error instanceof Error ? error.message : String(error)}\n`);
        const reclaimed = entryEnd(true).stmts;
        if (reclaimed) process.stderr.write(`reclaimed: ${reclaimed} statement(s)\n`);
        return 'fatal';
    } finally {
        if (!dishonest) unlend(handle);
    }
}

function main(): void {
    loadSqlite();
    const path = process.argv[2] ?? ':memory:';
    const fs = process.getBuiltinModule('node:fs') as {
        readFileSync(fd: number, encoding: string): string;
    };
    const input = fs.readFileSync(0, 'utf8');
    let handle = openDatabase(path);
    let closed: bigint | undefined;
    let hook: 'none' | 'same' | 'other' = 'none';
    let other: bigint | undefined;
    let nesting = false;
    logging.hook = () => {
        if (hook === 'none' || nesting) return;
        nesting = true;
        try {
            if (hook === 'other') other ??= openDatabase(':memory:');
            out(`nested ${enter(hook === 'same' ? handle : other!, '!ping')}`);
        } finally {
            nesting = false;
        }
    };
    const lines = input.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    for (const raw of lines) {
        const line = unescape(raw);
        if (line === '!quit') break;
        else if (line === '!close') {
            const result = closeDatabase(handle);
            if (result === -1) out('refused stale database handle');
            else if (result === -2) out('refused connection in use');
            else {
                closed = handle;
                out(`closed ${result}`);
            }
        } else if (line === '!open') {
            handle = openDatabase(path);
            out('opened');
        } else if (line === '!live') {
            const live = count();
            out(`live db=${live.dbs} stmt=${live.stmts}`);
        } else if (line.startsWith('!hook ')) {
            hook = line.slice(6) as typeof hook;
            out(`hook ${hook}`);
        } else if (line.startsWith('!stale ')) out(enter(closed ?? handle, line.slice(7), true));
        else if (line.startsWith('!wrongkind '))
            out(enter(handle ^ KIND_STMT, line.slice(11), true));
        else out(enter(handle, line));
    }
    const leaks = leaked.dbs > 0 || leaked.stmts > 0;
    if (leaks) process.stderr.write(`leaks: db=${leaked.dbs} stmt=${leaked.stmts}\n`);
    process.exitCode = leaks ? 71 : 0;
}

try {
    main();
} catch (error) {
    process.stderr.write(`fatal: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 70;
} finally {
    destroy();
}
