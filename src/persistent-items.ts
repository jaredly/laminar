// The playground's persistent item tier (docs/plans/aggressive-caching.md, Phase 8): checked items
// kept in IndexedDB across page loads, in front of the prebuilt chunks. Browser-safe: it takes
// the database as a parameter, so a test injects a fake and the worker passes `indexedDB`.
//
// Checking is synchronous and IndexedDB is not, so (as `PrebuiltItemBacking` does for chunks)
// the tier reads from memory and a host fills that memory first. A tier remembers, per scope (the
// document a check was of), which items that check read: `prepare(scope)` fetches those, then the
// check finds them in `get`. Writes go the other way and never wait: `set` queues, and a timer
// writes the queue in one transaction. Nothing here ever throws into a check: a database that
// cannot be opened, a read or write that fails (quota, private browsing, a blocked upgrade) is
// no tier, or a tier that no longer writes.
import type { ItemBacking } from './item-cache.ts';
import type { EncodedItem } from './item-codec.ts';

/** The two tables of an item database. */
export type ItemTable = 'items' | 'manifests';

export type ItemWrite = { table: ItemTable; key: string; value: unknown };

/**
 * What the tier needs of a database: a keyed table of cloneable values, read, written (all the
 * writes of one call atomically) and listed. Any method may reject.
 */
export interface ItemDatabase {
    get(table: ItemTable, keys: readonly string[]): Promise<Map<string, unknown>>;
    put(writes: readonly ItemWrite[]): Promise<void>;
    keys(table: ItemTable): Promise<string[]>;
    delete(table: ItemTable, keys: readonly string[]): Promise<void>;
    close?(): void;
}

/** Asks its tiers in order; every item a check stores is offered to all of them. */
export class TieredItemBacking implements ItemBacking {
    readonly tiers: readonly ItemBacking[];

    constructor(tiers: readonly ItemBacking[]) {
        this.tiers = tiers;
    }

    get(key: string): EncodedItem | undefined {
        for (const tier of this.tiers) {
            try {
                const found = tier.get(key);
                if (found) return found;
            } catch {
                // A tier that fails is a tier that does not have it.
            }
        }
        return undefined;
    }

    set(key: string, item: EncodedItem): void {
        for (const tier of this.tiers) {
            try {
                tier.set(key, item);
            } catch {
                // A tier that cannot keep it does not stop the others.
            }
        }
    }
}

export type PersistentItemOptions = {
    /** More items than this in this compiler's generation and the generation is cleared. */
    maxEntries?: number;
    /** The most fetched items held for `get`; the earliest fetched go first. */
    maxWarm?: number;
    /** How long a queued write waits for more, in milliseconds. */
    flushDelayMs?: number;
};

export const DEFAULT_PERSISTENT_ENTRIES = 20_000;
export const DEFAULT_PERSISTENT_WARM = 3_000;

/**
 * Items in a database, under the key prefix of one compiler version. Opening drops every other
 * version's entries (in the background: the first check does not wait for it), so a database
 * holds one generation.
 */
export class PersistentItemBacking implements ItemBacking {
    readonly version: string;
    /** Settles once the other generations (and an over-full one) have been dropped. */
    readonly tidied: Promise<void>;
    readonly #database: ItemDatabase;
    readonly #prefix: string;
    readonly #maxEntries: number;
    readonly #maxWarm: number;
    readonly #flushDelayMs: number;
    /** Fetched items, for the synchronous `get`. */
    readonly #warm = new Map<string, EncodedItem>();
    /** Keys the database is known to hold, so they are not written again. */
    readonly #known = new Set<string>();
    readonly #pending = new Map<string, EncodedItem>();
    readonly #manifests = new Map<string, string[]>();
    /** Each scope's fetch, from when it began. */
    readonly #preparing = new Map<string, Promise<void>>();
    readonly #prepared = new Set<string>();
    #timer: ReturnType<typeof setTimeout> | undefined;
    #writing: Promise<void> = Promise.resolve();
    #writable = true;

    private constructor(
        version: string,
        database: ItemDatabase,
        { maxEntries, maxWarm, flushDelayMs }: PersistentItemOptions,
    ) {
        this.version = version;
        this.#database = database;
        this.#prefix = `${version}|`;
        this.#maxEntries = maxEntries ?? DEFAULT_PERSISTENT_ENTRIES;
        this.#maxWarm = maxWarm ?? DEFAULT_PERSISTENT_WARM;
        this.#flushDelayMs = flushDelayMs ?? 100;
        this.tidied = this.#tidy();
    }

