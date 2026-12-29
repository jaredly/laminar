/**
 * Cells typed a line at a time, for a terminal REPL. A cell goes on while the parser says it is
 * not finished, and a blank line submits it as it is, so a mistake can never trap the prompt.
 */
import { parseSource } from './parse.ts';

/** An open bracket, string or block comment: each may span lines. */
const unclosed = /^expected `.` to close `.`$|(string|block comment) is never closed$/;

/** Whether `text` stops in the middle of something that further lines could finish. */
export function replInputIncomplete(text: string): boolean {
    const report = parseSource(text);
    const end = text.trimEnd().length;
    for (const { code, message, primary } of report.diagnostics) {
        if (code === 'lex' && unclosed.test(message)) return true;
        // A binary operator with nothing after it yet.
        if (/^an operand is missing after /.test(message) && (primary?.span.end ?? 0) >= end)
            return true;
    }
    if (report.diagnostics.length) return false;
    // A signature is followed by its definition in the same cell.
    const last = report.items.at(-1);
    return last?.kind === 'valid' && last.value.type === 'decl';
}

/** Collects lines into cells. */
export type ReplCellBuffer = {
    /** Add one line. Returns the finished cell, or `undefined` while it needs more. */
    push(line: string): string | undefined;
    /** Whether a cell is part way through. */
    readonly pending: boolean;
    /** Take what there is, for the end of input. */
    flush(): string | undefined;
};

export function replCellBuffer(): ReplCellBuffer {
    let lines: string[] = [];
    const take = (): string => {
        const text = lines.join('\n');
        lines = [];
        return text;
    };
    return {
        push(line) {
            if (!lines.length) {
                // Blank lines and `:` commands stand alone.
                if (!line.trim() || line.trimStart().startsWith(':')) return line;
            } else if (!line.trim()) return take();
            lines.push(line);
            return replInputIncomplete(lines.join('\n')) ? undefined : take();
        },
        get pending() {
            return lines.length > 0;
        },
        flush: () => (lines.length ? take() : undefined),
    };
}

/** The prompt of a line that continues a cell. */
export const continuationPrompt = '...> ';

/**
 * Read one cell from a blocking line source, starting with `first` when the caller already has a
 * line. `more` runs before each further line. Undefined at end of input with nothing typed.
 */
export function readReplCell(
    line: () => string | undefined,
    more: () => void = () => {},
    first?: string,
): string | undefined {
    const buffer = replCellBuffer();
    let next = first ?? line();
    for (;;) {
        if (next === undefined) return buffer.flush();
        const cell = buffer.push(next);
        if (cell !== undefined) return cell;
        more();
        next = line();
    }
}
