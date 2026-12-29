import type { Span } from '../diagnostics.ts';
import type { SemanticType } from '../core/semantic.ts';
import {
    builtinInfoByName,
    builtinInfoByTarget,
    type BuiltinInfo,
} from '../frontend/builtin-docs.ts';
import { builtinSourceNames } from '../frontend/builtin-modules.ts';
import { decodeDeclarationIdentity, decodeDefinitionIdentity } from '../frontend/identity.ts';
import { printSemanticFlow } from '../typed-ir/print-typed.ts';
import { scanSource, type SourceToken } from '../../parser-generator/lexer.ts';
import type { AnalysisUnit, DocumentAnalysis } from './analyze.ts';
import { closingFor, codeTokens, incompleteBindings } from './lexical.ts';

const contains = (span: Readonly<Span>, offset: number): boolean =>
    span.start <= offset && offset < span.end;

export function symbolAt(analysis: DocumentAnalysis, sourceId: string, offset: number) {
    const occurrence = analysis.occurrences.find(
        (one) => one.sourceId === sourceId && contains(one.span, offset),
    );
    const selected = !occurrence
        ? analysis.declarations.find(
              (one) => one.sourceId === sourceId && contains(one.selection, offset),
          )
        : undefined;
    const target = occurrence?.target ?? selected?.target;
    const definition = target && analysis.declarations.find((one) => one.id === target);
    const declaration =
        definition && definition.trust !== 'syntax'
            ? definition
            : (target
                  ? analysis.declarations.find(
                        (one) => one.target === target && one.trust === 'signature-only',
                    )
                  : undefined) ||
              definition ||
              selected;
    if (!occurrence && !declaration) return undefined;
    return {
        occurrence,
        declaration,
        selection: selected?.selection,
        type: occurrence?.type ?? selected?.type ?? declaration?.type,
    };
}

const pointInside = (span: Readonly<Span>, offset: number): boolean =>
    span.start <= offset && offset <= span.end;

type Candidate = {
    name: string;
    target?: string;
    type?: string;
    semanticType?: SemanticType;
    fields?: readonly string[];
    documentation?: string;
    symbolKind?: 'function' | 'type';
};

function builtinCandidate(name: string, shown = name): Candidate | undefined {
    const info = builtinInfoByName(name);
    if (!info) return undefined;
    return {
        name: shown,
        symbolKind: info.kind,
        ...(info.signature && { type: info.signature }),
        ...(info.description && { documentation: info.description }),
    };
}

function visibleAt(analysis: DocumentAnalysis, unit: AnalysisUnit, offset: number) {
    const candidates = new Map<string, Candidate>();
    const declarations = new Map(analysis.declarations.map((one) => [one.id, one]));
    const signatures = new Map(
        analysis.declarations.flatMap((one) => (one.target ? [[one.target, one]] : [])),
    );
    for (const { sourceId, name, target } of analysis.visible) {
        if (sourceId !== unit.id) continue;
        const declaration = declarations.get(target);
        const signature = signatures.get(target);
        candidates.set(name, {
            ...declaration,
            ...(signature?.type && {
                type: signature.type,
                ...(signature.documentation && { documentation: signature.documentation }),
            }),
            target,
            name,
        });
    }
    const locals = analysis.declarations
        .filter((one) => one.sourceId === unit.id && one.scope && pointInside(one.scope, offset))
        .sort((left, right) => left.selection.start - right.selection.start);
    for (const binding of locals) candidates.set(binding.name, { ...binding, target: binding.id });
    for (const binding of incompleteBindings(unit, offset))
        candidates.set(binding.name, { name: binding.name, fields: binding.fields });
    return candidates;
}

type ContextToken = SourceToken & { text: string };
const contextTokens = (unit: AnalysisUnit): ContextToken[] =>
    codeTokens(unit.text).map((token) => ({
        ...token,
        text: unit.text.slice(token.start, token.end),
    }));

export type BuiltinReference = { info: BuiltinInfo; span: Span };

/** A source-visible builtin named at `offset`, including either part of a qualified name. */
export function builtinAt(unit: AnalysisUnit, offset: number): BuiltinReference | undefined {
    const tokens = contextTokens(unit);
    const index = tokens.findIndex(
        (token) => token.kind === 'identifier' && token.start <= offset && offset < token.end,
    );
    if (index < 0) return undefined;
    let first = index;
    while (
        first >= 2 &&
        tokens[first - 1]!.text === '.' &&
        tokens[first - 2]!.kind === 'identifier'
    )
        first -= 2;
    let last = index;
    while (
        last + 2 < tokens.length &&
        tokens[last + 1]!.text === '.' &&
        tokens[last + 2]!.kind === 'identifier'
    )
        last += 2;
    const names: string[] = [];
    for (let at = first; at <= last; at += 2) names.push(tokens[at]!.text);
    const qualified = names.join('.');
    const position = (index - first) / 2;
    const span = { start: tokens[index]!.start, end: tokens[index]!.end };
    const full = builtinInfoByName(qualified);
    if (full && (full.kind === 'type' || position === names.length - 1))
        return { info: full, span };
    const own = builtinInfoByName(tokens[index]!.text);
    if (own && (names.length === 1 || own.kind === 'type')) return { info: own, span };
    return undefined;
}

