// Headless standalone runner. The host owns the database and lends it for one entry.
import { platformRun } from './laminar_generated/program.js';
import { destroy, entryEnd, lend, openDatabase, unlend } from './host.js';

declare const process: { argv: readonly string[]; exitCode: number };

try {
    const db = openDatabase(process.argv[2] ?? ':memory:');
    lend(db);
    try {
        const code = platformRun(db);
        const { dbs, stmts } = entryEnd(false);
        process.exitCode = code === 0 && (dbs > 0 || stmts > 0) ? 71 : code;
    } catch {
        entryEnd(true);
        process.exitCode = 70;
    } finally {
        unlend(db);
    }
} catch {
    process.exitCode = 70;
} finally {
    destroy();
}
