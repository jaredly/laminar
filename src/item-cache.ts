// The item cache (docs/done/aggressive-caching.md, Phase 3): checked groups of top-level
// definitions, kept by what their check depends on, so that checking a file again re-does only
// what an edit could have changed.
//
// A host that lives across checks (the playground's checker worker) makes one `ItemCache` and
// passes `sessionOf(cache)` as the `session` option of every entry it calls. The checker sees it
// through `GroupMemo` (and lowering through `LoweringMemo`). Every unit, the root among them, is
// then checked group by group (`UnitItems`):
// a group's key is looked up, and on a hit the checker is left as checking the group would have
// left it, and on a miss the group is checked and, if that went without any diagnostic, stored.
// The cache is an optimization only: a hit reproduces what checking would have, and
// `test/item-cache.test.ts` compares the two over every example.
import type { Checker, GroupDelta } from './frontend/check.ts';
import type { AnalysisDefinition } from './frontend/elaborated.ts';
import { freezeTree, isElaboration } from './frontend/elaborated.ts';
import { markCanonical } from './frontend/canonical-elaboration.ts';
import {
    refId,
    itemKey,
    type ItemChecking,
    type ItemGraph,
    type ItemRef,
} from './frontend/item-graph.ts';
import type {
    CompileSession,
    GroupMemo,
    LoweringMemo,
    OptimizationMemo,
    ProjectMemo,
} from './cache-types.ts';
import { definitionInterfaceFingerprint } from './runtime/fingerprint.ts';
import {
    decodeItem,
    encodeItem,
    ItemCodecError,
    type CheckedItem,
    type EncodedItem,
} from './cache/item-codec.ts';
import { collectLayout, layoutRebase, rebaseValue } from './cache/item-layout.ts';
import type { CheckOptions, PlatformAuthority } from './check-options.ts';
import { stableHash } from './stable-hash.ts';
import { EmitCache } from './emit-cache.ts';
import { UnitIRCache } from './unit-cache.ts';
import { VerifiedUnits } from './typed-ir/verified-units.ts';
import { ParseMemo } from './parse-memo.ts';
import type { Parse } from './parse.ts';
import type { Scheme } from './frontend/types.ts';
import type { TypeDecl } from './frontend/ast.ts';

/**
 * A second tier behind the in-memory one: entries as the codec writes them, which a directory,
 * a prebuilt bundle or IndexedDB can hold. It is synchronous, since checking is; a host whose
 * storage is not fetches what it will need into one of these before it checks.
 */
export interface ItemBacking {
    get(key: string): EncodedItem | undefined;
    /** Called for every item the cache stores. */
    set(key: string, item: EncodedItem): void;
}

/** What a cache has done, for tests and benchmarks. */
export type ItemCacheStats = {
    /** Groups restored instead of checked. */
    hits: number;
    /** Groups looked up, not found, and checked. */
    misses: number;
    /** Groups stored after a check. */
    stores: number;
    /** Hits whose positions had to be moved to the current layout of the file. */
    rebased: number;
    /** Entries dropped to stay within `maxDefinitions`. */
    evictions: number;
};

export type ItemCacheOptions = {
    /**
     * Mixed into every key: the build of the compiler. In memory it never changes, but a store
     * that outlives the process must not serve what another compiler checked.
     */
    version?: string;
    /**
     * The most definitions kept in memory, counting a group with none as one. The least recently
     * used groups go first. An item is a few tens of kilobytes per definition, and every distinct
     * edit of a definition adds one, so a long-lived host needs the limit.
     */
    maxDefinitions?: number;
    backing?: ItemBacking;
    /** The most lowered, and the most optimized, units kept (`UnitIRCache`). */
    maxUnits?: number;
};

export const DEFAULT_MAX_DEFINITIONS = 4000;

/** Checked items by key, least recently used first. */
export class ItemCache {
    readonly version: string;
    readonly stats: ItemCacheStats = { hits: 0, misses: 0, stores: 0, rebased: 0, evictions: 0 };
    /** What lowering and optimizing make of the definitions this cache holds (Phase 4). */
    readonly units: UnitIRCache;
    /** What the backends make of the programs those make (Phase 5). */
    readonly emitted: EmitCache;
    /** The syntax of the texts that were checked. */
    readonly parses = new ParseMemo();
    /** The lowered units that were verified. */
    readonly verified = new VerifiedUnits();
    readonly #entries = new Map<string, CheckedItem>();
    readonly #maxDefinitions: number;
    #backing: ItemBacking | undefined;
    #recording: Set<string> | undefined;
    #weight = 0;