function qualifiedBefore(tokens: readonly ContextToken[], index: number): string | undefined {
    if (tokens[index]?.kind !== 'identifier') return undefined;
    const names = [tokens[index].text];
    while (tokens[index - 1]?.text === '.' && tokens[index - 2]?.kind === 'identifier') {
        names.unshift(tokens[index - 2].text);
        index -= 2;
    }
    return names.join('.');
}

function fieldsOf(
    type: SemanticType | undefined,
    analysis: DocumentAnalysis,
    unit: AnalysisUnit,
): Candidate[] {
    if (type?.tag === 'record')
        return type.fields.map(({ name, type }) => ({
            name,
            type: printSemanticFlow({ tag: 'plain', value: type }, displayName),
            semanticType: type,
        }));
    if (type?.tag === 'con') {
        const declaration = analysis.declarations.find((one) => one.id === type.name);
        if (declaration?.opaque && declaration.sourceId !== unit.id) return [];
        return (declaration?.fields ?? []).map((name) => ({ name }));
    }
    return [];
}

const displayName = (name: string): string =>
    decodeDeclarationIdentity(name)?.path.join('.') ?? name;

export function completionAt(analysis: DocumentAnalysis, unit: AnalysisUnit, offset: number) {
    const tokens = contextTokens(unit);
    const enclosing = tokens.find((one) => one.start < offset && offset < one.end);
    if (
        enclosing?.kind === 'string' ||
        enclosing?.kind === 'escape' ||
        scanSource(unit.text).some(
            (one) => one.kind === 'comment' && one.start <= offset && offset <= one.end,
        )
    )
        return [];
    const index = tokens.findLastIndex(
        (token) => token.start < offset || (token.start === offset && token.kind === 'identifier'),
    );
    const last = tokens[index];
    const word = last?.kind === 'identifier' && offset <= last.end ? last : undefined;
    const span = word ? { start: word.start, end: word.end } : { start: offset, end: offset };
    const prefix = unit.text.slice(span.start, offset);
    const dot = word ? index - 1 : index;
    const visible = visibleAt(analysis, unit, offset);
    let choices: Candidate[];
    if (tokens[dot]?.text === '.') {
        const receiver = tokens[dot - 1];
        const qualified = qualifiedBefore(tokens, dot - 1);
        const resolved = receiver && symbolAt(analysis, unit.id, receiver.start);
        const semanticType =
            resolved?.occurrence?.semanticType ?? resolved?.declaration?.semanticType;
        const lexical = qualified && visible.get(qualified);
        choices = semanticType
            ? fieldsOf(semanticType, analysis, unit)
            : ((lexical ? lexical.fields : undefined) ?? []).map((name) => ({ name }));
        if (semanticType?.tag === 'con') {
            const identity = decodeDeclarationIdentity(semanticType.name);
            for (const candidate of visible.values()) {
                const member = candidate.target && decodeDefinitionIdentity(candidate.target);
                if (
                    member &&
                    identity &&
                    member.sourceId === identity.sourceId &&
                    member.path.slice(0, -1).join('.') === identity.path.join('.')
                )
                    choices.push({ ...candidate, name: member.path.at(-1)! });
            }
        }
        if (qualified) {
            for (const candidate of visible.values())
                if (candidate.name.startsWith(qualified + '.')) {
                    const name = candidate.name.slice(qualified.length + 1);
                    if (!name.includes('.')) choices.push({ ...candidate, name });
                }
            if (
                builtinInfoByName(qualified)?.kind === 'type' &&
                !visible.has(qualified) &&
                !resolved?.occurrence &&
                !resolved?.declaration
            )
                for (const name of builtinSourceNames())
                    if (name.startsWith(qualified + '.')) {
                        const member = name.slice(qualified.length + 1);
                        if (!member.includes('.')) {
                            const candidate = builtinCandidate(name, member);
                            if (candidate) choices.push(candidate);
                        }
                    }
        }
    } else {
        choices = [...visible.values()].filter(({ name }) => !name.includes('.'));
        for (const name of builtinSourceNames())
            if (!visible.has(name) && isIdentifier(name)) {
                const candidate = builtinCandidate(name);
                if (candidate) choices.push(candidate);
            }
    }
    return [
        ...new Map(
            choices
                .filter(({ name }) => name.startsWith(prefix))
                .map((candidate) => [candidate.name, candidate]),
        ).values(),
    ]
        .sort((left, right) => left.name.localeCompare(right.name))
        .map((candidate) => ({ ...candidate, span }));
}

