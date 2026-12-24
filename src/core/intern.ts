// Hash-consing of semantic types: equal types are one frozen object, so comparing two usually
// takes one `===`, a copy of the IR stops at a type, and what is worked out from a type is kept
// with it.
//
// "Equal" is equal in every property, including effects, modes and replaceability, which
// `typeKey` ignores. A property that is `undefined` is one that is absent. An interned type is an
// ordinary `SemanticType`; what is known of it is held beside it, so nothing it is written into
// says that it was interned.
//
// The same object means the same type. Different objects may still be equal: a type built by hand
// is not interned, and the table forgets (`LIMIT`), so compare by identity first and
// structurally after. Solver types (`Ty`) never enter the table.
import type { SemanticEffects, SemanticFlow, SemanticType } from './semantic.ts';

type Interned = SemanticType | SemanticFlow | SemanticEffects;

/**
 * How many types a generation of the table holds. When the young generation is full it becomes
 * the old one, and what the old one had that was not asked for since is let go. So a process that
 * lives long holds at most twice this many types that it does not use; those it uses are held by
 * whatever uses them. The largest example has some 8,000 distinct types.
 */
const LIMIT = 1 << 15;
let young = new Map<string, Interned>();
let old = new Map<string, Interned>();

/** What is known of an interned type. An id is never used again, so a key made of ids stays true. */
type Facts = {
    readonly id: number;
    key?: string;
    /** The same type without what anything performs, once asked for. */
    bare?: Interned;
};
const facts = new WeakMap<object, Facts>();
let nextId = 0;

/** How many types the table holds. */
export const internedCount = (): number => young.size + old.size;

/** Whether `value` is a type this table made: it is frozen, and nothing in it needs a copy. */
export const isInterned = (value: object): boolean => facts.has(value);

function enter<T extends Interned>(key: string, make: () => T): T {
    let found = young.get(key);
    if (found) return found as T;
    found = old.get(key);
    if (!found) {
        const made = make();
        Object.freeze(made);
        facts.set(made, { id: nextId++ });
        found = made;
    }
    if (young.size >= LIMIT) {
        old = young;
        young = new Map();
    }
    young.set(key, found);
    return found as T;
}

const idOf = (value: Interned | undefined): number | '' => (value ? facts.get(value)!.id : '');
/** Names in a key, with their lengths, so that no two lists of them read the same. */
const text = (name: string): string => `${name.length}:${name}`;
const texts = (names: readonly string[]): string => names.map(text).join('');

/**
 * Interns types, going through each object it is given once however often it occurs. With
 * `erase`, leaves out every effect set.
 */
class Interner {
    /** Whether an effect set was left out. */
    erased = false;
    /** What each object that was not interned became. */
    private readonly made = new Map<object, Interned>();

    constructor(private readonly erase = false) {}

    private known<T extends Interned>(from: T): T | undefined {
        const interned = facts.get(from);
        if (!interned) return this.made.get(from) as T | undefined;
        if (!this.erase) return from;
        if (interned.bare && interned.bare !== from) this.erased = true;
        return interned.bare as T | undefined;
    }
    private remember<T extends Interned>(from: T, to: Interned): T {
        const interned = facts.get(from);
        if (interned) interned.bare = to;
        else this.made.set(from, to);
        return to as T;
    }

    private named(list: readonly { name: string; type: SemanticType }[]) {
        let changed = '';
        const entries = list.map((e) => {
            const type = this.type(e.type);
            changed += `${text(e.name)}${idOf(type)};`;
            return { name: e.name, type };
        });
        return {
            key: changed,
            entries: () => Object.freeze(entries.map((e) => Object.freeze(e))) as typeof entries,
        };
    }

