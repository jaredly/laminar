import type { Diagnostic, Span } from '../diagnostics.ts';
import type { TopItem, WrittenName } from '../frontend/ast.ts';
import { indexDocComments } from '../frontend/doc-comments.ts';
import { isElaboration } from '../frontend/elaborated.ts';
import {
    declarationIdentity,
    decodeDeclarationIdentity,
    definitionIdentity,
    unitIdentity,
} from '../frontend/identity.ts';
import { printType } from '../frontend/types.ts';
import type { CheckedProgram } from '../module-check.ts';
import type { ParseReport } from '../parse.ts';
import type { SourceUnit } from '../sources.ts';
import { printSemanticFlow } from '../typed-ir/print-typed.ts';
import { authoredSpan, tokenSpan, type Insertion } from './provenance.ts';

export type Declaration = Readonly<{
    id: string;
    sourceId: string;
    name: string;
    kind: 'function' | 'signature' | 'constant' | 'type' | 'test' | 'binding';
    span: Readonly<Span>;
    selection: Readonly<Span>;
    /** Checked type, when one is available. */
    type?: string;
    documentation?: string;
}>;

export type Occurrence = Readonly<{
    sourceId: string;
    span: Readonly<Span>;
    /** Compiler identity, including builtins without authored declarations. */
    target: string;
    type?: string;
}>;

type Source = { source: SourceUnit; parse: ParseReport; insertion?: Insertion };

const displayName = (name: string): string =>
    decodeDeclarationIdentity(name)?.path.join('.') ?? name;

export function sourceIndex(sources: readonly Source[], checked?: CheckedProgram) {
    const declarations: Declaration[] = [];
    const occurrences: Occurrence[] = [];
    const bySource = new Map(sources.map((unit) => [unit.source.id, unit]));
    const schemes = new Map(
        [...(checked?.analyses.values() ?? [])].flatMap((unit) =>
            [...unit.interface.values.values()].map(
                ({ definition, scheme }) => [definition, scheme] as const,
            ),
        ),
    );
    for (const { source, parse } of sources) {
        const docs = indexDocComments(source.text, parse);
        const visit = (item: TopItem, span: Span, prefix: readonly string[]): void => {
            const identity = (name: string) => declarationIdentity(source.id, [...prefix, name]);
            const add = (name: string, written: WrittenName, kind: Declaration['kind']): void => {
                const selection = tokenSpan(written);
                const value = definitionIdentity(unitIdentity(source.id), identity(name));
                const id =
                    kind === 'test' || kind === 'signature'
                        ? `${source.id}/${kind}/${selection.start}`
                        : kind === 'type'
                          ? identity(name)
                          : value;
                const scheme = kind === 'test' || kind === 'type' ? undefined : schemes.get(value);
                const type =
                    scheme && printType(scheme.body, scheme, undefined, undefined, displayName);
                declarations.push({
                    id,
                    sourceId: source.id,
                    name,
                    kind,
                    span,
                    selection,
                    type,
                    documentation: docs.byStart.get(item.loc)?.text,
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
                    if (item.name && item.sourceName) add(item.name, item.sourceName, 'function');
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
                    add(name.text, { loc: name.loc, end: name.loc + name.text.length }, kind);
                    break;
                }
            }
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
            const sourceId = elaboration.sourceId;
            const unit = bySource.get(sourceId);
            if (!unit || seen.has(elaboration.id)) continue;
            seen.add(elaboration.id);
            const nodes = new Map(elaboration.nodes.map((node) => [node.id, node]));
            const bindings = new Map(elaboration.bindings.map((binding) => [binding.id, binding]));
            const captures = new Map(elaboration.captures.map(({ from, to }) => [to, from]));
            const spanOf = (written: WrittenName | undefined) =>
                written &&
                authoredSpan(tokenSpan(written), unit.source.text.length, unit.insertion);
            for (const binding of bindings.values()) {
                if (binding.kind !== 'local' && binding.kind !== 'alias') continue;
                const declaration = binding.declaration && nodes.get(binding.declaration);
                const selection = declaration && spanOf(declaration.sourceName);
                if (!selection) continue;
                const name = unit.source.text.slice(selection.start, selection.end);
                if (name !== binding.name) continue;
                declarations.push({
                    id: binding.id,
                    sourceId,
                    name,
                    kind: 'binding',
                    span: selection,
                    selection,
                    type: printSemanticFlow(
                        { tag: 'plain', value: binding.initialType },
                        displayName,
                    ),
                });
            }
            const instances = new Map(
                elaboration.instantiations.map((instance) => [instance.node, instance]),
            );
            for (const use of elaboration.uses) {
                const node = nodes.get(use.node);
                // A field projection carries the enclosing binding's identity. Only actual
                // identifier nodes (including resolved qualified values) name that binding.
                if (node?.kind !== 'id') continue;
                const span = spanOf(node.sourceName);
                if (!span) continue;
                let id = use.binding;
                while (captures.has(id)) id = captures.get(id)!;
                const binding = bindings.get(id);
                if (!binding || binding.kind === 'projection') continue;
                if (
                    binding.kind !== 'global' &&
                    unit.source.text.slice(span.start, span.end) !== binding.name
                )
                    continue;
                const instance = instances.get(node.id);
                const flow =
                    node.type ?? (instance && { tag: 'plain' as const, value: instance.type });
                occurrences.push({
                    sourceId,
                    span,
                    target: binding.definition ?? binding.id,
                    type: flow && printSemanticFlow(flow, displayName),
                });
            }
        }
    }
    return { declarations, occurrences };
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
    return {
        ...diagnostic,
        primary: diagnostic.primary && map(diagnostic.primary),
        related: diagnostic.related.flatMap((mark) => {
            const mapped = map(mark);
            return mapped ? [mapped] : [];
        }),
    };
}
