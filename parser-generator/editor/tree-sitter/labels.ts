// Checks on the labels of a grammar, made at generation time, and the list of the nodes and fields
// that they give. A label names the node of an alternative, and the bindings of the alternative are
// the fields of that node, so queries depend on both.
//
//   - A label that can never appear is an error. The alternative may match nothing in any context
//     (lower.ts), or an earlier alternative may cover it (subsume.ts), so that the earlier one is
//     always taken and its label and bindings are the ones in the tree.
//   - Where several alternatives share a label, a field has to mean the same thing in each. What a
//     field can hold is the set of nodes that its item can be. Two alternatives agree on a field
//     when one of the two sets contains the other, so `left:Type` agrees with `left:TypeName`, and
//     `body:Expr` does not agree with `body:Pattern`. The metadata can say that some rules are one
//     kind of thing (`EditorMetadata.kinds`), such as two rules for expressions, and then a field
//     that holds any of them holds that kind.
//
// Neither check knows any language.

import { walkRefs, type Form, type LoweredGrammar, type LoweredRule } from './lower.ts';
import type { Subsumed } from './subsume.ts';

/** Every labelled node of a form, outermost first. */
export function walkNodes(form: Form, visit: (node: Form & { k: 'node' }) => void): void {
    switch (form.k) {
        case 'node':
            visit(form);
            walkNodes(form.item, visit);
            return;
        case 'seq':
            form.items.forEach((item) => walkNodes(item, visit));
            return;
        case 'choice':
            form.alternatives.forEach((alt) => walkNodes(alt, visit));
            return;
        case 'repeat':
        case 'optional':
        case 'field':
            walkNodes(form.item, visit);
            return;
    }
}

/**
 * Throw if a label of the source grammar is on an alternative that no parse can take, unless the
 * metadata left it out as refused (`EditorMetadata.refused`), where the label names it. `simplified` is the result of `dropSubsumed`, whose report of what covers what explains the error. Returns the
 * alternatives that a parse can take, as `Rule#rank`.
 */
export function checkLabelsReachable(
    simplified: LoweredGrammar,
    subsumed: readonly Subsumed[],
): Set<string> {
    const alive = new Set<string>();
    for (const rule of simplified.rules)
        for (const alt of rule.alternatives) {
            alive.add(`${rule.rule}#${alt.rank}`);
            walkNodes(alt.form, (node) => alive.add(`${node.rule}#${node.rank}`));
        }
    const ruleOf = new Map(simplified.rules.map((rule) => [rule.id, rule.rule]));
    const problems: string[] = [];
    for (const [rule, labels] of Object.entries(simplified.labels))
        labels.forEach((label, rank) => {
            if (label === null || alive.has(`${rule}#${rank}`)) return;
            const by = subsumed.find((s) => ruleOf.get(s.rule) === rule && s.rank === rank)?.by;
            const drop = simplified.dropped.find((d) => d.rule === rule && d.alternative === rank);
            if (drop?.reason === 'refused') return;
            const why =
                by !== undefined
                    ? `alternative ${by}${labels[by] ? ` (@${labels[by]})` : ''} matches everything that it does and comes first`
                    : drop
                      ? `it matches nothing here: ${drop.detail}`
                      : 'the entry does not reach it';
            problems.push(`@${label} on alternative ${rank} of ${rule}: ${why}`);
        });
    if (problems.length)
        throw new Error(`these labels can never appear in a tree:\n  ${problems.join('\n  ')}`);
    return alive;
}

/** What a label gives: its fields, and what each can hold in each alternative that has the label. */
export type NodeShape = {
    label: string;
    /** The source alternatives, as `Rule#rank`, in order. */
    from: string[];
    /** By field name, the union of what the field can hold. */
    fields: Record<string, string[]>;
};

/** Rule names by the kind of thing that they are. */
export type RuleKinds = Readonly<Record<string, readonly string[]>>;

/**
 * The nodes that a form can put in a tree, by name. A leaf that is any name is `<name>`, and what a
 * rule of a kind can be is `<kind>`.
 */
class Contents {
    private readonly rules: Map<string, LoweredRule>;
    private readonly known = new Map<string, Set<string>>();

    private readonly kindOf = new Map<string, string>();

    constructor(grammar: LoweredGrammar, kinds: RuleKinds) {
        for (const [kind, names] of Object.entries(kinds))
            for (const name of names) {
                if (!grammar.rules.some((rule) => rule.rule === name))
                    throw new Error(`the kind ${kind} names ${name}, which is not a rule`);
                if (this.kindOf.has(name)) throw new Error(`${name} is of two kinds`);
                this.kindOf.set(name, `<${kind}>`);
            }
        this.rules = new Map(grammar.rules.map((rule) => [rule.id, rule]));
        for (const id of this.rules.keys()) this.known.set(id, new Set());
        for (let grew = true; grew;) {
            grew = false;
            for (const rule of this.rules.values()) {
                const set = this.known.get(rule.id)!;
                const before = set.size;
                for (const alt of rule.alternatives)
                    if (alt.label) set.add(alt.label);
                    else for (const name of this.of(alt.form)) set.add(name);
                if (set.size > before) grew = true;
            }
        }
    }