const functionType = (
    type: SemanticType | undefined,
): Extract<SemanticType, { tag: 'fn' }> | undefined => (type?.tag === 'fn' ? type : undefined);

function parameterLabels(label: string): string[] {
    const tokens = codeTokens(label);
    if (label[tokens[0]?.start ?? 0] !== '(') return [];
    const closes: string[] = [')'];
    const labels: string[] = [];
    let start = tokens[0]!.end;
    for (const token of tokens.slice(1)) {
        const text = label.slice(token.start, token.end);
        if (text === closes.at(-1)) {
            closes.pop();
            if (!closes.length) {
                const tail = label.slice(start, token.start).trim();
                if (tail) labels.push(tail);
                return labels;
            }
        } else {
            const close = token.kind === 'punctuation' && closingFor(text);
            if (close) closes.push(close);
            if (text === ',' && closes.length === 1) {
                labels.push(label.slice(start, token.start).trim());
                start = token.end;
            }
        }
    }
    return [];
}

export function signatureAt(analysis: DocumentAnalysis, unit: AnalysisUnit, offset: number) {
    const tokens = contextTokens(unit);
    const frames: { close: string; call?: number; argument: number }[] = [];
    for (let i = 0; i < tokens.length && tokens[i]!.end <= offset; i++) {
        const token = tokens[i]!;
        if (token.kind !== 'punctuation') continue;
        const previous = tokens[i - 1];
        const close = closingFor(token.text);
        if (close) {
            const call =
                token.text === '(' &&
                previous?.end === token.start &&
                previous.kind === 'identifier' &&
                tokens[i - 2]?.text !== 'fn'
                    ? i - 1
                    : undefined;
            frames.push({ close, call, argument: 0 });
        } else if (token.text === frames.at(-1)?.close) frames.pop();
        else if (token.text === ',' && frames.length) frames.at(-1)!.argument++;
    }
    for (const frame of frames.reverse()) {
        if (frame.call === undefined) continue;
        const token = tokens[frame.call]!;
        const written = qualifiedBefore(tokens, frame.call) ?? token.text;
        const resolved = symbolAt(analysis, unit.id, token.start);
        const fallback = visibleAt(analysis, unit, token.start).get(written);
        const semanticType =
            functionType(resolved?.occurrence?.semanticType) ??
            functionType(resolved?.declaration?.semanticType) ??
            functionType(fallback?.semanticType);
        const type = resolved?.occurrence?.type ?? fallback?.type ?? resolved?.type;
        if (!type || (!semanticType && !type.includes('=>') && !type.includes('={'))) continue;
        const labels = parameterLabels(type);
        const parameters =
            labels.length > 0 || !semanticType
                ? labels
                : semanticType.args.map((arg) => printSemanticFlow(arg, displayName));
        const builtin = resolved?.occurrence
            ? builtinInfoByTarget(resolved.occurrence.target)
            : undefined;
        return {
            label: `${written} :: ${type}`,
            parameters,
            activeParameter: parameters.length
                ? Math.min(parameters.length - 1, frame.argument)
                : undefined,
            documentation:
                resolved?.declaration?.documentation ??
                fallback?.documentation ??
                builtin?.description,
        };
    }
    return undefined;
}

export function referencesAt(
    analysis: DocumentAnalysis,
    unit: AnalysisUnit,
    offset: number,
    includeDeclaration: boolean,
): Span[] {
    const symbol = symbolAt(analysis, unit.id, offset);
    const target =
        symbol?.occurrence?.target ?? symbol?.declaration?.target ?? symbol?.declaration?.id;
    if (!target || !symbol?.declaration || symbol.declaration.trust === 'syntax') return [];
    return occurrencesFor(analysis, unit.id, target, includeDeclaration).map(({ span }) => span);
}

export function occurrencesFor(
    analysis: DocumentAnalysis,
    sourceId: string,
    target: string,
    includeDeclaration: boolean,
) {
    const matches = analysis.occurrences
        .filter((one) => one.sourceId === sourceId && one.target === target)
        .map(({ span }) => ({ span, declaration: false }));
    if (includeDeclaration)
        for (const one of analysis.declarations)
            if (one.sourceId === sourceId && (one.target ?? one.id) === target)
                matches.push({ span: one.selection, declaration: true });
    return matches.sort((left, right) => left.span.start - right.span.start);
}

