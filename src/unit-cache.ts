// Lowered and optimized units by key (docs/plans/aggressive-caching.md, Phase 4).
//
// The item cache (`src/item-cache.ts`) keeps what checking a group of items gave. This keeps what
// the next two stages make of each definition: its `IRUnit` (`lowerTypedUnit`) and the unit the
// optimizer makes of that (`optimizeTypedProgram`), so an edit to one function lowers and
// optimizes that function, and whatever depends on something it changed, and nothing else.
//
// Why a unit's key is enough, stage by stage:
//
// - Lowering reads the definition's elaboration, which the item key stands for (it is the same
//   object a hit restores, or a copy of it with display names, `named` in `analyzeProgram`), and
//   the program's imports. Each read of the imports is recorded as the unit is lowered
//   (`ImportIndex.recording`): which scheme, which constructors of a type, and what they were.
//   A cached unit is used only if those reads still give the same answers. That, and not "the
//   interface hash of the callees", is the dependence: it is exact, whatever lowering comes to
//   read (a constructor of a type that only a callee's type mentions, say). Adding an unrelated
//   function adds an import that no unit read, so it re-lowers nothing.
// - The optimizer's passes (alias and constant simplification, copy reads, native calls) each
//   read one unit and nothing else: what they know of a callee is its definition name, written in
//   the unit's own instances, and what a native name means (`nativeSemantics`, a table of the
//   compiler). So an optimized unit is a function of the lowered unit's content and of the
//   optimizer's version, and its key is made of those. It does not depend on other units' bodies
//   or interfaces. Whole-program facts (`indexProgram`: use counts, checked-error and storage
//   permissions, completion summaries) do read across units, so they are rebuilt for every
//   program from the optimized units and never cached.
import type { AnalysisDefinition } from './frontend/elaborated.ts';
import { stableHash } from './stable-hash.ts';
import type { IRScheme, IRUnit, SchemeSource } from './typed-ir/typed-ir.ts';
import { freezeTree, isElaboration } from './frontend/elaborated.ts';
import { lowerTypedUnit, unitOrigins } from './typed-ir/lower-typed.ts';

/** Bump when `lowerTypedUnit` changes what it makes of an elaboration. */
export const LOWERING_VERSION = 1;
/**
 * Bump when any optimizer pass changes what it makes of a unit, or the table of native
 * semantics it reads (`src/native-semantics.ts`) does.
 */
export const OPTIMIZER_VERSION = 1;

/** One thing lowering asked of the imports: what it asked, about what, and what it was told. */
type Read = readonly [kind: 'scheme' | 'constructors', name: string, answer: string];

const CONSTRUCTOR = 'constructor/';

/** The imports of a program, indexed, so that a lookup does not scan them. */
class ImportIndex {
    readonly #schemes = new Map<string, IRScheme>();
    /** Constructor tags by type name; a name may contain `/`, so a definition is entered at each. */
    readonly #tags = new Map<string, string[]>();
    readonly #digests = new Map<string, string>();

