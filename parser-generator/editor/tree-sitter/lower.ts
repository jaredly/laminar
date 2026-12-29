// Lower the patterns of a grammar to a small context-free form over tokens and gap classes.
//
// The strict matcher (grammar-lexer.ts) reads source as a flat sequence of atoms whose gaps each
// have one class, and a rule's layout says how those classes nest. A list pattern `[k a b]` matches
// input whose loosest gap class is `k`, split at every gap of that class. Here the same patterns
// become ordinary grammar rules: the separators between items are `separator` forms, and each rule
// is specialized by the set of gap classes that can occur in its input (see contexts.ts), which is
// what keeps a list of one kind from reaching into a looser one.
//
// The result is plain data, with no names of any language and nothing for a particular parser
// generator. The emitter (emit.ts) prints it. The guarantee is that the form accepts every
// input the strict matcher accepts; it may accept more, where the matcher's choices depend on
// backtracking order or on an action. Nothing is dropped silently: an alternative that cannot match
// in a context is reported with a reason, and a pattern that cannot be lowered throws.
//
// How each kind of pattern lowers, with `G` the classes of the input and `k` a list's kind:
//
//   literal, regexp, builtin id/op   one `token` form
//   named rule                       a `ref` to the rule specialized for `G`
//   wrapper                          open token, the contents, close token; contents start again
//                                    with every class
//   list [k a b]                     a, separator, b. Each item is specialized for the classes of
//                                    `G` that bind tighter than `k`. `k` must be in `G`.
//   ...x:R   (many)                  zero or more R, joined by the separator, greedily
//   ...x:*R  (rest)                  one `ref` to R for the classes of `G` from `k` inwards
//   ...x:**R (repeated runs)         zero or more runs, each a `ref` to the list alternatives of R,
//                                    either for one entry (`single`) or for several (`multi`)
//   ...x:(a b)                       zero or more groups of items
//   string                           quote, text, then interpolations and text, quote
//
// A list holds at least two entries, so a pattern that can only hold one is not a list and is
// dropped. The exceptions are the contents of a wrapper that holds one spread item, which may also
// be one entry (the matcher's coercion) or empty, and the units of `**R`, which may hold one.

import type { Id, Pat } from '../../grammar-lexer.ts';
import type { SyntaxDescription } from '../../highlight-metadata.ts';
import type { PatternKind } from '../../layout.ts';
import {
    ALL_CLASSES,
    classSetName,
    isGapClass,
    RuleLayouts,
    SpecializationTable,
    type ClassSet,
    type GapClass,
    type LayoutOrder,
    type SpecMode,
    type Specialization,
} from './contexts.ts';
import { regexClassId, type TokenTable } from '../tokens.ts';

// ---------------------------------------------------------------------------------------------
// The intermediate form
// ---------------------------------------------------------------------------------------------

/** One lexeme, as the token table describes it. */
export type Token =
    /** A name or operator spelled exactly `text`. */
    | { t: 'literal'; text: string; lexeme: 'word' | 'operator' }
    /** A name of a class in the token table (`names.classes` or `char`) whose text matches `source`. */
    | { t: 'class'; class: string; source: string }
    /**
     * Any name, number or character literal: the `id` builtin. Reserved words are not excluded.
     * `except` names first-character classes whose names an earlier alternative already takes
     * (set by subsume.ts, never by lowering).
     */
    | { t: 'name'; except?: readonly string[] }
    /** Any operator: the `op` builtin. */
    | { t: 'operator' }
    /** The text of a string between its quotes and interpolations. It may be empty. */
    | { t: 'text' }
    | { t: 'open'; wrapper: string }
    | { t: 'close'; wrapper: string }
    | { t: 'quote' }
    | { t: 'interpolation-open' }
    | { t: 'interpolation-close' };

export type Form =
    | { k: 'seq'; items: Form[] }
    | { k: 'choice'; alternatives: Form[] }
    | { k: 'repeat'; item: Form; min: 0 | 1 }
    | { k: 'optional'; item: Form }
    | { k: 'token'; token: Token }
    /** A gap of this class between two entries. */
    | { k: 'separator'; cls: GapClass }
    /** A specialized rule, by id. */
    | { k: 'ref'; rule: string }
    /**
     * The binding name of a pattern item, which the emitter prints as a field inside a labelled
     * node. `rest` marks the tail of a statement alternative, which statements.ts makes flat (see
     * `isStatement`).
     */
    | { k: 'field'; name: string; item: Form; rest?: true }
    /**
     * A labelled node inside an alternative: the `${...}` of a string, whose parts are lowered in
     * place. `rule` and `rank` say which source alternative has the label.
     */
    | { k: 'node'; label: string; rule: string; rank: number; item: Form };

export type LoweredAlternative = {
    /** The index of the alternative in its source rule: the order in which the matcher tries them. */
    rank: number;
    form: Form;
    /** The label of the source alternative: the name of the node that it makes. */
    label?: string;
    /**
     * Set on an alternative that a later pass made and that is not one of the source rule: a
     * reference to a rule that holds shared alternatives (factor.ts), or a flattened list
     * (statements.ts). The alternatives it stands for have ranks of their own.
     */
    shared?: true;
};

export type LoweredRule = {
    id: string;
    /** The source rule this specializes. */
    rule: string;
    mode: SpecMode;
    /** The gap classes that its input can hold. */
    classes: ClassSet;
    /** The name of the layout that the source rule reads its input with. */
    layout: string;
    /** How many alternatives the source rule has, so that a rank can be scaled by it. */
    count: number;
    alternatives: LoweredAlternative[];
    /** Ids of identical specializations that were merged into this one, without itself. */
    merged: string[];
};

