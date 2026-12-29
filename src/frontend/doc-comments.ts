// Load-bearing documentation comments (docs/done/doc-comments-plan.md).
//
// A `///` line comment immediately before a declaration describes it. The index is metadata
// only: it never changes parsing, checking, lowering or runtime behavior, and it is derived
// from one immutable source snapshot. Comments are recovered from the lossless `scanSource`
// rather than the reader tree, because the reader discards them; the grammar is unchanged.

import { scanSource, type SourceToken } from '@/parser-generator/lexer.ts';
import type { ParseReport } from '../parse.ts';
import type { Span } from '../diagnostics.ts';
import type { TopItem, Type } from './ast.ts';

/** One normalized `///` line. Its span covers the slashes and text, not the terminator. */
export type DocLine = { text: string; span: Span };
/** One block of `///` lines, joined with newlines. Its span excludes the trailing newline. */
export type DocBlock = { text: string; span: Span; lines: DocLine[] };
export type DocIndex = {
    /** Every `///` block, attached or not, for tooling and diagnostics. */
    blocks: readonly DocBlock[];
    /** Attached description by the declaration's start offset. */
    byStart: ReadonlyMap<number, DocBlock>;
};

/** A line comment that begins its line with exactly three slashes is a documentation line. */
export const isDocLine = (source: string, token: SourceToken): boolean => {
    if (token.kind !== 'comment' || !source.startsWith('///', token.start)) return false;
    // `////` is an ordinary comment.
    if (source.startsWith('/', token.start + 3)) return false;
    // Only indentation may precede the slashes, so a trailing `///` follows code.
    const lineStart = source.lastIndexOf('\n', Math.max(0, token.start - 1)) + 1;
    return /^\s*$/.test(source.slice(lineStart, token.start));
};

/** True when the text between two offsets is whitespace with no blank line. */
const adjacent = (source: string, from: number, to: number): boolean => {
    // The gap starts just after a line terminator, so a further newline is a blank line.
    const gap = source.slice(from, to);
    return !gap.includes('\n') && /^\s*$/.test(gap);
};

/** Remove the terminator, exactly three slashes and at most one following space or tab. */
const normalizeLine = (source: string, token: SourceToken): DocLine => {
    let text = source.slice(token.start, token.end);
    let end = token.end;
    if (text.endsWith('\n')) {
        text = text.slice(0, -1);
        end -= 1;
    }
    if (text.endsWith('\r')) {
        text = text.slice(0, -1);
        end -= 1;
    }
    text = text.slice(3);
    if (text.startsWith(' ') || text.startsWith('\t')) text = text.slice(1);
    return { text, span: { start: token.start, end } };
};

/** A top-level or impl item is a declaration when it names one, not when it is an expression. */
const isDeclaration = (item: TopItem): boolean => {
    switch (item.type) {
        case 'fn':
            // A `Linear` item is a declaration only as a named function.
            return item.name != null;
        case 'import':
        case 'test':
        case 'rejects':
        case 'decl':
        case 'type-alias':
        case 'nominal':
        case 'impl':
        case 'const':
        case 'derive':
            return true;
        default:
            return false;
    }
};

/**
 * The source starts of every documentable declaration in a report. Expressions and unnamed
 * functions are not declarations, and `needs` reuses `TypeField` but has no descriptions.
 */
const attachmentPoints = (report: ParseReport): Set<number> => {
    const points = new Set<number>();
    const walkType = (type: Type, inNominal: boolean): void => {
        switch (type.type) {
            case 'record':
                for (const field of type.fields) {
                    points.add(field.loc);
                    walkType(field.type, inNominal);
                }
                break;
            case 'lens':
                walkType(type.left, inNominal);
                if (type.right) walkType(type.right, inNominal);
                break;
            case 'constr':
                type.args?.forEach((arg) => walkType(arg, inNominal));
                break;
            case 'mut':
                walkType(type.value, inNominal);
                break;
            case 'borrows':
                walkType(type.result, inNominal);
                break;
            case 'tuple':
                type.items.forEach((item) => walkType(item, inNominal));
                break;
            case 'union':
                // Cases of a union inside a nominal backing are documentable (stage 4).
                if (inNominal) for (const kase of type.cases) points.add(kase.loc);
                for (const kase of type.cases) kase.args.forEach((arg) => walkType(arg, inNominal));
                break;
            case 'fn':
                type.args.forEach((arg) => walkType(arg, inNominal));
                walkType(type.body, inNominal);
                // `needs` is skipped: its fields reuse `TypeField` but have no descriptions.
                break;
        }
    };
    const walkMember = (member: TopItem): void => {
        if (!isDeclaration(member)) return;
        points.add(member.loc);
        walkNested(member);
    };
    const walkNested = (item: TopItem): void => {
        switch (item.type) {
            case 'impl':
                for (const member of item.items) walkMember(member);
                break;
            case 'nominal':
                walkType(item.backing, true);
                break;
            case 'type-alias':
                walkType(item.alias, false);
                break;
            case 'decl':
                walkType(item.ann, false);
                break;
        }
    };
    for (const item of report.items) {
        if (item.kind !== 'valid' || !isDeclaration(item.value)) continue;
        // The item span is the attachment point of a top-level form.
        points.add(item.span.start);
        walkNested(item.value);
    }
    return points;
};

/** Index every `///` block over a parsed report, attaching those that describe a declaration. */
export function indexDocComments(source: string, report: ParseReport): DocIndex {
    const points = attachmentPoints(report);
    const groups: SourceToken[][] = [];
    let current: SourceToken[] | null = null;
    for (const token of scanSource(source)) {
        if (!isDocLine(source, token)) {
            // Whitespace does not end a block; a blank line ends one through the gap check.
            if (token.kind !== 'whitespace') current = null;
            continue;
        }
        const last = current?.at(-1);
        if (current && last && adjacent(source, last.end, token.start)) current.push(token);
        else {
            current = [token];
            groups.push(current);
        }
    }
    const blocks: DocBlock[] = [];
    const byStart = new Map<number, DocBlock>();
    for (const lines of groups) {
        const normalized = lines.map((token) => normalizeLine(source, token));
        // Trim leading and trailing empty lines, keeping interior ones.
        let first = 0;
        let last = normalized.length - 1;
        while (first <= last && normalized[first].text === '') first += 1;
        while (last >= first && normalized[last].text === '') last -= 1;
        const kept = normalized.slice(first, last + 1);
        const text = kept.map((line) => line.text).join('\n');
        // The span covers the slashes and text, not the trailing newline.
        const span = kept.length
            ? { start: kept[0].span.start, end: kept[kept.length - 1].span.end }
            : { start: normalized[0].span.start, end: normalized[normalized.length - 1].span.end };
        const block: DocBlock = { text, span, lines: kept };
        blocks.push(block);
        // A block whose text is empty is treated as absent: it stays in `blocks` but never
        // attaches. Otherwise the nearest documentable node after the block takes it, when
        // the only text between them is whitespace with no blank line.
        if (text === '') continue;
        const from = lines[lines.length - 1].end;
        let best: number | undefined;
        for (const point of points) {
            if (point < from || !adjacent(source, from, point)) continue;
            if (best === undefined || point < best) best = point;
        }
        if (best !== undefined && !byStart.has(best)) byStart.set(best, block);
    }
    return { blocks, byStart };
}

/** The description attached to the declaration starting at `start`, if any. */
export function descriptionAt(index: DocIndex, start: number): string | undefined {
    return index.byStart.get(start)?.text;
}
