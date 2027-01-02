import type { EffectMarker, SemanticEffects, SemanticFlow, SemanticType } from './semantic.ts';

type Shared = SemanticType | SemanticFlow;

/**
 * `T` if `Keyed` names every field it has, and `never` otherwise: a field added to a type does not
 * compile until its key holds it. `effects` is written later: see `TypeTable`.
 */
type Covered<T, Keyed> = [Exclude<keyof T, Keyed | 'tag' | 'effects'>] extends [never] ? T : never;

/**
 * Gives equal types and positions as one object, which nobody may then change. Sharing is not part
 * of what a type means: one object is one type, but two objects may be equal, as those of another
 * table or a copy are, so compare types with `structuralEqual` or `typeKey`.
 *
 * What an arrow or a lens performs is written once all types are made (`effectSealer`), so until
 * then its effect variable stands for it: positions with different variables are not shared, even
 * if those turn out to hold the same. `effects` is told of each object that has one.
 */
export class TypeTable {
    /** Each shared object, with a number that stands for it in the keys of what it is part of. */
    private numbers = new Map<Shared, number>();
    private objects = new Map<string, Shared>();

    constructor(private effects: EffectMarker) {}

    /**
     * The one object equal to `made`, whose parts must be from this table. `effect` is the variable
     * of an arrow, or of a lens whose end someone performs.
     */
    share<T extends Shared>(made: T, effect?: number): T {
        if (this.numbers.has(made)) return made;
        const key = this.key(made, effect);
        const known = this.objects.get(key);
        if (known) return known as T;
        this.objects.set(key, made);
        this.numbers.set(made, this.numbers.size);
        if (effect !== undefined) this.effects.mark(made as { effects?: SemanticEffects }, effect);
        return made;
    }

    private number(part: Shared): number {
        const found = this.numbers.get(part);
        if (found === undefined)
            throw new Error(`A shared type has a part that is not: ${part.tag}`);
        return found;
    }

    private list(parts: readonly Shared[]): string {
        return parts.map((part) => this.number(part)).join();
    }

    private named(entries: readonly { name: string; type: SemanticType }[]): string {
        return entries
            .map(({ name, type }) => `${this.number(type)}:${name.length}:${name}`)
            .join();
    }

    /**
     * Everything that `made` holds, unlike `typeKey`, which ignores what does not tell types apart.
     * Parts are their numbers, so a key does not grow with the depth of a type. Text that could
     * hold a separator comes last or after its length.
     */
    private key(made: Shared, effect: number | undefined): string {
        const optional = (part: SemanticType | undefined) => part && this.number(part);
        switch (made.tag) {
            case 'variable': {
                const t: Covered<typeof made, 'id' | 'rigid'> = made;
                return `variable ${t.rigid} ${t.id}`;
            }
            case 'con': {
                const t: Covered<typeof made, 'name' | 'args'> = made;
                return `con ${this.list(t.args)} ${t.name}`;
            }
            case 'tuple': {
                const t: Covered<typeof made, 'items'> = made;
                return `tuple ${this.list(t.items)}`;
            }
            case 'record': {
                const t: Covered<typeof made, 'fields' | 'rest'> = made;
                return `record ${optional(t.rest)} ${this.named(t.fields)}`;
            }
            case 'needs': {
                const t: Covered<typeof made, 'entries' | 'rest'> = made;
                return `needs ${optional(t.rest)} ${this.named(t.entries)}`;
            }
            case 'union': {
                const t: Covered<typeof made, 'row'> = made;
                return `union ${this.number(t.row)}`;
            }
            case 'fn': {
                const t: Covered<
                    typeof made,
                    'args' | 'result' | 'capture' | 'needs' | 'throws' | 'released'
                > = made;
                return `fn ${this.list(t.args)} ${this.number(t.result)} ${t.capture} ${optional(t.needs)} ${optional(t.throws)} ${t.released} ${effect}`;
            }
            case 'plain': {
                const t: Covered<typeof made, 'value' | 'mode'> = made;
                return `plain ${this.number(t.value)} ${t.mode}`;
            }
            case 'flow': {
                const t: Covered<
                    typeof made,
                    'read' | 'write' | 'replaceable' | 'replaceability' | 'lensMode'
                > = made;
                return `flow ${this.number(t.read)} ${this.number(t.write)} ${t.replaceable} ${optional(t.replaceability)} ${t.lensMode} ${effect}`;
            }
        }
    }
}