export type DropReason =
    /** A list of a kind whose separator cannot occur in this input. */
    | 'separator-not-in-context'
    /** A pattern that can match only one entry is not a list. */
    | 'one-item-list'
    /** The entries available cannot satisfy the pattern, such as a string with no text at an end. */
    | 'entry-count'
    /** A repeated item the pattern requires has no form in this context. */
    | 'no-viable-item'
    /** A rule that the alternative needs has no alternative left in its context. */
    | 'no-viable-reference'
    /** The same form as an earlier alternative of the same specialized rule. */
    | 'duplicate'
    /** The metadata says that the action of the alternative refuses every text (`LowerOptions.refused`). */
    | 'refused';

export type DroppedAlternative = {
    /** The specialized rule that did not get this alternative. */
    id: string;
    rule: string;
    mode: SpecMode;
    classes: ClassSet;
    /** The index of the alternative in the source rule. */
    alternative: number;
    reason: DropReason;
    detail: string;
    /**
     * Set when only a part of the alternative was dropped, such as one option of an inline run in
     * a string. The alternative itself was lowered.
     */
    part?: string;
};

export type LoweredGrammar = {
    /** The id of the specialized rule for the whole input. */
    entry: string;
    /** Sorted by id. */
    rules: LoweredRule[];
    dropped: DroppedAlternative[];
    /** Every label of the source grammar, by rule and alternative, whether it was lowered or not. */
    labels: NonNullable<SyntaxDescription['labels']>;
    stats: {
        /** Specialized rules reached from the entry, before and after dropping and merging. */
        specializations: { requested: number; viable: number; final: number };
        /** Candidate alternatives of the final rules: those lowered plus those dropped. */
        alternatives: { considered: number; lowered: number; dropped: number };
        /** Dropped alternatives of the final rules, by reason. */
        droppedByReason: Partial<Record<DropReason, number>>;
    };
};

/** A pattern that this lowering cannot express. Lowering stops: nothing is skipped silently. */
export class UnsupportedPattern extends Error {
    constructor(
        readonly rule: string,
        readonly alternative: number,
        readonly what: string,
    ) {
        super(`rule ${rule}, alternative ${alternative}: ${what}`);
        this.name = 'UnsupportedPattern';
    }
}

/** The alternative cannot match in this context. Caught where the alternative is lowered. */
class Drop extends Error {
    constructor(
        readonly reason: DropReason,
        readonly detail: string,
    ) {
        super(detail);
        this.name = 'Drop';
    }
}

// ---------------------------------------------------------------------------------------------
// Building and comparing forms
// ---------------------------------------------------------------------------------------------

const EMPTY: Form = { k: 'seq', items: [] };
const isEmpty = (form: Form) => form.k === 'seq' && form.items.length === 0;
const token = (t: Token): Form => ({ k: 'token', token: t });
const separator = (cls: GapClass): Form => ({ k: 'separator', cls });

/** A sequence, with nested sequences and empty parts removed. */
export function seq(...parts: Form[]): Form {
    const items = parts.flatMap((part) => (part.k === 'seq' ? part.items : [part]));
    return items.length === 0 ? EMPTY : items.length === 1 ? items[0] : { k: 'seq', items };
}

/** A choice, with nested choices flattened and equal alternatives removed. */
export function choice(...alternatives: Form[]): Form {
    const flat = alternatives.flatMap((alt) => (alt.k === 'choice' ? alt.alternatives : [alt]));
    const seen = new Set<string>();
    const unique: Form[] = [];
    let nullable = false;
    for (const alt of flat) {
        if (isEmpty(alt)) {
            nullable = true;
            continue;
        }
        const key = formKey(alt);
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(alt);
    }
    if (unique.length === 0) return EMPTY;
    const body: Form = unique.length === 1 ? unique[0] : { k: 'choice', alternatives: unique };
    return nullable ? optional(body) : body;
}

export function optional(item: Form): Form {
    if (isEmpty(item) || item.k === 'optional' || (item.k === 'repeat' && item.min === 0))
        return item;
    if (item.k === 'repeat') return { k: 'repeat', item: item.item, min: 0 };
    return { k: 'optional', item };
}

export function repeat(item: Form, min: 0 | 1): Form {
    return isEmpty(item) ? EMPTY : { k: 'repeat', item, min };
}

/** At least `n` copies of `item`. */
const repeatAtLeast = (item: Form, n: number): Form =>
    n <= 0 ? repeat(item, 0) : seq(...Array(n - 1).fill(item), repeat(item, 1));

const field = (name: string, item: Form, rest?: true): Form => ({
    k: 'field',
    name,
    item,
    ...(rest && { rest }),
});

/** A string that is equal for equal forms. `canon` renames references. */
export function formKey(form: Form, canon: (ref: string) => string = (ref) => ref): string {
    const key = (f: Form): string => {
        switch (f.k) {
            case 'seq':
                return `(${f.items.map(key).join(' ')})`;
            case 'choice':
                return `{${f.alternatives.map(key).join('|')}}`;
            case 'repeat':
                return `${key(f.item)}${f.min ? '+' : '*'}`;
            case 'optional':
                return `${key(f.item)}?`;
            case 'token':
                return `<${JSON.stringify(f.token)}>`;
            case 'separator':
                return `sep${JSON.stringify(f.cls)}`;
            case 'ref':
                return `@${canon(f.rule)}`;
            case 'field':
                return `${f.name}${f.rest ? '*' : ''}=${key(f.item)}`;
            case 'node':
                return `${f.label}#${f.rule}#${f.rank}(${key(f.item)})`;
        }
    };
    return key(form);
}

