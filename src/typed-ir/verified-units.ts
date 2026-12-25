import type { IRBlock, IRUnit } from './typed-ir.ts';

/** What `verifyTypedProgram` read of another definition, as text, by its name. */
export type DefinitionReads = ReadonlyMap<string, string>;

type Verified = {
    unit: IRUnit;
    /** Everything the verifier reads of a program besides its definitions. */
    context: string;
    reads: DefinitionReads;
};

/**
 * Whether `b` is `a`, apart from where it is written. A unit moved by an edit above it is the
 * same frozen parts under other origins (`UnitIRCache`), and verifying it reads only their ids.
 */
function sameUnit(a: IRUnit, b: IRUnit): boolean {
    if (a === b) return true;
    const keys = Object.keys(a) as (keyof IRUnit)[];
    return (
        keys.length === Object.keys(b).length &&
        keys.every((key) => key === 'origins' || a[key] === b[key]) &&
        a.origins.length === b.origins.length &&
        a.origins.every((origin, i) => origin.id === b.origins[i]!.id)
    );
}

/**
 * The units a session has verified, so that a check after an edit verifies only what changed.
 *
 * A unit is still verified if it, the context, and each definition it uses are what they were.
 * What spans units (identities, signatures, imports) is checked for every program regardless.
 * Only frozen units are kept: these come from lowering, which freezes a unit whole.
 */
export class VerifiedUnits {
    readonly stats = { verified: 0, held: 0 };
    /** By entry block, which a unit that only moved still has. */
    readonly #units = new WeakMap<IRBlock, Verified>();
    readonly #references = new WeakMap<IRBlock, { unit: IRUnit; names: ReadonlySet<string> }>();

    /** Whether `unit` was verified where `read` gave what it gives now. */
    holds(unit: IRUnit, context: string, read: (definition: string) => string): boolean {
        const held = this.#units.get(unit.entry);
        const holds =
            !!held &&
            held.context === context &&
            sameUnit(held.unit, unit) &&
            [...held.reads].every(([definition, answer]) => read(definition) === answer);
        this.stats[holds ? 'held' : 'verified']++;
        return holds;
    }

    remember(unit: IRUnit, context: string, reads: DefinitionReads): void {
        if (Object.isFrozen(unit)) this.#units.set(unit.entry, { unit, context, reads });
    }

    /** The definitions the code of `unit` names, found by `find` once. */
    references(unit: IRUnit, find: (unit: IRUnit) => ReadonlySet<string>): ReadonlySet<string> {
        const held = this.#references.get(unit.entry);
        if (held && sameUnit(held.unit, unit)) return held.names;
        const names = find(unit);
        if (Object.isFrozen(unit)) this.#references.set(unit.entry, { unit, names });
        return names;
    }
}
