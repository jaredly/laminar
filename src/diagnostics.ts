import type { SourceId, SourceRegistry } from './sources.ts';
// What the compiler says is wrong, and how it is shown. This must run in a browser.

export type CompileStage = 'usage' | 'parse' | 'type' | 'backend' | 'build';
export type SourceLocation = { line: number; column: number };

/** The source from offset `start` up to `end`. */
export type Span = { start: number; end: number };

/** One replacement in a structured fix. */
export type DiagnosticFixEdit = { span: Span; text: string; sourceId?: SourceId };

/** A proven local correction, carrying the diagnostic code it resolves. */
export type DiagnosticFix = {
    title: string;
    code: string;
    edits: DiagnosticFixEdit[];
};

export type Diagnostic = {
    stage: CompileStage;
    code: string;
    message: string;
    /** Where the mistake is, when that is known. */
    primary?: { span: Span; label?: string; sourceId?: SourceId };
    /** Other places that explain it. */
    related: { span: Span; label: string; sourceId?: SourceId; hideSource?: boolean }[];
    /** What to do about it. */
    help: string[];
    /** Structured, locally applicable corrections. */
    fixes?: DiagnosticFix[];
};

/** 1-based line and column of a source offset. */
export function locate(source: string, offset: number): SourceLocation {
    const before = source.slice(0, Math.max(0, offset)).split('\n');
    return { line: before.length, column: before.at(-1)!.length + 1 };
}

/**
 * The span from `start` to `end`. Without an `end`, it is the word or the one character that
 * starts there. A negative `start` says that no position is known.
 */
