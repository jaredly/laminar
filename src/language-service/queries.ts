import type { Span } from '../diagnostics.ts';
import type { DocumentAnalysis } from './analyze.ts';

const contains = (span: Readonly<Span>, offset: number): boolean =>
    span.start <= offset && offset < span.end;

export function symbolAt(analysis: DocumentAnalysis, sourceId: string, offset: number) {
    const occurrence = analysis.occurrences.find(
        (one) => one.sourceId === sourceId && contains(one.span, offset),
    );
    const declaration = occurrence
        ? analysis.declarations.find((one) => one.id === occurrence.target)
        : analysis.declarations.find(
              (one) => one.sourceId === sourceId && contains(one.selection, offset),
          );
    if (!occurrence && !declaration) return undefined;
    return {
        occurrence,
        declaration,
        type: occurrence?.type ?? declaration?.type,
    };
}