/** Rewrite every reference, keeping the shape. */
export function mapRefs(form: Form, rename: (ref: string) => string): Form {
    const go = (f: Form): Form => {
        switch (f.k) {
            case 'seq':
                return seq(...f.items.map(go));
            case 'choice':
                return choice(...f.alternatives.map(go));
            case 'repeat':
                return repeat(go(f.item), f.min);
            case 'optional':
                return optional(go(f.item));
            case 'field':
                return field(f.name, go(f.item), f.rest);
            case 'node':
                return { ...f, item: go(f.item) };
            case 'ref':
                return { k: 'ref', rule: rename(f.rule) };
            default:
                return f;
        }
    };
    return go(form);
}

/** Whether the form can match nothing at all. A rule that can is an error in most generators. */
export function nullable(form: Form): boolean {
    switch (form.k) {
        case 'seq':
            return form.items.every(nullable);
        case 'choice':
            return form.alternatives.some(nullable);
        case 'repeat':
            return form.min === 0 || nullable(form.item);
        case 'optional':
            return true;
        case 'field':
        case 'node':
            return nullable(form.item);
        default:
            return false;
    }
}

/** A short text for a form, for tests and messages. Not meant to be parsed. */
export function showForm(form: Form): string {
    const show = (f: Form): string => {
        switch (f.k) {
            case 'seq':
                return f.items.length ? f.items.map(show).join(' ') : '()';
            case 'choice':
                return `(${f.alternatives.map(show).join(' | ')})`;
            case 'repeat':
                return `${group(f.item)}${f.min ? '+' : '*'}`;
            case 'optional':
                return `${group(f.item)}?`;
            case 'token':
                return showToken(f.token);
            case 'separator':
                return `~${JSON.stringify(f.cls)}`;
            case 'ref':
                return `@${f.rule}`;
            case 'field':
                return `${f.name}:${group(f.item)}`;
            case 'node':
                return `${f.label}[${show(f.item)}]`;
        }
    };
    const group = (f: Form) => (f.k === 'seq' && f.items.length > 1 ? `(${show(f)})` : show(f));
    return show(form);
}

const showToken = (t: Token): string => {
    switch (t.t) {
        case 'literal':
            return JSON.stringify(t.text);
        case 'class':
            return `<${t.class}>`;
        case 'name':
        case 'operator':
        case 'text':
        case 'quote':
            return `<${t.t}>`;
        case 'open':
            return `open(${t.wrapper})`;
        case 'close':
            return `close(${t.wrapper})`;
        case 'interpolation-open':
            return '<${>';
        case 'interpolation-close':
            return '<}>';
    }
};

// ---------------------------------------------------------------------------------------------
// Lowering one list
// ---------------------------------------------------------------------------------------------

const BUILTINS = ['id', 'op', 'chars', 'any', '*'];

type ListPat = Extract<Pat, { type: 'list' }>;
type WrapperPat = Extract<Pat, { type: 'wrapper' }>;
type RulePat = Extract<Pat, { type: 'rule' }>;

/** What a list pattern is read against: how many entries it may hold, and how they relate. */
type EntryMode =
    /** A real list: two or more entries separated by its kind. */
    | 'real'
    /** The contents of a wrapper that holds one spread item: one or more entries. */
    | 'coerced'
    /** One entry read as a list of one item, a unit of `**R`. */
    | 'single';

/** The pieces of a list, in order. Each stands for some entries of the list. */
type Part =
    /** One fixed item, one entry. */
    | { t: 'one'; form: Form }
    /** The tail `...x:*R`: one or more entries, with their separators inside. Always last. */
    | { t: 'tail'; form: Form }
    /**
     * Repeated units: `...x:R`, `...x:(a b)` or `...x:**R`. `form` is one unit, which holds
     * `entries` entries, or null when no unit can match here. `min` is the fewest units the pattern
     * needs. For runs, `runs` has the forms of a unit of one entry and of several, and `form` is
     * their choice; a run holds at least one entry.
     */
    | {
          t: 'star';
          form: Form | null;
          entries: number;
          min: number;
          terminal: boolean;
          runs?: { name: string; single: Form; multi: Form | null; minEntries: number };
      };

const isSpread = (pat: Pat) =>
    pat.type === 'rest' || pat.type === 'many' || pat.type === 'many-items';

/**
 * Whether a list is a statement and the rest of a block: two entries, the first a nested list or a
 * rule and the second a `...x:*R` tail. When the first is only literal tokens, such as `mut` or the
 * `~async` of `["" "~" "async"]`, it is a keyword or a prefix operator, and the tail is its operand.
 */
const isStatement = ({ items }: ListPat) =>
    items.length === 2 &&
    items[1].type === 'rest' &&
    !items[1].multi &&
    ((items[0].type === 'list' && items[0].items.some((item) => item.type !== 'literal')) ||
        (items[0].type === 'rule' &&
            items[0].rule.type === 'id' &&
            !BUILTINS.includes(items[0].rule.text)));

export type LowerOptions = {
    /** The rule that the whole input matches. */
    entry: string;
    /**
     * Alternatives that are left out, as `Rule#label`, because their action refuses every text that
     * they match (see `EditorMetadata.refused`).
     */
    refused?: readonly string[];
};

