import { DiagnosticSeverity, type Diagnostic } from 'vscode-languageserver';
import type { AnalysisUnit, DocumentAnalysis } from '../language-service/analyze.ts';

export const documentStart = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };

export function presentDiagnostics(
    analysis: DocumentAnalysis,
    uriFor: (unit: AnalysisUnit) => string,
    includeRelated: boolean,
): { uri: string; diagnostic: Diagnostic }[] {
    const units = new Map(analysis.units.map((unit) => [unit.id, unit]));
    const root = units.get(analysis.rootId);
    const result: { uri: string; diagnostic: Diagnostic }[] = analysis.diagnostics.map(
        (diagnostic) => {
            const primary = diagnostic.primary;
            const unit = primary?.sourceId ? units.get(primary.sourceId) : root;
            const related = diagnostic.related.flatMap((mark) => {
                const source = mark.sourceId ? units.get(mark.sourceId) : unit;
                return source && !mark.hideSource
                    ? [
                          {
                              location: {
                                  uri: uriFor(source),
                                  range: source.lines.range(mark.span),
                              },
                              message: mark.label,
                          },
                      ]
                    : [];
            });
            const label =
                primary?.label && primary.label !== diagnostic.message ? primary.label : undefined;
            return {
                uri: unit ? uriFor(unit) : analysis.document.uri,
                diagnostic: {
                    source: 'laminar',
                    severity: DiagnosticSeverity.Error,
                    code: diagnostic.code,
                    range: primary && unit ? unit.lines.range(primary.span) : documentStart,
                    message: [diagnostic.message, label, ...diagnostic.help]
                        .filter(Boolean)
                        .join('\n'),
                    relatedInformation: includeRelated && related.length ? related : undefined,
                },
            };
        },
    );
    if (analysis.omittedDiagnostics) {
        result.push({
            uri: root ? uriFor(root) : analysis.document.uri,
            diagnostic: {
                source: 'laminar',
                severity: DiagnosticSeverity.Information,
                code: 'omitted-diagnostics',
                range: documentStart,
                message: `${analysis.omittedDiagnostics} additional Laminar diagnostics were omitted.`,
                relatedInformation: undefined,
            },
        });
    }
    return result;
}
