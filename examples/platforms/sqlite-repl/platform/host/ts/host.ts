// Hosted operation implementations for the ts-node adapter of `sqlite-repl`: the manifest's
// `operations` module. The SQLite operations are in sqlite_part.ts, an exact copy of the `sqlite`
// platform's. The part leaves opening, closing and lending the connection to the embedding host
// (`openDatabase`, `closeDatabase`, `lend`, `unlend`): they are ordinary exports, no manifest entry
// names them, so the program cannot call them. The C adapter's counterparts are
// host/c/sqlite_part.c and host/c/main.c.
export * from './sqlite_part.js';

declare const process: { stderr: { write(text: string): void } };

// ---- Log -----------------------------------------------------------------------------------

/** The host's log channel. `hook` lets a test host act while an entry is running. */
export const logging: { hook: (() => void) | undefined } = { hook: undefined };

export function logLine(text: string): null {
    process.stderr.write(`log: ${text}\n`);
    logging.hook?.();
    return null;
}
