/**
 * The definition table the runtime resolves definitions through: hot reload
 * (docs/plans/hot-reload.md) and the reference evaluator share it.
 *
 * Entries are keyed by definition identity and the fingerprint of its scheme type. Registering
 * an edit that keeps a definition's type replaces that entry; an edit that changes it adds a new
 * one. Older entries stay for the session, because a suspended frame or an old closure may still
 * resolve them.
 */
import { definitionTableKey } from './fingerprint.ts';

/** One registered definition. The value is opaque here; the evaluator knows its shape. */
export type DefinitionEntry = { definition: string; fingerprint: string; value: unknown };

export class DefinitionTable {
    private readonly entriesByKey = new Map<string, DefinitionEntry>();

    /** A child table resolves its own entries first, then its parent's. */
    constructor(private readonly parent?: DefinitionTable) {}

    register(definition: string, fingerprint: string, value: unknown): DefinitionEntry {
        const entry: DefinitionEntry = { definition, fingerprint, value };
        this.entriesByKey.set(definitionTableKey(definition, fingerprint), entry);
        return entry;
    }

    resolve(definition: string, fingerprint: string): DefinitionEntry | undefined {
        return (
            this.entriesByKey.get(definitionTableKey(definition, fingerprint)) ??
            this.parent?.resolve(definition, fingerprint)
        );
    }

    has(definition: string, fingerprint: string): boolean {
        return (
            this.entriesByKey.has(definitionTableKey(definition, fingerprint)) ||
            (this.parent?.has(definition, fingerprint) ?? false)
        );
    }

    /** This table's own entries, oldest registration first. */
    entries(): DefinitionEntry[] {
        return [...this.entriesByKey.values()];
    }

    /** A child layered above this table: writes stay in the child, reads fall through. */
    overlay(): DefinitionTable {
        return new DefinitionTable(this);
    }
}
