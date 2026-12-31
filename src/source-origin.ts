// Span origins for a composed source: linked platform entry text and compiler-injected imports
// live in one checked source unit, but diagnostics and queries must identify the authored file and
// offset they came from. The compiler core works on explicit sources; adapters decide when to map.
import { CompileError } from './core/errors.ts';
import type { Diagnostic, DiagnosticFixEdit, Span } from './diagnostics.ts';
import { SourceRegistry, type SourceUnit } from './sources.ts';

/** A region of a composed source text, by where its bytes came from. */
export type SourceOriginRegion =
    | {
          readonly kind: 'source';
          /** Range in the composed source. */
          readonly start: number;
          readonly end: number;
          /** Authored source the region came from. */
          readonly source: SourceUnit;
          /** Offset in `source.text` matching `start`. */
          readonly sourceStart: number;
      }
    | {
          readonly kind: 'generated';
          /** Range in the composed source that the compiler generated. */
          readonly start: number;
          readonly end: number;
      };

/** The origins of one composed source unit, whose identity is `hostId`. */
export type SourceOriginMap = {
    readonly hostId: string;
    readonly regions: readonly SourceOriginRegion[];
};

/** Map a span of the composed source to the authored source it came from, when it has one. */
export function mapSourceSpan(
    origins: SourceOriginMap,
    span: Span,
): { source: SourceUnit; span: Span } | undefined {
    if (span.start < 0) return undefined;
    for (const region of origins.regions) {
        if (span.start < region.start || span.start >= region.end) continue;
        if (region.kind !== 'source') return undefined;
        const start = region.sourceStart + (span.start - region.start);
        const end = region.sourceStart + (Math.min(span.end, region.end) - region.start);
        return { source: region.source, span: { start, end } };
    }
    return undefined;
}

function remapMark<T extends { sourceId?: string; span: Span }>(
    mark: T,
    origins: SourceOriginMap,
): T {
    if (mark.sourceId !== origins.hostId) return mark;
    const mapped = mapSourceSpan(origins, mark.span);
    if (!mapped) return mark;
    return { ...mark, sourceId: mapped.source.id, span: mapped.span };
}

function remapEdit(edit: DiagnosticFixEdit, origins: SourceOriginMap): DiagnosticFixEdit {
    if (edit.sourceId === undefined) {
        const mapped = mapSourceSpan(origins, edit.span);
        return mapped ? { ...edit, span: mapped.span, sourceId: mapped.source.id } : edit;
    }
    if (edit.sourceId !== origins.hostId) return edit;
    const mapped = mapSourceSpan(origins, edit.span);
    if (!mapped) return edit;
    return { ...edit, sourceId: mapped.source.id, span: mapped.span };
}

/** Rewrite every mark of a diagnostic that points into the composed source. */
export function remapDiagnostic(diagnostic: Diagnostic, origins: SourceOriginMap): Diagnostic {
    const primary = diagnostic.primary && remapMark(diagnostic.primary, origins);
    const related = diagnostic.related.map((mark) => remapMark(mark, origins));
    const fixes = diagnostic.fixes?.map((fix) => ({
        ...fix,
        edits: fix.edits.map((edit) => remapEdit(edit, origins)),
    }));
    return {
        ...diagnostic,
        ...(primary ? { primary } : {}),
        related,
        ...(fixes ? { fixes } : {}),
    };
}

function registryWithOrigins(
    sources: SourceRegistry | undefined,
    origins: SourceOriginMap,
): SourceRegistry | undefined {
    if (!sources) return undefined;
    const units = new Map<string, SourceUnit>();
    for (const unit of sources.list()) units.set(unit.id, unit);
    for (const region of origins.regions)
        if (region.kind === 'source') units.set(region.source.id, region.source);
    return new SourceRegistry(units.values());
}

function copyError(
    error: CompileError,
    detail: {
        diagnostics?: readonly Diagnostic[];
        sources?: SourceRegistry;
        sourceOrigins?: SourceOriginMap;
    },
): CompileError {
    return new CompileError(error.stage, error.code, error.message, error.location, {
        diagnostics: detail.diagnostics ?? error.diagnostics,
        source: error.source,
        sources: detail.sources ?? error.sources,
        omitted: error.omitted,
        cause: error.cause,
        ...(detail.sourceOrigins ? { sourceOrigins: detail.sourceOrigins } : {}),
    });
}

/** Attach the origin map of the composed source whose checking produced an error. */
export function withSourceOrigins(error: CompileError, origins: SourceOriginMap): CompileError {
    if (error.sourceOrigins === origins) return error;
    return copyError(error, { sourceOrigins: origins });
}

/** Remap a compile error's diagnostics back to their authored sources, when it carries origins. */
export function remapCompileError(
    error: CompileError,
    origins: SourceOriginMap | undefined = error.sourceOrigins,
): CompileError {
    if (!origins) return error;
    const diagnostics = error.diagnostics.map((diagnostic) => remapDiagnostic(diagnostic, origins));
    const sources = registryWithOrigins(error.sources, origins);
    return copyError(error, { diagnostics, sources });
}

/** Keep only diagnostics matching `predicate`, preserving their source registry. */
export function filterCompileError(
    error: CompileError,
    predicate: (diagnostic: Diagnostic) => boolean,
): CompileError | undefined {
    const diagnostics = error.diagnostics.filter(predicate);
    if (!diagnostics.length) return undefined;
    const first = diagnostics[0]!;
    return new CompileError(first.stage, first.code, first.message, error.location, {
        diagnostics,
        source: error.source,
        sources: error.sources,
        omitted: error.omitted,
    });
}

/** The authored file a diagnostic's primary mark names, if it has one. */
export function primarySourcePath(error: CompileError, diagnostic: Diagnostic): string | undefined {
    const id = diagnostic.primary?.sourceId;
    if (id === undefined) return undefined;
    return error.sources?.list().find((unit) => unit.id === id)?.path ?? id;
}
