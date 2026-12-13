// What a traced match learned about the source, queried by source containment.
//
// While tracing, the direct matcher records for each input it read (a bounded range of one
// sequence, or a fixed list) whether a rule accepted it, whether it had the shape a list
// pattern wanted, whether an action refused it, and which rules refused it, always with the
// layout it was read under. Nothing here builds a projected tree: diagnostics walk the source
// ranges themselves (src/frontend/syntax-errors.ts) and ask about each range they reach.
import type { CompiledLayout } from './layout.ts';
import { atomAt, inputOf, isItems, sequenceRange, type MatchInput } from './layout-cursor.ts';

export type EvidenceKind = 'matched' | 'shaped' | 'rejected' | 'refused';

type Entry = { matched?: true; shaped?: true; rejected?: true; refused?: Set<string> };

/**
 * The identity a piece of input has as evidence: its owner and a range key. Repeated-prefix
 * windows, one-item boundaries and string text are not parts of the source that a diagnostic
 * walk reaches, so they have none. A fixed list with a single entry is that entry, and an
 * empty one is nothing, exactly as the entry reads under any layout; a fixed list that stands
 * alone among the atoms of a range is the list itself.
 */
export function evidenceKey(input: MatchInput): { owner: object; key: string } | undefined {
    if ('owner' in input) {
        if (input.boundary !== undefined || input.start >= input.end) return undefined;
        // A fixed list written among the atoms of a sequence is that list.
        const lone = input.end - input.start === 1 ? atomAt(input.owner, input.start) : undefined;
        if (lone?.type === 'list' && lone.kind !== '"') return evidenceKey(lone);
        return { owner: input.owner, key: `${input.start}:${input.end}` };
    }
    if (isItems(input)) return undefined;
    if (input.type === 'sequence') return evidenceKey(sequenceRange(input));
    if (input.type !== 'list' || input.kind === '"') return undefined;
    const entries = input.children.filter((child) => child.type !== 'empty');
    if (entries.length === 0) return undefined;
    if (entries.length === 1) return evidenceKey(inputOf(entries[0]));
    return { owner: input, key: '' };
}

export class TraceEvidence {
    private readonly owners = new WeakMap<object, Map<CompiledLayout, Map<string, Entry>>>();
    /** Note that `input`, read under `layout`, was accepted, shaped, rejected or refused by `rule`. */
    record(kind: EvidenceKind, input: MatchInput, layout: CompiledLayout, rule?: string) {
        const found = evidenceKey(input);
        if (!found) return;
        let layouts = this.owners.get(found.owner);
        if (!layouts) this.owners.set(found.owner, (layouts = new Map()));
        let keys = layouts.get(layout);
        if (!keys) layouts.set(layout, (keys = new Map()));
        let entry = keys.get(found.key);
        if (!entry) keys.set(found.key, (entry = {}));
        if (kind === 'refused') (entry.refused ??= new Set()).add(rule!);
        else entry[kind] = true;
    }
    private entry(input: MatchInput, layout: CompiledLayout): Entry | undefined {
        const found = evidenceKey(input);
        return found && this.owners.get(found.owner)?.get(layout)?.get(found.key);
    }
    /** Some rule matched the whole of `input`. */
    matched(input: MatchInput, layout: CompiledLayout): boolean {
        return !!this.entry(input, layout)?.matched;
    }
    /** `input` has the shape that a pattern inside a rule wanted. */
    shaped(input: MatchInput, layout: CompiledLayout): boolean {
        return !!this.entry(input, layout)?.shaped;
    }
    /** An action refused what it was given from `input`. */
    rejected(input: MatchInput, layout: CompiledLayout): boolean {
        return !!this.entry(input, layout)?.rejected;
    }
    /** The rules that refused `input`, if any did. */
    refused(input: MatchInput, layout: CompiledLayout): ReadonlySet<string> | undefined {
        return this.entry(input, layout)?.refused;
    }
}