export class RenameError extends Error {}

export function prepareRename(analysis: DocumentAnalysis, unit: AnalysisUnit, offset: number) {
    const symbol = symbolAt(analysis, unit.id, offset);
    const declaration = symbol?.declaration;
    if (
        !declaration ||
        declaration.sourceId !== unit.id ||
        declaration.trust !== 'checked' ||
        declaration.external ||
        declaration.shorthand ||
        !['binding', 'function', 'constant'].includes(declaration.kind) ||
        (declaration.kind === 'binding' && !declaration.scope) ||
        (declaration.kind !== 'binding' &&
            (unit.status !== 'checked' ||
                (decodeDefinitionIdentity(declaration.id)?.path.length ?? 0) !== 1 ||
                analysis.occurrences.some(
                    (one) => one.target === declaration.id && one.sourceId !== unit.id,
                ) ||
                unit.parse.items.some(
                    (item) =>
                        item.kind === 'valid' &&
                        item.value.type === 'rejects' &&
                        mentionsName(
                            unit.text.slice(item.span.start, item.span.end),
                            declaration.name,
                        ),
                )))
    )
        throw new RenameError('This symbol cannot be safely renamed in one document');
    return {
        declaration,
        span: symbol.occurrence?.span ?? symbol.selection ?? declaration.selection,
    };
}

function mentionsName(text: string, name: string): boolean {
    return codeTokens(text).some(
        (token) => token.kind === 'identifier' && text.slice(token.start, token.end) === name,
    );
}

const bindingName = /^[a-z][A-Za-z0-9_']*$|^_[A-Za-z0-9_']+$/;
const isIdentifier = (name: string): boolean => {
    const [token, extra] = codeTokens(name);
    return token?.kind === 'identifier' && token.start === 0 && token.end === name.length && !extra;
};
const reserved = new Set(
    'fn let mut own alias type impl derive effect hosted const test rejects app platform import exposing as requires uses exposes if then else for match true false try catch throw inject async'.split(
        ' ',
    ),
);

export function renameAt(
    analysis: DocumentAnalysis,
    unit: AnalysisUnit,
    offset: number,
    newName: string,
    version: number,
) {
    if (
        unit.document?.version !== version ||
        analysis.document.version !== version ||
        analysis.document.uri !== unit.document.uri
    )
        throw new RenameError('The document changed before the rename was computed');
    const { declaration } = prepareRename(analysis, unit, offset);
    if (
        !bindingName.test(newName) ||
        !isIdentifier(newName) ||
        reserved.has(newName) ||
        builtinSourceNames().has(newName)
    )
        throw new RenameError('Enter a valid Laminar value name');
    if (declaration.name === newName) return [];
    const edits = occurrencesFor(analysis, unit.id, declaration.id, true);
    const captures = (scope: Readonly<Span> | undefined, at: number) =>
        !scope || pointInside(scope, at);
    for (const one of analysis.declarations) {
        if (
            one.sourceId !== unit.id ||
            one.name !== newName ||
            !['binding', 'function', 'constant', 'signature'].includes(one.kind)
        )
            continue;
        if (
            one.scope &&
            !declaration.scope &&
            !edits.some(({ span }) => captures(one.scope, span.start))
        )
            continue;
        if (
            captures(declaration.scope, one.selection.start) ||
            edits.some(({ span }) => captures(one.scope, span.start))
        )
            throw new RenameError(`Renaming to ${newName} would conflict with a declaration`);
    }
    if (
        !declaration.scope &&
        analysis.visible.some(
            (one) => one.sourceId === unit.id && one.namespace === 'value' && one.name === newName,
        )
    )
        throw new RenameError(`Renaming to ${newName} would conflict with a visible value`);
    const byTarget = new Map(analysis.declarations.map((one) => [one.id, one]));
    for (const one of analysis.occurrences) {
        if (
            one.sourceId !== unit.id ||
            !captures(declaration.scope, one.span.start) ||
            unit.text.slice(one.span.start, one.span.end) !== newName
        )
            continue;
        const other = byTarget.get(one.target);
        if (other?.kind === 'type' || other?.kind === 'constructor') continue;
        // A separate lexical scope with a nearer declaration retains its own references.
        if (declaration.scope && other?.scope && other.scope.start > declaration.scope.start)
            continue;
        throw new RenameError(`Renaming to ${newName} would capture an existing reference`);
    }
    if (
        edits.some(
            ({ span }, index) =>
                unit.text.slice(span.start, span.end) !== declaration.name ||
                (index > 0 && edits[index - 1]!.span.end > span.start),
        )
    )
        throw new RenameError('The references do not have unambiguous source ranges');
    return edits.map(({ span }) => ({ span, newText: newName }));
}
