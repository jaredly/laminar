// Local hosted operations for the ts-node adapter of `sqlite-repl`.

declare const process: { stderr: { write(text: string): void } };

// ---- Log -----------------------------------------------------------------------------------

/** The host's log channel. `hook` lets a test host act while an entry is running. */
export const logging: { hook: (() => void) | undefined } = { hook: undefined };

export function logLine(text: string): null {
    process.stderr.write(`log: ${text}\n`);
    logging.hook?.();
    return null;
}
