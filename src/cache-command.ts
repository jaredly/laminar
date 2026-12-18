// `laminar cache stats` and `laminar cache clear` (docs/done/aggressive-caching.md, Phase 5).
//
// The compiler keeps what it makes in stores that outlive a process. Each is a `CacheStore`: it
// can say what it holds and empty itself, and the command works over a list of them, so a store
// that is added later (Phase 6's directory of checked items) is one more entry in `cacheStores`
// and nothing else changes.
import { buildCacheStats, clearBuildCache } from './build-cache.ts';
import { clearItemStore, itemStoreRoot, itemStoreStats } from './cache/item-store.ts';

export type StoreStats = {
    /** Where it is kept. */
    location: string;
    entries: number;
    bytes: number;
    /** When the least and the most recently written entry was written (ms since the epoch). */
    oldest?: number;
    newest?: number;
    /** More, as `label: value` lines, for what only this store has to say. */
    notes?: Record<string, string | number>;
};

export type StoreClear = {
    location: string;
    removed: number;
    bytes: number;
    /** Entries left alone, because something is using them. */
    skipped: number;
};

export type CacheStore = {
    /** What the command calls it: `laminar cache clear build`. */
    name: string;
    /** One line on what it holds. */
    summary: string;
    stats(): StoreStats;
    clear(): StoreClear;
};

const buildStore: CacheStore = {
    name: 'build',
    summary: 'native C and Go builds, by emitted source, compiler and toolchain',
    stats() {
        const { root, entries, bytes, oldest, newest, inFlight } = buildCacheStats();
        return {
            location: root,
            entries,
            bytes,
            ...(oldest !== undefined ? { oldest } : {}),
            ...(newest !== undefined ? { newest } : {}),
            notes: { 'in progress': inFlight },
        };
    },
    clear() {
        const { root, removed, bytes, skipped } = clearBuildCache();
        return { location: root, removed, bytes, skipped };
    },
};

const itemStore: CacheStore = {
    name: 'items',
    summary: 'checked top-level items, by content key (check, run, build, emit and test)',
    stats() {
        const { location, entries, bytes, oldest, newest } = itemStoreStats(itemStoreRoot());
        return {
            location,
            entries,
            bytes,
            ...(oldest !== undefined ? { oldest } : {}),
            ...(newest !== undefined ? { newest } : {}),
        };
    },
    clear() {
        const { location, removed, bytes } = clearItemStore(itemStoreRoot());
        return { location, removed, bytes, skipped: 0 };
    },
};

/** Every store the command works on, in the order it reports them. */
export function cacheStores(): CacheStore[] {
    return [buildStore, itemStore];
}

const usage = `usage: laminar cache stats [--json]
       laminar cache clear [<store>...]
stores: ${cacheStores()
    .map((store) => `${store.name} (${store.summary})`)
    .join('; ')}`;

export type CacheCommandIO = {
    stdout: (text: string) => void;
    stderr: (text: string) => void;
};

const defaultIO: CacheCommandIO = {
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
};

export function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = bytes / 1024;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }
    return `${value.toFixed(value < 10 ? 2 : 1)} ${units[unit]}`;
}

const when = (time: number | undefined) =>
    time === undefined ? 'never' : new Date(time).toISOString();

function describe(store: CacheStore): string {
    const stats = store.stats();
    const lines = [
        `${store.name}: ${store.summary}`,
        `  location: ${stats.location}`,
        `  entries: ${stats.entries}`,
        `  size: ${formatBytes(stats.bytes)}`,
        `  oldest: ${when(stats.oldest)}`,
        `  newest: ${when(stats.newest)}`,
        ...Object.entries(stats.notes ?? {}).map(([label, value]) => `  ${label}: ${value}`),
    ];
    return lines.join('\n') + '\n';
}

/** Runs `laminar cache <args>` and returns the process's exit status. */
export function runCacheCommand(args: string[], io: CacheCommandIO = defaultIO): number {
    const [subcommand, ...rest] = args;
    const stores = cacheStores();
    if (subcommand === 'stats') {
        const json = rest.includes('--json');
        const extra = rest.filter((a) => a !== '--json');
        if (extra.length) {
            io.stderr(`Unknown argument ${extra[0]}\n${usage}\n`);
            return 2;
        }
        if (json)
            io.stdout(
                JSON.stringify(
                    Object.fromEntries(stores.map((store) => [store.name, store.stats()])),
                    null,
                    2,
                ) + '\n',
            );
        else io.stdout(stores.map(describe).join('\n'));
        return 0;
    }
    if (subcommand === 'clear') {
        const chosen = rest.length ? rest : stores.map((store) => store.name);
        const unknown = chosen.find((name) => !stores.some((store) => store.name === name));
        if (unknown !== undefined) {
            io.stderr(`Unknown cache store ${unknown}\n${usage}\n`);
            return 2;
        }
        for (const store of stores.filter((s) => chosen.includes(s.name))) {
            const cleared = store.clear();
            io.stdout(
                `${store.name}: removed ${cleared.removed} ${cleared.removed === 1 ? 'entry' : 'entries'} (${formatBytes(cleared.bytes)}) from ${cleared.location}` +
                    (cleared.skipped ? `; left ${cleared.skipped} in use` : '') +
                    '\n',
            );
        }
        return 0;
    }
    io.stderr(`${usage}\n`);
    return 2;
}
