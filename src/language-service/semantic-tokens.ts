import { highlightSource, type HighlightRole } from '../highlight.ts';
import type { Span } from '../diagnostics.ts';
import type { BuiltinInfo } from '../frontend/builtin-docs.ts';
import { builtinInfoByName, builtinInfoByTarget } from '../frontend/builtin-docs.ts';
import type { AnalysisUnit, DocumentAnalysis } from './analyze.ts';
import type { Declaration, Occurrence } from './source-index.ts';

/** Standard LSP semantic token type names, in legend order. */
export const semanticTokenTypes = [
    'function',
    'type',
    'variable',
    'parameter',
    'property',
    'enumMember',
    'keyword',
    'comment',
    'string',
    'number',
    'operator',
] as const;

/** Standard LSP semantic token modifier names, in legend order. */
export const semanticTokenModifiers = [
    'declaration',
    'readonly',
    'defaultLibrary',
    'documentation',
    'mutable',
    'lens',
    'owned',
    'effectful',
    'throwing',
] as const;

export type SemanticToken = Readonly<{
    span: Readonly<Span>;
    type: (typeof semanticTokenTypes)[number];
    modifiers: readonly (typeof semanticTokenModifiers)[number][];
}>;

type TokenType = SemanticToken['type'];
type Modifier = SemanticToken['modifiers'][number];

const roleTokens: Partial<
    Record<HighlightRole, { type: TokenType; modifiers?: readonly Modifier[] }>
> = {
    keyword: { type: 'keyword' },
    operator: { type: 'operator' },
    number: { type: 'number' },
    string: { type: 'string' },
    escape: { type: 'string' },
    comment: { type: 'comment' },
    'doc-comment': { type: 'comment', modifiers: ['documentation'] },
    // Grammar roles are not proof of symbol identity, but they still describe these
    // non-generic positions when checking has not resolved a declaration or occurrence.
    'function-declaration': { type: 'function' },
    'parameter-declaration': { type: 'parameter' },
    type: { type: 'type' },
    field: { type: 'property' },
};

const opaqueRoles = new Set<HighlightRole>(['comment', 'doc-comment', 'string', 'escape']);

const modifierOrder = new Map(semanticTokenModifiers.map((name, index) => [name, index]));
const orderedModifiers = (modifiers: ReadonlySet<Modifier>): Modifier[] =>
    [...modifiers].sort((left, right) => modifierOrder.get(left)! - modifierOrder.get(right)!);

function declarationType(declaration: Declaration): TokenType {
    switch (declaration.kind) {
        case 'function':
        case 'signature':
        case 'test':
            return 'function';
        case 'type':
            return 'type';
        case 'constant':
            return 'variable';
        case 'constructor':
            return 'enumMember';
        case 'binding':
            return declaration.parameter ? 'parameter' : 'variable';
    }
}

/** Mutable, lens and owned modifiers of a variable's binding access. Shared adds none. */
export function accessModifiers(access: Declaration['access']): Modifier[] {
    switch (access) {
        case 'mut':
            return ['mutable'];
        case 'lens':
            return ['lens'];
        case 'mut-lens':
            return ['lens', 'mutable'];
        case 'own-lens':
            return ['lens', 'mutable', 'owned'];
        case 'shared':
        case undefined:
            return [];
    }
}

/** Effect and throw modifiers of calling a function, judged at the place they are given. */
export function purityModifiers(purity: Declaration['purity']): Modifier[] {
    const modifiers: Modifier[] = [];
    if (purity && purity.effectNames.length > 0) modifiers.push('effectful');
    if (purity && purity.errorNames.length > 0) modifiers.push('throwing');
    return modifiers;
}

function declarationModifiers(declaration: Declaration): ReadonlySet<Modifier> {
    const modifiers = new Set<Modifier>(['declaration']);
    if (declaration.kind === 'constant') modifiers.add('readonly');
    for (const modifier of accessModifiers(declaration.access)) modifiers.add(modifier);
    for (const modifier of purityModifiers(declaration.purity)) modifiers.add(modifier);
    return modifiers;
}

function occurrenceToken(
    occurrence: Occurrence,
    declaration: Declaration | undefined,
): { type: TokenType; modifiers: Modifier[] } {
    if (declaration) {
        const modifiers = new Set<Modifier>();
        if (declaration.kind === 'constant') modifiers.add('readonly');
        if (
            occurrence.target.startsWith('native/') ||
            builtinInfoByTarget(occurrence.target) !== undefined
        )
            modifiers.add('defaultLibrary');
        return { type: declarationType(declaration), modifiers: orderedModifiers(modifiers) };
    }
    const builtin: BuiltinInfo | undefined = builtinInfoByTarget(occurrence.target);
    if (builtin) {
        return {
            type: builtin.kind === 'type' ? 'type' : 'function',
            modifiers: ['defaultLibrary'],
        };
    }
    if (occurrence.target.startsWith('native/'))
        return { type: 'function', modifiers: ['defaultLibrary'] };
    if (occurrence.target.startsWith('constructor/'))
        return { type: 'enumMember', modifiers: ['defaultLibrary'] };
    return {
        type: occurrence.semanticType?.tag === 'fn' ? 'function' : 'variable',
        modifiers: [],
    };
}