    type(t: SemanticType): SemanticType {
        const known = this.known(t);
        if (known) return known;
        switch (t.tag) {
            case 'variable':
                return this.remember(
                    t,
                    enter(`v${t.rigid ? 1 : 0}${t.id}`, () => ({
                        tag: 'variable',
                        id: t.id,
                        rigid: t.rigid,
                    })),
                );
            case 'con': {
                const args = t.args.map((a) => this.type(a));
                return this.remember(
                    t,
                    enter(`c${args.map(idOf).join()}|${t.name}`, () => ({
                        tag: 'con',
                        name: t.name,
                        args: Object.freeze(args) as SemanticType[],
                    })),
                );
            }
            case 'tuple': {
                const items = t.items.map((a) => this.type(a));
                return this.remember(
                    t,
                    enter(`t${items.map(idOf).join()}`, () => ({
                        tag: 'tuple',
                        items: Object.freeze(items) as SemanticType[],
                    })),
                );
            }
            case 'record': {
                const { key, entries } = this.named(t.fields);
                const rest = t.rest && this.type(t.rest);
                return this.remember(
                    t,
                    enter(`r${idOf(rest)}|${key}`, () => ({
                        tag: 'record',
                        fields: entries(),
                        ...(rest ? { rest } : {}),
                    })),
                );
            }
            case 'needs': {
                const { key, entries } = this.named(t.entries);
                const rest = t.rest && this.type(t.rest);
                return this.remember(
                    t,
                    enter(`n${idOf(rest)}|${key}`, () => ({
                        tag: 'needs',
                        entries: entries(),
                        ...(rest ? { rest } : {}),
                    })),
                );
            }
            case 'union': {
                const row = this.type(t.row);
                return this.remember(
                    t,
                    enter(`u${idOf(row)}`, () => ({ tag: 'union', row })),
                );
            }
            case 'fn': {
                const args = t.args.map((a) => this.flow(a));
                const result = this.flow(t.result);
                const needs = t.needs && this.type(t.needs);
                const throws = t.throws && this.type(t.throws);
                const effects = this.effects(t.effects);
                return this.remember(
                    t,
                    enter(
                        `f${args.map(idOf).join()}|${idOf(result)}|${t.capture ?? ''}|${idOf(needs)}|${idOf(throws)}|${idOf(effects)}`,
                        () => ({
                            tag: 'fn',
                            args: Object.freeze(args) as SemanticFlow[],
                            result,
                            ...(t.capture ? { capture: t.capture } : {}),
                            ...(needs ? { needs } : {}),
                            ...(throws ? { throws } : {}),
                            ...(effects ? { effects } : {}),
                        }),
                    ),
                );
            }
        }
    }

    flow(f: SemanticFlow): SemanticFlow {
        const known = this.known(f);
        if (known) return known;
        if (f.tag === 'plain') {
            const value = this.type(f.value);
            return this.remember(
                f,
                enter(`p${idOf(value)}${f.mode ?? ''}`, () => ({
                    tag: 'plain',
                    value,
                    ...(f.mode ? { mode: f.mode } : {}),
                })),
            );
        }
        const read = this.type(f.read);
        const write = this.type(f.write);
        const replaceability = f.replaceability && this.type(f.replaceability);
        const effects = this.effects(f.effects);
        return this.remember(
            f,
            enter(
                `l${idOf(read)}|${idOf(write)}|${f.replaceable === false ? '!' : ''}|${idOf(replaceability)}|${f.lensMode ?? ''}|${idOf(effects)}`,
                () => ({
                    tag: 'flow',
                    read,
                    write,
                    ...(f.replaceable === false ? { replaceable: false as const } : {}),
                    ...(replaceability ? { replaceability } : {}),
                    ...(f.lensMode ? { lensMode: f.lensMode } : {}),
                    ...(effects ? { effects } : {}),
                }),
            ),
        );
    }

    effects(e: SemanticEffects): SemanticEffects;
    effects(e: SemanticEffects | undefined): SemanticEffects | undefined;
    effects(e: SemanticEffects | undefined): SemanticEffects | undefined {
        if (!e) return undefined;
        if (this.erase) {
            this.erased = true;
            return undefined;
        }
        const known = this.known(e);
        if (known) return known;
        const limits = e.limits?.map((l) => `${texts(l.names)}/${texts(l.vars)}`).join('&');
        const key = `e${text(e.id)}|${texts(e.names)}|${texts(e.includes)}|${limits ?? '-'}`;
        const list = (names: readonly string[]) => Object.freeze([...names]) as string[];
        return this.remember(
            e,
            enter(key, () => ({
                id: e.id,
                names: list(e.names),
                includes: list(e.includes),
                ...(e.limits
                    ? {
                          limits: Object.freeze(
                              e.limits.map((l) =>
                                  Object.freeze({ names: list(l.names), vars: list(l.vars) }),
                              ),
                          ) as { names: string[]; vars: string[] }[],
                      }
                    : {}),
            })),
        );
    }

