// Print the tree-sitter queries (.scm files) of an emitted grammar.
//
// A query is written against nodes and fields, and the highlight captures of a grammar are written
// against its rules and bindings, so this file translates between them: `resolvePath` turns a rule and
// a path of bindings into the labels and fields that the tree has, and refuses a path that has none.
// It holds no name of any language, and no capture name (those are in ../roles.ts).
//
// How an editor picks between captures decides what a query has to say. In Zed the capture that starts
// last wins, until it ends, and of those with one start the one that the query cursor gives last. The
// cursor gives a node's captures before those of the nodes in it, as long as the capture is the last
// thing that its pattern needs, and gives the captures of one node in the order of the patterns. So
// here, where every pattern ends at its capture:
//
//   - The innermost captured node wins.
//   - For one node, the pattern that comes last in the file wins.
//
// (This is `BufferChunks::next` in Zed's crates/language/src/buffer.rs and
// `ts_query_cursor_next_capture` in tree-sitter, read 2026-12-23. The Zed documentation does not say
// it. Some other tools let the first pattern win.)
//
// So a role that a node has reaches every name in it, however deep, where no capture is in between.
// That is what a capture of a binding means (`ann` is a whole type), and a query has no other way to
// say "every name below this node". The names themselves therefore have no pattern, and what makes
// the others identifiers is a capture of the root. The other tokens have patterns and keep their role
// inside a captured node. They come after the bindings, since a binding can hold just a number.

import type { Pat } from '../../grammar-lexer.ts';
import {
    containsLiteral,
    patternBindings,
    type CaptureSpec,
    type HighlightRole,
} from '../../highlight-metadata.ts';
import { editorNames } from '../roles.ts';
import type { EmittedGrammar } from './emit.ts';
import { ROOT, type Leaf, type LeafKind } from './leaves.ts';

export type QueryInput = {
    /** The patterns of each rule of the source grammar, and the label of each alternative. */
    rules: Readonly<Record<string, readonly Pat[]>>;
    labels: Readonly<Record<string, readonly (string | null)[]>>;
    /** What the emitter knows about the trees. */
    emitted: Pick<EmittedGrammar, 'nodes' | 'leaves' | 'alternatives'>;
    /** The words shown as keywords, and what the bindings of the grammar mean. */
    keywords: readonly string[];
    captures: readonly CaptureSpec[];
};

function fail(message: string): never {
    throw new Error(message);
}

// ---------------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------------

/** A field of a labelled node. */
export type FieldStep = { label: string; field: string };

/** Fields from the outside in: each step's node is what the field of the step before holds. */
export type FieldPath = {
    steps: FieldStep[];
    /** The alternatives whose binding the last step is, as `Rule#rank`. */
    from: string[];
};

const pathKey = (path: FieldPath) => path.steps.map((s) => `${s.label}.${s.field}`).join('/');

/**
 * The fields that a path of bindings, such as `args.pat`, names in the tree. `when` picks the
 * alternatives of the rule that have that literal. There is one result for each way of labelling the
 * steps. Throws, naming the path, unless every alternative that a parse can take and that has the
 * binding makes it a field of its own node.
 */
export function resolvePath(
    input: QueryInput,
    rule: string,
    path: string,
    when?: string,
): FieldPath[] {
    const name = `${rule}${when === undefined ? '' : `[${when}]`}.${path}`;
    const bad = (why: string): never => fail(`the query path ${name} is not a field: ${why}`);
    const { nodes, alternatives } = input.emitted;

    const resolve = (at: string, [head, ...tail]: string[], literal?: string): FieldPath[] => {
        const patterns =
            input.rules[at] ??
            bad(at === rule ? `there is no rule ${at}` : `${at} is a token, which has no ${head}`);
        const selected = patterns
            .map((pat, rank) => ({ pat, rank, id: `${at}#${rank}` }))
            .filter(({ pat }) => literal === undefined || containsLiteral(pat, literal));
        if (!selected.length) bad(`no alternative of ${at} has the literal ${literal}`);
        const binding = selected.filter(({ pat }) => patternBindings(pat).has(head));
        if (!binding.length) bad(`no alternative of ${at} binds ${head}`);
        const live = binding.filter(({ id }) => alternatives.has(id));
        if (!live.length) bad(`no parse takes an alternative of ${at} that binds ${head}`);
        const found = new Map<string, FieldPath>();
        const add = (path: FieldPath) => {
            const known = found.get(pathKey(path));
            if (known) known.from.push(...path.from.filter((id) => !known.from.includes(id)));
            else found.set(pathKey(path), path);
        };
        for (const { pat, rank, id } of live) {
            const label =
                input.labels[at]?.[rank] ??
                bad(`${id} has no label, so its ${head} is spliced into the node around it`);
            const node = nodes.find((n) => n.label === label);
            // The binding of a group has no field. The bindings in the group do.
            if (!node?.fields[head]) bad(`${head} of ${id} is not a field of its node @${label}`);
            const step = { label, field: head };
            if (!tail.length) {
                add({ steps: [step], from: [id] });
                continue;
            }
            for (const bound of patternBindings(pat).get(head)!) {
                if (!('rule' in bound) || bound.rule.type === 'regex')
                    return bad(`${head} of ${id} holds no rule, so it has no ${tail[0]}`);
                for (const inner of resolve(bound.rule.text, tail))
                    add({ steps: [step, ...inner.steps], from: inner.from });
            }
        }
        return [...found.values()];
    };
    return resolve(rule, path.split('.'), when);
}

/**
 * The highlight captures as fields with a role. Throws for a path that is not a field, and for a field
 * that would get two roles, or a role that the captures do not give to every alternative that shares
 * the field: the tree does not say which alternative a node came from.
 */