/** Lower every rule reachable from `options.entry`, each specialized for the classes it can see. */
export function lowerGrammar(
    syntax: SyntaxDescription,
    table: TokenTable,
    options: LowerOptions,
): LoweredGrammar {
    return new Lowering(syntax, table, options.refused).run(options.entry);
}

type Raw = { spec: Specialization; count: number; alternatives: LoweredAlternative[] };

class Lowering {
    private readonly layouts: RuleLayouts;
    private readonly specs = new SpecializationTable();
    private readonly raw = new Map<string, Raw>();
    private readonly dropped: DroppedAlternative[] = [];
    private readonly refused: ReadonlySet<string>;
    private readonly operator: RegExp;
    private readonly name: RegExp;
    // The alternative being lowered, for messages.
    private spec!: Specialization;
    private alternative = 0;
    private order!: LayoutOrder;
    // Its list, when that is a statement alternative, alone or as the contents of a wrapper.
    private statement: ListPat | null = null;

    constructor(
        private readonly syntax: SyntaxDescription,
        private readonly table: TokenTable,
        refused: readonly string[] = [],
    ) {
        this.refused = new Set(refused);
        for (const key of refused) {
            const [rule, label] = key.split('#');
            if (!label || !syntax.labels?.[rule]?.includes(label))
                throw new Error(`refused ${key} names no labelled alternative of the grammar`);
        }
        this.layouts = new RuleLayouts(syntax);
        this.operator = new RegExp(`^(?:${table.operators.source})$`, 'u');
        this.name = new RegExp(`^(?:${table.names.source})$`, 'u');
    }

    run(entry: string): LoweredGrammar {
        if (!this.syntax.rules[entry]) throw new Error(`the entry rule ${entry} does not exist`);
        const entryId = this.specs.request(entry, 'rule', ALL_CLASSES);
        for (let spec = this.specs.take(); spec; spec = this.specs.take()) this.lowerSpec(spec);
        const requested = this.raw.size;
        this.prune(entryId);
        const viable = [...this.raw.values()].filter((r) => r.alternatives.length).length;
        return this.finish(entryId, requested, viable);
    }

    // -- errors -----------------------------------------------------------------------------

    private unsupported(what: string): never {
        throw new UnsupportedPattern(this.spec.rule, this.alternative, what);
    }

    private drop(reason: DropReason, detail: string): never {
        throw new Drop(reason, detail);
    }

    private record(raw: Raw, alternative: number, reason: DropReason, detail: string) {
        const { id, rule, mode, classes } = raw.spec;
        this.dropped.push({ id, rule, mode, classes, alternative, reason, detail });
    }

    // -- one specialized rule -----------------------------------------------------------------

    private lowerSpec(spec: Specialization) {
        const patterns = this.syntax.rules[spec.rule];
        if (!patterns) throw new Error(`unknown rule ${spec.rule}`);
        this.spec = spec;
        this.order = this.layouts.of(spec.rule);
        const raw: Raw = { spec, count: patterns.length, alternatives: [] };
        this.raw.set(spec.id, raw);
        patterns.forEach((pat, index) => {
            this.alternative = index;
            const label = this.syntax.labels?.[spec.rule]?.[index];
            if (label && this.refused.has(`${spec.rule}#${label}`)) {
                this.record(raw, index, 'refused', `the action of @${label} refuses every text`);
                return;
            }
            // Only the list alternatives of a rule take part in a `**R` run.
            if (spec.mode !== 'rule' && pat.type !== 'list') return;
            let forms: Form[];
            try {
                forms = this.lowerAlternative(pat, spec);
            } catch (error) {
                if (!(error instanceof Drop)) throw error;
                this.record(raw, index, error.reason, error.detail);
                return;
            }
            for (const form of forms) {
                if (nullable(form))
                    throw new Error(`lowering ${spec.id} alternative ${index} can match nothing`);
                raw.alternatives.push({ rank: index, form, ...(label && { label }) });
            }
        });
    }

    private lowerAlternative(pat: Pat, spec: Specialization): Form[] {
        const own = pat.type === 'wrapper' ? pat.child : pat;
        this.statement = own?.type === 'list' && isStatement(own) ? own : null;
        if (pat.type === 'list') {
            const mode: EntryMode = spec.mode === 'single' ? 'single' : 'real';
            return this.list(pat, spec.classes, mode);
        }
        return [this.pattern(pat, spec.classes)];
    }

    // -- patterns ---------------------------------------------------------------------------

    /** A pattern that matches the whole of an input whose gaps are in `classes`. */
    private pattern(pat: Pat, classes: ClassSet): Form {
        switch (pat.type) {
            case 'literal':
                return this.literal(pat.text.text);
            case 'regexp':
                return this.classToken(pat.regexp);
            case 'rule':
                return this.ruleItem(pat, classes);
            case 'wrapper':
                return this.wrapper(pat);
            case 'list':
                return choice(...this.list(pat, classes, 'real'));
            case 'rest':
            case 'many':
            case 'many-items':
                return this.unsupported(`\`...${pat.name.text}\` outside a list`);
        }
    }

    private literal(text: string): Form {
        const lexeme = this.name.test(text) ? 'word' : this.operator.test(text) ? 'operator' : null;
        if (!lexeme)
            return this.unsupported(
                `the literal ${JSON.stringify(text)} is neither a name nor an operator`,
            );
        return token({ t: 'literal', text, lexeme });
    }

