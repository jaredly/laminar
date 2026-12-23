import { readSourceLayoutTolerant, scanSource } from '../parser-generator/lexer.ts';
import { captureSourceSyntax } from '../parser-generator/highlight.ts';
import type { HighlightRole } from '../parser-generator/highlight-metadata.ts';
import { syntax } from './frontend/laminar-syntax.ts';
import { isDocLine } from './frontend/doc-comments.ts';

export type { HighlightRole } from '../parser-generator/highlight-metadata.ts';
export type HighlightSpan = {
    start: number;
    end: number;
    role: HighlightRole;
    basis: 'lexical' | 'grammar';
};
export type HighlightReport = { spans: HighlightSpan[]; grammarComplete: boolean };

/** Color every editor buffer independently of parsing, actions, checking, and execution. */
export function highlightSource(
    source: string,
    options: { grammarBudget?: number } = {},
): HighlightReport {
    const tokens = scanSource(source);
    const read = readSourceLayoutTolerant(source);
    const result = captureSourceSyntax(
        syntax,
        read.root,
        options.grammarBudget ?? 500_000,
        'File',
        'TopItem',
    );
    const captures = result.captures.filter(
        (c) => c.start >= 0 && c.end <= source.length && c.end > c.start,
    );
    // Narrow captures win. Stable sorting preserves grammar order on equal spans.
    captures.sort((a, b) => a.start - b.start || a.end - b.end);
    let next = 0;
    let active: typeof captures = [];
    const spans: HighlightSpan[] = [];
    for (const token of tokens) {
        if (token.kind === 'whitespace' || token.kind === 'unknown') continue;
        let role: HighlightRole = token.kind,
            basis: HighlightSpan['basis'] = 'lexical';
        if (token.kind === 'comment' && isDocLine(source, token)) role = 'doc-comment';
        if (token.kind === 'identifier') {
            while (next < captures.length && captures[next].start <= token.start)
                active.push(captures[next++]);
            active = active.filter((c) => c.end >= token.end);
            const smallest = active.reduce<(typeof captures)[number] | undefined>(
                (best, c) => (!best || c.end - c.start < best.end - best.start ? c : best),
                undefined,
            );
            const roles = new Set(
                active
                    .filter((c) => c.start === smallest!.start && c.end === smallest!.end)
                    .map((c) => c.role),
            );
            // Equal candidates that disagree have no strong interpretation; stay generic. A word that
            // the grammar spells out is one whatever its place is for, such as `true` as a parameter.
            const only = roles.has('keyword') ? 'keyword' : roles.size === 1 ? [...roles][0] : null;
            if (only) {
                role = only;
                basis = 'grammar';
            }
        }
        spans.push({ start: token.start, end: token.end, role, basis });
    }
    return { spans, grammarComplete: result.complete && read.complete };
}
