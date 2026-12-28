import type { LayoutMetadata, Pat } from './grammar-lexer.ts';

export type HighlightRole =
    | 'keyword'
    | 'operator'
    | 'punctuation'
    | 'number'
    | 'string'
    | 'escape'
    | 'comment'
    | 'doc-comment'
    | 'identifier'
    | 'function-declaration'
    | 'parameter-declaration'
    | 'type'
    | 'field';
export type CaptureSpec = { rule: string; when?: string; bindings: Record<string, HighlightRole> };
export type SyntaxDescription = LayoutMetadata & {
    rules: Record<string, Pat[]>;
    /**
     * The label of each alternative, by rule and then by alternative index, for the rules that have
     * any labelled alternative. Each array has the length of `rules[rule]`; `null` is unlabelled.
     */
    labels?: Record<string, (string | null)[]>;
    reserved: string[];
    keywords: string[];
    captures: CaptureSpec[];
};

/** Binding paths describe syntax explicitly; no action source is inspected. */
export const laminarCaptures: CaptureSpec[] = [
    {
        rule: 'Linear',
        when: 'fn',
        bindings: {
            name: 'function-declaration',
            'args.pat': 'parameter-declaration',
            ann: 'type',
        },
    },
    { rule: 'TypeDecl', bindings: { name: 'type', args: 'type', alias: 'type', backing: 'type' } },
    { rule: 'ImplItem', bindings: { name: 'type' } },
    { rule: 'EffectTerm', bindings: { name: 'type' } },
    { rule: 'TypePart', bindings: { name: 'type' } },
    { rule: 'TypeSegment', bindings: { name: 'type' } },
    { rule: 'EffectfulName', bindings: { name: 'type' } },
    { rule: 'EffectfulSegmentName', bindings: { name: 'type' } },
    { rule: 'EffectfulContinuation', bindings: { name: 'type' } },
    { rule: 'NominalTypeSegment', bindings: { name: 'type' } },
    { rule: 'NeedsItem', bindings: { name: 'type', first: 'type', second: 'type' } },
    { rule: 'ImportItem', bindings: { alias: 'type' } },
    // Like `fn` above, so that an unfinished constant is still taken for one.
    { rule: 'FileItem', when: 'const', bindings: { name: 'identifier' } },
    { rule: 'FileItem', when: 'derive', bindings: { name: 'keyword' } },
    { rule: 'Type', bindings: { text: 'type', name: 'type' } },
    { rule: 'TypeField', bindings: { name: 'field' } },
    { rule: 'PatField', bindings: { name: 'field' } },
    { rule: 'RecordField', bindings: { name: 'field' } },
    { rule: 'RecordItem', bindings: { name: 'field' } },
    { rule: 'FnArg', bindings: { typ: 'type' } },
    { rule: 'Linear', when: 'for', bindings: { name: 'identifier' } },
];
export const laminarKeywords = [
    'import',
    'as',
    'exposing',
    'fn',
    'type',
    'alias',
    'impl',
    'const',
    'test',
    'rejects',
    'match',
    'try',
    'catch',
    'throw',
    'inject',
    'async',
    'let',
    'lens',
    'mut',
    'own',
    'linear',
    'opaque',
    'derive',
    'once',
    'not',
    'if',
    'else',
    'for',
    'true',
    'false',
];

/** The bindings of a pattern by name, including those inside another binding. */
export function patternBindings(pat: Pat): Map<string, Pat[]> {
    const result = new Map<string, Pat[]>();
    const walk = (pat: Pat) => {
        if ('name' in pat) result.set(pat.name.text, [...(result.get(pat.name.text) ?? []), pat]);
        if (pat.type === 'wrapper' && pat.child) walk(pat.child);
        if (pat.type === 'list' || pat.type === 'many-items') pat.items.forEach(walk);
    };
    walk(pat);
    return result;
}

/** Whether a pattern spells out a literal, outside the rules that it names. */
export function containsLiteral(pat: Pat, literal: string): boolean {
    if (pat.type === 'literal') return pat.text.text === literal;
    if (pat.type === 'list' || pat.type === 'many-items')
        return pat.items.some((p) => containsLiteral(p, literal));
    return pat.type === 'wrapper' && !!pat.child && containsLiteral(pat.child, literal);
}

/** Fail generation for stale rule or binding paths, including paths through repeated rules. */
export function validateCaptures(rules: Record<string, Pat[]>, captures: CaptureSpec[]) {
    const resolves = (patterns: Pat[], path: string[]): boolean => {
        const [head, ...tail] = path;
        const matches = patterns.flatMap((p) => patternBindings(p).get(head) ?? []);
        if (!tail.length) return matches.length > 0;
        return matches.some((p) => {
            if (p.type === 'rule')
                return p.rule.type !== 'regex' && resolves(rules[p.rule.text] ?? [], tail);
            if (p.type === 'many' || p.type === 'rest')
                return resolves(rules[p.rule.text] ?? [], tail);
            return false;
        });
    };
    for (const capture of captures) {
        if (!rules[capture.rule]) throw new Error(`Unknown highlight rule ${capture.rule}`);
        const { when } = capture;
        if (when && !rules[capture.rule].some((pat) => containsLiteral(pat, when)))
            throw new Error(`Unknown highlight selector ${capture.rule}.${capture.when}`);
        for (const path of Object.keys(capture.bindings))
            if (!resolves(rules[capture.rule], path.split('.')))
                throw new Error(`Unknown highlight binding ${capture.rule}.${path}`);
    }
}
