import { printSemanticFlow } from '../typed-ir/print-typed.ts';
import type { AnalysisUnit, DocumentAnalysis } from './analyze.ts';
import { displayName } from './source-index.ts';

/** Inferred signatures for the checked, unsigned value definitions of one source file. */
export function definitionTypes(analysis: DocumentAnalysis, unit: AnalysisUnit) {
    const topLevel = new Set(
        unit.parse.items.flatMap((item) =>
            item.kind === 'valid' && (item.value.type === 'fn' || item.value.type === 'const')
                ? [item.span.start]
                : [],
        ),
    );
    const declarations = analysis.declarations.filter((decl) => decl.sourceId === unit.id);
    const signed = new Set(declarations.flatMap((decl) => (decl.target ? [decl.target] : [])));
    return declarations.flatMap((decl) => {
        if (decl.trust !== 'checked' || !topLevel.has(decl.span.start) || signed.has(decl.id))
            return [];
        // Constants are checked as zero-argument functions. Show the type of the value they name.
        const type =
            decl.kind === 'constant' && decl.semanticType
                ? printSemanticFlow({ tag: 'plain', value: decl.semanticType }, displayName)
                : decl.kind === 'function'
                  ? decl.type
                  : undefined;
        if (!type) return [];
        return [
            {
                id: decl.id,
                offset: decl.span.start,
                label: `${decl.name} :: ${type}`,
                signature: decl.writableType && `${decl.name} :: ${decl.writableType}`,
                insertionOffset: decl.documentationOffset ?? decl.span.start,
            },
        ];
    });
}
