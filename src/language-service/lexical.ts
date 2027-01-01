import { scanSource, type SourceToken } from '../../parser-generator/lexer.ts';
import type { Span } from '../diagnostics.ts';
import type { ArmPat, FnArg, Pat, TopItem, Type } from '../frontend/ast.ts';
import { parseSource } from '../parse.ts';
import type { AnalysisUnit } from './analyze.ts';

export type LexicalBinding = Readonly<{
    name: string;
    selection: Readonly<Span>;
    scope: Readonly<Span>;
    fields?: readonly string[];
    shorthand?: true;
    parameter?: true;
}>;

type Positioned = { loc?: number; end?: number };
type Tree = Positioned & Record<string, unknown>;

const position = (node: Positioned, outer: Span): Span => ({
    start: node.loc ?? outer.start,
    end: node.end ?? outer.end,
});

function patternBindings(
    pat: ArmPat,
    scope: Span,
    found: LexicalBinding[],
    fields?: readonly string[],
    shorthand = false,
    parameter = false,
): void {
    switch (pat.type) {
        case 'id':
            if (pat.sourceName && !pat.invented)
                found.push({
                    name: pat.text,
                    selection: { start: pat.sourceName.loc, end: pat.sourceName.end },
                    scope,
                    fields,
                    ...(shorthand && { shorthand: true }),
                    ...(parameter && { parameter: true }),
                });
            break;
        case 'lens':
        case 'others':
            patternBindings(pat.inner, scope, found, fields, shorthand, parameter);
            break;
        case 'tuple':
            pat.items.forEach((item) =>
                patternBindings(item, scope, found, undefined, false, parameter),
            );
            break;
        case 'constructor':
            pat.args.forEach((item) =>
                patternBindings(item, scope, found, undefined, false, parameter),
            );
            break;
        case 'record':
            for (const field of pat.fields)
                patternBindings(
                    field.pat,
                    scope,
                    found,
                    undefined,
                    field.loc === field.pat.loc,
                    parameter,
                );
            if (pat.rest) patternBindings(pat.rest, scope, found, undefined, false, parameter);
            break;
        case 'or':
            pat.alternatives.forEach((each) => patternBindings(each, scope, found));
            break;
    }
}

export function walkSyntax(
    node: unknown,
    visit: (node: Tree, parent?: Tree, key?: string) => void,
    parent?: Tree,
    key?: string,
): void {
    if (Array.isArray(node)) {
        for (const child of node) walkSyntax(child, visit, parent, key);
    } else if (node && typeof node === 'object') {
        const tree = node as Tree;
        visit(tree, parent, key);
        // `for in`, not `Object.entries`: an editor walks every node, and this allocates nothing.
        for (const key in tree) walkSyntax(tree[key], visit, tree, key);
    }
}

export function lexicalBindings(item: TopItem, span: Span): LexicalBinding[] {
    const result: LexicalBinding[] = [];
    walkSyntax(item, (node) => {
        if (!node.body || typeof node.body !== 'object') return;
        const whole = position(node, span);
        const body = node.body as Tree;
        const bodyPosition = position((body.lens as Positioned | undefined) ?? body, whole);
        const scope = { ...bodyPosition, end: Math.min(whole.end, bodyPosition.end + 1) };
        if (node.type === 'fn' && Array.isArray(node.args)) {
            for (const { pat, typ, mut, own } of node.args as FnArg[])
                if (pat)
                    patternBindings(
                        pat,
                        scope,
                        result,
                        !mut && !own ? writtenFields(typ) : undefined,
                        false,
                        true,
                    );
        } else if (node.type === 'let' || node.type === 'aslens') {
            const value = node.value as Tree;
            const fields =
                !node.mut && node.type === 'let' && value.type === 'record'
                    ? (value.fields as { name: string }[]).map(({ name }) => name)
                    : undefined;
            patternBindings(node.pat as Pat, scope, result, fields);
            if (node.type === 'let' && (node.pat as Pat).type === 'drop' && value.type === 'fn') {
                const name = value.name as string | undefined;
                const written = value.sourceName as { loc: number; end: number } | undefined;
                if (name && written)
                    result.push({
                        name,
                        selection: { start: written.loc, end: written.end },
                        scope: { start: value.loc ?? scope.start, end: scope.end },
                    });
            }
        } else if ((node.type === undefined || node.type === 'for') && node.pat) {
            if (node.key) patternBindings(node.key as ArmPat, scope, result);
            patternBindings(node.pat as ArmPat, scope, result);
        }
    });
    return result;
}

function writtenFields(type: Type | undefined): readonly string[] | undefined {
    if (type?.type === 'record') return type.fields.map(({ name }) => name);
    if (type?.type === 'lens') return writtenFields(type.left);
    if (type?.type === 'mut') return writtenFields(type.value);
    return undefined;
}

const delimiter: Readonly<Record<string, string>> = {
    '(': ')',
    '[': ']',
    '{': '}',
    '<': '>',
    '${': '}',
    '(:': ':)',
    '[:': ':]',
    '{:': ':}',
};
export const closingFor = (token: string): string | undefined => delimiter[token];

export function codeTokens(text: string): SourceToken[] {
    return scanSource(text).filter(
        (token) => token.kind !== 'whitespace' && token.kind !== 'comment',
    );
}

const isClosing = new Set(Object.values(delimiter));

/** Inspect only the prefix of the damaged item. Insert a marker at the cursor and close
 * delimiters to recover the scopes through that point. This tree is never sent to the checker. */
export function incompleteBindings(unit: AnalysisUnit, offset: number): LexicalBinding[] {
    const damaged = unit.parse.items.find(
        ({ kind, span }) => kind === 'invalid' && span.start < offset && offset <= span.end,
    );
    const start = damaged?.span.start;
    if (start === undefined || offset - start > 24_000) return [];
    const source = unit.text.slice(start, offset);
    const stack: string[] = [];
    for (const token of codeTokens(source)) {
        if (token.kind !== 'punctuation') continue;
        const text = source.slice(token.start, token.end);
        const closer = closingFor(text);
        if (closer) stack.push(closer);
        else if (isClosing.has(text) && stack.pop() !== text) return [];
    }
    const suffix = stack.reverse().join('');
    for (const hole of ['', '__editor_cursor', '()']) {
        const parsed = parseSource(source + hole + suffix, { maxItems: 1 });
        const item = parsed.items[0];
        if (parsed.diagnostics.length || item?.kind !== 'valid') continue;
        return lexicalBindings(item.value, item.span).flatMap((binding) =>
            binding.selection.end <= source.length &&
            binding.scope.start <= source.length &&
            source.length <= binding.scope.end
                ? [
                      {
                          ...binding,
                          selection: {
                              start: binding.selection.start + start,
                              end: binding.selection.end + start,
                          },
                          scope: {
                              start: binding.scope.start + start,
                              end: Math.min(offset, binding.scope.end + start),
                          },
                      },
                  ]
                : [],
        );
    }
    return [];
}