    private classToken(rx: RegExp): Form {
        const id = regexClassId(rx.source);
        const known =
            id === 'char' ? !!this.table.chars : this.table.names.classes.some((c) => c.id === id);
        if (!id || !known)
            return this.unsupported(`the regex ${rx} has no class in the token table`);
        return token({ t: 'class', class: id, source: rx.source });
    }

    /** A pattern item that names a rule or a token class, with its field. */
    private ruleItem(pat: RulePat, classes: ClassSet): Form {
        return field(pat.name.text, this.ruleForm(pat.rule, classes));
    }

    private ruleForm(rule: Id | { type: 'regex'; rx: RegExp }, classes: ClassSet): Form {
        if (rule.type === 'regex') return this.classToken(rule.rx);
        switch (rule.text) {
            case 'id':
                return token({ t: 'name' });
            case 'op':
                return token({ t: 'operator' });
            case 'chars':
                return this.unsupported('`chars` outside a string');
            case 'any':
            case '*':
                return this.unsupported(`the builtin rule ${rule.text}`);
        }
        return this.ref(rule.text, 'rule', classes);
    }

    private ref(rule: string, mode: SpecMode, classes: ClassSet): Form {
        if (!this.syntax.rules[rule])
            throw new Error(`rule ${this.spec.rule} refers to the unknown rule ${rule}`);
        return { k: 'ref', rule: this.specs.request(rule, mode, classes) };
    }

    // -- wrappers ---------------------------------------------------------------------------

    private wrapper(pat: WrapperPat): Form {
        const kind = pat.kind.text;
        const known =
            this.table.wrappers.some((w) => w.open === kind || w.paired?.open === kind) ||
            this.table.angles?.open === kind;
        if (!known) return this.unsupported(`the wrapper ${JSON.stringify(kind)}`);
        const open = token({ t: 'open', wrapper: kind });
        const close = token({ t: 'close', wrapper: kind });
        const child = pat.child;
        if (!child) return seq(open, close);
        // Whatever the outside holds, the contents start again with every class.
        if (child.type !== 'list') return seq(open, this.pattern(child, ALL_CLASSES), close);
        if (child.kind.text === '"')
            return this.unsupported('a string list directly inside a wrapper');
        // One spread item alone: the contents may hold one entry that is not a list of the kind.
        const lone = child.items.length === 1 && isSpread(child.items[0]);
        const variants = this.list(child, ALL_CLASSES, lone ? 'coerced' : 'real');
        const body = choice(...variants);
        // The matcher also reads empty contents as an empty list, which a pattern of only
        // repeated items accepts.
        const empty = child.items.every(
            (item) =>
                item.type === 'many' ||
                item.type === 'many-items' ||
                (item.type === 'rest' && item.multi),
        );
        return seq(open, empty ? optional(body) : body, close);
    }

    // -- strings ----------------------------------------------------------------------------

    private string(pat: ListPat): Form {
        if (!this.table.strings) return this.unsupported('strings, which the token table lacks');
        const parts: Form[] = [token({ t: 'quote' })];
        const slot = this.stringItems(pat.items, 0, parts, true);
        // A string always has text at both ends, so its parts are an odd number of slots.
        if (slot % 2 === 0)
            this.drop(
                'entry-count',
                'a string has text at both ends, so it has an odd number of parts',
            );
        parts.push(token({ t: 'quote' }));
        return seq(...parts);
    }

    /**
     * Lower string items starting at slot `start`, appending to `out`. A string's parts alternate
     * between text (even slots) and code (odd slots). Returns the slot after the last item.
     */
    private stringItems(
        items: Pat[],
        start: number,
        out: Form[],
        top: boolean,
        source = { rule: this.spec.rule, rank: this.alternative },
    ): number {
        // The label of an alternative read in place names its `${...}`, since the text beside it is
        // a token of its own. The label of a whole string is on the alternative instead.
        const label = top ? undefined : this.syntax.labels?.[source.rule]?.[source.rank];
        let slot = start;
        items.forEach((item, at) => {
            const last = at === items.length - 1;
            // `id` in a text slot is text too: the strict matcher reads one name there, and a text
            // token accepts every name, so this over-accepts, which lowering may do (json.cst).
            if (
                item.type === 'rule' &&
                item.rule.type === 'id' &&
                (item.rule.text === 'chars' || (item.rule.text === 'id' && slot % 2 === 0))
            ) {
                if (slot % 2) this.drop('entry-count', 'text where the string holds code');
                out.push(optional(field(item.name.text, token({ t: 'text' }))));
                slot++;
            } else if (item.type === 'rule' && item.rule.type === 'id') {
                if (!this.isBuiltin(item.rule.text)) {
                    if (slot % 2 === 0)
                        this.drop('entry-count', 'code where the string holds text');
                    const code = seq(
                        token({ t: 'interpolation-open' }),
                        field(item.name.text, this.ref(item.rule.text, 'rule', ALL_CLASSES)),
                        token({ t: 'interpolation-close' }),
                    );
                    out.push(label ? { k: 'node', label, ...source, item: code } : code);
                    slot++;
                } else this.unsupported(`the builtin rule ${item.rule.text} in a string`);
            } else if (item.type === 'rest' && item.multi && top && last) {
                out.push(field(item.name.text, this.stringRuns(item.rule.text, slot)));
            } else {
                this.unsupported(`a ${item.type} item in a string`);
            }
        });
        return slot;
    }

