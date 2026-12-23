// Drop an alternative that an earlier alternative of the same rule already accepts.
//
// Lowering follows the patterns, and a rule often lists a special case after a general one: a
// wrapper whose contents are `...items:R` accepts zero, one or many items (the matcher's coercion),
// and the next alternatives spell out `{ one }` and `{ }`. An LR parser sees the same text derived
// twice inside one rule, which is a conflict that no precedence can settle and that can never
// matter, since the earlier alternative always wins in the matcher.
//
// `covers(a, b)` is a structural sufficient test for "every sentence of b is a sentence of a": it
// decomposes the two forms side by side and succeeds only when each piece of b is matched by a piece
// of a that is equal, or that is an optional, a repetition or a choice containing it. A `false`
// answer means "not shown", never "different", so this pass only ever removes alternatives that are
// certainly redundant, and the accepted language does not change.
//
// Only a later alternative is dropped for an earlier one (the earlier one has the higher rank, so it
// is the one that the ordered choice would take). Labels and bindings (`field`) are ignored, because
// they name parts of a tree and do not change what is accepted. So the label and the bindings of a
// dropped alternative are lost, and those of the covering one are what a tree shows, as it is the
// one that the strict matcher takes. labels.ts reports a label that is lost everywhere. An
// alternative that is only narrowed keeps its bindings.
//
// Rules are simplified one at a time, and what a reference derives is read from the rules as they
// are by then, without the alternative that is being judged. Each step therefore keeps the language
// of every rule, and two alternatives cannot each be dropped because of the other.

import {
    formKey,
    type Form,
    type LoweredAlternative,
    type LoweredGrammar,
    type Token,
} from './lower.ts';

/** A form without its bindings, flattened to a sequence of items. */
function items(form: Form): Form[] {
    switch (form.k) {
        case 'field':
        case 'node':
            return items(form.item);
        case 'seq':
            return form.items.flatMap(items);
        default:
            return [form];
    }
}

const plain = (form: Form): Form => (form.k === 'field' ? plain(form.item) : form);

/** `inner` under the bindings that `outer` has, so that narrowing an item keeps its field. */
const rebind = (outer: Form, inner: Form): Form =>
    outer.k === 'field' ? { ...outer, item: rebind(outer.item, inner) } : inner;
const keyOf = (form: Form) => formKey(unfield(form));

function unfield(form: Form): Form {
    switch (form.k) {
        case 'field':
        case 'node':
            return unfield(form.item);
        case 'seq':
            return { k: 'seq', items: form.items.map(unfield) };
        case 'choice':
            return { k: 'choice', alternatives: form.alternatives.map(unfield) };
        case 'repeat':
            return { ...form, item: unfield(form.item) };
        case 'optional':
            return { ...form, item: unfield(form.item) };
        default:
            return form;
    }
}

const BUDGET = 1500;

type Budget = {
    n: number;
    /** Whether the language of the rule `a` includes that of `b`, for two rule ids. */
    refCovers: (a: string, b: string) => boolean;
    /** The alternatives of a rule, to read a reference as what it derives. */
    unfold: (rule: string) => readonly Form[];
};

/** Whether the leaf `a` matches everything that the leaf `b` does: a name covers a class of names. */
function leafCovers(a: Form, b: Form): boolean {
    if (a.k !== 'token' || b.k !== 'token' || a.token.t !== 'name') return false;
    const except = a.token.except ?? [];
    if (b.token.t === 'class') return !except.includes(b.token.class);
    if (b.token.t === 'name')
        return except.every((id) => b.token.t === 'name' && (b.token.except ?? []).includes(id));
    return false;
}

