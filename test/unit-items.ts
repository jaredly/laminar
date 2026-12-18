// Test helper: the items `analyzeUnit` takes, for a test that starts from source text. A source
// with a parse error throws the parser's diagnostics; imports and the header are left out, as
// the module loader handles them.
import { CompileError } from '../src/core/errors.ts';
import { parseSource } from '../src/parse.ts';
import { indexDocComments } from '../src/frontend/doc-comments.ts';
import { isHeader, type ImportItem, type HeaderItem, type TopItem } from '../src/frontend/ast.ts';
import { analyzeUnit } from '../src/frontend/unit-check.ts';
import type { SourceUnit } from '../src/sources.ts';

type AnalyzeOptions = Parameters<typeof analyzeUnit>[1];

export function unitItems(text: string) {
    const report = parseSource(text);
    if (report.diagnostics.length || !report.complete)
        throw CompileError.of(text, report.diagnostics);
    const items = report.items.map((parsed) => {
        if (parsed.kind !== 'valid') throw new Error('invalid item passed the parse gate');
        return parsed.value;
    });
    return {
        docs: indexDocComments(text, report),
        items: items.filter(
            (item): item is Exclude<TopItem, ImportItem | HeaderItem> =>
                item.type !== 'import' && !isHeader(item),
        ),
    };
}

/** `analyzeUnit` on a unit given as source text. */
export function analyzeText(unit: SourceUnit, options: Omit<AnalyzeOptions, 'items' | 'docs'>) {
    return analyzeUnit(unit, { ...options, ...unitItems(unit.text) });
}