    /** A frozen copy of plain data whose types are interned. A runtime authority is kept whole. */
    detach(value: unknown): unknown {
        if (!value || typeof value !== 'object') return value;
        if (Array.isArray(value)) {
            const items: unknown[] = new Array(value.length);
            for (let i = 0; i < value.length; i++) items[i] = this.detach(value[i]);
            return Object.freeze(items);
        }
        // A literal has a `kind`, and may have the name of a constructor as its `tag`.
        switch ('kind' in value ? undefined : (value as { tag?: unknown }).tag) {
            case 'variable':
            case 'con':
            case 'tuple':
            case 'record':
            case 'union':
            case 'fn':
            case 'needs':
                return this.type(value as SemanticType);
            case 'plain':
            case 'flow':
                return this.flow(value as SemanticFlow);
        }
        const fields: Record<string, unknown> = {};
        for (const key of Object.keys(value)) {
            const child = (value as Record<string, unknown>)[key];
            if (this.erase && key === 'effects' && isEffects(child)) this.erased = true;
            else if (key === 'runtimeAuthority') fields[key] = detachInterned(child);
            else if (key === 'constants' && Array.isArray(child))
                fields[key] = Object.freeze(child.map((entry) => this.constant(entry)));
            else fields[key] = this.detach(child);
        }
        return Object.freeze(fields);
    }

    /** An entry of a program's constants, whose value is data with tags of its own. */
    private constant(entry: { value: unknown }): unknown {
        const { value, ...rest } = entry;
        const typed = this.detach(rest) as object;
        return Object.freeze({ ...entry, ...typed, value: freezePlain(structuredClone(value)) });
    }
}

function freezePlain<T>(value: T): T {
    if (value && typeof value === 'object') {
        Object.values(value).forEach(freezePlain);
        Object.freeze(value);
    }
    return value;
}

const isEffects = (value: unknown): boolean =>
    !!value && typeof value === 'object' && Array.isArray((value as SemanticEffects).includes);

/** The one object for the type `type` is. */
export const internType = (type: SemanticType): SemanticType =>
    facts.has(type) ? type : new Interner().type(type);

/** `internType`, for a flow or an effect set as well. */
export function internNode(value: Interned): Interned {
    const interner = new Interner();
    if (!('tag' in value)) return interner.effects(value);
    return value.tag === 'plain' || value.tag === 'flow'
        ? interner.flow(value)
        : interner.type(value);
}

/**
 * `rewrite`, done once for each interned object it is given, whose result is interned too. Only
 * for as long as everything else the result depends on stays the same.
 */
export function oncePerType(rewrite: (value: object) => unknown): (value: object) => unknown {
    const made = new Map<object, Interned>();
    return (value) => {
        if (!facts.has(value)) return rewrite(value);
        let result = made.get(value);
        if (!result) made.set(value, (result = internNode(rewrite(value) as Interned)));
        return result;
    };
}

/**
 * A frozen copy of the plain data `value` (an elaboration, IR or a part of one), in which every
 * type is interned. An object with a type's `tag` is a type, except in the values of literals and
 * of a program's `constants`.
 */
export const detachInterned = <T>(value: T): T => new Interner().detach(value) as T;

/**
 * `detachInterned`, leaving out every effect set, and whether there was one. Effects change
 * nothing about a compiled program, so nothing from specialization onwards may tell types apart
 * by them. What the program's runtime authority says is not touched.
 */
export function detachWithoutEffects<T>(value: T): { value: T; erased: boolean } {
    const interner = new Interner(true);
    return { value: interner.detach(value) as T, erased: interner.erased };
}

/** `key(type)`, worked out once if `type` is interned. */
export function keyOnce(type: SemanticType, key: (type: SemanticType) => string): string {
    const known = facts.get(type);
    return known ? (known.key ??= key(type)) : key(type);
}