export function resolveCaptures(input: QueryInput): { path: FieldPath; role: HighlightRole }[] {
    const found = new Map<string, { path: FieldPath; role: HighlightRole }>();
    for (const { rule, when, bindings } of input.captures)
        for (const [binding, role] of Object.entries(bindings))
            for (const path of resolvePath(input, rule, binding, when)) {
                const key = pathKey(path);
                const known = found.get(key);
                if (!known) {
                    found.set(key, { path, role });
                    continue;
                }
                if (known.role !== role)
                    fail(`${key} is both ${known.role} and ${role} (${rule}.${binding})`);
                known.path.from.push(...path.from);
            }
    for (const { path, role } of found.values()) {
        if (path.steps.length > 1) continue;
        const [{ label, field }] = path.steps;
        const others = Object.entries(input.labels).flatMap(([rule, labels]) =>
            labels.flatMap((other, rank) =>
                other === label &&
                input.emitted.alternatives.has(`${rule}#${rank}`) &&
                !path.from.includes(`${rule}#${rank}`) &&
                patternBindings(input.rules[rule][rank]).has(field)
                    ? [`${rule}#${rank}`]
                    : [],
            ),
        );
        if (others.length)
            fail(
                `${field} of @${label} is ${role} for ${path.from.join(', ')}, and ${others.join(', ')} has the same field and no such capture`,
            );
    }
    return [...found.values()];
}

// ---------------------------------------------------------------------------------------------
// highlights.scm
// ---------------------------------------------------------------------------------------------

/** The role of each kind of leaf. A `word` is a keyword if it is listed as one. */
const leafRoles: Record<LeafKind, HighlightRole> = {
    name: 'identifier',
    word: 'identifier',
    number: 'number',
    character: 'string',
    quote: 'string',
    text: 'string',
    escape: 'escape',
    operator: 'operator',
    delimiter: 'punctuation',
    separator: 'punctuation',
    comment: 'comment',
    'doc-comment': 'doc-comment',
};

/** A pattern of `highlights.scm`. Every node that it lists, or the field of the path, has the role. */
export type HighlightPattern =
    | { nodes: string[]; role: HighlightRole }
    | { child: { node: string; of: string[] }; role: HighlightRole }
    | { path: FieldPath; role: HighlightRole };

const leafNode = (leaf: Leaf) => (leaf.named ? `(${leaf.type})` : JSON.stringify(leaf.type));

/** The patterns of `highlights.scm`, in order, with roles and no capture names. */
export function highlightPatterns(input: QueryInput): HighlightPattern[] {
    const { leaves } = input.emitted;
    for (const word of input.keywords)
        if (!leaves.some((leaf) => leaf.kind === 'word' && leaf.type === word))
            fail(`the keyword ${word} is not a word that the grammar spells out`);
    const roleOf = (leaf: Leaf) =>
        leaf.kind === 'word' && input.keywords.includes(leaf.type)
            ? 'keyword'
            : leafRoles[leaf.kind];

    const byRole = new Map<HighlightRole, string[]>();
    const particular: HighlightPattern[] = [];
    const general = new Map<string, Leaf>();
    for (const leaf of leaves) {
        const role = roleOf(leaf);
        // Names have the role of the node around them.
        if (role === 'identifier') continue;
        const node = leafNode(leaf);
        const first = general.get(node);
        if (!first) {
            general.set(node, leaf);
            byRole.set(role, [...(byRole.get(role) ?? []), node]);
        } else if (roleOf(first) !== role) {
            // The same text with another role: say which nodes it has this role in.
            const both = leaf.within.filter((label) => first.within.includes(label));
            if (both.length)
                fail(`${node} is both ${roleOf(first)} and ${role} in ${both.join(', ')}`);
            particular.push({ child: { node, of: leaf.within }, role });
        }
    }
    return [
        // Text that is too damaged for the root to be itself has an ERROR node instead.
        { nodes: [`(${ROOT})`, '(ERROR)'], role: 'identifier' },
        ...resolveCaptures(input),
        ...[...byRole].map(([role, nodes]) => ({ nodes, role })),
        ...particular,
    ];
}

const header = `; Generated by parser-generator/editor/tree-sitter/make.ts. Do not edit.
`;

const capture = (role: HighlightRole) => `@${editorNames[role].capture}`;

/** `(a x: (b y: _ @capture))` */
const printPath = ({ steps }: FieldPath, name: string): string =>
    steps.reduceRight((inner, { label, field }) => `(${label} ${field}: ${inner})`, `_ ${name}`);

const printNodes = (nodes: readonly string[]) =>
    nodes.length === 1 ? nodes[0] : `[\n${nodes.map((node) => `  ${node}\n`).join('')}]`;

function printPattern(pattern: HighlightPattern): string {
    const name = capture(pattern.role);
    if ('path' in pattern) return printPath(pattern.path, name);
    if ('nodes' in pattern) return `${printNodes(pattern.nodes)} ${name}`;
    const { node, of } = pattern.child;
    return of.map((label) => `(${label} ${node} ${name})`).join('\n');
}

function highlights(input: QueryInput): string {
    return `${header};
; A name has no pattern of its own: it takes the role of the innermost captured node around it. Where
; two patterns capture the same node, the later one wins.

${highlightPatterns(input).map(printPattern).join('\n')}
`;
}

// ---------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------

/** Every query file, by name, and what prints it. */
const files: Readonly<Record<string, (input: QueryInput) => string>> = {
    'highlights.scm': highlights,
};

/** The text of each query file, by its name. */
export const generateQueries = (input: QueryInput): Record<string, string> =>
    Object.fromEntries(Object.entries(files).map(([name, print]) => [name, print(input)]));