    constructor({ version = '', maxDefinitions, backing, maxUnits }: ItemCacheOptions = {}) {
        this.units = new UnitIRCache(maxUnits);
        this.emitted = new EmitCache();
        this.version = version;
        this.#maxDefinitions = maxDefinitions ?? DEFAULT_MAX_DEFINITIONS;
        this.#backing = backing;
    }

    /**
     * Replace the second tier. A host whose tiers are made after its cache (the playground's
     * worker learns of the prebuilt bundle once its index has loaded) installs them here.
     */
    setBacking(backing: ItemBacking | undefined): void {
        this.#backing = backing;
    }

    /**
     * Collect the key of every item looked up or stored while `run` runs: what a check read, so a
     * host can remember which items a document needs (the playground's persistent tier keeps
     * that list per document, to fetch the items before it checks the document again).
     */
    recordKeys<Result>(run: () => Result): { result: Result; keys: Set<string> } {
        const outer = this.#recording;
        const keys = new Set<string>();
        this.#recording = keys;
        try {
            return { result: run(), keys };
        } finally {
            this.#recording = outer;
            // A nested recording is part of the one around it.
            if (outer) for (const key of keys) outer.add(key);
        }
    }

    #project: { key: string; result: unknown; reads: ReadonlySet<string> } | undefined;

    /**
     * A `ProjectMemo` of one project. A reuse counts as reading every item the check read, so
     * that `recordKeys` reports what a consumer needs whether or not it was first to check.
     */
    readonly projects: ProjectMemo = {
        reuse: <Result>(
            key: string,
            check: () => Result,
            keep: (result: Result) => boolean,
        ): Result => {
            const held = this.#project;
            if (held?.key === key) {
                for (const read of held.reads) this.#recording?.add(read);
                return held.result as Result;
            }
            const { result, keys } = this.recordKeys(check);
            if (keep(result)) this.#project = { key, result, reads: keys };
            return result;
        },
    };

    /** The groups held in memory. */
    get size(): number {
        return this.#entries.size;
    }

    get(key: string): CheckedItem | undefined {
        this.#recording?.add(key);
        const found = this.#entries.get(key);
        if (found) {
            // Most recently used last.
            this.#entries.delete(key);
            this.#entries.set(key, found);
            return found;
        }
        let item: CheckedItem;
        try {
            const encoded = this.#backing?.get(key);
            const restored = encoded && decodeItem(encoded);
            if (!restored) return undefined;
            const { count: _count, definition: _one, definitions, ...rest } = restored;
            // Only canonical elaborations are ever stored.
            item = {
                ...rest,
                definitions: definitions().map((d) => (isElaboration(d) ? markCanonical(d) : d)),
            };
        } catch (error) {
            // An entry that is not one is no entry.
            if (error instanceof ItemCodecError) return undefined;
            throw error;
        }
        this.#remember(key, item);
        return item;
    }

