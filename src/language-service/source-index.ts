import type { SourceToken } from '../../parser-generator/lexer.ts';
import type { SemanticFlow, SemanticType } from '../core/semantic.ts';
import { constructorDefinition, constructorKeyOf } from '../definition-names.ts';
import type { Diagnostic, DiagnosticFixEdit, Span } from '../diagnostics.ts';
import { isTypeDecl, type FnArg, type TopItem, type WrittenName } from '../frontend/ast.ts';
import { indexDocComments } from '../frontend/doc-comments.ts';
import { isElaboration, type BindingAccess } from '../frontend/elaborated.ts';
import {
    declarationIdentity,
    decodeDeclarationIdentity,
    typeOf,
    tagOf,
    definitionIdentity,
    unitIdentity,
} from '../frontend/identity.ts';
import { printType } from '../frontend/types.ts';
import type { EditorProgram } from '../module-check.ts';
import type { ParseReport } from '../parse.ts';
import { mapSourceSpan, type SourceOriginMap } from '../source-origin.ts';
import type { SourceUnit } from '../sources.ts';
import { printSemanticFlow, printSemanticType } from '../typed-ir/print-typed.ts';
import { codeTokens, lexicalBindings, walkSyntax, type LexicalBinding } from './lexical.ts';
import { authoredSpan, tokenSpan, type Insertion } from './provenance.ts';
import { purityOf, type Purity } from './purity.ts';

export type Declaration = Readonly<{
    id: string;
    sourceId: string;
    name: string;
    kind: 'function' | 'signature' | 'constant' | 'type' | 'test' | 'binding' | 'constructor';
    span: Readonly<Span>;
    selection: Readonly<Span>;
    /** Checked type, when one is available. */
    type?: string;
    /** Source form of a top-level value type for an inserted signature. */
    writableType?: string;
    documentation?: string;
    documentationOffset?: number;
    trust?: 'checked' | 'signature-only' | 'syntax';
    /** An associated authored signature names the same symbol as its implementation. */
    target?: string;
    semanticType?: SemanticType;
    /** What a checked local variable gives access to. Globals are not variables. */
    access?: BindingAccess;
    /** Present where the name is known to hold a function. */
    purity?: Purity;
    fields?: readonly string[];
    /** Simple written parameter names, in order, when every parameter is a plain name. */
    parameters?: readonly string[];
    scope?: Readonly<Span>;
    shorthand?: true;
    parameter?: true;
    external?: true;
    opaque?: true;
    owner?: string;
}>;

export type Occurrence = Readonly<{
    sourceId: string;
    span: Readonly<Span>;
    /** Compiler identity, including builtins without authored declarations. */
    target: string;
    type?: string;
    semanticType?: SemanticType;
    /** The access of the local variable named here. */
    access?: BindingAccess;
    /** From the type the name has here, so uses of one function can differ. */
    purity?: Purity;
    /** The name stands for a value, not for a type or a constructor. */
    value?: true;
}>;

export type VisibleName = Readonly<{
    sourceId: string;
    name: string;
    target: string;
    namespace: 'value' | 'type';
}>;

/** An authored file to index, and how the checker's copy of it differs. */
export type IndexedSource = {
    source: SourceUnit;
    parse: ParseReport;
    insertion?: Insertion;
    generated?: true;
    /** Checker graph unit whose analysis and identities this authored source maps to. */
    checkerId?: string;
    /** Origins of linked or composed checker text in the authored source. */
    origins?: SourceOriginMap;
};

/** What the index reads of a check: a whole checked program has it, and so does a partial one. */
export type IndexedProgram = Pick<EditorProgram, 'graph' | 'analyses' | 'scopes'>;

export const displayName = (name: string): string =>
    decodeDeclarationIdentity(name)?.path.join('.') ?? name;