    /** `...x:**R` in a string: runs of parts, each read by a `"` list alternative of R. */
    private stringRuns(rule: string, slot: number): Form {
        const options = this.syntax.rules[rule];
        if (!options) throw new Error(`rule ${this.spec.rule} refers to the unknown rule ${rule}`);
        const runs: Form[] = [];
        options.forEach((option, index) => {
            if (option.type !== 'list' || option.kind.text !== '"') return;
            const parts: Form[] = [];
            try {
                const end = this.stringItems(option.items, slot, parts, false, {
                    rule,
                    rank: index,
                });
                if (end === slot || (end - slot) % 2)
                    this.drop('entry-count', 'a run must keep text and code in step');
                runs.push(seq(...parts));
            } catch (error) {
                if (!(error instanceof Drop)) throw error;
                // The run is inline, so this is reported against the alternative that holds it.
                this.dropped.push({
                    id: this.spec.id,
                    rule: this.spec.rule,
                    mode: this.spec.mode,
                    classes: this.spec.classes,
                    alternative: this.alternative,
                    reason: error.reason,
                    detail: error.detail,
                    part: `alternative ${index} of ${rule}`,
                });
            }
        });
        return runs.length ? repeat(choice(...runs), 0) : EMPTY;
    }

    private isBuiltin(name: string) {
        return BUILTINS.includes(name);
    }

    // -- lists ------------------------------------------------------------------------------

    /**
     * The forms of a list pattern read against an input whose gaps are in `classes`. Usually one;
     * a second covers a repeated item that takes every entry, which the matcher accepts without
     * looking at the fixed items after it.
     */
    private list(pat: ListPat, classes: ClassSet, mode: EntryMode): Form[] {
        const kind = pat.kind.text;
        if (kind === '"') return [this.string(pat)];
        if (!isGapClass(kind)) return this.unsupported(`a list of kind ${JSON.stringify(kind)}`);
        const fixedKind = kind === ',' || kind === ';';
        const present = this.order
            .group(kind as PatternKind)
            .filter((cls) => classes.includes(cls));
        const sep: Form | null =
            mode === 'single' || !present.length ? null : choice(...present.map(separator));
        if (mode === 'real' && !sep)
            this.drop(
                'separator-not-in-context',
                `a ${JSON.stringify(kind)} list needs a ${JSON.stringify(kind)} gap, and the gaps of this input are ${classes.length ? classSetName(classes) : 'none'}`,
            );
        const itemClasses =
            mode === 'single' ? classes : this.order.tighter(kind as PatternKind, classes);
        const tailClasses =
            mode === 'single' ? classes : this.order.inclusive(kind as PatternKind, classes);

        // Items, in order. A terminal spread takes every entry that is left.
        const parts: Part[] = [];
        let star = -1;
        let terminal = false;
        for (const [at, item] of pat.items.entries()) {
            if (terminal)
                return this.unsupported('an item after a spread that takes every remaining entry');
            switch (item.type) {
                case 'many': {
                    if (star >= 0) return this.unsupported('two repeated items in one list');
                    star = parts.length;
                    const form = field(item.name.text, this.ruleForm(item.rule, itemClasses));
                    parts.push({ t: 'star', form, entries: 1, min: 0, terminal: false });
                    break;
                }
                case 'rest':
                    // The entries of a `,` or `;` list are read through a different view, which
                    // this lowering does not model.
                    if (fixedKind)
                        return this.unsupported(
                            `a * or ** spread in a ${JSON.stringify(kind)} list`,
                        );
                    if (item.multi && star >= 0)
                        return this.unsupported('a repeated item before a ** spread');
                    terminal = true;
                    if (item.multi) {
                        star = parts.length;
                        const single = this.ref(item.rule.text, 'single', itemClasses);
                        const multi = sep ? this.ref(item.rule.text, 'multi', tailClasses) : null;
                        parts.push({
                            t: 'star',
                            form: field(item.name.text, multi ? choice(single, multi) : single),
                            entries: 1,
                            min: 0,
                            terminal: true,
                            runs: { name: item.name.text, single, multi, minEntries: 0 },
                        });
                    } else {
                        parts.push({
                            t: 'tail',
                            form: field(
                                item.name.text,
                                this.ref(item.rule.text, 'rule', tailClasses),
                                pat === this.statement || undefined,
                            ),
                        });
                    }
                    break;
                case 'many-items': {
                    if (star >= 0) return this.unsupported('two repeated items in one list');
                    if (!item.items.length) return this.unsupported('a repeated group of no items');
                    star = parts.length;
                    terminal = at === pat.items.length - 1;
                    let form: Form | null = null;
                    if (item.items.length === 1 || sep) {
                        try {
                            const units = item.items.map((inner) =>
                                this.pattern(inner, itemClasses),
                            );
                            form = seq(...units.flatMap((unit, i) => (i ? [sep!, unit] : [unit])));
                        } catch (error) {
                            if (!(error instanceof Drop)) throw error;
                        }
                    }
                    parts.push({
                        t: 'star',
                        form,
                        entries: item.items.length,
                        min: 0,
                        // The matcher asks for the items after a group, unlike those after a `many`.
                        terminal: true,
                    });
                    break;
                }
                default:
                    parts.push({ t: 'one', form: this.pattern(item, itemClasses) });
            }
        }
        return this.build(parts, star, sep, mode);
    }