    constructor(imports: readonly IRScheme[]) {
        for (const entry of imports) {
            if (!this.#schemes.has(entry.definition)) this.#schemes.set(entry.definition, entry);
            if (!entry.definition.startsWith(CONSTRUCTOR)) continue;
            const rest = entry.definition.slice(CONSTRUCTOR.length);
            for (let at = rest.indexOf('/'); at >= 0; at = rest.indexOf('/', at + 1)) {
                const name = rest.slice(0, at);
                const tag = rest.slice(at + 1);
                const known = this.#tags.get(name);
                if (known) known.push(tag);
                else this.#tags.set(name, [tag]);
            }
        }
    }

    scheme(definition: string): IRScheme | undefined {
        return this.#schemes.get(definition);
    }

    constructors(name: string): string[] {
        return [...(this.#tags.get(name) ?? [])];
    }

    /** What a read gives now, as text. */
    #answer(kind: Read[0], name: string): string {
        const id = `${kind}\0${name}`;
        let answer = this.#digests.get(id);
        if (answer === undefined) {
            const found = kind === 'scheme' ? this.#schemes.get(name) : this.#tags.get(name);
            answer = found === undefined ? '' : stableHash(JSON.stringify(found));
            this.#digests.set(id, answer);
        }
        return answer;
    }

    /** A view of these imports that notes everything it is asked. */
    recording(): { source: SchemeSource; reads: Read[] } {
        const reads: Read[] = [];
        const seen = new Set<string>();
        const note = (kind: Read[0], name: string) => {
            const id = `${kind}\0${name}`;
            if (seen.has(id)) return;
            seen.add(id);
            reads.push([kind, name, this.#answer(kind, name)]);
        };
        return {
            reads,
            source: {
                scheme: (definition) => {
                    note('scheme', definition);
                    return this.scheme(definition);
                },
                constructors: (name) => {
                    note('constructors', name);
                    return this.constructors(name);
                },
            },
        };
    }

    /** Whether every read would be answered as it was. */
    agrees(reads: readonly Read[]): boolean {
        return reads.every(([kind, name, answer]) => this.#answer(kind, name) === answer);
    }
}

export type UnitIRStats = {
    /** Units lowered, because none was held or the imports it read had changed. */
    lowered: number;
    /** Units found already lowered. */
    loweredHits: number;
    /** Units the optimizer passes ran on. */
    optimized: number;
    /** Units found already optimized. */
    optimizedHits: number;
    /** Entries dropped to stay within `maxUnits`. */
    evictions: number;
};

type Lowered = { unit: IRUnit; reads: readonly Read[] };

/** Which cache holds a unit, and the key of its content: set on every unit this cache lowers. */
const tags = new WeakMap<object, { cache: UnitIRCache; content: string }>();

/** The key an optimized unit is held under: what it is a function of (see `optimizedKey`). */
const optimizedKeys = new WeakMap<object, string>();

/**
 * What an optimized unit is a function of, as one key: the optimizer's version, whether its
 * passes ran, and the content of the lowered unit, apart from where it is written (`origins`).
 * It is set on every unit that came out of a `UnitIRCache` (built there or held there), and
 * `undefined` for any other, which has no key and is never assumed equal to anything. An emitted
 * artifact keys a whole program from these (`src/emit-cache.ts`).
 */
export function optimizedKey(unit: IRUnit): string | undefined {
    return optimizedKeys.get(unit);
}

export const DEFAULT_MAX_UNITS = 8000;

/** Whether two units are written at the same places. */
const samePlaces = (a: IRUnit['origins'], b: IRUnit['origins']): boolean =>
    a.length === b.length && a.every((o, i) => o.id === b[i]!.id && o.loc === b[i]!.loc);

/**
 * `unit` as it is when written where `origins` say, which is itself if it is: the same unit with
 * other origins, shared, frozen, and held by the cache that lowered `unit` as `unit` is.
 */
function placed(unit: IRUnit, origins: IRUnit['origins']): IRUnit {
    if (samePlaces(unit.origins, origins)) return unit;
    const moved = freezeTree({ ...unit, origins });
    const tag = tags.get(unit);
    if (tag) tags.set(moved, tag);
    return moved;
}

/**
 * The optimized form of a lowered unit, held under the key of its content, the optimizer's
 * version and whether its passes run; `build` makes it when none is held. A unit that no cache
 * lowered has no key, and is built every time. The passes leave `origins` alone, so what is held
 * serves a unit written elsewhere too, with that unit's origins (copied: nothing is shared
 * between a program and the optimized form of it).
 */
export function optimizedUnit(unit: IRUnit, passes: boolean, build: () => IRUnit): IRUnit {
    const tag = tags.get(unit);
    return tag ? tag.cache.optimize(tag.content, passes, unit.origins, build) : build();
}

/** Lowered and optimized units, least recently used first. */
export class UnitIRCache {
    readonly stats: UnitIRStats = {
        lowered: 0,
        loweredHits: 0,
        optimized: 0,
        optimizedHits: 0,
        evictions: 0,
    };
    readonly #keys = new WeakMap<object, string>();
    readonly #lowered = new Map<string, Lowered>();
    readonly #optimized = new Map<string, IRUnit>();
    readonly #maxUnits: number;

    constructor(maxUnits = DEFAULT_MAX_UNITS) {
        this.#maxUnits = maxUnits;
    }

    /** Say what `definition` is, as the item cache keys it. Others are lowered and not kept. */
    identify(definition: AnalysisDefinition, key: string): void {
        this.#keys.set(definition, key);
    }

    /** `to` is `from` with only what the key already says changed (names, the file it is in). */
    derive(from: AnalysisDefinition, to: AnalysisDefinition): void {
        const key = this.#keys.get(from);
        if (key !== undefined) this.#keys.set(to, key);
    }

    keyOf(definition: AnalysisDefinition): string | undefined {
        return this.#keys.get(definition);
    }

    /** Units held, lowered and optimized. */
    get size(): number {
        return this.#lowered.size + this.#optimized.size;
    }

    clear(): void {
        this.#lowered.clear();
        this.#optimized.clear();
    }

    /**
     * A function lowering definitions against `imports`: `lowerTypedUnit` for one this cache has
     * no key for, and for the others a lowered unit held under the key, if the imports it read
     * are as they were, or else one lowered now and held.
     *
     * A key does not say where the definition is written, and a unit says it only in `origins`,
     * so a unit held for another layout of the file is used with the origins of this one.
     */
    lowerer(imports: readonly IRScheme[]): (definition: AnalysisDefinition) => IRUnit {
        const index = new ImportIndex(imports);
        return (definition) => {
            const key = this.#keys.get(definition);
            if (key === undefined || !isElaboration(definition))
                return lowerTypedUnit(definition, imports);
            const id = `${LOWERING_VERSION}:${key}`;
            const held = this.#lowered.get(id);
            if (held && index.agrees(held.reads)) {
                this.stats.loweredHits++;
                const unit = placed(held.unit, unitOrigins(definition));
                this.#touch(this.#lowered, id, unit === held.unit ? held : { ...held, unit });
                return unit;
            }
            const { source, reads } = index.recording();
            const unit = lowerTypedUnit(definition, source);
            this.stats.lowered++;
            // The key of what this unit is: the elaboration and what it was told of the imports.
            tags.set(unit, { cache: this, content: stableHash(JSON.stringify([id, reads])) });
            this.#touch(this.#lowered, id, { unit, reads });
            return unit;
        };
    }

    /** See `optimizedUnit`. */
    optimize(
        content: string,
        passes: boolean,
        origins: IRUnit['origins'],
        build: () => IRUnit,
    ): IRUnit {
        const id = `${OPTIMIZER_VERSION}:${passes ? 1 : 0}:${content}`;
        const held = this.#optimized.get(id);
        if (held) {
            this.stats.optimizedHits++;
            const unit = samePlaces(held.origins, origins)
                ? held
                : placed(held, structuredClone(origins));
            optimizedKeys.set(unit, id);
            this.#touch(this.#optimized, id, unit);
            return unit;
        }
        const made = build();
        optimizedKeys.set(made, id);
        this.stats.optimized++;
        this.#touch(this.#optimized, id, made);
        return made;
    }

    #touch<T>(table: Map<string, T>, key: string, value: T): void {
        table.delete(key);
        table.set(key, value);
        while (table.size > this.#maxUnits) {
            table.delete(table.keys().next().value!);
            this.stats.evictions++;
        }
    }
}
