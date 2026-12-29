// Host-owned startup for the ts-node adapter: process arguments, the exit-status policy and the
// leak report, exactly as the C host owns its `main`. Exit status: the application's `Int`
// result; 70 for an unexpected failure (a host exception or an uncatchable trap); 71 when a run
// that otherwise succeeded left a database or statement open. A leak is reported as
// `leaks: db=N stmt=M` on stderr and the leaked objects are then reclaimed.
import { platformRun } from './laminar_generated/program.js';
import { destroy, entryEnd, loadSqlite } from './laminar_generated/operations/sql.js';

declare const process: {
    argv: readonly string[];
    stderr: { write(text: string): void };
    exitCode: number;
};

let code = 0;
let fatal = false;
try {
    loadSqlite();
    code = platformRun(process.argv[2] ?? ':memory:');
} catch (error) {
    fatal = true;
    process.stderr.write(`fatal: ${error instanceof Error ? error.message : String(error)}\n`);
}
const leaked = entryEnd(fatal);
const leakedDatabases = leaked.dbs;
const leakedStatements = leaked.stmts;
if (leakedDatabases > 0 || leakedStatements > 0)
    process.stderr.write(`leaks: db=${leakedDatabases} stmt=${leakedStatements}\n`);
destroy();
process.exitCode = fatal
    ? 70
    : (leakedDatabases > 0 || leakedStatements > 0) && code === 0
      ? 71
      : code;
