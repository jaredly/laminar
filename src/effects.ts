/**
 * What a call may do (docs/plans/effects-tracking-plan.md). Effects are sets with inclusion,
 * not rows: each arrow has an effect variable, and inference collects lower bounds,
 * `names and variables ⊆ ε`. A variable that an annotation limits also has an upper bound,
 * and exceeding one is the only way this fails. Nothing here decides anything until `check`,
 * `generalize` or a reader asks, so the order in which constraints arrive does not matter.
 *
 * The graph knows nothing of types: it speaks only of variable ids. Ids are unique across
 * solvers, so a type may be carried from one graph to another without colliding.
 */

import { decodeDeclarationIdentity } from './frontend/identity.ts';

/** Serialized effect-interface format; include in persistent checking/build fingerprints. */
export const EFFECT_INTERFACE_VERSION = 2;

/** Legacy names retained only by the temporary compatibility bridge. */
export const effectNames = [
    'Stdout',
    'Stdin',
    'FileRead',
    'FileWrite',
    'Network',
    'Spawn',
    'Channel',
    'Sleep',
    'Random',
    'Heap',
] as const;
export type EffectName = (typeof effectNames)[number];
export const isEffectName = (name: string): boolean =>
    (effectNames as readonly string[]).includes(name);

let counter = 0;
export const freshEffect = (): number => ++counter;

/** An upper bound: at most these names, and whatever these variables hold. */
export type EffectLimit = {
    names: string[];
    vars: number[];
    /** Where the bound is written. */
    loc: number;
    /** It limits what a function is given, so an effect variable would accept more. */
    parameter?: true;
};
/** What a scheme says of one of its effect variables. */
export type EffectEntry = {
    id: number;
    names: string[];
    /** Other variables of the scheme whose effects this one includes. */
    includes: number[];
    limits: EffectLimit[];
};
/**
 * Why one variable includes another: the two were made one type, a call was made, or a lens
 * ends.
 */
type Why = 'merge' | 'call' | 'end';
type Edge = { loc: number; why: Why };

/** An effect name, or a variable fixed by a signature, which stands for itself. */
export type Atom = string | number;

export type Violation = {
    atom: Atom;
    /** The name the signature gives the atom, if it is a variable. */
    written: string;
    limit: EffectLimit;
    /** The places the atom went through on its way, from where it arose. */
    path: Edge[];
};

export class EffectGraph {
    private names = new Map<number, Map<string, number>>();
    /** For each variable, what it includes. */
    private sources = new Map<number, Map<number, Edge>>();
    /** For each variable, what includes it. */
    private targets = new Map<number, Set<number>>();
    private limits = new Map<number, EffectLimit[]>();
    private rigids = new Map<number, string>();