    /** Keep `item` under `key`, and in the backing store too. */
    set(key: string, item: CheckedItem): void {
        this.#recording?.add(key);
        this.#remember(key, item);
        if (!this.#backing) return;
        let encoded: EncodedItem;
        try {
            encoded = encodeItem(item);
        } catch (error) {
            // Kept in memory only: a check must not fail because its item will not persist.
            if (error instanceof ItemCodecError) return;
            throw error;
        }
        this.#backing.set(key, encoded);
    }

    /** The items held in memory, with their keys, least recently used first. */
    entries(): IterableIterator<[string, CheckedItem]> {
        return this.#entries.entries();
    }

    clear(): void {
        this.#entries.clear();
        this.units.clear();
        this.emitted.clear();
        this.parses.clear();
        this.#project = undefined;
        this.#weight = 0;
    }

    #remember(key: string, item: CheckedItem): void {
        const previous = this.#entries.get(key);
        if (previous) this.#weight -= weight(previous);
        this.#entries.delete(key);
        this.#entries.set(key, item);
        this.#weight += weight(item);
        for (const [oldest, entry] of this.#entries) {
            // The group just stored stays, however large it is.
            if (this.#weight <= this.#maxDefinitions || oldest === key) break;
            this.#entries.delete(oldest);
            this.#weight -= weight(entry);
            this.stats.evictions++;
        }
    }
}

const weight = (item: CheckedItem): number => Math.max(1, item.definitions.length);

const stable = (_key: string, value: unknown): unknown =>
    value instanceof Map ? { map: [...value] } : value instanceof Set ? { set: [...value] } : value;
const stringify = (value: unknown): string => JSON.stringify(value, stable);

/**
 * `value` with the numbers that process-global counters made (the effect sets and the type
 * variables of the schemes a platform's service bindings carry) renamed in the order they are
 * met. Two checkers that built the same bindings after doing different work number them
 * differently, and a fingerprint with the raw numbers would key the same check differently in
 * each: a cache made by one (the precompiled playground items) would miss for the other.
 * The renaming keeps which variables are the same.
 */
export function withoutCounters(value: unknown): unknown {
    const names = new Map<number, number>();
    const rename = (id: number) => {
        if (!names.has(id)) names.set(id, names.size);
        return names.get(id)!;
    };
    const visit = (node: unknown): unknown => {
        if (!node || typeof node !== 'object') return node;
        if (Array.isArray(node)) return node.map(visit);
        if (node instanceof Map) return new Map([...node].map(([k, v]) => [k, visit(v)]));
        if (node instanceof Set) return new Set([...node].map(visit));
        const object = node as Record<string, unknown>;
        const out: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(object)) {
            if (typeof entry === 'number' && key === 'effects') out[key] = rename(entry);
            else if (
                typeof entry === 'number' &&
                (key === 'parameter' ||
                    (key === 'id' &&
                        (object.tag === 'meta' || object.tag === 'rigid' || 'includes' in object)))
            )
                out[key] = rename(entry);
            else if (
                Array.isArray(entry) &&
                entry.every((e) => typeof e === 'number') &&
                (key === 'quantified' ||
                    key === 'heldAcrossThrow' ||
                    key === 'each' ||
                    key === 'includes' ||
                    key === 'vars')
            )
                out[key] = entry.map(rename);
            else out[key] = visit(entry);
        }
        return out;
    };
    return visit(value);
}

const memo = new WeakMap<object, string>();
const remembered = (value: object, render: () => string): string => {
    let text = memo.get(value);
    if (text === undefined) memo.set(value, (text = render()));
    return text;
};

/**
 * Every option that can change what a unit checks to, other than the unit and what it imports.
 * Without these a hit can be wrong: `preparePlatformProject` checks twice, first with
 * provisional and then with validated service bindings, and those change the platform modules'
 * elaborations (found with `demo-net`, a platform with `runtime.slots`). The integer policy
 * determines how literals are read. `typeErrors` is left out: a group is kept only if it checked
 * without anything that deferring alone accepts (`Checker.leniencies`), so that both modes, the
 * playground's inspection and its editor among them, read the same items.
 *
 * Service bindings and the platform selection are immutable once built, so each object is
 * rendered once and remembered.
 */
export function optionsFingerprint(
    check: CheckOptions,
    authority: PlatformAuthority,
    graph: { ints: unknown },
): string {
    const { serviceBindings, selection, effectAliases } = authority;
    return stringify([
        authority.selected ?? null,
        check.published ?? null,
        graph.ints,
        serviceBindings
            ? remembered(serviceBindings, () => stringify(withoutCounters([...serviceBindings])))
            : null,
        selection
            ? remembered(selection, () =>
                  stringify(
                      withoutCounters([
                          selection.ownerId,
                          selection.authority,
                          [...selection.bindings],
                          selection.effectAliases ? [...selection.effectAliases] : null,
                      ]),
                  ),
              )
            : null,
        effectAliases ? [...effectAliases] : null,
    ]);
}

const entries = (table: ReadonlyMap<string, unknown>): [string, unknown][] =>
    [...table].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/**
 * The part of every key of a unit that is not one of its items: the cache's version, the
 * options (`optionsFingerprint`), which unit it is, and what its scope maps each name to. A
 * name that means another definition than before changes every key of the unit, so does a
 * constant or schema capability coming from an import.
 */
