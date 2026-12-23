// The leaf nodes of an emitted grammar: what each is lexically, and which nodes hold it. Queries
// need both, because an anonymous node is known only by its text, and the same text can be two things
// (a `>` that closes an angle bracket and a `>` that is an operator).

import type { Form, LoweredGrammar, Token } from './lower.ts';

export type LeafKind =
    /** A name, or a word that the grammar spells out. */
    | 'name'
    | 'word'
    | 'number'
    | 'character'
    /** A string's quote, its text, and an escape in the text. */
    | 'quote'
    | 'text'
    | 'escape'
    | 'operator'
    /** A bracket, or the `${` and `}` of an interpolation. */
    | 'delimiter'
    /** A comma, semicolon or colon between two things. */
    | 'separator'
    | 'comment'
    | 'doc-comment';

export type Leaf = {
    /** The node's type. For an anonymous node, its text. */
    type: string;
    named: boolean;
    kind: LeafKind;
    /** The labels of the nodes that it can be a child of (`ROOT` where there is none), sorted. */
    within: string[];
};

/** The type of the root node. */
export const ROOT = 'source_file';

/**
 * The leaves that the entry can reach. Tree-sitter leaves out the others, and refuses a query that
 * names one. `print` says how a token appears in a tree: a word set has several texts, and a string's
 * text has escapes in it. Comments and separators are the caller's, since they can be anywhere.
 */
export function reachableLeaves(
    grammar: LoweredGrammar,
    print: (token: Token) => readonly Omit<Leaf, 'within'>[],
): Leaf[] {
    const found = new Map<string, Leaf>();
    const byId = new Map(grammar.rules.map((rule) => [rule.id, rule]));
    const visited = new Set<string>();
    // Rules and alternatives without a label add no node, so their leaves belong to the label
    // around the reference.
    const rule = (id: string, label: string) => {
        const key = `${id} ${label}`;
        if (visited.has(key)) return;
        visited.add(key);
        for (const alt of byId.get(id)!.alternatives) walk(alt.form, alt.label ?? label);
    };
    const walk = (form: Form, label: string): void => {
        switch (form.k) {
            case 'token':
                for (const known of print(form.token)) {
                    const key = `${known.named} ${known.kind} ${known.type}`;
                    const leaf = found.get(key) ?? { ...known, within: [] };
                    found.set(key, leaf);
                    if (!leaf.within.includes(label)) leaf.within.push(label);
                }
                return;
            case 'separator':
                return;
            case 'ref':
                rule(form.rule, label);
                return;
            case 'seq':
                form.items.forEach((item) => walk(item, label));
                return;
            case 'choice':
                form.alternatives.forEach((alt) => walk(alt, label));
                return;
            case 'node':
                walk(form.item, form.label);
                return;
            case 'repeat':
            case 'optional':
            case 'field':
                walk(form.item, label);
        }
    };
    rule(grammar.entry, ROOT);
    const leaves = [...found.values()];
    for (const leaf of leaves) leaf.within.sort();
    const order = (leaf: Leaf) => `${leaf.named ? 0 : 1} ${leaf.type} ${leaf.kind}`;
    return leaves.sort((a, b) => (order(a) < order(b) ? -1 : 1));
}