    add(into: number, name: string, loc: number): void {
        let found = this.names.get(into);
        if (!found) this.names.set(into, (found = new Map()));
        if (!found.has(name) || found.get(name)! < 0) found.set(name, loc);
    }
    include(from: number, into: number, loc: number, why: Why = 'merge'): void {
        if (from === into) return;
        let found = this.sources.get(into);
        if (!found) this.sources.set(into, (found = new Map()));
        if (!found.has(from)) found.set(from, { loc, why });
        let back = this.targets.get(from);
        if (!back) this.targets.set(from, (back = new Set()));
        back.add(into);
    }
    /** The two are the effects of one type. */
    merge(a: number, b: number, loc: number): void {
        this.include(a, b, loc);
        this.include(b, a, loc);
    }
    limit(variable: number, limit: EffectLimit): void {
        const found = this.limits.get(variable);
        if (found) found.push(limit);
        else this.limits.set(variable, [limit]);
    }
    /** A signature's own variable: nothing but itself can be put in it. */
    rigid(variable: number, written: string, loc: number): void {
        this.rigids.set(variable, written);
        this.limit(variable, { names: [], vars: [variable], loc });
    }
    /** What a signature calls `variable`, if it is one of its own. */
    writtenAs(variable: number): string | undefined {
        return this.rigids.get(variable);
    }
    /** Whether something limits what `variable` may hold. */
    bounded(variable: number): boolean {
        if (!this.limits.size) return false;
        const seen = new Set([variable]);
        for (const v of seen) {
            if (this.limits.has(v)) return true;
            for (const next of this.targets.get(v) ?? []) seen.add(next);
        }
        return false;
    }
    /** `variable` and all it includes, each with the step toward `variable`. */
    private reaching(variable: number): Map<number, { next: number; edge: Edge } | undefined> {
        const found = new Map<number, { next: number; edge: Edge } | undefined>([
            [variable, undefined],
        ]);
        // A map's iteration visits what is added to it on the way, so this is breadth first.
        for (const [v] of found)
            for (const [from, edge] of this.sources.get(v) ?? [])
                if (!found.has(from)) found.set(from, { next: v, edge });
        return found;
    }
    /** `variable` and every variable it includes. */
    reach(variable: number): ReadonlySet<number> {
        return new Set(this.reaching(variable).keys());
    }
    /**
     * Where two types were made one on the way of `name` to `variable`, nearest its source
     * and other than at `except`.
     */
    mergedAt(name: string, variable: number, except?: number): number | undefined {
        const reached = this.reaching(variable);
        const origin = this.value(variable, reached).get(name);
        if (origin === undefined) return undefined;
        return this.path(name, origin, reached).find(
            (e) => e.why === 'merge' && e.loc >= 0 && e.loc !== except,
        )?.loc;
    }
    /** What `variable` holds: each name and rigid variable, with a variable that has it. */
    value(variable: number, reached = this.reaching(variable)): Map<Atom, number> {
        const atoms = new Map<Atom, number>();
        for (const v of reached.keys()) {
            if (this.rigids.has(v) && !atoms.has(v)) atoms.set(v, v);
            for (const name of this.names.get(v)?.keys() ?? [])
                if (!atoms.has(name)) atoms.set(name, v);
        }
        return atoms;
    }
    /** The places `atom`, which `origin` has, went through to get to where `reached` starts. */
    private path(atom: Atom, origin: number, reached: ReturnType<EffectGraph['reaching']>): Edge[] {
        const path: Edge[] = [];
        if (typeof atom === 'string')
            path.push({ loc: this.names.get(origin)!.get(atom)!, why: 'call' });
        for (let step = reached.get(origin); step; step = reached.get(step.next))
            path.push(step.edge);
        return path;
    }
    /** One thing `variable` holds, if it holds any, and the places it went through. */
    held(variable: number): { written: string; path: Edge[] } | undefined {
        const reached = this.reaching(variable);
        const found = this.value(variable, reached).entries().next().value;
        if (!found) return undefined;
        const [atom, origin] = found;
        return {
            written: typeof atom === 'string' ? atom : `!${this.rigids.get(atom)!}`,
            path: this.path(atom, origin, reached),
        };
    }
    /**
     * The first bound that is exceeded. What a bound with a flexible variable does not name
     * goes into that variable, which is part of solving rather than a failure.
     */
    check(): Violation | undefined {
        for (let changed = true; changed;) {
            changed = false;
            for (const [variable, limits] of this.limits) {
                const reached = this.reaching(variable);
                const atoms = this.value(variable, reached);
                for (const limit of limits) {
                    const flexible = limit.vars.filter((v) => !this.rigids.has(v));
                    const covered = flexible.map((v) => this.value(v));
                    for (const [atom, origin] of atoms) {
                        if (
                            typeof atom === 'string'
                                ? limit.names.includes(atom)
                                : limit.vars.includes(atom)
                        )
                            continue;
                        if (covered.some((c) => c.has(atom))) continue;
                        if (flexible.length) {
                            for (const v of flexible)
                                if (typeof atom === 'string')
                                    this.add(v, atom, this.names.get(origin)!.get(atom)!);
                                else this.include(atom, v, limit.loc);
                            changed = true;
                            continue;
                        }
                        const path = this.path(atom, origin, reached);
                        return {
                            atom,
                            written: typeof atom === 'string' ? atom : `!${this.rigids.get(atom)!}`,
                            limit,
                            path,
                        };
                    }
                }
            }
        }
        return undefined;
    }
    /**
     * What a type whose arrows have the variables `body` says of them. Variables that include
     * each other become one; those not in the type are eliminated, and their bounds move to
     * the variables they include. Call after `check`.
     */
    generalize(body: readonly number[]): {
        renamed: Map<number, number>;
        entries: EffectEntry[];
    } {
        const ids = [...new Set(body)];
        const reached = new Map(ids.map((id) => [id, this.reaching(id)]));
        const renamed = new Map<number, number>();
        for (const id of ids) {
            if (renamed.has(id)) continue;
            const fresh = freshEffect();
            for (const other of reached.get(id)!.keys())
                if (reached.get(other)?.has(id)) renamed.set(other, fresh);
        }
        const representative = new Map<number, number>();
        for (const id of ids)
            if (!representative.has(renamed.get(id)!)) representative.set(renamed.get(id)!, id);
        // A signature's variable that is one with a variable of the type is that one.
        for (const [id, fresh] of [...renamed])
            for (const other of reached.get(id)!.keys())
                if (this.rigids.has(other) && this.reaching(other).has(id))
                    renamed.set(other, fresh);
        const entries = new Map<number, EffectEntry>(
            [...representative].map(([fresh, id]) => {
                const own = reached.get(id)!;
                const includes = new Set<number>();
                for (const v of own.keys()) {
                    const other = renamed.get(v);
                    if (other !== undefined && other !== fresh) includes.add(other);
                }
                const names = [...this.value(id, own).keys()].filter(
                    (a): a is string => typeof a === 'string',
                );
                return [
                    fresh,
                    {
                        id: fresh,
                        names: names.sort(),
                        includes: [...includes],
                        limits: [],
                    },
                ];
            }),
        );
        for (const [variable, limits] of this.limits) {
            const below = this.reaching(variable);
            const bound = new Set(
                [...below.keys()].flatMap((v) => (renamed.has(v) ? [renamed.get(v)!] : [])),
            );
            if (!bound.size) continue;
            for (const limit of limits) {
                const names = new Set(limit.names);
                const vars = new Set<number>();
                for (const v of limit.vars) {
                    const own = renamed.get(v);
                    if (own !== undefined) {
                        vars.add(own);
                        continue;
                    }
                    // A variable the type does not show: what it holds, and may yet be given.
                    const held = this.reaching(v);
                    for (const atom of this.value(v, held).keys())
                        if (typeof atom === 'string') names.add(atom);
                    for (const w of held.keys()) {
                        const other = renamed.get(w);
                        if (other !== undefined) vars.add(other);
                    }
                }
                for (const target of bound) {
                    // A bound that names the variable itself says nothing.
                    if (vars.has(target)) continue;
                    const entry = entries.get(target);
                    if (!entry) continue;
                    const moved: EffectLimit = {
                        names: [...names].sort(),
                        vars: [...vars],
                        loc: limit.loc,
                        ...(limit.parameter ? { parameter: true as const } : {}),
                    };
                    const same = (l: EffectLimit) =>
                        l.names.join() === moved.names.join() &&
                        l.vars.join() === moved.vars.join();
                    if (!entry.limits.some(same)) entry.limits.push(moved);
                }
            }
        }
        return { renamed, entries: [...entries.values()] };
    }
    /**
     * A copy of what a scheme says, over fresh variables. A bound is dropped from the
     * variables of `open`: those the type only hands out, which may grow in a use.
     */
    instantiate(
        entries: readonly EffectEntry[],
        open: ReadonlySet<number>,
        loc: number,
        /** A bound that a use keeps is on something that use supplies. */
        supplied: boolean,
    ): Map<number, number> {
        const fresh = new Map(entries.map((e) => [e.id, freshEffect()]));
        const at = (id: number) => fresh.get(id) ?? id;
        for (const entry of entries) {
            const id = at(entry.id);
            for (const name of entry.names) this.add(id, name, loc);
            for (const from of entry.includes) this.include(at(from), id, loc);
            if (!open.has(entry.id))
                for (const limit of entry.limits)
                    this.limit(id, {
                        ...limit,
                        vars: limit.vars.map(at),
                        ...(supplied ? { parameter: true as const } : {}),
                    });
        }
        return fresh;
    }
}