/** Parameter names for callsite hints, when every parameter is written as a plain identifier. */
function simpleParameters(args: readonly FnArg[] | undefined): readonly string[] | undefined {
    if (!args?.length) return undefined;
    const names: string[] = [];
    for (const { pat } of args) {
        if (pat.type !== 'id' || !pat.sourceName || pat.invented) return undefined;
        names.push(pat.text);
    }
    return names;
}

export function sourceIndex(
    sources: readonly IndexedSource[],
    checked?: IndexedProgram,
    /** Leave out what only reading needs: documentation, uses of types and printed use types. */
    { namesOnly = false }: { namesOnly?: boolean } = {},
) {
    const declarations: Declaration[] = [];
    const occurrences: Occurrence[] = [];
    const visible: VisibleName[] = [];
    const bindingsInSyntax = new Map<string, LexicalBinding>();
    const bySource = new Map(sources.map((unit) => [unit.source.id, unit]));
    const checkerOf = (unit: IndexedSource): string => unit.checkerId ?? unit.source.id;
    const hostOrigins = new Map<string, SourceOriginMap>();
    const hostIndexed = new Map<string, IndexedSource>();
    for (const unit of sources) {
        const id = checkerOf(unit);
        if (unit.origins) hostOrigins.set(unit.origins.hostId, unit.origins);
        else if (!hostIndexed.has(id)) hostIndexed.set(id, unit);
    }
    const authoredSpanIn = (unit: IndexedSource, span: Span): Span | undefined => {
        if (span.start < 0 || span.end < span.start) return undefined;
        if (unit.origins) {
            const mapped = mapSourceSpan(unit.origins, span);
            return mapped && mapped.source.id === unit.source.id ? mapped.span : undefined;
        }
        return authoredSpan(span, unit.source.text.length, unit.insertion);
    };
    const locateHostSpan = (
        hostId: string,
        span: Span,
    ): { unit: IndexedSource; span: Span } | undefined => {
        const origins = hostOrigins.get(hostId);
        if (origins) {
            const mapped = mapSourceSpan(origins, span);
            if (!mapped) return undefined;
            const unit = bySource.get(mapped.source.id);
            return unit ? { unit, span: mapped.span } : undefined;
        }
        const unit = hostIndexed.get(hostId);
        if (!unit) return undefined;
        const mapped = authoredSpan(span, unit.source.text.length, unit.insertion);
        return mapped ? { unit, span: mapped } : undefined;
    };
    const authoredTokens = new Map<
        string,
        { tokens: SourceToken[]; indexes: Map<number, number> }
    >();
    const schemes = new Map(
        [...(checked?.analyses.values() ?? [])].flatMap((unit) =>
            [...unit.interface.values.values()].map(
                ({ definition, scheme }) => [definition, scheme] as const,
            ),
        ),
    );
    const definitions = new Map(
        [...(checked?.analyses.values() ?? [])].flatMap((unit) =>
            unit.executable.map((definition) => [definition.id, definition] as const),
        ),
    );
    /** A constant is checked as the function that computes it, but its name is the value. */
    const definedType = (id: string | undefined, type: SemanticType): SemanticType => {
        const source = id === undefined ? undefined : definitions.get(id)?.source;
        return source?.type === 'fn' && source.constant && type.tag === 'fn'
            ? valueType(type.result)
            : type;
    };
    const checkedTypes = new Set(
        [...(checked?.analyses.values() ?? [])].flatMap((unit) =>
            [...unit.interface.types.keys()].filter((name) => !unit.poisoned.has(name)),
        ),
    );
    for (const unit of sources) {
        const { source, parse, generated } = unit;
        const checkerId = checkerOf(unit);
        const module = checked?.graph.units.get(checkerId);
        const scope = module && checked?.scopes.get(module);
        const analysis = module && checked?.analyses.get(module);
        for (const [name, target] of scope?.types ?? [])
            if (checkedTypes.has(target))
                visible.push({ sourceId: source.id, name, target, namespace: 'type' });
        for (const [name, target] of scope?.values ?? [])
            visible.push({
                sourceId: source.id,
                name,
                target: decodeDeclarationIdentity(target)
                    ? definitionIdentity(unitIdentity(checkerId), target)
                    : target,
                namespace: 'value',
            });
        const tokens = codeTokens(source.text);
        const tokenAt = new Map(tokens.map((token, index) => [token.start, index]));
        authoredTokens.set(source.id, { tokens, indexes: tokenAt });
        const linkedNames = new Set<string>();
        if (generated && module)
            for (const token of codeTokens(module.source.text)) {
                if (token.kind === 'identifier' && !authoredSpanIn(unit, token))
                    linkedNames.add(module.source.text.slice(token.start, token.end));
            }
        const typeOccurrence = (
            name: string,
            loc: number,
            prefix: readonly string[] = [],
        ): void => {
            const at = tokenAt.get(loc);
            if (at === undefined) return;
            const parts = name.split('.');
            for (let n = 0; n < parts.length; n++) {
                const token = tokens[at + n * 2];
                if (!token || source.text.slice(token.start, token.end) !== parts[n]) break;
                const written = parts.slice(0, n + 1);
                const target =
                    scope?.types.get([...prefix, ...written].join('.')) ??
                    scope?.types.get(written.join('.'));
                if (target && checkedTypes.has(target))
                    occurrences.push({
                        sourceId: source.id,
                        span: { start: token.start, end: token.end },
                        target,
                    });
            }
        };
        for (const item of parse.items)
            if (item.kind === 'valid')
                for (const binding of lexicalBindings(item.value, item.span))
                    bindingsInSyntax.set(`${source.id}/${binding.selection.start}`, binding);
        const docs = namesOnly ? undefined : indexDocComments(source.text, parse);
        const visit = (item: TopItem, span: Span, prefix: readonly string[]): void => {
            const identity = (name: string) => declarationIdentity(checkerId, [...prefix, name]);
            let isChecked = false;
            const add = (
                name: string,
                written: WrittenName,
                kind: Declaration['kind'],
                parameters?: readonly string[],
            ): void => {
                const selection = tokenSpan(written);
                const value = definitionIdentity(unitIdentity(checkerId), identity(name));
                const id =
                    kind === 'test' || kind === 'signature'
                        ? `${source.id}/${kind}/${selection.start}`
                        : kind === 'type'
                          ? identity(name)
                          : value;
                const definition = definitions.get(value);
                // Check the compiler's actual declaration association, including source rebasing
                // and any intervening types that the language lets a signature skip.
                const signature =
                    definition && 'declaration' in definition ? definition.declaration : undefined;
                const declaredAt =
                    signature &&
                    authoredSpanIn(unit, {
                        start: signature.name.loc,
                        end: signature.name.loc,
                    });
                const interrupted =
                    kind === 'signature' &&
                    analysis?.interruptedSignatures.find(
                        ({ declaration }) =>
                            authoredSpanIn(unit, {
                                start: declaration.name.loc,
                                end: declaration.name.loc,
                            })?.start === selection.start,
                    );
                const paired = kind === 'signature' && declaredAt?.start === selection.start;
                const scheme = interrupted
                    ? interrupted.scheme
                    : kind === 'test' ||
                        kind === 'type' ||
                        (kind === 'signature' && !paired) ||
                        (definition?.kind === 'recovery' && kind !== 'signature')
                      ? undefined
                      : schemes.get(value);
                isChecked = kind === 'type' ? checkedTypes.has(id) : !!scheme;
                const type =
                    scheme && printType(scheme.body, scheme, undefined, undefined, displayName);
                let writableType: string | undefined;
                if (
                    scheme &&
                    prefix.length === 0 &&
                    (item.type === 'fn' || item.type === 'const')
                ) {
                    const body =
                        item.type === 'const' &&
                        scheme.body.tag === 'fn' &&
                        scheme.body.result.tag === 'plain'
                            ? scheme.body.result.value
                            : scheme.body;
                    // Trait bounds and row exclusions are inferred again from the body. The
                    // signature grammar only accepts explicit method constraints after `where`.
                    const hasInferredBounds =
                        scheme.bounds?.length || scheme.rows?.some((row) => row.lacks.length);
                    writableType =
                        body === scheme.body && !hasInferredBounds
                            ? type
                            : printType(
                                  body,
                                  {
                                      ...scheme,
                                      bounds: undefined,
                                      rows: scheme.rows?.map((row) => ({ ...row, lacks: [] })),
                                  },
                                  undefined,
                                  undefined,
                                  displayName,
                              );
                }
                const documentation = docs?.byStart.get(item.loc);
                const semanticType =
                    definition && isElaboration(definition)
                        ? definedType(value, definition.signature.type)
                        : undefined;
                const backing =
                    item.type === 'nominal'
                        ? item.backing
                        : item.type === 'type-alias'
                          ? item.alias
                          : undefined;
                const trust =
                    interrupted || (definition?.kind === 'recovery' && paired)
                        ? 'signature-only'
                        : isChecked
                          ? 'checked'
                          : 'syntax';
                declarations.push({
                    id,
                    sourceId: source.id,
                    name,
                    kind,
                    span,
                    selection,
                    type,
                    writableType,
                    trust,
                    ...(paired && { target: value }),
                    ...(semanticType &&
                        isChecked && { semanticType, purity: purityOf(semanticType) }),
                    ...(isTypeDecl(item) && item.opaque && { opaque: true }),
                    ...(backing?.type === 'record' && {
                        fields: backing.fields.map((field) => field.name),
                    }),
                    ...(parameters && { parameters }),
                    ...((module?.typeName ||
                        (item.type === 'decl' && item.hosted) ||
                        (generated && (name === 'main' || linkedNames.has(name))) ||
                        (name === 'main' && module?.headers.length)) && {
                        external: true,
                    }),
                    documentation: documentation?.text,
                    documentationOffset: documentation?.span.start,
                });
            };
            switch (item.type) {
                case 'impl':
                    for (const member of item.items) {
                        const end = (member as { end?: number }).end;
                        if (member.loc !== undefined && end !== undefined)
                            visit(member, { start: member.loc, end }, [...prefix, item.name.text]);
                    }
                    break;
                case 'fn':
                    if (item.name && item.sourceName)
                        add(item.name, item.sourceName, 'function', simpleParameters(item.args));
                    break;
                case 'test':
                    if (item.sourceName) add(item.name, item.sourceName, 'test');
                    break;
                case 'const':
                case 'decl':
                case 'type-alias':
                case 'nominal': {
                    const { name } = item;
                    const kind =
                        item.type === 'const'
                            ? 'constant'
                            : item.type === 'decl'
                              ? item.hosted
                                  ? 'function'
                                  : 'signature'
                              : 'type';
                    add(
                        name.text,
                        { loc: name.loc, end: name.loc + name.text.length },
                        kind,
                        item.type === 'const' && item.value.type === 'fn'
                            ? simpleParameters(item.value.args)
                            : undefined,
                    );
                    if (item.type === 'nominal' && item.backing.type === 'union')
                        for (const variant of item.backing.cases) {
                            const selection = {
                                start: variant.loc,
                                end: variant.loc + variant.name.length,
                            };
                            const target = constructorDefinition(identity(name.text), variant.name);
                            if (source.text.slice(selection.start, selection.end) !== variant.name)
                                continue;
                            declarations.push({
                                id: target,
                                sourceId: source.id,
                                name: variant.name,
                                kind: 'constructor',
                                span: selection,
                                selection,
                                trust: isChecked ? 'checked' : 'syntax',
                                owner: identity(name.text),
                                ...(module?.typeName && { external: true }),
                            });
                        }
                    break;
                }
            }
            if (item.type === 'impl') typeOccurrence(item.name.text, item.name.loc, prefix);
            if (namesOnly || !isChecked || item.type === 'impl') return;
            const annotation = (node: unknown) =>
                walkSyntax(node, (part, _parent, key) => {
                    if (
                        part.type === 'id' &&
                        !part.invented &&
                        typeof part.text === 'string' &&
                        part.loc !== undefined &&
                        key !== 'member'
                    )
                        typeOccurrence(part.text, part.loc, prefix);
                });
            if (isTypeDecl(item)) annotation(item.type === 'nominal' ? item.backing : item.alias);
            walkSyntax(item, (node, _parent, key) => {
                if (key === 'ann' || key === 'typ' || key === 'receiver' || key === 'matchType')
                    annotation(node);
                if (
                    key === 'of' &&
                    typeof node.text === 'string' &&
                    node.loc !== undefined &&
                    !node.invented
                )
                    typeOccurrence(node.text, node.loc, prefix);
            });
        };
        for (const item of parse.items) if (item.kind === 'valid') visit(item.value, item.span, []);
    }

    const seen = new Set<string>();
    for (const unit of checked?.analyses.values() ?? []) {
        const elaborations = [
            ...unit.elaborations,
            ...unit.tests.flatMap((test) => ('rejects' in test ? [] : test.elaborations)),
        ];
        for (const elaboration of elaborations) {
            if (!isElaboration(elaboration) || elaboration.sourceId === undefined) continue;
            const hostId = elaboration.sourceId;
            if (seen.has(elaboration.id)) continue;
            if (!hostOrigins.has(hostId) && !hostIndexed.has(hostId)) continue;
            seen.add(elaboration.id);
            const nodes = new Map(elaboration.nodes.map((node) => [node.id, node]));
            const bindings = new Map(elaboration.bindings.map((binding) => [binding.id, binding]));
            const captures = new Map(elaboration.captures.map(({ from, to }) => [to, from]));
            const spanOf = (written: WrittenName | undefined) =>
                written && locateHostSpan(hostId, tokenSpan(written));
            const authoredBindings = new Map<string, Declaration>();
            for (const binding of bindings.values()) {
                if (binding.kind !== 'local' && binding.kind !== 'alias') continue;
                const declaration = binding.declaration && nodes.get(binding.declaration);
                const selection = declaration && spanOf(declaration.sourceName);
                if (!selection) continue;
                const { unit: selectedUnit, span: selectedSpan } = selection;
                const name = selectedUnit.source.text.slice(selectedSpan.start, selectedSpan.end);
                if (name !== binding.name) continue;
                const written = bindingsInSyntax.get(
                    `${selectedUnit.source.id}/${selectedSpan.start}`,
                );
                // Where the other patterns of an arm bind the same name.
                const again = (binding.alternatives ?? []).flatMap((node) => {
                    const located = spanOf(nodes.get(node)?.sourceName);
                    if (!located) return [];
                    const key = `${located.unit.source.id}/${located.span.start}`;
                    const shorthand = bindingsInSyntax.get(key)?.shorthand;
                    bindingsInSyntax.delete(key);
                    return [{ ...located, shorthand }];
                });
                const indexed: Declaration = {
                    ...written,
                    ...(again.some((one) => one.shorthand) && { shorthand: true }),
                    id: binding.id,
                    sourceId: selectedUnit.source.id,
                    name,
                    kind: 'binding',
                    span: selectedSpan,
                    trust: 'checked',
                    semanticType: binding.initialType,
                    access: binding.access,
                    purity: purityOf(binding.initialType),
                    selection: selectedSpan,
                    type: printSemanticFlow(
                        { tag: 'plain', value: binding.initialType },
                        displayName,
                    ),
                };
                declarations.push(indexed);
                authoredBindings.set(binding.id, indexed);
                for (const one of again)
                    occurrences.push({
                        sourceId: one.unit.source.id,
                        span: one.span,
                        target: binding.id,
                        type: indexed.type,
                        semanticType: binding.initialType,
                        access: indexed.access,
                        purity: indexed.purity,
                        value: true,
                    });
            }
            const instances = new Map(
                elaboration.instantiations.map((instance) => [instance.node, instance]),
            );
            for (const instance of instances.values()) {
                const key = constructorKeyOf(instance.definition);
                const node = nodes.get(instance.node);
                if (!key || node?.kind !== 'constructor' || node.loc === undefined) continue;
                const located = locateHostSpan(hostId, { start: node.loc, end: node.loc });
                if (!located) continue;
                const { unit: nodeUnit, span: mapped } = located;
                const tag = tagOf(key);
                const sourceTokens = authoredTokens.get(nodeUnit.source.id)!;
                const first = sourceTokens.indexes.get(mapped.start);
                if (first === undefined) continue;
                let member: Span | undefined;
                let terminal: Span | undefined;
                for (let index = first; index < sourceTokens.tokens.length; index += 2) {
                    const token = sourceTokens.tokens[index]!;
                    if (token.kind !== 'identifier') break;
                    terminal = { start: token.start, end: token.end };
                    if (nodeUnit.source.text.slice(token.start, token.end) === tag)
                        member = terminal;
                    const dot = sourceTokens.tokens[index + 1];
                    if (!dot || nodeUnit.source.text.slice(dot.start, dot.end) !== '.') break;
                }
                const wrapper = tag === typeOf(key);
                const span = wrapper ? terminal : member;
                if (span)
                    occurrences.push({
                        sourceId: nodeUnit.source.id,
                        span,
                        target: wrapper ? typeOf(key) : instance.definition,
                        type: printSemanticType(instance.type, [], displayName),
                        semanticType: instance.type,
                    });
            }
            // The member name of a dot call has no written name of its own.
            const methods = new Set(elaboration.methodCalls?.map(({ callee }) => callee));
            const memberSpan = (loc: number): { unit: IndexedSource; span: Span } | undefined => {
                const located = locateHostSpan(hostId, { start: loc, end: loc });
                if (!located) return undefined;
                const { tokens, indexes } = authoredTokens.get(located.unit.source.id)!;
                const token = tokens[indexes.get(located.span.start) ?? -1];
                return token
                    ? { unit: located.unit, span: { start: token.start, end: token.end } }
                    : undefined;
            };
            for (const use of elaboration.uses) {
                const node = nodes.get(use.node);
                // A field projection carries the enclosing binding's identity. Only actual
                // identifier nodes (including resolved qualified values) name that binding.
                if (node?.kind !== 'id') continue;
                const located =
                    methods.has(node.id) && node.loc !== undefined
                        ? memberSpan(node.loc)
                        : spanOf(node.sourceName);
                if (!located) continue;
                const { unit: useUnit, span } = located;
                let id = use.binding;
                while (captures.has(id)) id = captures.get(id)!;
                const binding = bindings.get(id);
                if (!binding || binding.kind === 'projection') continue;
                if (
                    binding.kind !== 'global' &&
                    useUnit.source.text.slice(span.start, span.end) !== binding.name
                )
                    continue;
                const instance = instances.get(node.id);
                const flow =
                    node.type ?? (instance && { tag: 'plain' as const, value: instance.type });
                // Capture conversion can rebind a copied local from an invented temporary.
                // A checked local use with no authored checker declaration keeps the lexical
                // identity of the written binding in scope at its exact token.
                const lexical =
                    binding.kind !== 'global' && !authoredBindings.has(binding.id)
                        ? [...authoredBindings.values()]
                              .filter(
                                  (one) =>
                                      one.sourceId === useUnit.source.id &&
                                      one.name === binding.name &&
                                      one.scope &&
                                      one.scope.start <= span.start &&
                                      span.end <= one.scope.end,
                              )
                              .sort(
                                  (left, right) => right.selection.start - left.selection.start,
                              )[0]
                        : undefined;
                const semanticType = flow && definedType(binding.definition, valueType(flow));
                occurrences.push({
                    sourceId: useUnit.source.id,
                    span,
                    target: binding.definition ?? lexical?.id ?? binding.id,
                    type: namesOnly || !flow ? undefined : printSemanticFlow(flow, displayName),
                    semanticType,
                    // A capture is followed to the variable it was taken from.
                    ...(binding.kind !== 'global' && {
                        access: (authoredBindings.get(binding.id) ?? lexical ?? binding).access,
                    }),
                    purity: purityOf(semanticType),
                    value: true,
                });
            }
        }
    }
    const declared = new Set(
        declarations
            .filter((one) => one.kind === 'binding')
            .map((one) => `${one.sourceId}/${one.selection.start}`),
    );
    for (const [key, binding] of bindingsInSyntax) {
        if (declared.has(key)) continue;
        declarations.push({
            ...binding,
            id: key,
            sourceId: key.slice(0, key.lastIndexOf('/')),
            kind: 'binding',
            span: binding.selection,
            trust: 'syntax',
        });
    }
    const constructors = new Map<string, Declaration[]>();
    for (const declaration of declarations) {
        if (!declaration.owner || declaration.trust !== 'checked') continue;
        const owned = constructors.get(declaration.owner) ?? [];
        owned.push(declaration);
        constructors.set(declaration.owner, owned);
    }
    const types = new Map(
        declarations.filter((one) => one.kind === 'type').map((one) => [one.id, one]),
    );
    for (const qualifier of [...visible]) {
        if (qualifier.namespace !== 'type') continue;
        const type = types.get(qualifier.target);
        if (type?.opaque && type.sourceId !== qualifier.sourceId) continue;
        for (const variant of constructors.get(qualifier.target) ?? [])
            visible.push({
                sourceId: qualifier.sourceId,
                name: `${qualifier.name}.${variant.name}`,
                target: variant.id,
                namespace: 'value',
            });
    }
    const deduped = new Map<string, Occurrence>();
    for (const occurrence of occurrences) {
        const key = `${occurrence.sourceId}/${occurrence.span.start}/${occurrence.span.end}`;
        if (!deduped.has(key) || occurrence.type) deduped.set(key, occurrence);
    }
    return { declarations, occurrences: [...deduped.values()], visible };
}

