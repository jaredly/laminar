// Top-level expressions of a main-less document, as REPL cells (docs/plans/repl-feedback.md, D1).
//
// A document without `main` behaves as if each top-level expression had been typed into the
// REPL: declarations stay declarations, and every expression becomes a cell that runs in source
// order. This module is the one place that classifies a root file's items. It also extracts the
// cells from source text: the declarations are kept at their original offsets (each expression is
// blanked, not removed), so every diagnostic and span in the declarations still points at the
// authored text, and each cell carries its span in the document for attribution.
import { isHeader, isTypeDecl, type Linear, type TopItem } from './frontend/ast.ts';
import { locate } from './diagnostics.ts';
import { parseSource } from './parse.ts';
import type { ReplDiagnostic, ReplOutcome, ReplSpan } from './repl.ts';

/** Everything at the top of a file that is not a top-level expression. */
export const isDefinition = (item: TopItem): boolean =>
    isTypeDecl(item) ||
    isHeader(item) ||
    ['fn', 'decl', 'impl', 'const', 'derive', 'test', 'rejects', 'import'].includes(item.type);

export const isTopLevelExpression = (item: TopItem): item is Linear => !isDefinition(item);

/**
 * A `main` definition: a top-level `fn` or `decl` of that name. A `const`, a type or an import
 * named `main` is not one, so the existing duplicate and conflict diagnostics apply to it and the
 * expressions are left alone.
 */
export const definesMain = (item: TopItem): boolean =>
    (item.type === 'fn' && item.name === 'main') ||
    (item.type === 'decl' && item.name.text === 'main');

/** Anything at the top of the file that binds the name `main` in any way. */
export const namesMain = (item: TopItem): boolean => {
    switch (item.type) {
        case 'fn':
            return item.name === 'main';
        case 'decl':
        case 'const':
            return item.name.text === 'main';
        case 'type-alias':
        case 'nominal':
            return item.name.text === 'main';
        case 'import': {
            const path = item.path.split('/').at(-1)?.replace(/\.lm$/, '') ?? '';
            return item.alias?.text === 'main' || path === 'main';
        }
        default:
            return false;
    }
};

/** One top-level expression of a document, as a cell. */
export type DocumentCell = {
    /** Stable within one document text: `doc-0`, `doc-1`, ... in source order. */
    id: string;
    /** The expression's source text. */
    text: string;
    /** Where the expression sits in the document, for attributing results and diagnostics. */
    span: { start: number; end: number };
};

export type DocumentCells = {
    /**
     * The document with every expression replaced by whitespace (line breaks kept), so offsets and
     * line numbers match the authored text. It is checked in place of the document.
     */
    declarations: string;
    cells: DocumentCell[];
};

/** Replace everything but line breaks with spaces. */
const blank = (text: string): string => text.replace(/[^\n]/g, ' ');

/**
 * Split a main-less document into its declarations and expression cells. Returns `undefined`
 * when the document is not eligible, so the caller checks it as written: it does not parse
 * cleanly, has no top-level expression, or names `main` in any way (a defined `main` with
 * expressions beside it is the platform's `unreachable-top-level-expression` error, and the other
 * `main` bindings keep their conflict diagnostics).
 */
export function splitDocumentCells(source: string): DocumentCells | undefined {
    const parsed = parseSource(source);
    if (!parsed.complete || parsed.diagnostics.length) return undefined;
    const spans: { start: number; end: number }[] = [];
    for (const item of parsed.items) {
        if (item.kind !== 'valid') return undefined;
        if (namesMain(item.value)) return undefined;
        if (isTopLevelExpression(item.value)) spans.push(item.span);
    }
    if (!spans.length) return undefined;
    let declarations = '';
    let at = 0;
    const cells: DocumentCell[] = [];
    for (const [index, span] of spans.entries()) {
        const text = source.slice(span.start, span.end);
        declarations += source.slice(at, span.start) + blank(text);
        at = span.end;
        cells.push({ id: `doc-${index}`, text, span: { ...span } });
    }
    declarations += source.slice(at);
    return { declarations, cells };
}

/**
 * A cell's outcome with its diagnostics placed in the document. A value is unchanged; a failure's
 * diagnostics name the document's lines, not the cell's own text.
 */