/** Whether the sentences of `as` (a sequence) include every sentence of `bs`, as far as shown. */
function coversSeq(as: Form[], bs: Form[], budget: Budget): boolean {
    if (--budget.n < 0) return false;
    if (bs.length === 0) return as.every(canBeEmpty);
    if (as.length === 0) return false;
    const [a, ...aRest] = as;
    const [b, ...bRest] = bs;
    const left = plain(a);
    const rightPlain = plain(b);
    const same =
        keyOf(left) === keyOf(b) ||
        leafCovers(left, rightPlain) ||
        (left.k === 'ref' &&
            rightPlain.k === 'ref' &&
            budget.refCovers(left.rule, rightPlain.rule));
    if (same && coversSeq(aRest, bRest, budget)) return true;
    const viaLeft = (() => {
        switch (left.k) {
            case 'optional':
                return (
                    coversSeq(aRest, bs, budget) ||
                    coversSeq([...items(left.item), ...aRest], bs, budget)
                );
            case 'repeat':
                // Zero repetitions, or one of them followed by the repetition again.
                return (
                    (left.min === 0 && coversSeq(aRest, bs, budget)) ||
                    coversSeq([...items(left.item), { ...left, min: 0 }, ...aRest], bs, budget)
                );
            case 'choice':
                return left.alternatives.some((alt) =>
                    coversSeq([...items(alt), ...aRest], bs, budget),
                );
            case 'seq':
                return coversSeq([...items(left), ...aRest], bs, budget);
            case 'ref':
                // What the rule derives, one alternative at a time: `b` is covered if some
                // alternative of the rule, followed by the rest of `a`, covers it.
                return budget
                    .unfold(left.rule)
                    .some((alt) => coversSeq([...items(alt), ...aRest], bs, budget));
            default:
                return false;
        }
    })();
    if (viaLeft) return true;
    // `b` may itself be an optional, a repetition or a choice that `a` covers piece by piece.
    const right = plain(b);
    switch (right.k) {
        case 'optional':
            return (
                coversSeq(as, bRest, budget) &&
                coversSeq(as, [...items(right.item), ...bRest], budget)
            );
        case 'repeat': {
            const once = coversSeq(
                as,
                [...items(right.item), { ...right, min: 0 }, ...bRest],
                budget,
            );
            return right.min === 1 ? once : once && coversSeq(as, bRest, budget);
        }
        case 'choice':
            return right.alternatives.every((alt) =>
                coversSeq(as, [...items(alt), ...bRest], budget),
            );
        default:
            return false;
    }
}

function canBeEmpty(form: Form): boolean {
    const f = plain(form);
    switch (f.k) {
        case 'optional':
            return true;
        case 'repeat':
            return f.min === 0;
        case 'seq':
            return f.items.every(canBeEmpty);
        case 'choice':
            return f.alternatives.some(canBeEmpty);
        case 'node':
            return canBeEmpty(f.item);
        default:
            return false;
    }
}

/** Whether every sentence of `b` is one of `a`, as far as the structural test can show. */
export type Relations = Pick<Budget, 'refCovers' | 'unfold'>;

const identical: Relations = { refCovers: (x, y) => x === y, unfold: () => [] };

export function covers(a: Form, b: Form, relations: Relations = identical): boolean {
    return coversSeq(items(a), items(b), { n: BUDGET, ...relations });
}

export type Subsumed = { rule: string; rank: number; by: number };
export type Narrowed = { rule: string; rank: number; by: number };

/**
 * `form` with its `index`th top-level item required to be non-empty, or null if that item is not
 * an optional or a repetition that may be empty.
 */
function forceItem(form: Form, index: number): Form | null {
    if (form.k !== 'seq') return null;
    const item = plain(form.items[index]);
    let forced: Form;
    if (item.k === 'optional') forced = item.item;
    else if (item.k === 'repeat' && item.min === 0) forced = { ...item, min: 1 };
    else return null;
    return flatten({
        ...form,
        items: form.items.map((it, i) => (i === index ? rebind(it, forced) : it)),
    });
}

/** A seq whose nested seqs are spliced in, so that every item is at the top level. Bindings stay. */
function flatten(form: Form): Form {
    if (form.k !== 'seq') return form;
    const spliced = (item: Form): Form[] => {
        if (item.k === 'seq') return item.items.flatMap(spliced);
        if (item.k === 'field' && item.item.k === 'seq')
            return item.item.items.flatMap(spliced).map((part) => ({ ...item, item: part }));
        return [item];
    };
    return { ...form, items: form.items.flatMap(spliced) };
}

/** `form` with its `index`th top-level item removed. */
const without = (form: Form, index: number): Form =>
    form.k === 'seq' ? { ...form, items: form.items.filter((_, i) => i !== index) } : form;

/**
 * Narrow `later` so that it no longer derives what `earlier` derives, where that is a case of one
 * optional or repeated item being empty. `later` is the union of its empty-item case and its
 * non-empty-item case, so if `earlier` covers the first, `later` can keep just the second without
 * changing the language of the rule. This removes an ambiguity that the matcher settles by order
 * (`""` is a string of one alternative or the other, and the first one is taken).
 */
