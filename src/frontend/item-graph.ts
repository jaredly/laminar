// The items of one file as a cache would see them: the groups they are checked in, what each
// group uses, and a key for each that changes exactly when its own check could come out
// differently (docs/done/aggressive-caching.md, Phase 1). Only names are read: nothing here
// is checked, so a key can be had before the item is, and a group is looked up by it.
//
// A group is a strongly connected component of the file's definitions (a type or a function),
// or one expression or test on its own. A key is the hash of
//
//   - the group's items, normalized: the tree without offsets, so that whitespace and comments
//     between items, and moving an item, leave it alone;
//   - what each definition it uses outside the group now publishes (its interface hash), so a
//     callee whose body changes but whose interface does not stops the change at the callee;
//   - the same for the names it uses that this file does not define, as the caller says;
//   - a salt for everything else that can change a check: options and compiler version.
//
// The tree is the one after `prepareFile`, so an `impl` is its members, a constant is a
// function, and a `derive` is whatever it generated: each keys like what was written by hand.
import { ITEM_CODEC_VERSION } from '../cache/item-codec.ts';
import { stableHash } from '../stable-hash.ts';
import {
    checkingOrder,
    type ExternalNames,
    type Prepared,
    type PreparedItem,
} from './dependencies.ts';

/**
 * Mixed into every key; change it when the way keys are made changes. The codec's version is
 * mixed in beside it, so an entry written in another format is never found.
 */
export const ITEM_KEY_VERSION = 2;

/** A definition of the file: a function (or constant) is a value, a type is a type. */
export type ItemRef = { kind: 'value' | 'type'; name: string };
export const refId = (ref: ItemRef): string => `${ref.kind}:${ref.name}`;

/** One item of a group. */
export type ItemMember = {
    /** Its position among `prepared.items`. */
    index: number;
    /** What it defines; an expression or test defines nothing. */
    defines?: ItemRef;
    /** The hash of its normalized tree, and of the signature written for it. */
    digest: string;
    /**
     * A constant, whose value is data its users may read at their own check, so its interface
     * is all of it: a constant publishes its group's key.
     */
    constant?: true;
};

export type ItemGroup = {
    /** Its position in `ItemGraph.groups`, which puts each group after those it uses. */
    id: number;
    kind: 'types' | 'functions' | 'use';
    /** In source order. */
    members: ItemMember[];
    /** The definitions of this file, outside the group, that it uses; sorted by id. */
    uses: { ref: ItemRef; group: number }[];
    /** The groups of `uses`, sorted. */
    needs: number[];
    /** What it uses that the file does not define; the union over its members. */
    external: ExternalNames;
};

export type ItemGraph = {
    prepared: Prepared;
    /** Each group after the ones it uses: types, then functions, then expressions and tests. */
    groups: ItemGroup[];
    /** The group that defines each definition, by `refId`. */
    definedBy: ReadonlyMap<string, number>;
};

/**
 * The text a tree is hashed as: keys in order, and without the offsets that say where it was
 * written. Two trees that differ only in whitespace, comments or position are the same text.
 */
export function normalizedText(tree: unknown): string {
    return JSON.stringify(tree, (key, value: unknown) => {
        if (key === 'loc' || key === 'end') return undefined;
        if (value instanceof Map) return { map: [...value] };
        if (value instanceof Set) return { set: [...value] };
        if (value && typeof value === 'object' && !Array.isArray(value))
            return Object.fromEntries(
                Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
            );
        return value;
    });
}

const merge = (all: readonly ExternalNames[]): ExternalNames => {
    const union = (pick: (names: ExternalNames) => string[]) =>
        [...new Set(all.flatMap(pick))].sort();
    return {
        values: union((n) => n.values),
        types: union((n) => n.types),
        methods: union((n) => n.methods),
    };
};

