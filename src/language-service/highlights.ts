/**
 * What an editor shows about each name of one checked document: the semantic token modifiers,
 * and a line that says them in words.
 */
import type { SemanticType } from '../core/semantic.ts';
import type { Span } from '../diagnostics.ts';
import { printSemanticFlow } from '../typed-ir/print-typed.ts';
import { accessModifiers, purityModifiers, type SemanticToken } from './semantic-tokens.ts';
import {
    displayName,
    sourceIndex,
    type Declaration,
    type IndexedProgram,
    type IndexedSource,
    type Occurrence,
} from './source-index.ts';
import type { Purity } from './purity.ts';

export type Highlight = {
    /** UTF-16 offsets in the document's text. */
    span: Span;
    /** `function` where the name is known to hold one, whether or not it is also a variable. */
    kind: 'variable' | 'function';
    modifiers: SemanticToken['modifiers'][number][];
    description: string;
};

type Named = { access?: Declaration['access']; purity?: Purity; type?: string };

const accessLabels = {
    shared: 'shared',
    mut: 'mut',
    lens: 'lens',
    'mut-lens': 'mut lens',
    'own-lens': 'own lens',
} as const;

/** Pure syntax makes every binding `mut` and every lens writable, so it does not say so. */
const pureAccessLabels = {
    shared: '',
    mut: '',
    lens: 'lens',
    'mut-lens': 'lens',
    'own-lens': 'own lens',
} as const;

function highlight(span: Span, { access, purity, type }: Named, pure: boolean): Highlight {
    const modifiers = [...accessModifiers(access), ...purityModifiers(purity)];
    // A global holds its value as a shared variable does.
    const label = (pure ? pureAccessLabels : accessLabels)[access ?? 'shared'];
    let description: string;
    if (purity) {
        const parts = [
            purity.effectNames.length && `performs ${purity.effectNames.join(', ')}`,
            purity.errorNames.length && `throws ${purity.errorNames.join(', ')}`,
        ].filter(Boolean);
        description = [
            access !== 'shared' && access !== undefined && label,
            parts.join('; ') || 'no effects or errors of its own',
        ]
            .filter(Boolean)
            .join('; ');
    } else description = [label, type].filter(Boolean).join(': ');
    return {
        span: { start: span.start, end: span.end },
        kind: purity ? 'function' : 'variable',
        modifiers: pure ? modifiers.filter((modifier) => modifier !== 'mutable') : modifiers,
        description,
    };
}

/**
 * The variable and function names of one document, in source order. Types, fields and
 * constructors are not listed, nor is a name the checker did not resolve.
 */
export function documentHighlights(
    checked: IndexedProgram,
    document: IndexedSource,
    { pure = false }: { pure?: boolean } = {},
): Highlight[] {
    const { declarations, occurrences } = sourceIndex([document], checked, {
        namesOnly: true,
    });
    return indexedHighlights(document.source.text, declarations, occurrences, pure);
}

export function indexedHighlights(
    text: string,
    declarations: readonly Declaration[],
    occurrences: readonly Occurrence[],
    pure: boolean,
): Highlight[] {
    const found = new Map<number, Highlight>();
    const add = (span: Span, named: Named): void => {
        // Only a written name: not a generated `$` binding, nor an operator that names a builtin.
        if (found.has(span.start) || !/^[\p{L}_]/u.test(text.slice(span.start, span.end))) return;
        found.set(span.start, highlight(span, named, pure));
    };
    // A use has the type read there. One type object is shared by many uses, so print it once.
    const printed = new Map<SemanticType, string>();
    const print = (type: SemanticType): string => {
        let text = printed.get(type);
        if (text === undefined)
            printed.set(
                type,
                (text = printSemanticFlow({ tag: 'plain', value: type }, displayName)),
            );
        return text;
    };
    const named = ({ access, purity, semanticType, type }: Declaration | Occurrence): Named => ({
        access,
        purity,
        type: semanticType ? print(semanticType) : type,
    });
    for (const one of declarations) {
        const constant = one.kind === 'constant' && one.semanticType !== undefined;
        if (one.kind === 'type' || one.kind === 'constructor' || one.kind === 'test') continue;
        if (one.access || one.purity || constant) add(one.selection, named(one));
    }
    for (const one of occurrences) {
        const { access, purity, semanticType } = one;
        const data = one.value && semanticType !== undefined && semanticType.tag !== 'variable';
        if (access || purity || data) add(one.span, named(one));
    }
    return [...found.values()].sort((left, right) => left.span.start - right.span.start);
}
