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

/**
 * The top-level items of a root file, classified once for both cell extraction and entry
 * synthesis: an explicit `main`, another binding of the name `main`, and the expressions.
 */
export type DocumentItems = {
    /** An explicit `main` definition: a top-level `fn` or `decl` of that name. */
    main?: TopItem;
    /** Another top-level binding of the name `main` (a const, type or import). */
    otherMain: boolean;
    /** The top-level expressions, in source order. */
    expressions: Linear[];
};

export function classifyDocumentItems(items: readonly TopItem[]): DocumentItems {
    const expressions: Linear[] = [];
    let main: TopItem | undefined;
    let otherMain = false;
    for (const item of items) {
        if (definesMain(item)) main ??= item;
        else if (namesMain(item)) otherMain = true;
        else if (isTopLevelExpression(item)) expressions.push(item);
    }
    return { ...(main ? { main } : {}), otherMain, expressions };
}

/** Whether a classified document is eligible for REPL cells. */
const hasDocumentCells = (classified: DocumentItems): boolean =>
    !classified.main && !classified.otherMain && classified.expressions.length > 0;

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
    const items: TopItem[] = [];
    const itemSpans = new Map<TopItem, { start: number; end: number }>();
    for (const item of parsed.items) {
        if (item.kind !== 'valid') return undefined;
        items.push(item.value);
        itemSpans.set(item.value, item.span);
    }
    const classified = classifyDocumentItems(items);
    if (!hasDocumentCells(classified)) return undefined;
    const spans = classified.expressions.map((expression) => itemSpans.get(expression)!);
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
 * Blank every top-level expression of a source, keeping line breaks and therefore every offset.
 * Test mode ignores top-level expressions (docs/done/retire-implicit-main.md, decision 4): they
 * are neither run nor type-checked, so a broken or slow one cannot fail or delay a test run.
 * Items at or after `linkStart` are the platform's own text (its link source, or a prompt body)
 * rather than the user's, and are kept. A source that does not parse cleanly is returned
 * unchanged, since there is nothing to classify.
 */
export function blankExpressions(source: string, linkStart = source.length): string {
    const spans = documentExpressionSpans(source, linkStart);
    if (!spans.length) return source;
    // One pass, so the result stays the same length as the source.
    const parts: string[] = [];
    let cursor = 0;
    for (const { start, end } of spans) {
        parts.push(source.slice(cursor, start), blank(source.slice(start, end)));
        cursor = end;
    }
    return parts.join('') + source.slice(cursor);
}

/** The spans of a source's top-level expressions before `linkStart`, in source order. */
function documentExpressionSpans(source: string, linkStart: number) {
    const parsed = parseSource(source);
    if (!parsed.complete || parsed.diagnostics.length) return [];
    const spans: { start: number; end: number }[] = [];
    for (const item of parsed.items) {
        if (item.kind !== 'valid' || item.span.start >= linkStart) continue;
        if (isTopLevelExpression(item.value))
            spans.push({ start: item.span.start, end: item.span.end });
    }
    return spans;
}

/** The platform contract's `main` signature, as written, for entry synthesis. */
export type EntryContract = {
    /** The full signature, e.g. `() => ()` or `(Config, ~Canvas) => ()`. */
    signature: string;
    /** The result type as written, e.g. `()` or `Int`. */
    result: string;
    /** How many arguments the contract's `main` takes. */
    arity: number;
    /** Whether the contract's `main` returns unit `()`. */
    unitResult: boolean;
};

export type SynthesizeEntryOptions = {
    contract: EntryContract;
    /**
     * Source offset where appended link text starts; items at or after it are not
     * authored source and never join the entry.
     */
    linkStart: number;
    /**
     * The bundled default platform may have a definition-only document, which gets an empty
     * unit entry.
     */
    allowEmpty?: boolean;
};