/** The graph of a prepared file. */
export function buildItemGraph(prepared: Prepared): ItemGraph {
    const units = checkingOrder(prepared);
    const groupOf = new Map<number, number>();
    units.forEach((unit, id) => unit.indices.forEach((index) => groupOf.set(index, id)));
    const digest = (entry: PreparedItem | undefined, tree: unknown): string =>
        stableHash(normalizedText([tree, entry?.pending]));
    /** The definition an item index stands for, if it is one. */
    const refOf = (index: number): ItemRef | undefined => {
        const type = prepared.types.get(index);
        if (type) return { kind: 'type', name: type.name };
        const fn = prepared.functions.get(index);
        return fn && { kind: 'value', name: fn.name };
    };
    const itemAt = (index: number) => prepared.items[index];
    const groups = units.map((unit, id): ItemGroup => {
        const members: ItemMember[] = [];
        const external: ExternalNames[] = [];
        for (const index of unit.indices) {
            const defines = refOf(index);
            const node =
                prepared.types.get(index) ??
                prepared.functions.get(index) ??
                prepared.uses.get(index)!;
            external.push(node.external);
            members.push({
                index,
                ...(defines ? { defines } : {}),
                ...(prepared.functions.get(index)?.item.constant
                    ? { constant: true as const }
                    : {}),
                digest: digest(itemAt(index), itemAt(index)!.item),
            });
        }
        const uses = new Map<string, { ref: ItemRef; group: number }>();
        for (const index of unit.needs) {
            const group = groupOf.get(index);
            const ref = refOf(index);
            if (group === undefined || group === id || !ref) continue;
            uses.set(refId(ref), { ref, group });
        }
        const used = [...uses.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return {
            id,
            kind: unit.kind,
            members,
            uses: used.map(([, use]) => use),
            needs: [...new Set(used.map(([, use]) => use.group))].sort((a, b) => a - b),
            external: merge(external),
        };
    });
    const definedBy = new Map<string, number>();
    for (const group of groups)
        for (const { defines } of group.members)
            if (defines && !definedBy.has(refId(defines))) definedBy.set(refId(defines), group.id);
    return { prepared, groups, definedBy };
}

/**
 * What the file's names that it does not define publish: a hash for a definition, or for a
 * `method`, for every member of that name taken together. Names no one defines (the prelude,
 * type variables) have none and take no part in a key.
 */
export type ExternalInterfaces = (
    kind: 'value' | 'type' | 'method',
    name: string,
) => string | undefined;

/** What `analyze` is given to check one unit group by group: the salt and what imports publish. */
export type ItemChecking = {
    /** The unit's salt: the version, options, unit and what its scope holds; see `unitSalt`. */
    salt: string;
    /** What the units checked before this one publish. */
    external: ExternalInterfaces;
};

/**
 * The key of a group, given what the definitions it uses publish. Every local one must be
 * known: a group is keyed after the ones it uses.
 */
export function itemKey(
    group: ItemGroup,
    salt: string,
    published: (ref: ItemRef) => string | undefined,
    external: ExternalInterfaces = () => undefined,
): string {
    const local = group.uses.map(({ ref }) => {
        const hash = published(ref);
        if (hash === undefined) throw new Error(`No interface for ${refId(ref)} when keying`);
        return [refId(ref), hash];
    });
    const outside = (kind: 'value' | 'type' | 'method', names: readonly string[]) =>
        names.flatMap((name) => {
            const hash = external(kind, name);
            return hash === undefined ? [] : [[kind, name, hash]];
        });
    return stableHash(
        JSON.stringify([
            ITEM_KEY_VERSION,
            ITEM_CODEC_VERSION,
            salt,
            group.kind,
            group.members.map((m) => m.digest),
            local,
            outside('value', group.external.values),
            outside('type', group.external.types),
            outside('method', group.external.methods),
        ]),
    );
}

/**
 * What a group publishes once it is checked, by `refId`, for each definition it has a hash for.
 * `lookup` is what the groups before it and the file's imports publish. A definition left out
 * publishes the group's own key: nothing is cut off, which is always safe.
 */
export type Publish = (
    group: ItemGroup,
    key: string,
    lookup: (ref: ItemRef) => string | undefined,
) => ReadonlyMap<string, string> | undefined;

export type KeyedItemGraph = {
    /** Each group's key, by `ItemGroup.id`. */
    keys: string[];
    /** What every definition published, by `refId`. */
    interfaces: ReadonlyMap<string, string>;
};

/**
 * Key every group in order. `publish` stands for checking a group, or restoring it by its key,
 * and saying what it defines; without it every definition publishes its group's key.
 */
export function keyItemGraph(
    graph: ItemGraph,
    options: { salt: string; external?: ExternalInterfaces; publish?: Publish },
): KeyedItemGraph {
    const { salt, external = () => undefined, publish } = options;
    const interfaces = new Map<string, string>();
    const lookup = (ref: ItemRef): string | undefined =>
        interfaces.get(refId(ref)) ??
        (ref.kind === 'type' ? external('type', ref.name) : undefined);
    const keys: string[] = [];
    for (const group of graph.groups) {
        const key = itemKey(group, salt, (ref) => interfaces.get(refId(ref)), external);
        keys.push(key);
        const published = publish?.(group, key, lookup);
        for (const { defines } of group.members) {
            if (!defines) continue;
            const id = refId(defines);
            // A name defined twice is the first definition's.
            if (!interfaces.has(id)) interfaces.set(id, published?.get(id) ?? key);
        }
    }
    return { keys, interfaces };
}
