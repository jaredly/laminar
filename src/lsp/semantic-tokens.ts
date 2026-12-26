import type { SemanticTokens } from 'vscode-languageserver';
import type { AnalysisUnit } from '../language-service/analyze.ts';
import {
    semanticTokenModifiers,
    semanticTokenTypes,
    type SemanticToken,
} from '../language-service/semantic-tokens.ts';

const typeIndexes = new Map<string, number>(semanticTokenTypes.map((type, index) => [type, index]));
const modifierIndexes = new Map<string, number>(
    semanticTokenModifiers.map((modifier, index) => [modifier, index]),
);

/** Encode ordered single-line semantic token spans as LSP delta-encoded UTF-16 data. */
export function encodeSemanticTokens(
    tokens: readonly SemanticToken[],
    unit: AnalysisUnit,
): SemanticTokens {
    const data: number[] = [];
    let previousLine = 0;
    let previousCharacter = 0;
    const push = (token: SemanticToken, span: { start: number; end: number }): void => {
        const start = unit.lines.positionAt(span.start);
        const end = unit.lines.positionAt(span.end);
        const length = end.character - start.character;
        if (length <= 0) return;
        const deltaLine = start.line - previousLine;
        const deltaStart = deltaLine === 0 ? start.character - previousCharacter : start.character;
        const modifiers = token.modifiers.reduce(
            (mask, modifier) => mask | (1 << (modifierIndexes.get(modifier) ?? 0)),
            0,
        );
        data.push(deltaLine, deltaStart, length, typeIndexes.get(token.type) ?? 0, modifiers);
        previousLine = start.line;
        previousCharacter = start.character;
    };
    for (const token of tokens)
        for (const span of unit.lines.splitLines(token.span)) push(token, span);
    return { data };
}