    /** The tier over `database` for `version`, or `undefined` when the database cannot be had. */
    static async open(
        version: string,
        database: Promise<ItemDatabase> | ItemDatabase,
        options: PersistentItemOptions = {},
    ): Promise<PersistentItemBacking | undefined> {
        try {
            return new PersistentItemBacking(version, await database, options);
        } catch {
            return undefined;
        }
    }

    /** Whether writes still go to the database; one that fails stops them. */
    get writable(): boolean {
        return this.#writable;
    }

    get(key: string): EncodedItem | undefined {
        return this.#warm.get(key) ?? this.#pending.get(key);
    }

    /** Queue `item` to be written. It does not wait for the database, and never throws. */
    set(key: string, item: EncodedItem): void {
        if (!this.#writable || this.#known.has(key)) return;
        this.#pending.set(key, item);
        this.#schedule();
    }

    /** Whether `prepare(scope)` has run (and so asks nothing more of the database). */
    isPrepared(scope: string): boolean {
        return this.#prepared.has(scope);
    }

    /**
     * Fetch the items the last check of `scope` read, once per scope. Resolves when they are in
     * memory, or the database failed: it never rejects.
     */
    prepare(scope: string): Promise<void> {
        let fetching = this.#preparing.get(scope);
        if (!fetching) {
            fetching = this.#fetch(scope).then((fetched) => {
                if (fetched) this.#prepared.add(scope);
                // A fetch that failed may be tried again.
                else this.#preparing.delete(scope);
            });
            this.#preparing.set(scope, fetching);
        }
        return fetching;
    }

    /** Whether the fetch went through: `false` for a database that failed. */
    async #fetch(scope: string): Promise<boolean> {
        try {
            const manifest = (await this.#database.get('manifests', [this.#own(scope)])).get(
                this.#own(scope),
            );
            if (!Array.isArray(manifest)) return true;
            const keys = manifest.filter(
                (key): key is string =>
                    typeof key === 'string' && !this.#warm.has(key) && !this.#pending.has(key),
            );
            const found = await this.#database.get(
                'items',
                keys.map((key) => this.#own(key)),
            );
            for (const key of keys) {
                const item = found.get(this.#own(key));
                if (!isEncodedItem(item)) continue;
                this.#known.add(key);
                this.#warm.delete(key);
                this.#warm.set(key, item);
            }
            while (this.#warm.size > this.#maxWarm)
                this.#warm.delete(this.#warm.keys().next().value!);
            return true;
        } catch {
            // No database, no items: the check computes them.
            return false;
        }
    }

    /** Remember `keys` as what a check of `scope` read, to be fetched by the next `prepare`. */
    commit(scope: string, keys: Iterable<string>): void {
        if (!this.#writable) return;
        this.#manifests.set(scope, [...keys]);
        this.#schedule();
    }

    /** Write what is queued now. Resolves when it is written or has failed: never rejects. */
    flush(): Promise<void> {
        if (this.#timer !== undefined) clearTimeout(this.#timer);
        this.#timer = undefined;
        this.#writing = this.#writing.then(() => this.#write());
        return this.#writing;
    }

    #own(key: string): string {
        return this.#prefix + key;
    }

    #schedule(): void {
        if (this.#timer !== undefined) return;
        this.#timer = setTimeout(() => void this.flush(), this.#flushDelayMs);
    }

    async #write(): Promise<void> {
        if (!this.#writable) return;
        const items = [...this.#pending];
        const manifests = [...this.#manifests];
        this.#pending.clear();
        this.#manifests.clear();
        if (items.length === 0 && manifests.length === 0) return;
        const writes: ItemWrite[] = [
            ...items.map(([key, value]) => ({
                table: 'items' as const,
                key: this.#own(key),
                value,
            })),
            ...manifests.map(([scope, keys]) => ({
                table: 'manifests' as const,
                key: this.#own(scope),
                value: keys,
            })),
        ];
        try {
            await this.#database.put(writes);
            for (const [key] of items) this.#known.add(key);
        } catch {
            // Quota, private browsing or a closed database: stop trying, keep reading.
            this.#writable = false;
        }
    }

    /** Drop every other compiler's entries, and this one's if there are too many. */
    async #tidy(): Promise<void> {
        try {
            let own = 0;
            for (const table of ['items', 'manifests'] as const) {
                const keys = await this.#database.keys(table);
                const stale = keys.filter((key) => !key.startsWith(this.#prefix));
                if (stale.length) await this.#database.delete(table, stale);
                if (table === 'items') own = keys.length - stale.length;
            }
            if (own > this.#maxEntries) {
                for (const table of ['items', 'manifests'] as const) {
                    const keys = await this.#database.keys(table);
                    await this.#database.delete(table, keys);
                }
                this.#known.clear();
            }
        } catch {
            // Tidying is best effort.
        }
    }
}

const isEncodedItem = (value: unknown): value is EncodedItem =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as EncodedItem).header === 'string' &&
    Array.isArray((value as EncodedItem).definitions);

// --- IndexedDB ---------------------------------------------------------------------------------
// The part of the IndexedDB API used below, so that this file needs no DOM types and a test can
// supply a small implementation of it.

type IdbRequest<Result = unknown> = {
    result: Result;
    error: unknown;
    onsuccess: ((event: unknown) => void) | null;
    onerror: ((event: unknown) => void) | null;
};

type IdbStore = {
    get(key: string): IdbRequest;
    put(value: unknown, key: string): IdbRequest;
    delete(key: string): IdbRequest;
    getAllKeys(): IdbRequest<unknown[]>;
};

type IdbTransaction = {
    objectStore(name: string): IdbStore;
    oncomplete: ((event: unknown) => void) | null;
    onerror: ((event: unknown) => void) | null;
    onabort: ((event: unknown) => void) | null;
    error: unknown;
    abort(): void;
};

type IdbDatabase = {
    objectStoreNames: { contains(name: string): boolean };
    createObjectStore(name: string): unknown;
    transaction(names: string | string[], mode: 'readonly' | 'readwrite'): IdbTransaction;
    close(): void;
    onversionchange: ((event: unknown) => void) | null;
};

type IdbOpenRequest = IdbRequest<IdbDatabase> & {
    onupgradeneeded: ((event: unknown) => void) | null;
    onblocked: ((event: unknown) => void) | null;
};

/** What `indexedDB` is, as far as this file goes. */
export type IndexedDbFactory = { open(name: string, version?: number): IdbOpenRequest };

export const ITEM_DATABASE_NAME = 'laminar-items';

/**
 * Open (creating if need be) the item database in `factory`. Rejects when it cannot be opened,
 * which includes a blocked upgrade, so a caller that treats that as no database never hangs.
 */
export function openIndexedItemDatabase(
    factory: IndexedDbFactory,
    name = ITEM_DATABASE_NAME,
): Promise<ItemDatabase> {
    return new Promise((resolve, reject) => {
        let request: IdbOpenRequest;
        try {
            request = factory.open(name, 1);
        } catch (error) {
            reject(error);
            return;
        }
        request.onupgradeneeded = () => {
            const db = request.result;
            for (const table of ['items', 'manifests'])
                if (!db.objectStoreNames.contains(table)) db.createObjectStore(table);
        };
        request.onblocked = () => reject(new Error('the item database is blocked'));
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const db = request.result;
            // Let a newer page upgrade the database rather than block it.
            db.onversionchange = () => db.close();
            resolve(indexedItemDatabase(db));
        };
    });
}

/** Run `work` in one transaction over `tables`; resolve with its result when it commits. */
function transact<Result>(
    db: IdbDatabase,
    tables: ItemTable[],
    mode: 'readonly' | 'readwrite',
    work: (store: (table: ItemTable) => IdbStore, done: (result: Result) => void) => void,
): Promise<Result> {
    return new Promise((resolve, reject) => {
        let result: Result;
        try {
            const tx = db.transaction(tables, mode);
            tx.oncomplete = () => resolve(result);
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error ?? new Error('the transaction was aborted'));
            try {
                work(
                    (table) => tx.objectStore(table),
                    (value) => {
                        result = value;
                    },
                );
            } catch (error) {
                // A value that cannot be cloned throws here; nothing of the transaction commits.
                try {
                    tx.abort();
                } catch {
                    // Already finished.
                }
                reject(error);
            }
        } catch (error) {
            reject(error);
        }
    });
}

function indexedItemDatabase(db: IdbDatabase): ItemDatabase {
    return {
        get: (table, keys) =>
            transact<Map<string, unknown>>(db, [table], 'readonly', (store, done) => {
                const found = new Map<string, unknown>();
                const objects = store(table);
                for (const key of keys) {
                    const request = objects.get(key);
                    request.onsuccess = () => {
                        if (request.result !== undefined) found.set(key, request.result);
                    };
                }
                done(found);
            }),
        put: (writes) =>
            transact<void>(db, ['items', 'manifests'], 'readwrite', (store) => {
                for (const { table, key, value } of writes) store(table).put(value, key);
            }),
        keys: (table) =>
            transact<string[]>(db, [table], 'readonly', (store, done) => {
                const request = store(table).getAllKeys();
                request.onsuccess = () =>
                    done(request.result.filter((key): key is string => typeof key === 'string'));
            }),
        delete: (table, keys) =>
            transact<void>(db, [table], 'readwrite', (store) => {
                for (const key of keys) store(table).delete(key);
            }),
        close: () => db.close(),
    };
}