type Resolved = {
    span: Span;
    type: TokenType;
    modifiers: Set<Modifier>;
};

function subtract(spans: readonly Span[], blockers: readonly Span[]): Span[] {
    let pieces = [...spans];
    for (const blocker of blockers) {
        const next: Span[] = [];
        for (const piece of pieces) {
            if (blocker.end <= piece.start || blocker.start >= piece.end) {
                next.push(piece);
                continue;
            }
            if (blocker.start > piece.start) next.push({ start: piece.start, end: blocker.start });
            if (blocker.end < piece.end) next.push({ start: blocker.end, end: piece.end });
        }
        pieces = next;
    }
    return pieces;
}

/** Semantic token spans for one unit: resolved identities over the tolerant lexical highlight. */
export function semanticTokens(analysis: DocumentAnalysis, unit: AnalysisUnit): SemanticToken[] {
    const highlight = highlightSource(unit.text);
    const textLength = unit.text.length;
    const base: { span: Span; type: TokenType; modifiers: Modifier[] }[] = [];
    const opaque: Span[] = [];
    for (const span of highlight.spans) {
        if (opaqueRoles.has(span.role)) opaque.push({ start: span.start, end: span.end });
        const text = unit.text.slice(span.start, span.end);
        let token = roleTokens[span.role];
        if (!token && span.role === 'identifier') {
            const info = builtinInfoByName(text);
            if (info && !text.includes('.'))
                token = {
                    type: info.kind === 'type' ? 'type' : 'function',
                    modifiers: ['defaultLibrary'],
                };
        }
        if (!token) continue;
        const modifiers = new Set<Modifier>(token.modifiers ?? []);
        if (token.type === 'type' && builtinInfoByName(text)?.kind === 'type')
            modifiers.add('defaultLibrary');
        base.push({
            span: { start: span.start, end: span.end },
            type: token.type,
            modifiers: orderedModifiers(modifiers),
        });
    }

    const declarations = new Map<string, Declaration>();
    for (const declaration of analysis.declarations) {
        if (!declarations.has(declaration.id)) declarations.set(declaration.id, declaration);
    }
    const resolved = new Map<string, Resolved>();
    const addResolved = (span: Span, type: TokenType, modifiers: Iterable<Modifier>): void => {
        if (span.start < 0 || span.end > textLength || span.end <= span.start) return;
        if (opaque.some((cover) => cover.start <= span.start && span.end <= cover.end)) return;
        const key = `${span.start}:${span.end}`;
        const existing = resolved.get(key);
        if (existing) {
            for (const modifier of modifiers) existing.modifiers.add(modifier);
        } else {
            resolved.set(key, {
                span: { ...span },
                type,
                modifiers: new Set(modifiers),
            });
        }
    };

    for (const declaration of analysis.declarations) {
        if (declaration.sourceId !== unit.id) continue;
        addResolved(
            declaration.selection,
            declarationType(declaration),
            declarationModifiers(declaration),
        );
    }
    for (const occurrence of analysis.occurrences) {
        if (occurrence.sourceId !== unit.id) continue;
        const declaration = declarations.get(occurrence.target);
        const token = occurrenceToken(occurrence, declaration);
        addResolved(occurrence.span, token.type, [
            ...token.modifiers,
            ...accessModifiers(occurrence.access),
            ...purityModifiers(occurrence.purity),
        ]);
    }

    const resolvedList = [...resolved.values()].sort(
        (left, right) => left.span.start - right.span.start || right.span.end - left.span.end,
    );
    const nonOverlapping: Resolved[] = [];
    let previousEnd = -1;
    for (const token of resolvedList) {
        if (token.span.start < previousEnd) continue;
        nonOverlapping.push(token);
        previousEnd = token.span.end;
    }

    const blockers = nonOverlapping.map(({ span }) => span);
    const combined: { span: Span; type: TokenType; modifiers: readonly Modifier[] }[] = [];
    for (const token of base) {
        for (const piece of subtract([token.span], blockers))
            combined.push({ span: piece, type: token.type, modifiers: token.modifiers });
    }
    for (const token of nonOverlapping) {
        combined.push({
            span: token.span,
            type: token.type,
            modifiers: orderedModifiers(token.modifiers),
        });
    }

    combined.sort(
        (left, right) =>
            left.span.start - right.span.start ||
            left.span.end - right.span.end ||
            left.type.localeCompare(right.type),
    );

    const tokens: SemanticToken[] = [];
    const sameToken = (left: SemanticToken, right: SemanticToken): boolean =>
        left.type === right.type &&
        left.modifiers.length === right.modifiers.length &&
        left.modifiers.every((modifier, index) => modifier === right.modifiers[index]);
    for (const token of combined) {
        for (const span of unit.lines.splitLines(token.span)) {
            const next: SemanticToken = {
                span,
                type: token.type,
                modifiers: token.modifiers,
            };
            const previous = tokens.at(-1);
            if (previous && previous.span.end === span.start && sameToken(previous, next))
                tokens[tokens.length - 1] = {
                    ...previous,
                    span: { start: previous.span.start, end: span.end },
                };
            else tokens.push(next);
        }
    }
    return tokens;
}