export function placeDocumentOutcome(
    cell: DocumentCell,
    outcome: ReplOutcome,
    document: { id: string; path: string; text: string },
): ReplOutcome {
    if (outcome.kind !== 'error') return outcome;
    return {
        ...outcome,
        diagnostics: outcome.diagnostics.map((one) => placeInDocument(one, cell, document)),
    };
}

/**
 * Re-place a diagnostic from running `cell` at the cell's position in the document. A cell is
 * checked and run by its own text, so its positions are relative to that text; this maps each one
 * that names the cell back to a line and column of the authored document.
 */
export function placeInDocument(
    diagnostic: ReplDiagnostic,
    cell: DocumentCell,
    document: { id: string; path: string; text: string },
): ReplDiagnostic {
    const place = <T extends ReplSpan>(where: T): T => {
        if (where.cell !== cell.id) return where;
        const start = cell.span.start + where.span.start;
        const end = Math.min(cell.span.end, cell.span.start + where.span.end);
        const { cell: _cell, ...rest } = where;
        return {
            ...rest,
            span: { start, end: Math.max(start, end) },
            ...locate(document.text, start),
            source: { kind: 'document', id: document.id, path: document.path },
        } as T;
    };
    return {
        ...diagnostic,
        ...(diagnostic.primary ? { primary: place(diagnostic.primary) } : {}),
        related: diagnostic.related.map(place),
    };
}

/** How a reloaded document's expressions line up with the ones the session already has. */
export type DocumentCellMatch = {
    /** Same text: the new cell is the old one, and keeps its result. `[old index, new index]`. */
    kept: [number, number][];
    /** Same place, different text: the new cell replaces the old one. */
    edited: [number, number][];
    /** Old cells with nothing at their place any more. */
    removed: number[];
    /** New cells with no old counterpart. */
    added: number[];
};

/**
 * Line the old and new expressions up by text (a longest common subsequence, so inserting or
 * deleting one expression does not disturb the rest). Between two matched cells, the old and new
 * leftovers pair off in order as edits; what is left over on either side is removed or added.
 */
export function matchDocumentCells(
    oldCells: readonly DocumentCell[],
    newCells: readonly DocumentCell[],
): DocumentCellMatch {
    const n = oldCells.length;
    const m = newCells.length;
    // lcs[i][j]: longest common subsequence of oldCells[i..] and newCells[j..].
    const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--)
        for (let j = m - 1; j >= 0; j--)
            lcs[i]![j] =
                oldCells[i]!.text === newCells[j]!.text
                    ? lcs[i + 1]![j + 1]! + 1
                    : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    const match: DocumentCellMatch = { kept: [], edited: [], removed: [], added: [] };
    let i = 0;
    let j = 0;
    // The unmatched cells since the last kept pair, paired off when the next one (or the end) comes.
    let gapOld: number[] = [];
    let gapNew: number[] = [];
    const closeGap = (): void => {
        const paired = Math.min(gapOld.length, gapNew.length);
        for (let k = 0; k < paired; k++) match.edited.push([gapOld[k]!, gapNew[k]!]);
        match.removed.push(...gapOld.slice(paired));
        match.added.push(...gapNew.slice(paired));
        gapOld = [];
        gapNew = [];
    };
    while (i < n || j < m) {
        if (i < n && j < m && oldCells[i]!.text === newCells[j]!.text) {
            closeGap();
            match.kept.push([i++, j++]);
        } else if (j >= m || (i < n && lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
            gapOld.push(i++);
        } else {
            gapNew.push(j++);
        }
    }
    closeGap();
    match.edited.sort((a, b) => a[1] - b[1]);
    match.removed.sort((a, b) => a - b);
    match.added.sort((a, b) => a - b);
    return match;
}

/** One line for a reload's cell changes, such as `1 edited, 1 added`. Empty when none changed. */
export function describeCellChanges(changes: readonly { kind: string }[]): string {
    const counts = new Map<string, number>();
    for (const change of changes) counts.set(change.kind, (counts.get(change.kind) ?? 0) + 1);
    return ['edited', 'added', 'removed']
        .filter((kind) => counts.has(kind))
        .map((kind) => `${counts.get(kind)} ${kind}`)
        .join(', ');
}
