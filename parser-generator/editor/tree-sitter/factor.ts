// Share the alternatives that several specializations of one rule have in common.
//
// Lowering specializes a rule for each set of gap classes that its input can hold (contexts.ts).
// Most alternatives do not depend on the set: an alternative of a rule survives or not according to
// the kinds of list it needs, and the items inside it are specialized by the rule's layout, not by
// the set. So a rule used in several contexts comes out as several rules that repeat the same alternatives
// (one copy per set that contains them). That is fine for the matcher, but an LR parser then holds
// the same prefix in several nonterminals at once, and every combination of them that can occur
// together is a conflict of its own.
//
// This pass moves every alternative that two or more specializations of a rule share, with the same
// rank and the same form (labels and bindings included), into one rule of its own. The specializations that contain a set of
// alternatives all refer to one such rule, so each alternative is derived in exactly one place. An
// alternative that differs between specializations stays where it is. That includes an alternative
// that is only a reference to the rule's own specialization (a pass-through), whose form names the
// specialization it sits in.
//
// The meaning of every specialization is unchanged: it derives the same sentences, and its
// alternatives keep their ranks. Nothing in this file names a language.

import { classSet } from './contexts.ts';
import {
    formKey,
    type LoweredAlternative,
    type LoweredGrammar,
    type LoweredRule,
} from './lower.ts';

/**
 * The id of the rule that holds the alternatives shared by some specializations of `rule`. Conflicts
 * in the metadata name it, so it uses the first label among them, which does not change when an
 * alternative is added before it. Without a label it uses the position of the first alternative.
 */
const sharedId = (
    rule: LoweredRule,
    alternatives: readonly LoweredAlternative[],
    taken: ReadonlySet<string>,
) => {
    const mode = rule.mode === 'rule' ? '' : rule.mode === 'single' ? '_one' : '_run';
    const label = alternatives.find((alt) => alt.label)?.label;
    const base = `${rule.rule}${mode}__${label ? `with_${label}` : `alt${alternatives[0].rank}`}`;
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}_${n}`;
    return id;
};

const keyOf = (alt: LoweredAlternative) => `${alt.rank}\0${alt.label ?? ''}\0${formKey(alt.form)}`;

export type FactorStats = {
    /** Rules added to hold shared alternatives. */
    shared: number;
    /** Alternatives before and after: the sum over all rules. */
    alternativesBefore: number;
    alternativesAfter: number;
};

export function factorShared(lowered: LoweredGrammar): {
    grammar: LoweredGrammar;
    stats: FactorStats;
} {
    const groups = new Map<string, LoweredRule[]>();
    for (const rule of lowered.rules) {
        const key = `${rule.rule}\0${rule.mode}`;
        groups.set(key, [...(groups.get(key) ?? []), rule]);
    }
    const rules: LoweredRule[] = [];
    const taken = new Set(lowered.rules.map((rule) => rule.id));
    let alternativesBefore = 0;
    let shared = 0;
    for (const group of groups.values()) {
        // For each distinct alternative, the specializations that have it.
        const owners = new Map<string, { alt: LoweredAlternative; ids: string[] }>();
        for (const rule of group) {
            alternativesBefore += rule.alternatives.length;
            for (const alt of rule.alternatives) {
                const key = keyOf(alt);
                const entry = owners.get(key) ?? { alt, ids: [] };
                entry.ids.push(rule.id);
                owners.set(key, entry);
            }
        }
        // Alternatives with the same owners go to the same shared rule.
        const bySignature = new Map<string, LoweredAlternative[]>();
        for (const { alt, ids } of owners.values()) {
            if (ids.length < 2) continue;
            const signature = [...ids].sort().join('\0');
            bySignature.set(signature, [...(bySignature.get(signature) ?? []), alt]);
        }
        const sharedRules = new Map<string, LoweredRule>();
        for (const [signature, alts] of bySignature) {
            const ids = signature.split('\0');
            const members = group.filter((rule) => ids.includes(rule.id));
            alts.sort((a, b) => a.rank - b.rank);
            const id = sharedId(members[0], alts, taken);
            taken.add(id);
            sharedRules.set(signature, {
                id,
                rule: members[0].rule,
                mode: members[0].mode,
                classes: classSet(members.flatMap((rule) => rule.classes)),
                layout: members[0].layout,
                count: members[0].count,
                alternatives: alts,
                merged: [],
            });
            shared++;
        }
        for (const rule of group) {
            const kept: LoweredAlternative[] = [];
            const used = new Set<string>();
            for (const alt of rule.alternatives) {
                const entry = owners.get(keyOf(alt))!;
                if (entry.ids.length < 2) {
                    kept.push(alt);
                    continue;
                }
                const signature = [...entry.ids].sort().join('\0');
                if (used.has(signature)) continue;
                used.add(signature);
                const part = sharedRules.get(signature)!;
                kept.push({
                    rank: part.alternatives[0].rank,
                    form: { k: 'ref', rule: part.id },
                    shared: true,
                });
            }
            kept.sort((a, b) => a.rank - b.rank);
            rules.push({ ...rule, alternatives: kept });
        }
        rules.push(...sharedRules.values());
    }
    rules.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const ids = new Set<string>();
    for (const rule of rules) {
        if (ids.has(rule.id)) throw new Error(`factoring made the rule id ${rule.id} twice`);
        ids.add(rule.id);
    }
    return {
        grammar: { ...lowered, rules },
        stats: {
            shared,
            alternativesBefore,
            alternativesAfter: rules.reduce((n, rule) => n + rule.alternatives.length, 0),
        },
    };
}
