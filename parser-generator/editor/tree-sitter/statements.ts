// Turn right-recursive statement lists into flat ones.
//
// A grammar for the strict matcher writes a block as a statement and then all the rest of the
// block, `["\n" value:E ...body:*E]`, because each statement scopes over what follows it. In a tree
// for an editor that nests every statement inside the one before it, and a labelled `let` would
// contain the whole rest of its block. This pass makes the statements siblings and gives a label on
// such an alternative to the statement alone.
//
// A statement alternative is a list of exactly two entries, a head and a `...x:*R` tail, where the
// head is a rule or a nested list. A head that is one token is a keyword or a prefix operator
// (`["" "-" ...arg:*E]`, `[" " "mut" ...value:*T]`): the tail is then its operand, not the next
// statement, and it is left alone. The statement may be all of the input, or the contents of a
// wrapper.
//
// The tail is followed through R. If R has statement alternatives with the same separator whose tail
// is R again, then R reads a list:
//
//   R = head1 sep R | head2 sep R | other      becomes      R = (statement sep)+ last | last
//
// where `statement` is a rule of the heads and `last` one of the other alternatives. The head of a
// list can also be in another rule than the rest of it: `P = { head1 sep R }`. There are two cases.
//
//   - P also has `{ R }`, and R's list starts with the same head. Then `{ R }` reads the same text
//     and, now that the list is flat, makes the same statements, so `{ head1 sep R }` goes.
//   - Otherwise the alternatives of P with the same wrapper and separator become one,
//     `{ statement sep R }`, in which the reference to R is spliced (rules are hidden).
//
// What a label names. With a nested list as its head (`["\n" [" " "let" ...] ...body:*E]`) the
// label is that of the statement. With a rule as its head (`["\n" value:E ...body:*E]`) there is no
// part to name, since E makes its own nodes, and the label is that of the whole list with its
// wrapper. The bindings of the head and the tail are dropped, because they describe the recursion;
// those inside a nested list stay.
//
// The pass keeps the language of every rule. Each statement keeps the rank of its alternative, so
// the ordered choice (emit.ts) adds up the same penalties as before. It names no language.

import {
    choice,
    formKey,
    repeat,
    seq,
    type Form,
    type LoweredAlternative,
    type LoweredGrammar,
    type LoweredRule,
} from './lower.ts';

/** What became of one statement alternative of the source grammar. */
export type StatementInfo = {
    rule: string;
    rank: number;
    /** The label of the node for the statement (the head), if there is one. */
    statement: string | null;
    /** The label of the node for the whole list, with its wrapper, if there is one. */
    list: string | null;
};

type Split = {
    alt: LoweredAlternative;
    open: Form | null;
    close: Form | null;
    head: Form;
    /** Whether the head is a nested list, and not just a rule. */
    nested: boolean;
    separator: Form;
    tail: string;
};

const itemsOf = (form: Form): Form[] => (form.k === 'seq' ? form.items : [form]);
const bare = (form: Form): Form => (form.k === 'field' ? bare(form.item) : form);

/** The contents of a form that is one wrapper, with its delimiters. */
function unwrap(form: Form): { open: Form | null; close: Form | null; inner: Form[] } {
    const items = itemsOf(form);
    const first = items[0];
    const last = items.at(-1)!;
    if (
        items.length > 2 &&
        first.k === 'token' &&
        first.token.t === 'open' &&
        last.k === 'token' &&
        last.token.t === 'close' &&
        first.token.wrapper === last.token.wrapper
    )
        return { open: first, close: last, inner: items.slice(1, -1) };
    return { open: null, close: null, inner: items };
}

/** Read an alternative as `head separator tail`, or null if it is not a statement alternative. */
function split(alt: LoweredAlternative): Split | null {
    const { open, close, inner } = unwrap(alt.form);
    if (inner.length < 3) return null;
    const tail = inner.at(-1)!;
    const separator = inner.at(-2)!;
    if (tail.k !== 'field' || !tail.rest || tail.item.k !== 'ref') return null;
    const isSeparator =
        separator.k === 'separator' ||
        (separator.k === 'choice' && separator.alternatives.every((a) => a.k === 'separator'));
    if (!isSeparator) return null;
    const head = seq(...inner.slice(0, -2));
    const nested = bare(head).k !== 'ref';
    return { alt, open, close, head, nested, separator, tail: tail.item.rule };
}