export function unitSalt(input: {
    version: string;
    options: string;
    sourceId: string;
    typeName: string | undefined;
    values: ReadonlyMap<string, string>;
    types: ReadonlyMap<string, string>;
    constants: ReadonlySet<string>;
    schemaImports: ReadonlyMap<string, string>;
}): string {
    return stableHash(
        stringify([
            input.version,
            input.options,
            input.sourceId,
            input.typeName ?? null,
            entries(input.values),
            entries(input.types),
            [...input.constants].sort(),
            entries(input.schemaImports),
        ]),
    );
}

/** The parts of a published scheme that the interface hash of its signature leaves out. */
const schemeExtras = (scheme: Scheme) => [
    scheme.loopedErrors ?? null,
    scheme.silenced ?? null,
    scheme.heldAcrossThrow ?? null,
];

/**
 * `cache` as the check layer sees it: checked groups by key, and the hand-off of a definition's
 * key to the lowering side.
 */
export function groupMemoOf(cache: ItemCache): GroupMemo {
    return {
        version: cache.version,
        stats: cache.stats,
        lookup: (key) => cache.get(key),
        store: (key, item) => cache.set(key, item),
        identify: (definition, key) => cache.units.identify(definition, key),
        derive: (from, to) => cache.units.derive(from, to),
    };
}

/**
 * `cache` as the `CompileSession` a host hands the pipeline through the `session` option: the
 * check layer's view, the lowering and optimization memos (both `UnitIRCache`), and the emitter's
 * `EmitCache`.
 */
export function sessionOf(cache: ItemCache): CompileSession {
    return {
        parse: cache.parses.parse,
        check: groupMemoOf(cache),
        verified: cache.verified,
        lowering: cache.units,
        optimization: cache.units,
        emit: cache.emitted,
    };
}

/**
 * The narrow views a session gives the module graph, the checker and the lowerer, from the `session` option of an
 * entry. Absent for a host with no cache.
 */
export function sessionMemos(session: CompileSession | undefined): {
    parse?: Parse;
    groupMemo?: GroupMemo;
    lowering?: LoweringMemo;
    optimization?: OptimizationMemo;
} {
    return session
        ? {
              parse: session.parse,
              groupMemo: session.check,
              lowering: session.lowering,
              optimization: session.optimization,
          }
        : {};
}

/**
 * The items of one file being checked against a cache. Groups are `begin`un in order, each
 * once, and then restored from the cache or checked and `store`d.
 */
export class UnitItems {
    readonly #keys: string[] = [];
    /** What each group has published, by `refId`; a definition not here publishes its group's key. */
    readonly #interfaces = new Map<string, string>();

    constructor(
        private readonly checking: ItemChecking,
        private readonly memo: GroupMemo,
        readonly graph: ItemGraph,
    ) {}