export type SynthesizeEntryResult =
    /** Not eligible; the items are unchanged. */
    | { kind: 'none' }
    /** The rewritten items, with the location of the synthesized entry. */
    | { kind: 'synthesized'; items: TopItem[]; loc: number }
    /**
     * A refusal, at a location in the file. `code` is the bare diagnostic code; the caller adds
     * the `platform/` prefix when it reports it.
     */
    | {
          kind: 'error';
          code: 'unreachable-top-level-expression' | 'entry-needs-main';
          message: string;
          loc: number;
          mainLoc?: number;
      };

/**
 * Synthesize the platform's `entry` from a root file's top-level expressions.
 *
 * This is the compiled-target lowering of document cells: the expressions run in source order,
 * each value is discarded, the first uncaught error aborts, and the entry returns `()`. It uses
 * the same item classification as {@link splitDocumentCells}. A contract whose `main` takes
 * arguments or returns anything other than `()` needs an explicit `main`; a definition-only
 * document is eligible only when `allowEmpty` asks for the bundled default platform's empty entry.
 */
export function synthesizeEntry(
    items: readonly TopItem[],
    options: SynthesizeEntryOptions,
): SynthesizeEntryResult {
    const { contract, linkStart } = options;
    const written = items.filter((item) => item.loc < linkStart);
    const classified = classifyDocumentItems(written);
    const { expressions } = classified;
    if (classified.main) {
        if (!expressions.length) return { kind: 'none' };
        return {
            kind: 'error',
            code: 'unreachable-top-level-expression',
            message: 'Top-level expressions in this application never run',
            loc: expressions[0]!.loc,
            mainLoc: classified.main.loc,
        };
    }
    if (classified.otherMain) return { kind: 'none' };
    const [first] = expressions;
    const unitEntry = contract.arity === 0 && contract.unitResult;
    if (!first) {
        if (!options.allowEmpty || !unitEntry) return { kind: 'none' };
        // A bundled default application may consist only of definitions or tests.
        // It has no authored span; keep it out of the editor's item listing.
        const loc = linkStart;
        const main: TopItem = {
            type: 'fn',
            name: 'main',
            args: [],
            body: { type: 'tuple', items: [], loc },
            loc,
        };
        // Place it after headers and imports: imports must precede every other file item.
        let at = 0;
        while (at < items.length && (isHeader(items[at]!) || items[at]!.type === 'import')) at++;
        return {
            kind: 'synthesized',
            items: [...items.slice(0, at), main, ...items.slice(at)],
            loc,
        };
    }
    if (!unitEntry) {
        const needs =
            contract.arity > 0 && !contract.unitResult
                ? `takes arguments and returns \`${contract.result}\``
                : contract.arity > 0
                  ? 'takes arguments'
                  : `returns \`${contract.result}\`, not \`()\``;
        return {
            kind: 'error',
            code: 'entry-needs-main',
            message: `This platform's \`main\` ${needs} (signature \`${contract.signature}\`), so top-level expressions cannot supply it. Define \`fn main(...)\`.`,
            loc: first.loc,
        };
    }
    // Fold every expression into a dropped binding, ending in unit: expression values are
    // discarded, only their effects run.
    const last = expressions[expressions.length - 1]!;
    let body: Linear = { type: 'tuple', items: [], loc: last.loc };
    for (let i = expressions.length - 1; i >= 0; i--) {
        const value = expressions[i]!;
        body = {
            type: 'let',
            pat: { type: 'drop', loc: value.loc },
            value,
            body,
            loc: value.loc,
        };
    }
    // `ann` stays unset so the body is inferred and the platform's requirement check reports mismatches.
    const main: TopItem = { type: 'fn', name: 'main', args: [], body, loc: first.loc };
    // Place the function where the first expression stood; keep everything else, including any
    // appended text at or after `linkStart`, and never mutate the input items.
    const folded: ReadonlySet<object> = new Set(expressions);
    const synthesized = items.flatMap((item) => {
        if (!folded.has(item)) return [item];
        return item === first ? [main] : [];
    });
    return { kind: 'synthesized', items: synthesized, loc: first.loc };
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
