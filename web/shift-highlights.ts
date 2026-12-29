/**
 * Carry highlights across an edit while the checker has nothing newer: those in the unchanged
 * prefix stay, those in the unchanged suffix move with it, and those the edit touched are dropped.
 */
import type { Highlight } from '../src/language-service/highlights.ts';

/** Highlights, and the text their spans are offsets into. */
export type SourceHighlights = { source: string; highlights: readonly Highlight[] };

const startsName = /^[\p{L}\p{N}_]/u;
const endsName = /[\p{L}\p{N}_]$/u;

export function shiftHighlights(from: SourceHighlights, source: string): SourceHighlights {
    const old = from.source;
    if (old === source) return from;
    const shared = Math.min(old.length, source.length);
    let prefix = 0;
    while (prefix < shared && old[prefix] === source[prefix]) prefix++;
    let suffix = 0;
    while (suffix < shared - prefix && old.at(-1 - suffix) === source.at(-1 - suffix)) suffix++;
    const oldEnd = old.length - suffix;
    const newEnd = source.length - suffix;
    const delta = source.length - old.length;
    // Text typed against a name makes it another name.
    const joinedAfter = startsName.test(source.slice(prefix, prefix + 2));
    const joinedBefore = endsName.test(source.slice(Math.max(0, newEnd - 2), newEnd));
    const highlights: Highlight[] = [];
    for (const one of from.highlights) {
        const { start, end } = one.span;
        if (end < prefix || (end === prefix && !joinedAfter)) highlights.push(one);
        else if (start > oldEnd || (start === oldEnd && !joinedBefore))
            highlights.push({ ...one, span: { start: start + delta, end: end + delta } });
    }
    return { source, highlights };
}