function narrow(
    earlier: Form,
    later: Form,
    relations: Relations,
    nameClasses: ReadonlyMap<string, Token>,
): Form {
    let current = flatten(later.k === 'seq' ? later : { k: 'seq', items: [later] });
    let changed = false;
    const replaceItem = (seq: Form & { k: 'seq' }, at: number, item: Form): Form =>
        flatten({
            ...seq,
            items: seq.items.map((it, j) => (j === at ? rebind(it, item) : it)),
        });
    for (let again = true; again;) {
        again = false;
        if (current.k !== 'seq') break;
        const seq: Form & { k: 'seq' } = current;
        for (let i = 0; i < seq.items.length; i++) {
            const forced = forceItem(seq, i);
            if (forced && covers(earlier, without(seq, i), relations)) {
                current = forced;
                changed = true;
                again = true;
                break;
            }
            // A name that `earlier` already takes in some class of names need not take it again.
            const leaf = plain(seq.items[i]);
            if (leaf.k === 'token' && leaf.token.t === 'name') {
                const except = [...(leaf.token.except ?? [])];
                for (const [id, classToken] of nameClasses) {
                    if (except.includes(id)) continue;
                    const variant = replaceItem(seq, i, { k: 'token', token: classToken });
                    if (covers(earlier, variant, relations)) except.push(id);
                }
                if (except.length > (leaf.token.except?.length ?? 0)) {
                    current = replaceItem(seq, i, { k: 'token', token: { t: 'name', except } });
                    changed = true;
                    again = true;
                    break;
                }
            }
            // A choice branch that `earlier` covers on its own can go.
            const item = plain(seq.items[i]);
            if (item.k !== 'choice') continue;
            const live = item.alternatives.filter(
                (branch) => !covers(earlier, replaceItem(seq, i, branch), relations),
            );
            if (live.length === item.alternatives.length || live.length === 0) continue;
            current = replaceItem(
                seq,
                i,
                live.length === 1 ? live[0] : { k: 'choice', alternatives: live },
            );
            changed = true;
            again = true;
            break;
        }
    }
    return changed
        ? current.k === 'seq' && current.items.length === 1
            ? current.items[0]
            : current
        : later;
}

/**
 * Remove each alternative that an earlier alternative of the same rule covers, and narrow the ones
 * that it covers in part (see `narrow`). `firstClasses` are the first-character classes of names in
 * the token table, by which a later `name` can be narrowed.
 */
export function dropSubsumed(
    lowered: LoweredGrammar,
    firstClasses: readonly string[],
): { grammar: LoweredGrammar; subsumed: Subsumed[]; narrowed: Narrowed[] } {
    const subsumed: Subsumed[] = [];
    const narrowed: Narrowed[] = [];
    // A rule specialized for more gap classes derives everything that the same rule derives for
    // fewer: it has every alternative, and each reference inside passes its own classes on.
    const byId = new Map(lowered.rules.map((rule) => [rule.id, rule]));
    const refCovers = (a: string, b: string) => {
        if (a === b) return true;
        const x = byId.get(a);
        const y = byId.get(b);
        return (
            !!x &&
            !!y &&
            x.rule === y.rule &&
            x.mode === y.mode &&
            y.classes.every((cls) => x.classes.includes(cls))
        );
    };
    // The name classes that a `name` can be narrowed by, with the token that stands for each.
    const nameClasses = new Map<string, Token>();
    const scan = (form: Form) => {
        if (
            form.k === 'token' &&
            form.token.t === 'class' &&
            firstClasses.includes(form.token.class)
        )
            if (!nameClasses.has(form.token.class)) nameClasses.set(form.token.class, form.token);
        if (form.k === 'seq') form.items.forEach(scan);
        else if (form.k === 'choice') form.alternatives.forEach(scan);
        else if (
            form.k === 'repeat' ||
            form.k === 'optional' ||
            form.k === 'field' ||
            form.k === 'node'
        )
            scan(form.item);
    };
    lowered.rules.forEach((rule) => rule.alternatives.forEach((alt) => scan(alt.form)));
    const current = new Map(byId);
    let judged: LoweredAlternative | undefined;
    const relations: Relations = {
        refCovers,
        unfold: (id) =>
            (current.get(id)?.alternatives ?? [])
                .filter((alt) => alt !== judged)
                .map((alt) => alt.form),
    };
    const rules = lowered.rules.map((rule) => {
        const kept: LoweredAlternative[] = [];
        rule.alternatives.forEach((alt, index) => {
            judged = alt;
            for (const earlier of kept) {
                if (earlier.rank >= alt.rank) continue;
                if (covers(earlier.form, judged.form, relations)) {
                    subsumed.push({ rule: rule.id, rank: alt.rank, by: earlier.rank });
                    judged = undefined;
                    break;
                }
                const form = narrow(earlier.form, judged.form, relations, nameClasses);
                if (form === judged.form) continue;
                narrowed.push({ rule: rule.id, rank: alt.rank, by: earlier.rank });
                judged = { ...alt, form };
                show();
            }
            if (judged) kept.push(judged);
            show();

            /** Let references see this rule as it is now. */
            function show() {
                const rest = rule.alternatives.slice(index + 1);
                const own = judged && !kept.includes(judged) ? [judged] : [];
                current.set(rule.id, { ...rule, alternatives: [...kept, ...own, ...rest] });
            }
        });
        return current.get(rule.id)!;
    });
    return { grammar: { ...lowered, rules }, subsumed, narrowed };
}