    #published(ref: ItemRef): string | undefined {
        const known = this.#interfaces.get(refId(ref));
        if (known !== undefined) return known;
        const group = this.graph.definedBy.get(refId(ref));
        return group === undefined ? undefined : this.#keys[group];
    }

    /** What a type is, as a definition that names it sees it. */
    #typeHash = (name: string): string | undefined =>
        this.#published({ kind: 'type', name }) ?? this.checking.external('type', name);

    /** Key the group at `position`, after the groups it uses. */
    begin(position: number): void {
        const group = this.graph.groups[position]!;
        this.#keys[position] = itemKey(
            group,
            this.checking.salt,
            (ref) => this.#published(ref),
            this.checking.external,
        );
    }

    /**
     * Tell the unit cache what each definition of a group is: the group's key, which of its
     * definitions, and the id it has (a test or top-level expression is renamed on a restore).
     * Where it is written is not part of that, as a lowered unit holds it apart.
     */
    #identify(position: number, definitions: readonly AnalysisDefinition[]): void {
        const base = this.#keys[position]!;
        definitions.forEach((definition, i) => {
            if (isElaboration(definition))
                this.memo.identify(definition, stableHash(`${base}\0${i}\0${definition.id}`));
        });
    }

    #layout(position: number): number[] {
        const { prepared, groups } = this.graph;
        return collectLayout(
            groups[position]!.members.flatMap(({ index }) => [
                prepared.items[index]!.item,
                prepared.items[index]!.pending,
            ]),
        );
    }

    /**
     * Leave `checker` as checking the group would, if the cache has it, moving what it holds to
     * where the group is written now. The definitions come back with the position of the item
     * each belongs to. Nothing is changed when this gives `undefined`.
     *
     * A top-level expression or test is elaborated under an identity made from its number or
     * its position (`Checker.useId`), so `use` says which it is, and where.
     */
    restore(
        position: number,
        checker: Checker,
        use?: { kind: 'expression' | 'test'; loc: number },
    ): [number, AnalysisDefinition][] | undefined {
        const { stats } = this.memo;
        const group = this.graph.groups[position]!;
        const key = this.#keys[position]!;
        const found = this.memo.lookup(key);
        if (!found) {
            stats.misses++;
            return undefined;
        }
        const layout = this.#layout(position);
        const rebase = layoutRebase(found.layout, layout);
        if (!rebase) {
            stats.misses++;
            return undefined;
        }
        const from = use && found.definitions[0]!.id;
        const to = use && checker.useId(use.kind, use.loc);
        const rename =
            from !== undefined && to !== undefined && from !== to
                ? (text: string) =>
                      text === from
                          ? to
                          : text.startsWith(`${from}/`)
                            ? `${to}${text.slice(from.length)}`
                            : text
                : undefined;
        const item: CheckedItem =
            rebase === 'same' && !rename
                ? found
                : {
                      definitions: rebaseValue(
                          found.definitions,
                          rebase === 'same' ? (n) => n : rebase,
                          rename,
                      ).map((d) =>
                          isElaboration(d) ? markCanonical(freezeTree(d)) : freezeTree(d),
                      ),
                      delta: rebaseValue(
                          found.delta,
                          rebase === 'same' ? (n) => n : rebase,
                          rename,
                      ),
                      published: found.published,
                      layout,
                  };
        const nodes =
            group.kind === 'types'
                ? group.members.map(({ index }) => this.graph.prepared.types.get(index)!.item)
                : [];
        if (!checker.restore(item.delta, nodes as TypeDecl[])) {
            stats.misses++;
            return undefined;
        }
        stats.hits++;
        if (item !== found) {
            if (rebase !== 'same') stats.rebased++;
            // Stored as it is now, so that the next check finds it where it is.
            this.memo.store(key, item);
        }
        for (const [ref, hash] of item.published) this.#interfaces.set(ref, hash);
        if (group.kind !== 'types') this.#identify(position, item.definitions);
        return group.kind === 'types'
            ? []
            : group.members.map(({ index }, i) => [index, item.definitions[i]!]);
    }

    /**
     * Keep a group that was just checked without any diagnostic. `results` are its definitions
     * by the position of their item, as checking returned them.
     */
    store(
        position: number,
        delta: GroupDelta,
        results: readonly (readonly [number, AnalysisDefinition])[],
    ): void {
        const group = this.graph.groups[position]!;
        const definitions = results.map(([, definition]) => definition);
        // A trap or a recovery is a diagnostic, and a diagnostic is never a cache entry.
        if (definitions.some((d) => !isElaboration(d) || d.traps?.length)) return;
        const published: [string, string][] = [];
        if (delta.kind === 'functions')
            group.members.forEach((member, i) => {
                if (member.defines?.kind !== 'value' || member.constant) return;
                const hash = definitionInterfaceFingerprint(definitions[i]!, this.#typeHash);
                if (hash === undefined) return;
                published.push([
                    refId(member.defines),
                    stableHash(JSON.stringify([hash, schemeExtras(delta.values[i]!.scheme)])),
                ]);
            });
        for (const [ref, hash] of published) this.#interfaces.set(ref, hash);
        const layout = this.#layout(position);
        this.memo.store(this.#keys[position]!, { definitions, delta, published, layout });
        this.#identify(position, definitions);
        this.memo.stats.stores++;
    }

    /** What every definition of the file publishes, by `refId`. */
    publishedInterfaces(): Map<string, string> {
        const all = new Map<string, string>();
        for (const group of this.graph.groups)
            for (const { defines } of group.members) {
                if (!defines) continue;
                const id = refId(defines);
                // A name defined twice is the first definition's.
                if (!all.has(id)) all.set(id, this.#published(defines)!);
            }
        return all;
    }
}
