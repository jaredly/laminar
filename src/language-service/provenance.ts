import type { Span } from '../diagnostics.ts';
import type { WrittenName } from '../frontend/ast.ts';

export type Insertion = Readonly<{ at: number; length: number }>;

/** Relate checker offsets to the authored root, excluding injected imports and appended code. */
export function authoredSpan(span: Span, length: number, insertion?: Insertion): Span | undefined {
    const { start, end } = span;
    if (start < 0 || end < start) return undefined;
    if (!insertion?.length) return end <= length ? span : undefined;
    const { at, length: added } = insertion;
    if (end <= at && start < at) return span;
    if (start < at + added || end > length + added) return undefined;
    return { start: start - added, end: end - added };
}

export const tokenSpan = ({ loc, end }: WrittenName): Span => ({ start: loc, end });
