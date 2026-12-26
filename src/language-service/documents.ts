import type { Span } from '../diagnostics.ts';

export type Position = Readonly<{ line: number; character: number }>;

/** Positions count UTF-16 code units. Line terminators are outside the content of a line. */
export class LineIndex {
    readonly #lines: readonly { start: number; end: number }[];
    readonly #length: number;

    constructor(text: string) {
        const lines: { start: number; end: number }[] = [];
        const terminators = /\r\n|\r|\n/g;
        let start = 0;
        for (const match of text.matchAll(terminators)) {
            lines.push({ start, end: match.index });
            start = match.index + match[0].length;
        }
        lines.push({ start, end: text.length });
        this.#lines = lines;
        this.#length = text.length;
        Object.freeze(this);
    }

    positionAt(offset: number): Position {
        offset = Math.min(this.#length, Math.max(0, offset));
        let low = 0;
        let high = this.#lines.length;
        while (low + 1 < high) {
            const mid = Math.floor((low + high) / 2);
            if (this.#lines[mid]!.start <= offset) low = mid;
            else high = mid;
        }
        const line = this.#lines[low]!;
        return { line: low, character: Math.min(line.end, offset) - line.start };
    }

    offsetAt({ line, character }: Position): number {
        if (line < 0) return 0;
        const entry = this.#lines[line];
        if (!entry) return this.#length;
        return entry.start + Math.min(entry.end - entry.start, Math.max(0, character));
    }

    range(span: Span): { start: Position; end: Position } {
        return { start: this.positionAt(span.start), end: this.positionAt(span.end) };
    }

    /** Split a span at line terminators, keeping only the content of each line. */
    splitLines(span: Span): Span[] {
        const start = Math.max(0, span.start);
        const end = Math.min(this.#length, span.end);
        if (end <= start) return [];
        const result: Span[] = [];
        let line = this.positionAt(start).line;
        while (line < this.#lines.length) {
            const bounds = this.#lines[line]!;
            if (bounds.start >= end) break;
            const from = Math.max(start, bounds.start);
            const to = Math.min(end, bounds.end);
            if (to > from) result.push({ start: from, end: to });
            line++;
        }
        return result;
    }
}

export type DocumentSnapshot = Readonly<{
    uri: string;
    version: number;
    text: string;
    lines: LineIndex;
}>;

export function documentSnapshot(uri: string, version: number, text: string): DocumentSnapshot {
    return Object.freeze({ uri, version, text, lines: new LineIndex(text) });
}
