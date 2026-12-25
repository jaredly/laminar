// Hosted operation implementations for the ts-node adapter of `sqlite`: the adapter's
// `operations` module. The SQLite operations are in sqlite_part.ts (shared with sqlite-repl) and
// sqlite_open.ts (`Db.open` and `Db.close`, which only this platform binds). The C adapter's
// counterparts are host/c/sqlite_part.c, host/c/sqlite_open.c and host/c/main.c.
export * from './sqlite_part.js';
export * from './sqlite_open.js';

declare const process: {
    stdout: { write(text: string): void };
    stderr: { write(text: string): void };
};

// ---- Console and diagnostics ---------------------------------------------------------------

export function consoleLine(text: string): null {
    process.stdout.write(`${text}\n`);
    return null;
}

export function diagError(text: string): null {
    process.stderr.write(`${text}\n`);
    return null;
}