    /** Join the parts of a list into forms, enforcing how many entries the list must hold. */
    private build(parts: Part[], star: number, sep: Form | null, mode: EntryMode): Form[] {
        const fixed = parts.filter((p) => p.t !== 'star').length;
        const minEntries = mode === 'real' ? 2 : 1;
        if (mode === 'single' && fixed > 1)
            this.drop('entry-count', `the pattern needs ${fixed} entries and a unit holds one`);
        if (mode === 'real' && parts.length === 1 && parts[0].t === 'tail')
            return this.unsupported(
                'a list of only a `...x:*R` spread, which cannot require two entries',
            );
        const need = Math.max(0, minEntries - fixed);
        const starPart = star >= 0 ? (parts[star] as Extract<Part, { t: 'star' }>) : undefined;
        // A tail `...x:*R` may itself cover several entries, which a form cannot tell from one.
        // So with a tail the repeat is not forced to supply them: that accepts a little more.
        const tailed = parts.some((part) => part.t === 'tail');
        if (need > 0 && !tailed) {
            if (!starPart)
                this.drop(
                    mode === 'real' ? 'one-item-list' : 'entry-count',
                    mode === 'real'
                        ? 'a list holds two entries or more, and this pattern holds one'
                        : 'the pattern holds no entry',
                );
            else setMinimum(starPart, need);
        }
        const primary = this.join(parts, sep);
        if (!primary) this.drop('no-viable-item', 'an item that the list needs has no form here');
        const forms = [primary!];
        // A repeated item followed by fixed items: the matcher lets the repeat take every entry,
        // and then asks nothing of the fixed items.
        if (starPart && !starPart.terminal && star < parts.length - 1) {
            const after = parts.length - star - 1;
            const copy: Part = { ...starPart };
            setMinimum(copy, Math.max(after, minEntries - star));
            const all = this.join([...parts.slice(0, star), copy], sep);
            if (all) forms.push(all);
        }
        return forms;
    }

    /**
     * Entries joined by `sep`, as a form, or null when no input fits. The first entry follows
     * nothing, and each later one follows a separator. `sep` is null when the list can hold only
     * one entry.
     */
    private join(parts: Part[], sep: Form | null): Form | null {
        // `later(i)` matches parts `i..` where each entry is preceded by a separator.
        const later = (i: number): Form | null => {
            if (i === parts.length) return EMPTY;
            const part = parts[i];
            if (part.t === 'one') {
                const rest = later(i + 1);
                return sep && rest ? seq(sep, part.form, rest) : null;
            }
            if (part.t === 'tail') return sep ? seq(sep, part.form) : null;
            const rest = later(i + 1);
            if (!rest) return null;
            if (!part.form || !sep) return part.min > 0 ? null : rest;
            return seq(repeatAtLeast(seq(sep, part.form), part.min), rest);
        };
        // `first(i)` matches parts `i..` where the first entry follows nothing.
        const first = (i: number): Form | null => {
            if (i === parts.length) return EMPTY;
            const part = parts[i];
            if (part.t === 'one') {
                const rest = later(i + 1);
                return rest ? seq(part.form, rest) : null;
            }
            if (part.t === 'tail') return part.form;
            const branches: Form[] = [];
            const rest = later(i + 1);
            if (part.form && rest) {
                if (part.runs && part.runs.minEntries >= 2) {
                    // Two entries from runs alone: a run of several, or a run of one and another.
                    const { name, single, multi } = part.runs;
                    const unit = sep ? seq(sep, part.form) : null;
                    if (multi && unit)
                        branches.push(seq(field(name, multi), repeat(unit, 0), rest));
                    if (unit) branches.push(seq(field(name, single), repeat(unit, 1), rest));
                } else {
                    const units = part.min;
                    const unit = sep ? seq(sep, part.form) : null;
                    if (units <= 1 || unit) {
                        const more = unit ? repeatAtLeast(unit, Math.max(0, units - 1)) : EMPTY;
                        branches.push(seq(part.form, more, rest));
                    }
                }
            }
            if (part.min === 0) {
                const skipped = first(i + 1);
                if (skipped) branches.push(skipped);
            }
            return branches.length ? choice(...branches) : null;
        };
        return first(0);
    }

    // -- results ----------------------------------------------------------------------------

    /**
     * Remove what cannot match. A reference to a rule with no alternative left removes the
     * alternatives that need it, and an optional or repeated part of one is simply dropped. Repeat
     * until nothing changes, because removing a rule's last alternative affects the rules above it.
     */
    private prune(entryId: string) {
        const alive = new Set(
            [...this.raw].filter(([, r]) => r.alternatives.length).map(([id]) => id),
        );
        for (let changed = true; changed;) {
            changed = false;
            for (const [id, raw] of this.raw) {
                if (!alive.has(id)) continue;
                const kept: LoweredAlternative[] = [];
                for (const alt of raw.alternatives) {
                    const result = prunedForm(alt.form, alive);
                    if (typeof result === 'string') {
                        this.record(
                            raw,
                            alt.rank,
                            'no-viable-reference',
                            `${result} has no alternative that can match here${this.why(result)}`,
                        );
                        continue;
                    }
                    kept.push({ ...alt, form: result });
                }
                if (kept.length !== raw.alternatives.length) changed = true;
                raw.alternatives = kept;
                if (!kept.length) alive.delete(id);
            }
        }
        if (!alive.has(entryId))
            throw new Error(`the entry rule has no alternative that can match`);
        for (const [id, raw] of this.raw) if (!alive.has(id)) raw.alternatives = [];
    }