const altKey = (alt: LoweredAlternative) => `${alt.rank}\0${alt.label ?? ''}\0${formKey(alt.form)}`;

/** A statement as an alternative of the rule of statements. */
const statementOf = (s: Split): LoweredAlternative =>
    s.nested
        ? { rank: s.alt.rank, form: s.head, ...(s.alt.label && { label: s.alt.label }) }
        : { rank: s.alt.rank, form: bare(s.head) };

/** The one label that the statement alternatives with a plain head give to their list. */
function listLabel(rule: LoweredRule, splits: readonly Split[]): string | undefined {
    const labels = [...new Set(splits.filter((s) => !s.nested).flatMap((s) => s.alt.label ?? []))];
    if (labels.length > 1)
        throw new Error(
            `rule ${rule.rule}: the labels ${labels.map((l) => `@${l}`).join(' and ')} name the same statement list`,
        );
    return labels[0];
}

export function flattenStatements(lowered: LoweredGrammar): {
    grammar: LoweredGrammar;
    statements: StatementInfo[];
} {
    const byId = new Map(lowered.rules.map((rule) => [rule.id, rule]));
    const taken = new Set(byId.keys());
    const added = new Map<string, LoweredRule>();
    const info = new Map<string, StatementInfo>();
    const note = (rule: LoweredRule, s: Split, list: string | undefined) =>
        info.set(`${rule.rule}#${s.alt.rank}`, {
            rule: rule.rule,
            rank: s.alt.rank,
            statement: s.nested ? (s.alt.label ?? null) : null,
            list: list ?? null,
        });
    // Specializations of one rule often have the same statements, and then they share one rule, so
    // that the parser does not have to tell copies of it apart.
    const add = (from: LoweredRule, suffix: string, alternatives: LoweredAlternative[]) => {
        const key = `${from.rule}\0${from.mode}\0${alternatives.map(altKey).join('\n')}`;
        const known = added.get(key);
        if (known) return known.id;
        const base = `${from.rule}_${suffix}`;
        let id = base;
        for (let n = 2; taken.has(id); n++) id = `${base}_${n}`;
        taken.add(id);
        added.set(key, { ...from, id, alternatives, merged: [] });
        return id;
    };

    // First the rules that read a list: their own statements, with themselves as the tail.
    const lists = new Map<string, { separator: string; heads: Split[] }>();
    const flat = new Map<string, LoweredRule>();
    for (const rule of lowered.rules) {
        const own = rule.alternatives
            .map(split)
            .filter((s): s is Split => !!s && !s.open && s.tail === rule.id);
        if (!own.length) continue;
        const separators = new Set(own.map((s) => formKey(s.separator)));
        // Two kinds of list in one rule would each be the tail of the other. None is known.
        if (separators.size > 1) continue;
        const members = new Set(own.map((s) => s.alt));
        const others = rule.alternatives.filter((alt) => !members.has(alt));
        // A list that never ends matches nothing, and lowering would have dropped the rule.
        if (!others.length) throw new Error(`rule ${rule.id} is a list with no last entry`);
        const label = listLabel(rule, own);
        const statement = add(rule, 'statement', own.map(statementOf));
        // The last entry is often what the same rule reads for input without the separator.
        const same = lowered.rules.find(
            (r) =>
                r.rule === rule.rule &&
                r.mode === rule.mode &&
                r.alternatives.map(altKey).join('\n') === others.map(altKey).join('\n'),
        );
        const last: Form = { k: 'ref', rule: same?.id ?? add(rule, 'last', others) };
        flat.set(rule.id, {
            ...rule,
            alternatives: [
                { rank: others[0].rank, form: last, shared: true },
                {
                    rank: own[0].alt.rank,
                    form: seq(
                        repeat(seq({ k: 'ref', rule: statement }, own[0].separator), 1),
                        last,
                    ),
                    shared: true,
                    ...(label && { label }),
                },
            ],
        });
        lists.set(rule.id, { separator: formKey(own[0].separator), heads: own });
        for (const s of own) note(rule, s, label);
    }

    // Then the statements that start a list in another rule, alone or inside a wrapper.
    for (const rule of lowered.rules) {
        const splits = rule.alternatives
            .map(split)
            .filter(
                (s): s is Split => !!s && !(lists.has(rule.id) && !s.open && s.tail === rule.id),
            );
        if (!splits.length) continue;
        let alternatives = [...(flat.get(rule.id) ?? rule).alternatives];
        const groups = new Map<string, Split[]>();
        for (const s of splits) {
            const key = `${s.open ? formKey(s.open) : ''}\0${formKey(s.separator)}`;
            groups.set(key, [...(groups.get(key) ?? []), s]);
        }
        for (const group of groups.values()) {
            // `{ R }`, whose contents may be a whole list or one statement.
            const wrappers = alternatives.filter((alt) => {
                const { open, inner } = unwrap(alt.form);
                return (
                    open &&
                    group[0].open &&
                    formKey(open) === formKey(group[0].open) &&
                    inner.length === 1 &&
                    bare(inner[0]).k === 'ref'
                );
            });
            const contents = (alt: LoweredAlternative) =>
                (bare(unwrap(alt.form).inner[0]) as Extract<Form, { k: 'ref' }>).rule;
            const left: Split[] = [];
            for (const s of group) {
                const whole = wrappers.find((alt) => {
                    if (contents(alt) !== s.tail) return false;
                    const list = lists.get(s.tail);
                    if (list?.separator !== formKey(s.separator)) return false;
                    const head = list.heads.find((h) => formKey(h.head) === formKey(s.head));
                    if (head && s.nested && head.alt.label !== s.alt.label)
                        throw new Error(
                            `${rule.rule}#${s.alt.rank} and ${byId.get(s.tail)!.rule}#${head.alt.rank} read the same statement and have the labels ${s.alt.label ?? '(none)'} and ${head.alt.label ?? '(none)'}`,
                        );
                    return !!head;
                });
                if (whole) {
                    alternatives = alternatives.filter((alt) => alt !== s.alt);
                    note(rule, s, whole.label);
                } else left.push(s);
            }
            // The children of a block are its statements: the binding of `{ one:R }` would name each.
            const tails = new Set(group.map((s) => s.tail));
            alternatives = alternatives.map((alt) => {
                if (!wrappers.includes(alt) || !tails.has(contents(alt))) return alt;
                const { open, inner, close } = unwrap(alt.form);
                return { ...alt, form: seq(open!, bare(inner[0]), close!) };
            });
            if (!left.length) continue;
            const label = listLabel(rule, left);
            const byTail = new Map<string, Split[]>();
            for (const s of left) byTail.set(s.tail, [...(byTail.get(s.tail) ?? []), s]);
            const bodies = [...byTail].map(([tail, members]) => {
                const statement = add(rule, 'statement', members.map(statementOf));
                return seq({ k: 'ref', rule: statement }, left[0].separator, {
                    k: 'ref',
                    rule: tail,
                });
            });
            const { open, close } = left[0];
            const body = choice(...bodies);
            const merged: LoweredAlternative = {
                rank: left[0].alt.rank,
                form: open && close ? seq(open, body, close) : body,
                shared: true,
                ...(label && { label }),
            };
            const gone = new Set(left.map((s) => s.alt));
            const at = alternatives.findIndex((alt) => gone.has(alt));
            alternatives = alternatives.flatMap((alt, i) =>
                i === at ? [merged] : gone.has(alt) ? [] : [alt],
            );
            for (const s of left) note(rule, s, label);
        }
        flat.set(rule.id, { ...rule, alternatives });
    }

    const rules = [...lowered.rules.map((rule) => flat.get(rule.id) ?? rule), ...added.values()];
    rules.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return {
        grammar: { ...lowered, rules },
        statements: [...info.values()].sort((a, b) =>
            a.rule === b.rule ? a.rank - b.rank : a.rule < b.rule ? -1 : 1,
        ),
    };
}