/**
 * What each arrow and lens of a scheme prints after `!`: names, and the variables a caller has a say
 * in. `given` are the arrows that are not only handed out, which a caller may supply.
 */
export function effectPrinter(
    entries: readonly EffectEntry[],
    given: ReadonlySet<number>,
    resolvedNames = false,
): (id: number) => string[] {
    const table = new Map(entries.map((e) => [e.id, e]));
    const identities = new Map<string, Set<string>>();
    for (const entry of entries)
        for (const id of [...entry.names, ...entry.limits.flatMap((l) => l.names)]) {
            const name = displayEffect(id);
            let group = identities.get(name);
            if (!group) identities.set(name, (group = new Set()));
            group.add(id);
        }
    const display = (id: string) =>
        resolvedNames ? id : displayEffect(id, (identities.get(displayEffect(id))?.size ?? 0) > 1);
    const letters = new Map<number, string>();
    const letter = (id: number) => {
        let found = letters.get(id);
        if (!found) {
            const n = letters.size;
            found = String.fromCharCode(101 + (n % 22)) + (n >= 22 ? Math.floor(n / 22) : '');
            letters.set(id, found);
        }
        return `...${found}`;
    };
    /** Whether `id` can never hold anything but what `of` does: a call of it adds nothing. */
    const within = (id: number, of: number, seen: Set<number>): boolean => {
        if (id === of || seen.has(id)) return true;
        seen.add(id);
        const entry = table.get(id);
        if (!entry || entry.names.length) return false;
        const all = (vars: readonly number[]) => vars.every((v) => within(v, of, seen));
        return (
            entry.limits.some((l) => !l.names.length && all(l.vars)) ||
            (!given.has(id) && all(entry.includes))
        );
    };
    // A signature's own variable may include those that can bring it nothing, such as a
    // callee limited to `![]`, and is still the one a caller fills.
    const source = (e: EffectEntry) =>
        given.has(e.id) && e.includes.every((v) => within(v, e.id, new Set()));
    return (id) => {
        const entry = table.get(id);
        if (!entry) return [];
        const names = new Set(entry.names);
        const variables = new Set<string>();
        /** What `e`, a variable a caller fills, may bring. */
        const brings = (e: EffectEntry, seen: Set<number>): void => {
            seen.add(e.id);
            if (!e.limits.length) {
                variables.add(letter(e.id));
                return;
            }
            const [first, ...rest] = e.limits;
            for (const name of first!.names)
                if (rest.every((l) => l.names.includes(name))) names.add(name);
            for (const v of first!.vars) {
                const other = table.get(v);
                if (!other || seen.has(v)) continue;
                if (source(other)) brings(other, seen);
            }
        };
        if (source(entry)) brings(entry, new Set());
        for (const from of entry.includes) {
            const other = table.get(from);
            if (other && source(other)) brings(other, new Set([id]));
        }
        return [...[...names].sort().map(display), ...variables];
    };
}

/** `!X`, `![X, Y]` or `![]`, from what `effectPrinter` gives. */
export function writeEffects(terms: readonly string[]): string {
    if (terms.length !== 1) return `![${terms.join(', ')}]`;
    return `!${terms[0]!.replace(/^\.\.\./, '')}`;
}

/** IDs remain semantic; names are derived only at presentation boundaries. */
export function displayEffect(id: string, qualified = false): string {
    const declaration = decodeDeclarationIdentity(id);
    if (!qualified && declaration?.sourceId.startsWith('package/laminar%3Acompatibility%3Av1/'))
        return declaration.path.at(-1)!;
    return declaration
        ? `${qualified ? declaration.sourceId + ':' : ''}${declaration.path.join('.')}`
        : id;
}

/** Stage 1 accepts declared IDs; operation binding verification is added in Stage 2. */
export const isResolvedEffect = (name: string): boolean => {
    const declaration = decodeDeclarationIdentity(name);
    return (
        isEffectName(name) ||
        !!(declaration?.sourceId.startsWith('package/') && declaration.path.length > 1)
    );
};