    /** What happened to the alternatives of a rule that is left with none, for a message. */
    private why(id: string): string {
        const counts = new Map<DropReason, number>();
        for (const record of this.dropped)
            if (record.id === id && !record.part)
                counts.set(record.reason, (counts.get(record.reason) ?? 0) + 1);
        const parts = [...counts].map(([reason, n]) => `${reason} x${n}`);
        return parts.length ? ` (its alternatives were dropped: ${parts.join(', ')})` : '';
    }

    /** Merge identical specializations and repeated alternatives, and collect the result. */
    private finish(entryId: string, requested: number, viable: number): LoweredGrammar {
        const ids = [...this.raw].filter(([, r]) => r.alternatives.length).map(([id]) => id);
        const signature = (id: string, canon: (ref: string) => string) =>
            this.raw
                .get(id)!
                .alternatives.map((alt) => `${alt.rank}:${formKey(alt.form, canon)}`)
                .join('\n');
        const representative = this.specs.mergeEquivalent(ids, signature);
        const rename = (id: string) => representative.get(id) ?? id;

        const finalIds = new Set<string>();
        const reachable = (id: string) => {
            if (finalIds.has(id)) return;
            finalIds.add(id);
            const raw = this.raw.get(id)!;
            for (const alt of raw.alternatives) walkRefs(alt.form, (ref) => reachable(rename(ref)));
        };
        reachable(rename(entryId));

        const rules: LoweredRule[] = [];
        const dropped: DroppedAlternative[] = [];
        for (const id of [...finalIds].sort()) {
            const raw = this.raw.get(id)!;
            const alternatives: LoweredAlternative[] = [];
            const firstOf = new Map<string, number>();
            for (const alt of raw.alternatives) {
                const form = mapRefs(alt.form, rename);
                const key = formKey(form);
                const earlier = firstOf.get(key);
                if (earlier !== undefined) {
                    this.record(raw, alt.rank, 'duplicate', `the same as alternative ${earlier}`);
                    continue;
                }
                firstOf.set(key, alt.rank);
                alternatives.push({ ...alt, form });
            }
            const { spec } = raw;
            rules.push({
                id,
                rule: spec.rule,
                mode: spec.mode,
                classes: spec.classes,
                layout: this.layouts.of(spec.rule).name,
                count: raw.count,
                alternatives,
                merged: ids.filter((other) => other !== id && rename(other) === id).sort(),
            });
        }
        dropped.push(...this.dropped.filter((record) => finalIds.has(record.id)));
        dropped.sort(
            (a, b) =>
                (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) ||
                a.alternative - b.alternative ||
                (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0),
        );

        const whole = dropped.filter((record) => !record.part);
        const droppedByReason: Partial<Record<DropReason, number>> = {};
        for (const record of whole)
            droppedByReason[record.reason] = (droppedByReason[record.reason] ?? 0) + 1;
        const lowered = rules.reduce((n, r) => n + r.alternatives.length, 0);
        return {
            entry: rename(entryId),
            rules,
            dropped,
            labels: this.syntax.labels ?? {},
            stats: {
                specializations: { requested, viable, final: rules.length },
                alternatives: {
                    considered: lowered + whole.length,
                    lowered,
                    dropped: whole.length,
                },
                droppedByReason,
            },
        };
    }
}

/** Require a star to supply at least `entries` entries. */
function setMinimum(part: Extract<Part, { t: 'star' }>, entries: number) {
    if (part.runs) {
        part.runs = { ...part.runs, minEntries: Math.max(part.runs.minEntries, entries) };
        part.min = Math.max(part.min, 1);
    } else {
        part.min = Math.max(part.min, Math.ceil(entries / part.entries));
    }
}

/** The form with unreachable parts removed, or the id of the dead reference that kills it. */
function prunedForm(form: Form, alive: ReadonlySet<string>): Form | string {
    switch (form.k) {
        case 'token':
        case 'separator':
            return form;
        case 'ref':
            return alive.has(form.rule) ? form : form.rule;
        case 'seq': {
            const items: Form[] = [];
            for (const item of form.items) {
                const result = prunedForm(item, alive);
                if (typeof result === 'string') return result;
                items.push(result);
            }
            return seq(...items);
        }
        case 'choice': {
            const kept: Form[] = [];
            let culprit = '';
            for (const alt of form.alternatives) {
                const result = prunedForm(alt, alive);
                if (typeof result === 'string') culprit = culprit || result;
                else kept.push(result);
            }
            return kept.length ? choice(...kept) : culprit;
        }
        case 'optional': {
            const result = prunedForm(form.item, alive);
            return typeof result === 'string' ? EMPTY : optional(result);
        }
        case 'repeat': {
            const result = prunedForm(form.item, alive);
            if (typeof result === 'string') return form.min === 0 ? EMPTY : result;
            return repeat(result, form.min);
        }
        case 'field': {
            const result = prunedForm(form.item, alive);
            return typeof result === 'string' ? result : field(form.name, result, form.rest);
        }
        case 'node': {
            const result = prunedForm(form.item, alive);
            return typeof result === 'string' ? result : { ...form, item: result };
        }
    }
}

/** Call `visit` with every rule a form refers to. */
export function walkRefs(form: Form, visit: (ref: string) => void) {
    switch (form.k) {
        case 'ref':
            visit(form.rule);
            return;
        case 'seq':
            form.items.forEach((item) => walkRefs(item, visit));
            return;
        case 'choice':
            form.alternatives.forEach((alt) => walkRefs(alt, visit));
            return;
        case 'repeat':
        case 'optional':
        case 'field':
        case 'node':
            walkRefs(form.item, visit);
            return;
    }
}
