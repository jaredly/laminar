// Print a lowered grammar (lower.ts) and its token table (../tokens.ts) as tree-sitter source.
//
// This is a pure function of its inputs: it reads no file and no clock, and the output has no
// paths or timestamps, so the same inputs always print the same bytes. It holds no name of any
// language. The language-specific facts (the grammar name, the entry rule, the doc-comment
// spelling and the conflicts that the grammar owner accepts) come in as `EditorMetadata`.
//
// The external scanner (scanner.c) is a fixed template that make.ts copies next to the output. It
// expects the externals in one order, and reads `ops.h` for the operator literals, the operator
// characters and the grammar name. This file prints both, so the two stay in step.
//
// Shape of the output:
//   - Every specialized rule of the lowered grammar is hidden (`_` prefix), and so is an alternative
//     with no label: its parts are children of the nearest labelled node around it. A labelled
//     alternative is a hidden rule of its own, shown under the name of its label.
//   - The bindings of a labelled alternative are fields of its node. Those of an unlabelled one are
//     not printed, because they would become fields of whatever node is around it.
//   - Leaf tokens are visible: the name tokens (one per first-character class), number and hex, char,
//     string_content with an escape_sequence for each escape in it, comment, doc_comment and punct.
//     Operators are the `operator` node, and the literal operators are anonymous nodes with their own
//     text. The result lists them (leaves.ts), for the queries.
//   - Gap separators are scanner tokens, and so are operators and doc comments. Whitespace is an extra.

import type { GapClass } from './contexts.ts';
import { factorShared } from './factor.ts';
import {
    checkLabelsReachable,
    nodeShapes,
    reachableRules,
    type NodeShape,
    type RuleKinds,
} from './labels.ts';
import { reachableLeaves, ROOT, type Leaf, type LeafKind } from './leaves.ts';
import { flattenStatements, type StatementInfo } from './statements.ts';
import { dropSubsumed } from './subsume.ts';
import type { Form, LoweredAlternative, LoweredGrammar, Token } from './lower.ts';
import { nullable, walkRefs } from './lower.ts';
import type { CaptureSpec } from '../../highlight-metadata.ts';
import type { TokenTable } from '../tokens.ts';

/** Facts about one language that the generator cannot read from the grammar. */
export type EditorMetadata = {
    /** The grammar name. The C entry point is `tree_sitter_<name>`, so it is a C identifier. */
    name: string;
    /** The rule that the whole input matches, as written in the grammar. */
    entry: string;
    /** The doc-comment spelling, or null for a language without one. */
    docComment: { prefix: string; notFollowedBy: string } | null;
    /**
     * Conflicts the grammar owner accepts. Each set lists lowered rule ids (as the generator prints
     * them, without the leading `_`). Generation fails on any conflict that is not listed here.
     */
    conflicts: readonly (readonly string[])[];
    /**
     * Alternatives that must win an ambiguity whatever their rank says, as `Rule#label` (every
     * alternative of the rule with that label) and the bonus added to the dynamic precedence of
     * each. An alternative with no label is named by its position from 0, as `Rule#3`. A rank-based precedence cannot beat a derivation
     * that has more alternatives nested inside it, so a grammar names the few cases where the
     * first match of the strict parser has to win (see the ordered-choice note in `emitTreeSitter`).
     */
    priorities?: Readonly<Record<string, number>>;
    /**
     * Alternatives that only exist to explain a mistake, as `Rule#label` (every alternative of the
     * rule with that label): the action refuses each text that they match, so the strict parser
     * accepts none of them. The generated parser leaves them out, and reads such a text as it reads
     * any other that the strict parser refuses: with another alternative, or as an ERROR.
     */
    refused?: readonly string[];
    /**
     * Rules that are the same kind of thing, by a name for the kind. Alternatives that share a label
     * have to agree on what each field holds, and a field agrees if it holds rules of one kind.
     */
    kinds?: RuleKinds;
    /**
     * What `highlights.scm` says beyond the kinds of the tokens: the words that are keywords, and the
     * roles of bindings. These are the ones that the web highlighter has.
     */
    highlight?: { keywords: readonly string[]; captures: readonly CaptureSpec[] };
    /** What the other queries say: scopes, definitions, outline items and runnables. */
    queries?: QueryMetadata;
};

/**
 * A path of bindings, as `resolvePath` reads it (`args.pat`), in the alternatives of `rule` that
 * have the literal `when`, if it is given. Every path is checked at generation time.
 */
