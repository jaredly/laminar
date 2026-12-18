// A small in-memory IndexedDB, with the part of the API `src/cache/persistent-items.ts` uses: databases
// with object stores of out-of-line keys, transactions that commit or abort as a whole, and
// requests that answer asynchronously. It can be told to fail the way a browser does (a denied
// open, a quota error on a write, a read that errors), and it records what was asked.
import type { IndexedDbFactory } from '../src/cache/persistent-items.ts';

export type FakeFailures = {
    /** `open` fails (private browsing in some browsers). */
    open?: boolean;
    /** `open` is blocked (another page holds an older version). */
    blocked?: boolean;
    /** Every write transaction aborts with a quota error. */
    quota?: boolean;
    /** A write throws synchronously, as a value that cannot be cloned does. */
    clone?: boolean;
    /** Every read errors. */
    read?: boolean;
};

type Callback = ((event: unknown) => void) | null;

export function fakeIndexedDb(failures: FakeFailures = {}) {
    /** database name -> store name -> key -> value */
    const databases = new Map<string, Map<string, Map<string, unknown>>>();
    const log: string[] = [];

    const request = (run: () => unknown) => {
        const made = {
            result: undefined as unknown,
            error: null as unknown,
            onsuccess: null as Callback,
            onerror: null as Callback,
        };
        queueMicrotask(() => {
            made.result = run();
            made.onsuccess?.({});
        });
        return made;
    };

    const factory = {
        open(name: string, version?: number) {
            log.push(`open ${name} ${version}`);
            const opening = {
                result: undefined as unknown,
                error: null as unknown,
                onsuccess: null as Callback,
                onerror: null as Callback,
                onupgradeneeded: null as Callback,
                onblocked: null as Callback,
            };
            setTimeout(() => {
                if (failures.blocked) {
                    opening.onblocked?.({});
                    return;
                }
                if (failures.open) {
                    opening.error = new Error('the database may not be opened');
                    opening.onerror?.({});
                    return;
                }
                let data = databases.get(name);
                const fresh = data === undefined;
                if (!data) databases.set(name, (data = new Map()));
                const stores = data;
                opening.result = {
                    objectStoreNames: { contains: (store: string) => stores.has(store) },
                    createObjectStore: (store: string) => stores.set(store, new Map()),
                    close: () => {},
                    onversionchange: null,
                    transaction(names: string | string[], mode: 'readonly' | 'readwrite') {
                        const tables = [names].flat();
                        // Writes are staged and replace the stores only when the transaction commits.
                        const staged = new Map(
                            tables.map((table) => [table, new Map(stores.get(table))]),
                        );
                        let finished = false;
                        const tx = {
                            oncomplete: null as Callback,
                            onerror: null as Callback,
                            onabort: null as Callback,
                            error: null as unknown,
                            abort: () => abort(new Error('aborted')),
                            objectStore: (table: string) => store(table),
                        };
                        const abort = (error: unknown) => {
                            if (finished) return;
                            finished = true;
                            tx.error = error;
                            setTimeout(() => tx.onabort?.({}), 0);
                        };
                        const table = (store: string) => {
                            const found = staged.get(store);
                            if (!found) throw new Error(`no store ${store} in this transaction`);
                            return found;
                        };
                        const store = (storeName: string) => ({
                            get: (key: string) =>
                                request(() => {
                                    log.push(`get ${storeName}`);
                                    if (failures.read) abort(new Error('the read failed'));
                                    return table(storeName).get(key);
                                }),
                            getAllKeys: () =>
                                request(() => {
                                    log.push(`keys ${storeName}`);
                                    if (failures.read) abort(new Error('the read failed'));
                                    return [...table(storeName).keys()];
                                }),
                            put: (value: unknown, key: string) => {
                                if (mode === 'readonly') throw new Error('a read-only transaction');
                                if (failures.clone) throw new Error('DataCloneError');
                                const cloned = structuredClone(value);
                                return request(() => {
                                    log.push(`put ${storeName}`);
                                    if (failures.quota) {
                                        abort(new Error('QuotaExceededError'));
                                        return undefined;
                                    }
                                    table(storeName).set(key, cloned);
                                    return key;
                                });
                            },
                            delete: (key: string) =>
                                request(() => {
                                    log.push(`delete ${storeName}`);
                                    table(storeName).delete(key);
                                    return undefined;
                                }),
                        });
                        setTimeout(() => {
                            if (finished) return;
                            finished = true;
                            if (mode === 'readwrite')
                                for (const [store, contents] of staged) stores.set(store, contents);
                            tx.oncomplete?.({});
                        }, 0);
                        return tx;
                    },
                };
                if (fresh) opening.onupgradeneeded?.({});
                opening.onsuccess?.({});
            }, 0);
            return opening;
        },
    };

    return {
        factory: factory as unknown as IndexedDbFactory,
        /** What the database `name` holds, store by store (a copy). */
        contents: (name = 'laminar-items') =>
            Object.fromEntries(
                [...(databases.get(name) ?? [])].map(([store, entries]) => [
                    store,
                    Object.fromEntries(entries),
                ]),
            ) as Record<string, Record<string, unknown>>,
        /** Put entries straight into a store, as an earlier visit (or compiler) left them. */
        seed(store: string, entries: Record<string, unknown>, name = 'laminar-items') {
            let data = databases.get(name);
            if (!data) databases.set(name, (data = new Map()));
            for (const made of ['items', 'manifests'])
                if (!data.has(made)) data.set(made, new Map());
            let table = data.get(store);
            if (!table) data.set(store, (table = new Map()));
            for (const [key, value] of Object.entries(entries)) table.set(key, value);
        },
        /** The operations asked of it, in order. */
        log,
        failures,
    };
}
