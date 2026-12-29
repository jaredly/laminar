// Local hosted operations for the ts-node adapter of `sqlite`.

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