export type BindingPath = { rule: string; when?: string; path: string };

/** What an outline or a tag is, as the query files name it. */
export type ItemKind = 'function' | 'constant' | 'type' | 'impl' | 'signature' | 'effect' | 'test';

/**
 * A declaration that outline.scm and tags.scm list. `path` is its name. `context` is a literal
 * that the declaration has as a token of its own, shown before the name in an outline.
 */
export type ItemSpec = BindingPath & { kind: ItemKind; context?: string };

/** A block that an editor runs as a task, by the tag that the editor's tasks match. */
export type RunnableSpec = BindingPath & { tag: string };

export type QueryMetadata = {
    /** Labels of nodes that open a local scope. */
    scopes?: readonly string[];
    /**
     * The named leaf that a name is, which the local definitions and references are. The grammar's
     * name tokens are several leaves, so the metadata says which one a local is.
     */
    localName?: string;
    /** Bindings whose name is a local definition: the name at the end of the path. */
    definitions?: readonly BindingPath[];
    items?: readonly ItemSpec[];
    runnables?: readonly RunnableSpec[];
};

/** How to print a grammar, beyond the facts of the language. */
export type EmitOptions = {
    /**
     * Debugging output: every alternative of the source grammar becomes a visible node named
     * `alt_<Rule>_<rank>`, so that a tree shows which alternative of which rule was chosen. This
     * changes the parser's states and so the conflicts it needs; it is for tools that compare the
     * parser's choices with the strict matcher's (see laminar-choices.ts), not for shipping.
     * Labels and the flattening of statement lists are left out, so that the nodes have the ranges
     * that the matcher read.
     */
    alternativeNodes?: boolean;
};

/**
 * The key that marks a package.json as written by the generator. The command overwrites only a
 * package.json that has it. Any other one belongs to the user and is left alone.
 */
export const generatedMarker = 'generatedBy';
export const generatedBy = 'bun run tree-sitter';

export type EmittedGrammar = {
    /** The text of grammar.js. */
    grammarJs: string;
    /** The text of src/ops.h, which the scanner template includes. */
    opsH: string;
    /**
     * The text of package.json, with the generator's marker. tree-sitter reads grammar.js as
     * CommonJS, so the package must not say "type": "module".
     */
    packageJson: string;
    /** The named nodes that labels give, with their fields. */
    nodes: NodeShape[];
    /** The leaf nodes, with what each is lexically. */
    leaves: Leaf[];
    /** The alternatives of the source grammar that a parse can take, as `Rule#rank`. */
    alternatives: ReadonlySet<string>;
    /** What the labels of statement alternatives name (see statements.ts). */
    statements: StatementInfo[];
};

/** Gap class to the external token that the scanner returns for it. */
const separatorToken: Record<GapClass, string> = {
    '\n': '$._newline',
    ';': '$._semi',
    ',': '$._comma',
    ' ': '$._sp',
    ':': '$._colon',
    '': '$._tight',
};

/** The externals, in the order the scanner's enum gives them (see scanner.c). */
const FIXED_EXTERNALS = [
    '_tight',
    '_colon',
    '_sp',
    '_comma',
    '_semi',
    '_newline',
    '_lt_open',
    '_gt_close',
    '_op',
    '_error_sentinel',
    'doc_comment',
    '_string_text',
];

/** Rules of the emitted grammar that are not lowered rules, and may still be in a conflict. */
const EMITTER_RULES = ['operator'];

function fail(message: string): never {
    throw new Error(message);
}

const ASCII = Array.from({ length: 128 }, (_, code) => String.fromCharCode(code));

