// Platform-neutral syntax reporting. This module never constructs a checker or lowers code.
import {
    readSourceLayoutTolerant,
    type ReaderOptions,
    type ReaderRecovery,
} from '../parser-generator/lexer.ts';
import type { Diagnostic, Span } from './diagnostics.ts';
import { MatchLimit, type MatchLimits } from '../parser-generator/grammar-lexer.ts';
import { LayoutSession } from '../parser-generator/layout-cursor.ts';
import { itemsOf, spanOf } from '../parser-generator/layout-shape.ts';
import type { TopItem } from './frontend/ast.ts';
import { grammar } from './frontend/laminar-parser.ts';
import { syntaxDiagnostics } from './frontend/syntax-errors.ts';

export type Recovery = ReaderRecovery;
export type ParsedItem =
    | { kind: 'valid'; span: Span; value: TopItem }
    | { kind: 'invalid'; span: Span; diagnosticIds: number[] };
export type ParseReport = {
    items: ParsedItem[];
    diagnostics: Diagnostic[];
    recoveries: Recovery[];
    /** All trustworthy source was inspected; this does not imply validity. */
    complete: boolean;
};
export type ParseOptions = ReaderOptions & {
    maxDiagnostics?: number;
    maxItems?: number;
    grammarLimits?: MatchLimits;
};

/** `parseSource`, or a session's memo of it, whose reports are shared and must not be changed. */
export type Parse = typeof parseSource;

export function parseSource(source: string, options: ParseOptions = {}): ParseReport {
    const read = readSourceLayoutTolerant(source, undefined, options);
    const found: Diagnostic[] = read.errors.map((error) => ({
        stage: 'parse',
        code: 'lex',
        message: error.message,
        primary: { span: { start: error.loc, end: error.end }, label: error.label },
        related: error.related.map(({ loc, end, label }) => ({ span: { start: loc, end }, label })),
        help: [],
    }));
    const items: ParsedItem[] = [];
    let complete = read.complete;
    const affected = new Set<number>();
    // Partition the complete input with File's layout into bounded ranges of the original
    // source: no tree of the file is built, and one document-local session serves every item.
    const session = new LayoutSession();
    const frames = itemsOf({ layout: grammar.layoutForRule('File'), session }, read.root);
    for (const [index, item] of frames.entries()) {
        const { loc, end } = spanOf(item);
        const span = { start: loc, end: end ?? loc };
        const repairs = read.recoveries.filter((r, i) => {
            const intersects =
                r.kind === 'missing'
                    ? r.opener >= span.start && r.opener <= span.end
                    : r.span.start < span.end && r.span.end > span.start;
            if (intersects) affected.add(i);
            return intersects;
        });
        if (index >= (options.maxItems ?? 10_000)) {
            const diagnosticId =
                found.push({
                    stage: 'parse',
                    code: 'parse-limit',
                    message: 'parsing stopped at its item limit',
                    primary: { span: { start: span.start, end: source.length } },
                    related: [],
                    help: [],
                }) - 1;
            items.push({
                kind: 'invalid',
                span: { start: span.start, end: source.length },
                diagnosticIds: [diagnosticId],
            });
            complete = false;
            break;
        }
        if (repairs.length) {
            items.push({
                kind: 'invalid',
                span,
                diagnosticIds: [...new Set(repairs.map((r) => r.diagnosticId))],
            });
            continue;
        }
        try {
            const limits = { maxSteps: 300_000, maxDepth: 768, session, ...options.grammarLimits };
            const parsed = grammar.parseInput<TopItem>('TopItem', item, limits);
            if (parsed.type === 'success') items.push({ kind: 'valid', span, value: parsed.value });
            else {
                const diagnostics = syntaxDiagnostics(item, options.maxDiagnostics ?? 20, limits);
                const diagnosticIds = diagnostics.map((d) => found.push(d) - 1);
                items.push({ kind: 'invalid', span, diagnosticIds });
            }
        } catch (error) {
            if (!(error instanceof MatchLimit)) throw error;
            complete = false;
            const id =
                found.push({
                    stage: 'parse',
                    code: 'parse-limit',
                    message: error.message,
                    primary: { span },
                    related: [],
                    help: [],
                }) - 1;
            items.push({ kind: 'invalid', span, diagnosticIds: [id] });
        }
    }
    // Damage between items must remain visible so consumers cannot bridge a signature over it.
    for (const [i, repair] of read.recoveries.entries()) {
        if (affected.has(i)) continue;
        const span = repair.kind === 'skipped' ? repair.span : { start: repair.at, end: repair.at };
        items.push({ kind: 'invalid', span, diagnosticIds: [repair.diagnosticId] });
    }
    items.sort((a, b) => a.span.start - b.span.start);
    const ordered = found
        .map((diagnostic, id) => ({ diagnostic, id }))
        .sort(
            (a, b) =>
                (a.diagnostic.primary?.span.start ?? 0) - (b.diagnostic.primary?.span.start ?? 0),
        );
    const cap = Math.max(1, options.maxDiagnostics ?? 20);
    const diagnostics = ordered.slice(0, cap).map((d) => d.diagnostic);
    const ids = new Map(ordered.map((d, i) => [d.id, Math.min(i, cap)]));
    if (ordered.length > cap)
        diagnostics.push({
            stage: 'parse',
            code: 'diagnostic-limit',
            message: 'further syntax diagnostics were omitted',
            related: [],
            help: [],
        });
    for (const item of items)
        if (item.kind === 'invalid')
            item.diagnosticIds = [...new Set(item.diagnosticIds.map((id) => ids.get(id)!))];
    return {
        items,
        diagnostics,
        recoveries: read.recoveries.map((r) => ({ ...r, diagnosticId: ids.get(r.diagnosticId)! })),
        complete,
    };
}