function valueType(flow: SemanticFlow): SemanticType {
    return flow.tag === 'plain' ? flow.value : flow.read;
}

export function remapDiagnostic(
    diagnostic: Diagnostic,
    source: SourceUnit,
    insertion?: Insertion,
): Diagnostic {
    const map = <T extends NonNullable<Diagnostic['primary']>>(mark: T): T | undefined => {
        if (mark.sourceId !== source.id) return mark;
        const span = authoredSpan(mark.span, source.text.length, insertion);
        return span && { ...mark, span };
    };
    const edit = (change: DiagnosticFixEdit): DiagnosticFixEdit | undefined => {
        const sourceId = change.sourceId ?? diagnostic.primary?.sourceId ?? source.id;
        if (sourceId !== source.id) return change;
        const span = authoredSpan(change.span, source.text.length, insertion);
        return span && { ...change, span };
    };
    return {
        ...diagnostic,
        primary: diagnostic.primary && map(diagnostic.primary),
        related: diagnostic.related.flatMap((mark) => {
            const mapped = map(mark);
            return mapped ? [mapped] : [];
        }),
        ...(diagnostic.fixes && {
            fixes: diagnostic.fixes.flatMap((fix) => {
                const edits = fix.edits.flatMap((change) => {
                    const mapped = edit(change);
                    return mapped ? [mapped] : [];
                });
                return edits.length ? [{ ...fix, edits }] : [];
            }),
        }),
    };
}
