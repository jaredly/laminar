import type { AnalysisUnit, DocumentAnalysis } from './analyze.ts';
import { walkSyntax } from './lexical.ts';
import { symbolAt } from './queries.ts';
import type { Declaration } from './source-index.ts';

export type InlayHintOptions =
    | false
    | Readonly<{
          bindings?: boolean;
          parameters?: boolean;
      }>;

export type InlayHint = Readonly<{
    offset: number;
    label: string;
    kind: 'type' | 'parameter';
    paddingLeft?: boolean;
    paddingRight?: boolean;
}>;

type Positioned = { loc?: number; end?: number; sourceName?: { loc: number; end: number } };
type Tree = Positioned & Record<string, unknown>;
type Pat = Tree & { type?: string; text?: string; invented?: boolean };

const isSimplePattern = (
    pat: unknown,
): pat is Tree & { sourceName: { loc: number; end: number } } => {
    const value = pat as Pat | undefined;
    return (
        value?.type === 'id' &&
        !value.invented &&
        typeof value.sourceName?.loc === 'number' &&
        typeof value.sourceName?.end === 'number'
    );
};

function bindingHints(analysis: DocumentAnalysis, unit: AnalysisUnit, hints: InlayHint[]): void {
    const bySelection = new Map<string, Declaration>();
    const byStart = new Map<number, Declaration>();
    for (const declaration of analysis.declarations) {
        if (
            declaration.sourceId !== unit.id ||
            declaration.kind !== 'binding' ||
            declaration.trust !== 'checked' ||
            declaration.shorthand ||
            !declaration.type
        )
            continue;
        bySelection.set(`${declaration.selection.start}:${declaration.selection.end}`, declaration);
        if (!byStart.has(declaration.selection.start))
            byStart.set(declaration.selection.start, declaration);
    }
    const seen = new Set<number>();
    const addBinding = (pattern: unknown): void => {
        if (!isSimplePattern(pattern)) return;
        const { loc, end } = pattern.sourceName;
        if (seen.has(loc)) return;
        const declaration = bySelection.get(`${loc}:${end}`) ?? byStart.get(loc);
        if (!declaration?.type) return;
        seen.add(loc);
        hints.push({ offset: end, label: `: ${declaration.type}`, kind: 'type' });
    };
    for (const item of unit.parse.items) {
        if (item.kind !== 'valid') continue;
        walkSyntax(item.value, (node) => {
            if (node.type === 'fn' && Array.isArray(node.args)) {
                for (const arg of node.args as { pat?: unknown; typ?: unknown }[]) {
                    if (arg.typ !== undefined && arg.typ !== null) continue;
                    addBinding(arg.pat);
                }
            } else if (node.type === 'let') {
                addBinding(node.pat);
            } else if (node.type === 'for') {
                addBinding(node.key);
                const pat = node.pat as Pat | undefined;
                addBinding(pat?.type === 'lens' ? pat.inner : pat);
            }
        });
    }
}

function termStart(unit: AnalysisUnit, term: Tree): number | undefined {
    if (term.type === 'lens' && term.lens && typeof term.lens === 'object') {
        const inner = termStart(unit, term.lens as Tree);
        if (inner === undefined) return undefined;
        let at = inner;
        while (at > 0 && /\s/.test(unit.text[at - 1]!)) at--;
        return at > 0 && unit.text[at - 1] === '~' ? at - 1 : inner;
    }
    if (typeof term.sourceName?.loc === 'number') return term.sourceName.loc;
    return typeof term.loc === 'number' && term.loc >= 0 ? term.loc : undefined;
}

function parameterHints(analysis: DocumentAnalysis, unit: AnalysisUnit, hints: InlayHint[]): void {
    for (const item of unit.parse.items) {
        if (item.kind !== 'valid') continue;
        walkSyntax(item.value, (node) => {
            if (node.type !== 'apply' || !Array.isArray(node.args)) return;
            const fn = node.fn as Tree | undefined;
            if (!fn || (fn.type !== 'id' && fn.type !== 'field')) return;
            const callee = fn.sourceName?.loc ?? fn.loc;
            if (typeof callee !== 'number') return;
            const declaration = symbolAt(analysis, unit.id, callee)?.declaration;
            if (
                !declaration ||
                declaration.trust !== 'checked' ||
                !declaration.parameters ||
                declaration.parameters.length < 2
            )
                return;
            const { parameters } = declaration;
            const args = node.args as Tree[];
            // Missing or extra arguments mean the call is incomplete or does not match the named
            // function; do not guess where a label belongs.
            if (args.length !== parameters.length) return;
            args.forEach((arg, index) => {
                const name = parameters[index]!;
                if (arg.type === 'id' && arg.text === name) return;
                const offset = termStart(unit, arg);
                if (offset === undefined) return;
                hints.push({
                    offset,
                    label: `${name}:`,
                    kind: 'parameter',
                    paddingRight: true,
                });
            });
        });
    }
}

/** Inferred binding types and selected parameter labels for one unit. */
export function inlayHints(
    analysis: DocumentAnalysis,
    unit: AnalysisUnit,
    options: InlayHintOptions = {},
): InlayHint[] {
    if (options === false) return [];
    const hints: InlayHint[] = [];
    if (options.bindings !== false) bindingHints(analysis, unit, hints);
    if (options.parameters !== false) parameterHints(analysis, unit, hints);
    const unique = new Map<string, InlayHint>();
    for (const hint of hints) unique.set(`${hint.offset}:${hint.kind}:${hint.label}`, hint);
    return [...unique.values()].sort(
        (left, right) =>
            left.offset - right.offset ||
            left.kind.localeCompare(right.kind) ||
            left.label.localeCompare(right.label),
    );
}