const isId = (text: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(text);

/** A regex as a JavaScript expression. The source is portable, so it is passed as a string. */
const regex = (source: string) => `new RegExp(${JSON.stringify(source)})`;

/**
 * The scanner template hard-codes three facts: the colon starts an operator before `=` or `:`,
 * comments cut operators, and wrappers are the three bracket pairs. Refuse a table that says
 * otherwise, rather than generate a scanner that disagrees with it.
 */
function checkScannerAssumptions(table: TokenTable): void {
    const colon = new RegExp(table.operators.colonOperator.followedBy, 'y');
    for (const ch of ASCII) {
        colon.lastIndex = 0;
        const starts = colon.test(ch) && colon.lastIndex === 1;
        if (starts !== '=:'.includes(ch))
            fail(
                `the colon-operator regex starts with ${JSON.stringify(ch)}; the scanner expects only = and :`,
            );
    }
    const cut = [...table.operators.cutBefore].sort().join(' ');
    if (cut !== ['//', '/*'].sort().join(' '))
        fail(`the operator cut list is ${cut}; the scanner expects // and /*`);
    if (!table.comments.line || !table.comments.block)
        fail('the scanner template needs line and block comments');
    if (table.punctuation !== '()[]{},;')
        fail(`punctuation ${table.punctuation} is not the set the scanner expects`);
    for (const w of table.wrappers) {
        if (w.paired === null) fail(`wrapper ${w.open} has no paired form`);
    }
    if (table.angles && (table.angles.open !== '<' || table.angles.close !== '>'))
        fail('the scanner template expects angle brackets < and >');
}

/** The characters that the operator regex matches on their own. Read from the table, not typed. */
function operatorChars(table: TokenTable): string {
    const op = new RegExp(table.operators.source, 'y');
    return ASCII.filter((ch) => {
        op.lastIndex = 0;
        return op.test(ch) && op.lastIndex === 1;
    }).join('');
}

/** The letters a C string literal needs escaped. Operators never contain them, but check. */
const cString = (text: string) => {
    if (/["\\\n]/.test(text)) fail(`${JSON.stringify(text)} cannot be a C string literal`);
    return `"${text}"`;
};

type Printer = {
    /** Literal operator text to the index of its external token. */
    operators: Map<string, number>;
    table: TokenTable;
    /** Class id to the tree-sitter rule that matches it. */
    classRule: Map<string, string>;
    /** Make a rule for a labelled node, and return the reference that shows it under its label. */
    node: (id: string, label: string, forms: { form: Form; rank: number }[]) => string;
};

const ranked = (rank: number, text: string) =>
    rank === 0 ? text : `prec.dynamic(${rank}, ${text})`;

const oneOf = (alternatives: readonly string[]) =>
    alternatives.length === 1
        ? alternatives[0]
        : `choice(\n${alternatives.map((alt) => `            ${alt}`).join(',\n')},\n        )`;

/** The rule that a token class uses. Numbers and words get their own; first-character classes use `identifier`. */
function tokenForClass(id: string, p: Printer): string {
    const rule = p.classRule.get(id);
    if (!rule) fail(`no token for class ${id}`);
    return rule;
}

function printToken(token: Token, p: Printer): string {
    const { table } = p;
    switch (token.t) {
        case 'literal': {
            if (token.lexeme === 'operator') {
                const index = p.operators.get(token.text);
                if (index === undefined) fail(`operator ${token.text} has no external token`);
                return `alias($._op_${index}, ${JSON.stringify(token.text)})`;
            }
            return JSON.stringify(token.text);
        }
        case 'class':
            if (token.class === 'word-set') return wordSet(token.source, table);
            return `$.${tokenForClass(token.class, p)}`;
        case 'name': {
            if (!token.except?.length) return '$._name';
            const kept = namesOf(token, table).map((id) => `$.${id}`);
            return kept.length === 1 ? kept[0] : `choice(${kept.join(', ')})`;
        }
        case 'operator':
            return '$.operator';
        case 'text':
            return '$.string_content';
        case 'open':
        case 'close': {
            const text = JSON.stringify(delimiter(token, table));
            if (table.angles && token.wrapper === table.angles.open)
                return `alias($.${token.t === 'open' ? '_lt_open' : '_gt_close'}, ${text})`;
            return text;
        }
        case 'quote':
            if (!table.strings) fail('the grammar has a string but the token table has none');
            return JSON.stringify(table.strings.quote);
        case 'interpolation-open':
            if (!table.strings) fail('the grammar has a string but the token table has none');
            return `token.immediate(${JSON.stringify(table.strings.interpolation.open)})`;
        case 'interpolation-close':
            if (!table.strings) fail('the grammar has a string but the token table has none');
            return JSON.stringify(table.strings.interpolation.close);
    }
}

/** The leaf nodes that `printToken` makes of a token. */
function leavesOf(token: Token, table: TokenTable): Omit<Leaf, 'within'>[] {
    const named = (kind: LeafKind, ...types: string[]) =>
        types.map((type) => ({ type, named: true, kind }));
    const anonymous = (kind: LeafKind, ...types: string[]) =>
        types.map((type) => ({ type, named: false, kind }));
    switch (token.t) {
        case 'literal':
            return anonymous(token.lexeme, token.text);
        case 'class': {
            if (token.class === 'word-set')
                return anonymous('word', ...wordsOf(token.source, table));
            if (token.class === 'char') return named('character', 'char');
            const cls = table.names.classes.find((c) => c.id === token.class)!;
            return named(cls.kind, classRules(table).get(cls.id)!);
        }
        case 'name':
            return named('name', ...namesOf(token, table));
        case 'operator':
            return named('operator', 'operator');
        case 'text':
            return [...named('text', 'string_content'), ...named('escape', 'escape_sequence')];
        case 'quote':
            return anonymous('quote', table.strings!.quote);
        case 'interpolation-open':
            return anonymous('delimiter', table.strings!.interpolation.open);
        case 'interpolation-close':
            return anonymous('delimiter', table.strings!.interpolation.close);
        case 'open':
        case 'close':
            return anonymous('delimiter', delimiter(token, table));
    }
}

/** The name tokens that a `name` takes. */
const namesOf = (token: Token & { t: 'name' }, table: TokenTable): string[] =>
    nameTokens(table)
        .map((t) => t.id)
        .filter((id) => !token.except?.some((cls) => id === `${classRuleName(cls)}_identifier`));

/** The text of a wrapper's delimiter. */
function delimiter(token: Token & { t: 'open' | 'close' }, table: TokenTable): string {
    const { wrapper } = token;
    if (table.angles && wrapper === table.angles.open) return table.angles[token.t];
    // A wrapper kind is either a plain delimiter pair or its paired form, such as `[:` ... `:]`.
    const plain = table.wrappers.find((w) => w.open === wrapper);
    if (plain) return plain[token.t];
    const paired = table.wrappers.find((w) => w.paired?.open === wrapper)?.paired;
    return paired ? paired[token.t] : fail(`wrapper ${wrapper} is not in the token table`);
}

/** The words of a word set. */
function wordsOf(source: string, table: TokenTable): string[] {
    const cls = table.names.classes.find((c) => c.id === 'word-set');
    if (!cls?.whole || source !== `^${cls.whole.split('|').join('$|^')}$`)
        fail(`word set ${source} is not in the token table`);
    return cls.whole.split('|');
}

/** A word set (`true|false`) is keywords: string literals that the word token extracts. */
const wordSet = (source: string, table: TokenTable): string =>
    `choice(${wordsOf(source, table)
        .map((w) => JSON.stringify(w))
        .join(', ')})`;

/**
 * A form as a tree-sitter expression. `fields` is whether the form is part of a labelled node, whose
 * bindings are its fields. A binding inside another one is not printed: each child has one name, and
 * the outer binding is the one that the alternative itself gives.
 */
function printForm(form: Form, p: Printer, fields: boolean): string {
    switch (form.k) {
        case 'seq':
            return form.items.length === 0
                ? 'blank()'
                : form.items.length === 1
                  ? printForm(form.items[0], p, fields)
                  : `seq(${form.items.map((item) => printForm(item, p, fields)).join(', ')})`;
        case 'choice':
            return `choice(${form.alternatives.map((alt) => printForm(alt, p, fields)).join(', ')})`;
        case 'repeat':
            return `${form.min === 1 ? 'repeat1' : 'repeat'}(${printForm(form.item, p, fields)})`;
        case 'optional':
            return `optional(${printForm(form.item, p, fields)})`;
        case 'token':
            return printToken(form.token, p);
        case 'separator':
            return separatorToken[form.cls];
        case 'ref':
            return `$._${form.rule}`;
        case 'field': {
            const item = printForm(form.item, p, false);
            return fields ? `field(${JSON.stringify(form.name)}, ${item})` : item;
        }
        case 'node':
            return p.node(`${form.rule}_${form.label}`, form.label, [{ form: form.item, rank: 0 }]);
    }
}

/** Whether a form is always exactly one child of the rule that holds it. */
const isUnit = (form: Form): boolean =>
    form.k === 'token' || form.k === 'ref' || (form.k === 'field' && isUnit(form.item));

/** The rule name of a visible token class, from the class id. */
const classRuleName = (id: string) => id.replace(/-/g, '_');

/** The token rules that the table's classes need, keyed by class id. */
function classRules(table: TokenTable): Map<string, string> {
    const rules = new Map<string, string>();
    for (const cls of table.names.classes) {
        if (cls.kind === 'number') rules.set(cls.id, classRuleName(cls.id));
        else if (cls.whole) rules.set(cls.id, 'word-set');
        else rules.set(cls.id, `${classRuleName(cls.id)}_identifier`);
    }
    rules.set('char', 'char');
    return rules;
}

/** The first-character classes of the names, then the start characters that none of them takes. */
function nameTokens(table: TokenTable): { id: string; first: string }[] {
    const classes = table.names.classes.filter((cls) => cls.kind === 'name' && cls.first);
    const taken = (ch: string) => classes.some((cls) => new RegExp(`^[${cls.first}]$`).test(ch));
    const start = new RegExp(`^[${table.names.start}]$`);
    const rest = ASCII.filter((ch) => start.test(ch) && !taken(ch));
    const tokens = classes.map((cls) => ({
        id: `${classRuleName(cls.id)}_identifier`,
        first: cls.first!,
    }));
    if (rest.length)
        tokens.push({ id: 'other_identifier', first: rest.map((ch) => escapeClass(ch)).join('') });
    return tokens;
}

/**
 * The tree-sitter text for the token rules. A name is one of several tokens that cannot match the
 * same text: one per first-character class (`upper`, `lower`) and one for the other names, so a
 * place that wants an upper-case name takes only that token and a place that wants any name takes
 * all of them (the hidden `_name`). Number classes are tokens too, with no precedence and defined
 * before the names: tree-sitter prefers a higher precedence to a longer match, so `prec` would split
 * `12abc` into a number and a name, where the reader makes one name. With none, the longest match
 * wins, and a tie (`12`) goes to the rule that is defined first, which is the number.
 */
function tokenRules(table: TokenTable, opLiterals: readonly string[]): string[] {
    const out: string[] = [];
    for (const cls of table.names.classes) {
        if (cls.kind === 'number')
            out.push(`        ${classRuleName(cls.id)}: ($) => token(${regex(cls.whole!)}),`);
    }
    const names = nameTokens(table);
    for (const token of names)
        out.push(
            `        ${token.id}: ($) => token(${regex(`[${token.first}][${table.names.rest}]*`)}),`,
        );
    out.push(`        _name: ($) => choice(${names.map((t) => `$.${t.id}`).join(', ')}),`);
    if (table.chars) out.push(`        char: ($) => token(${regex(table.chars.source)}),`);
    if (table.strings) {
        const s = table.strings;
        // A malformed escape is the prefix and one character, as the strict lexer reads it.
        const escape = `${s.escape.source}|${escapeRegex(s.escape.prefix)}[\\s\\S]`;
        // Text runs are the characters that are not the quote, a backslash or a `$`. A lone `$`
        // is its own token, so `${` (longer) wins where it is valid.
        if (
            s.text.stopBefore.length !== 1 ||
            s.text.stopBefore[0] !== '${' ||
            s.text.source !== '[^"\\\\]'
        )
            fail('the string text regex is not one the emitter knows how to print');
        out.push(
            `        string_content: ($) => repeat1(choice(` +
                `token.immediate(prec(1, ${regex('[^"\\\\$]+')})), ` +
                `$.escape_sequence, ` +
                // The scanner never returns this one. It is how the scanner knows string text.
                `token.immediate('$'), $._string_text)),`,
        );
        out.push(`        escape_sequence: ($) => token.immediate(${regex(escape)}),`);
    }
    // The generic operator accepts every operator lexeme, including the ones that the grammar also
    // uses as literals (a prefix `-` and an infix `-` are the same lexeme). The scanner returns the
    // literal's token whenever one is valid, so the generic rule has to take those tokens too, or
    // it would never see them; the gap after the lexeme then tells the readings apart.
    out.push(
        `        operator: ($) => choice($._op${opLiterals.map((_, i) => `, $._op_${i}`).join('')}),`,
    );
    if (table.comments.line && table.comments.block) {
        out.push(
            `        comment: ($) => token(choice(${regex(table.comments.line.source)}, ${regex(table.comments.block.source)})),`,
        );
    }
    const separators = [...table.punctuation].filter(
        (ch) => !table.wrappers.some((w) => w.open === ch || w.close === ch),
    );
    out.push(
        `        punct: ($) => token(choice(${[...separators, ':'].map((ch) => JSON.stringify(ch)).join(', ')})),`,
    );
    return out;
}

/** The leaves that can be anywhere. */
const extraLeaves = (table: TokenTable): Leaf[] =>
    [
        { type: 'punct', kind: 'separator' as const },
        { type: 'comment', kind: 'comment' as const },
        ...(table.comments.doc ? [{ type: 'doc_comment', kind: 'doc-comment' as const }] : []),
    ].map((leaf) => ({ ...leaf, named: true, within: [] }));

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const escapeClass = (text: string) => text.replace(/[\]\\^-]/g, '\\$&');

/** Emit grammar.js, ops.h and package.json for a lowered grammar. */
export function emitTreeSitter(
    unfactored: LoweredGrammar,
    table: TokenTable,
    meta: EditorMetadata,
    options: EmitOptions = {},
): EmittedGrammar {
    if (!isId(meta.name) || meta.name !== meta.name.toLowerCase())
        fail(`grammar name ${meta.name} must be a lowercase C identifier`);
    checkScannerAssumptions(table);
    const simplified = dropSubsumed(
        unfactored,
        table.names.classes.filter((cls) => cls.kind === 'name' && cls.first).map((cls) => cls.id),
    );
    const alternatives = checkLabelsReachable(simplified.grammar, simplified.subsumed);
    const { grammar: flattened, statements } = options.alternativeNodes
        ? { grammar: simplified.grammar, statements: [] }
        : flattenStatements(simplified.grammar);
    const lowered = factorShared(reachableRules(flattened)).grammar;
    const nodes = options.alternativeNodes ? [] : nodeShapes(lowered, meta.kinds);

    // Every rule's name is an identifier, and no rule matches the empty string.
    const byId = new Map(lowered.rules.map((rule) => [rule.id, rule]));
    for (const rule of lowered.rules) {
        if (!isId(rule.id)) fail(`rule id ${rule.id} is not an identifier`);
        if (rule.alternatives.length === 0) fail(`rule ${rule.id} has no alternative`);
        for (const alt of rule.alternatives) {
            if (nullable(alt.form))
                fail(`rule ${rule.id} can match the empty string; tree-sitter rejects that`);
            walkRefs(alt.form, (ref) => {
                if (!byId.has(ref)) fail(`rule ${rule.id} refers to ${ref}, which is not lowered`);
            });
        }
    }
    if (!byId.has(lowered.entry)) fail(`the entry ${lowered.entry} is not a lowered rule`);

    // Priorities name alternatives, by label or, for one without a label, by position.
    const priorities = new Map<string, number>();
    const named = (rule: string, alt: LoweredAlternative) => `${rule}#${alt.label ?? alt.rank}`;
    for (const [key, bonus] of Object.entries(meta.priorities ?? {})) {
        const found = lowered.rules.some((rule) =>
            rule.alternatives.some((alt) => !alt.shared && named(rule.rule, alt) === key),
        );
        if (!found) {
            const [, rule, rank] = /^(.+)#(\d+)$/.exec(key) ?? [];
            const label = rule && lowered.labels[rule]?.[Number(rank)];
            fail(
                label
                    ? `priority ${key} names an alternative with a label; write ${rule}#${label}`
                    : `priority ${key} names no alternative of the grammar`,
            );
        }
        const unit = lowered.rules.some((rule) =>
            rule.alternatives.some(
                (alt) => named(rule.rule, alt) === key && !alt.label && isUnit(alt.form),
            ),
        );
        // See the note on ranks above `ruleText`.
        if (unit && !options.alternativeNodes)
            fail(
                `priority ${key} names an alternative with one part and no label, which has no rank`,
            );
        priorities.set(key, bonus);
    }

    // Literal operators, in sorted order, each an external token.
    const literals = new Set<string>();
    const collect = (form: Form) => {
        if (form.k === 'token' && form.token.t === 'literal' && form.token.lexeme === 'operator')
            literals.add(form.token.text);
        if (form.k === 'seq' || form.k === 'choice') {
            (form.k === 'seq' ? form.items : form.alternatives).forEach(collect);
        } else if (
            form.k === 'repeat' ||
            form.k === 'optional' ||
            form.k === 'field' ||
            form.k === 'node'
        )
            collect(form.item);
    };
    lowered.rules.forEach((rule) => rule.alternatives.forEach((alt) => collect(alt.form)));
    const opLiterals = [...literals].sort();
    const operators = new Map(opLiterals.map((text, index) => [text, index]));

    // The alternatives of a rule that share a label are one rule of their own, shown as a node. Its
    // name, which a conflict may have to use, is made of the source rule and the label, so it stays
    // when alternatives are added. A number follows where contexts of the rule differ in them.
    // Where two source rules make the same node of the same parts at the same rank, they share the
    // node rule, so that the parser does not have to tell them apart.
    //
    // The rank is inside the node rule and not on the reference to it (see `rankOf` below).
    const nodeRules: string[] = [];
    const nodeIds = new Set<string>();
    const nodeByText = new Map<string, string>();
    const printer: Printer = {
        operators,
        table,
        classRule: classRules(table),
        node: (base, label, forms) => {
            if (options.alternativeNodes) return printForm(forms[0].form, printer, false);
            const text = oneOf(
                forms.map(({ form, rank }) => ranked(rank, printForm(form, printer, true))),
            );
            const known = nodeByText.get(`${label}\0${text}`);
            if (known) return `alias($._${known}, $.${label})`;
            let id = base;
            for (let n = 2; nodeIds.has(id) || byId.has(id); n++) id = `${base}_${n}`;
            nodeIds.add(id);
            nodeByText.set(`${label}\0${text}`, id);
            nodeRules.push(`        _${id}: ($) => ${text},`);
            return `alias($._${id}, $.${label})`;
        },
    };
    const externals = [...FIXED_EXTERNALS, ...opLiterals.map((_, i) => `_op_${i}`)];

    // Ordered choice. Where two derivations of the same text compete, tree-sitter adds up the dynamic
    // precedence of all their nodes and takes the larger sum. Rewarding early alternatives favours
    // derivations with many nodes: over a corpus of 500 files that chose another alternative than
    // the strict matcher 1.75% of the time. A penalty that grows with the rank, on every alternative,
    // favours early alternatives and small derivations together, and brings that to 0.04%.
    // `priorities` in the metadata settle the rest.
    //
    // A hidden alternative with a single child has no rank, though. Tree-sitter removes the reduction
    // of such a rule from some states of the parse table and not from others, and the precedence goes
    // with it (`remove_unit_reductions` in its generator), so a rank there would count in one reading
    // and not in the next. The nodes inside have their ranks, and where that is not enough a priority
    // helps. The nodes of the debugging output are visible, so those keep every rank.
    const ruleText = (rule: (typeof lowered.rules)[number]) => {
        const alts: string[] = [];
        // The alternatives of the rule that have a label, by label, with the rank of each.
        const labelled = new Map<string, { form: Form; rank: number }[]>();
        const rankOf = (alt: LoweredAlternative) =>
            // A reference to shared alternatives has no rank of its own: each of them has one.
            alt.shared || (isUnit(alt.form) && !alt.label && !options.alternativeNodes)
                ? 0
                : (priorities.get(named(rule.rule, alt)) ?? 0) - 10 * alt.rank;
        if (!options.alternativeNodes)
            for (const alt of rule.alternatives)
                if (alt.label)
                    labelled.set(alt.label, [
                        ...(labelled.get(alt.label) ?? []),
                        { form: alt.form, rank: rankOf(alt) },
                    ]);
        rule.alternatives.forEach((alt, index) => {
            const label = options.alternativeNodes ? undefined : alt.label;
            if (label) {
                // All alternatives with this label are one node rule, printed for the first of them.
                const members = labelled.get(label);
                if (!members) return;
                labelled.delete(label);
                alts.push(printer.node(`${rule.rule}_${label}`, label, members));
                return;
            }
            const text = ranked(rankOf(alt), printForm(alt.form, printer, false));
            if (!options.alternativeNodes || alt.shared) {
                alts.push(text);
                return;
            }
            // The alternative is a rule of its own, shown under the name of its source alternative.
            const own = `_alt_${rule.id}_${index}`;
            nodeIds.add(own.slice(1));
            nodeRules.push(`        ${own}: ($) => ${text},`);
            alts.push(`alias($.${own}, ${JSON.stringify(`alt_${rule.rule}_${alt.rank}`)})`);
        });
        return `        _${rule.id}: ($) => ${oneOf(alts)},`;
    };
    const entryRule = `        ${ROOT}: ($) => $._${lowered.entry},`;
    const ruleLines = [...lowered.rules]
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map(ruleText);
    ruleLines.push(...nodeRules);
    const tokenLines = tokenRules(table, opLiterals);

    // A label must not hide one of the names that the tokens and the root already have.
    const reserved = new Set([ROOT, 'ERROR', 'MISSING', 'doc_comment']);
    for (const line of tokenLines) reserved.add(/^\s*(\w+):/.exec(line)![1]);
    for (const { label, from } of nodes)
        if (reserved.has(label))
            fail(`the label @${label} (${from[0]}) is the name of a token; choose another`);

    // Declared conflicts name existing rules.
    for (const set of meta.conflicts) {
        for (const id of set) {
            if (byId.has(id) || nodeIds.has(id) || EMITTER_RULES.includes(id)) continue;
            const merged = lowered.rules.find((rule) => rule.merged.includes(id));
            fail(
                merged
                    ? `conflict ${id} names a rule merged into ${merged.id}; name ${merged.id}`
                    : `conflict ${id} names no rule of this grammar`,
            );
        }
    }

    const conflicts = meta.conflicts.map(
        (set) =>
            `        [${set.map((id) => (EMITTER_RULES.includes(id) ? `$.${id}` : `$._${id}`)).join(', ')}],`,
    );
    const extras = [
        '/\\s/',
        '$.comment',
        ...(table.comments.doc ? ['$.doc_comment'] : []),
        '$.punct',
    ];

    // Keywords are the words of the grammar. They are extracted from the name token that matches all.
    const wordTexts = new Set<string>();
    const collectWords = (form: Form) => {
        if (form.k === 'token' && form.token.t === 'literal' && form.token.lexeme === 'word')
            wordTexts.add(form.token.text);
        if (form.k === 'seq' || form.k === 'choice')
            (form.k === 'seq' ? form.items : form.alternatives).forEach(collectWords);
        else if (
            form.k === 'repeat' ||
            form.k === 'optional' ||
            form.k === 'field' ||
            form.k === 'node'
        )
            collectWords(form.item);
    };
    lowered.rules.forEach((rule) => rule.alternatives.forEach((alt) => collectWords(alt.form)));
    // There is one word token, and names are split by their first character, so it can match the
    // keywords of one class only: take the token that matches the most. A keyword of another class
    // (`Hashable`) stays a plain string, which the lexer prefers over a name of the same length.
    const matched = (first: string) =>
        [...wordTexts].filter((text) => new RegExp(`^[${first}][${table.names.rest}]*$`).test(text))
            .length;
    const [word] = nameTokens(table).sort((a, b) => matched(b.first) - matched(a.first));
    if (!word || (wordTexts.size && !matched(word.first)))
        fail('no name token matches any keyword of the grammar');
    const wordToken = word.id;

    const grammarJs = `// Generated by parser-generator/editor/tree-sitter/make.ts. Do not edit.
module.exports = grammar({
    name: ${JSON.stringify(meta.name)},
    word: ($) => $.${wordToken},
    externals: ($) => [
${externals.map((name) => `        $.${name},`).join('\n')}
    ],
    extras: ($) => [${extras.join(', ')}],
    inline: ($) => [$._name],
    conflicts: ($) => [
${conflicts.join('\n')}${conflicts.length ? '\n' : ''}    ],
    rules: {
${entryRule}
${ruleLines.join('\n')}
${tokenLines.join('\n')}
    },
});
`;

    // The scanner returns doc comments, so their spelling is in ops.h.
    const doc = table.comments.doc;
    if (doc && (doc.notFollowedBy.length !== 1 || !doc.prefix.startsWith('//')))
        fail(
            `doc comment ${doc.prefix} must start with //, and ${doc.notFollowedBy} must be one character`,
        );
    const docDefines = doc
        ? `#define DOC_PREFIX ${cString(doc.prefix)}\n#define DOC_NOT_FOLLOWED_BY ${doc.notFollowedBy.codePointAt(0)}\n`
        : '';

    const opsH = `// Generated by parser-generator/editor/tree-sitter/make.ts. Do not edit.
#define LANGUAGE_NAME ${meta.name}
#define OP_CHARS ${cString(operatorChars(table))}
#define ANGLE_PREFIX_CHARS ${cString(table.angles ? table.angles.prefixes.join('') : '')}
${docDefines}static const char *const OP_LITERALS[] = {${opLiterals.length ? opLiterals.map(cString).join(', ') : 'NULL'}};
#define OP_LITERAL_COUNT ${opLiterals.length}
`;

    const packageJson = `${JSON.stringify({ name: `tree-sitter-${meta.name}`, type: 'commonjs', [generatedMarker]: generatedBy }, null, 4)}\n`;
    const leaves = [...reachableLeaves(lowered, (t) => leavesOf(t, table)), ...extraLeaves(table)];
    return { grammarJs, opsH, packageJson, nodes, leaves, alternatives, statements };
}