export function spanAt(source: string, start: number, end?: number): Span | undefined {
    if (start < 0) return undefined;
    if (end !== undefined && end > start) return { start, end };
    const word = /[0-9a-zA-Z_']+|[-+/~=*!@:#$%^&<>?.|]+/y;
    word.lastIndex = start;
    return { start, end: start + (word.exec(source)?.[0].length ?? 1) };
}

/** `file:line:column: stage error [code]: message`, as compilers conventionally report. */
export function shortForm(
    diagnostic: Pick<Diagnostic, 'stage' | 'code' | 'message'>,
    file: string,
    location?: SourceLocation,
): string {
    const where = location ? `${file}:${location.line}:${location.column}` : file;
    return `${where}: ${diagnostic.stage} error [${diagnostic.code}]: ${diagnostic.message}`;
}

const colors = {
    error: '\x1b[1;31m',
    note: '\x1b[1;34m',
    bold: '\x1b[1m',
    reset: '\x1b[0m',
};
type Color = keyof typeof colors;

const TAB = '    ';

type Mark = { line: number; column: number; width: number; primary: boolean; label: string };

/** The part of a span that is on its first line, in displayed columns. */
function mark(lines: string[], source: string, span: Span, primary: boolean, label: string): Mark {
    const { line, column } = locate(source, span.start),
        text = lines[line - 1] ?? '';
    const display = (upTo: number) => text.slice(0, upTo).replaceAll('\t', TAB).length;
    const from = display(column - 1),
        length = Math.max(0, span.end - span.start),
        to = display(Math.min(text.length, column - 1 + length));
    return { line, column: from, width: Math.max(1, to - from), primary, label };
}

/**
 * The source lines that the marks are on, each with its marks under it. Lines between them
 * are left out, but for a single one, which takes no more room than saying so.
 */
export function excerpt(
    source: string,
    diagnostic: Pick<Diagnostic, 'primary' | 'related'>,
    color = false,
): string[] {
    const lines = source.split('\n');
    const marks: Mark[] = diagnostic.related
        .filter((r) => !r.hideSource)
        .map((r) => mark(lines, source, r.span, false, r.label));
    if (diagnostic.primary) {
        const { span, label = '' } = diagnostic.primary;
        marks.push(mark(lines, source, span, true, label));
    }
    if (!marks.length) return [];
    const paint = (name: Color, text: string) =>
        color ? colors[name] + text + colors.reset : text;
    const numbers = [...new Set(marks.map((m) => m.line))].sort((a, b) => a - b);
    const gutter = String(numbers.at(-1)).length;
    const row = (number: number | '', text: string) =>
        `${paint('note', `${String(number).padStart(gutter)} |`)}${text ? ' ' + text : ''}`;
    const source_ = (number: number) =>
        row(number, (lines[number - 1] ?? '').replaceAll('\t', TAB).trimEnd());
    const out = [row('', '')];
    let previous: number | undefined;
    for (const number of numbers) {
        if (previous !== undefined && number === previous + 2) out.push(source_(number - 1));
        else if (previous !== undefined && number > previous + 2) out.push(paint('note', '...'));
        out.push(source_(number));
        for (const m of marks
            .filter((m) => m.line === number)
            .sort((a, b) => Number(b.primary) - Number(a.primary) || a.column - b.column)) {
            const under = (m.primary ? '^' : '-').repeat(m.width) + (m.label ? ' ' + m.label : '');
            out.push(row('', ' '.repeat(m.column) + paint(m.primary ? 'error' : 'note', under)));
        }
        previous = number;
    }
    return out;
}

/** A diagnostic as it is shown to a person: the message, the source, and any help. */
export function renderDiagnostic(
    diagnostic: Diagnostic,
    source: string,
    options: { file?: string; color?: boolean } = {},
): string {
    const { file = '<source>', color = false } = options;
    const paint = (name: Color, text: string) =>
        color ? colors[name] + text + colors.reset : text;
    const out = [
        paint('error', `${diagnostic.stage} error [${diagnostic.code}]`) +
            paint('bold', `: ${diagnostic.message}`),
    ];
    const at = diagnostic.primary && locate(source, diagnostic.primary.span.start);
    out.push(`  ${paint('note', '-->')} ${file}${at ? `:${at.line}:${at.column}` : ''}`);
    out.push(...excerpt(source, diagnostic, color).map((line) => '  ' + line));
    for (const help of diagnostic.help) out.push(`  ${paint('note', '= help:')} ${help}`);
    return out.join('\n');
}

/** Render file-qualified marks without ever applying another file's offsets to this source. */
export function renderSourceDiagnostic(
    diagnostic: Diagnostic,
    sources: SourceRegistry,
    /** `file` names the program for a diagnostic that is about no one source. */
    options: { file?: string; color?: boolean } = {},
): string {
    const ids = [
        ...new Set([
            ...(diagnostic.primary?.sourceId ? [diagnostic.primary.sourceId] : []),
            ...diagnostic.related.flatMap((r) => (r.sourceId ? [r.sourceId] : [])),
        ]),
    ];
    if (!ids.length) return renderDiagnostic(diagnostic, '', options);
    const first = sources.get(ids[0]!);
    const local = (id: string): Diagnostic => ({
        ...diagnostic,
        primary: diagnostic.primary?.sourceId === id ? diagnostic.primary : undefined,
        related: diagnostic.related.filter((r) => r.sourceId === id),
    });
    const out = [
        renderDiagnostic({ ...local(first.id), help: [] }, first.text, {
            ...options,
            file: first.path,
        }),
    ];
    for (const id of ids.slice(1)) {
        const source = sources.get(id);
        const marks = local(id);
        const at = marks.primary?.span.start ?? marks.related[0]?.span.start;
        const position = at === undefined ? undefined : locate(source.text, at);
        out.push(`  --> ${source.path}${position ? `:${position.line}:${position.column}` : ''}`);
        out.push(...excerpt(source.text, marks, options.color).map((line) => '  ' + line));
        // An opaque declaration's source line contains the private representation. Keep
        // its public location and label without copying that line into importer diagnostics.
        for (const mark of marks.related.filter((r) => r.hideSource))
            out.push(`  = note: ${mark.label}`);
    }
    for (const help of diagnostic.help) out.push(`  = help: ${help}`);
    return out.join('\n');
}