    of(form: Form): Set<string> {
        switch (form.k) {
            case 'node':
                return new Set([form.label]);
            case 'token':
                switch (form.token.t) {
                    case 'literal':
                        return new Set([JSON.stringify(form.token.text)]);
                    case 'open':
                    case 'close':
                        return new Set([`${form.token.t}(${form.token.wrapper})`]);
                    // A class is a kind of name, and a binding by either means the name.
                    case 'class':
                        return new Set(['<name>']);
                    default:
                        return new Set([`<${form.token.t}>`]);
                }
            case 'separator':
                return new Set();
            case 'ref': {
                const kind = this.kindOf.get(this.rules.get(form.rule)?.rule ?? '');
                return kind ? new Set([kind]) : (this.known.get(form.rule) ?? new Set());
            }
            case 'seq':
                return new Set(form.items.flatMap((item) => [...this.of(item)]));
            case 'choice':
                return new Set(form.alternatives.flatMap((alt) => [...this.of(alt)]));
            default:
                return this.of(form.item);
        }
    }
}

/** The outermost bindings of a form, which are the ones that become fields (see emit.ts). */
function bindings(form: Form, visit: (name: string, item: Form) => void): void {
    switch (form.k) {
        case 'field':
            visit(form.name, form.item);
            return;
        case 'seq':
            form.items.forEach((item) => bindings(item, visit));
            return;
        case 'choice':
            form.alternatives.forEach((alt) => bindings(alt, visit));
            return;
        case 'repeat':
        case 'optional':
            bindings(form.item, visit);
            return;
    }
}

/**
 * The nodes and fields of a grammar, sorted by label. Throws if two alternatives with the same
 * label disagree about what a field holds.
 */
export function nodeShapes(grammar: LoweredGrammar, kinds: RuleKinds = {}): NodeShape[] {
    const contents = new Contents(grammar, kinds);
    type Use = { from: string; holds: Set<string> };
    const labels = new Map<string, { from: Set<string>; fields: Map<string, Use[]> }>();
    const add = (label: string, from: string, form: Form) => {
        const entry = labels.get(label) ?? { from: new Set(), fields: new Map() };
        labels.set(label, entry);
        entry.from.add(from);
        // One alternative can bind a name twice, or be specialized in several ways.
        const own = new Map<string, Set<string>>();
        bindings(form, (name, item) => {
            const holds = own.get(name) ?? new Set();
            for (const node of contents.of(item)) holds.add(node);
            own.set(name, holds);
        });
        for (const [name, holds] of own) {
            const uses: Use[] = entry.fields.get(name) ?? [];
            const same = uses.find((use) => use.from === from);
            if (same) for (const node of holds) same.holds.add(node);
            else uses.push({ from, holds });
            entry.fields.set(name, uses);
        }
    };
    for (const rule of grammar.rules)
        for (const alt of rule.alternatives) {
            if (alt.label) add(alt.label, `${rule.rule}#${alt.rank}`, alt.form);
            walkNodes(alt.form, (node) => add(node.label, `${node.rule}#${node.rank}`, node.item));
        }
    const problems: string[] = [];
    const within = (a: Set<string>, b: Set<string>) => [...a].every((name) => b.has(name));
    const only = (a: Set<string>, b: Set<string>) =>
        [...a].filter((name) => !b.has(name)).join(', ');
    for (const [label, { fields }] of labels)
        for (const [field, uses] of fields) {
            // One pair is enough to explain a field.
            const pairs = uses.flatMap((a, i) => uses.slice(i + 1).map((b) => [a, b]));
            const bad = pairs.find(
                ([a, b]) => !within(a.holds, b.holds) && !within(b.holds, a.holds),
            );
            if (!bad) continue;
            const [a, b] = bad;
            problems.push(
                `field ${field} of @${label}: only ${a.from} can hold ${only(a.holds, b.holds)}, and only ${b.from} can hold ${only(b.holds, a.holds)}`,
            );
        }
    if (problems.length)
        throw new Error(
            `alternatives that share a label disagree about a field:\n  ${problems.join('\n  ')}`,
        );
    const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    return [...labels]
        .sort(([a], [b]) => order(a, b))
        .map(([label, { from, fields }]) => ({
            label,
            from: [...from].sort(),
            fields: Object.fromEntries(
                [...fields]
                    .sort(([a], [b]) => order(a, b))
                    .map(([name, uses]) => [
                        name,
                        [...new Set(uses.flatMap((use) => [...use.holds]))].sort(),
                    ]),
            ),
        }));
}

/** The rules that the entry reaches, for a pass that may leave one unused. */
export function reachableRules(grammar: LoweredGrammar): LoweredGrammar {
    const byId = new Map(grammar.rules.map((rule) => [rule.id, rule]));
    const seen = new Set<string>();
    const visit = (id: string) => {
        if (seen.has(id)) return;
        seen.add(id);
        byId.get(id)?.alternatives.forEach((alt) => walkRefs(alt.form, visit));
    };
    visit(grammar.entry);
    return { ...grammar, rules: grammar.rules.filter((rule) => seen.has(rule.id)) };
}
