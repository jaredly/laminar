// The on-disk item store (docs/plans/aggressive-caching.md, Phase 6): the second tier behind the
// item cache for the CLI, a directory of checked items, one file per key.
//
// Every entry is a file named by the SHA-256 of its key. A writer writes a private temporary file
// and renames it into place, so a reader sees either the old entry or the new one, and several
// processes (parallel tests, two editors) can write the same directory. An entry is a digest of
// its body and the body itself; a file that is truncated, altered, unreadable or not one of ours
// is a miss, never an error, and so is an entry whose codec version differs (the codec rejects
// it, `ItemCache.get`). Writes that fail, on a read-only disk say, are dropped: the cache is an
// optimization, so a check never fails because its store did.
//
// The directory is bounded by bytes. Once the store is over `maxBytes` the least recently used
// entries go (by modification time, which a read refreshes), down to 90% of the bound so that
// eviction does not run on every write.
import { createHash, randomUUID } from 'node:crypto';
import {
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    unlinkSync,
    utimesSync,
    writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { ItemBacking } from './item-cache.ts';
import type { EncodedItem } from './item-codec.ts';

/** The most bytes the item store keeps before it evicts. */
export const DEFAULT_ITEM_STORE_MAX_BYTES = 512 * 1024 * 1024;

const ENTRY = '.item';
const TEMPORARY = '.tmp';

/**
 * Where the item store lives: `$LAMINAR_CACHE/items`, or `node_modules/.cache/laminar/items` under
 * the working directory (the convention of other tools' caches). An empty `LAMINAR_CACHE` is unset.
 */
export function itemStoreRoot(env: NodeJS.ProcessEnv = process.env): string {
    const base = env.LAMINAR_CACHE || join(process.cwd(), 'node_modules', '.cache', 'laminar');
    return join(base, 'items');
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex');

const isEntry = (name: string) => name.endsWith(ENTRY);
const isTemporary = (name: string) => name.endsWith(TEMPORARY);

/** The entries of a store directory, with their sizes and times. Missing directories are empty. */
function listEntries(root: string): { path: string; bytes: number; time: number }[] {
    let names: string[];
    try {
        names = readdirSync(root);
    } catch {
        return [];
    }
    const found: { path: string; bytes: number; time: number }[] = [];
    for (const name of names) {
        if (!isEntry(name)) continue;
        const path = join(root, name);
        try {
            const info = statSync(path);
            found.push({ path, bytes: info.size, time: info.mtimeMs });
        } catch {
            // Removed by another process since it was listed.
        }
    }
    return found;
}

export class DirectoryItemBacking implements ItemBacking {
    readonly root: string;
    readonly maxBytes: number;
    #directoryMade = false;
    /** Bytes in the store as this process last knew it; `undefined` until a scan. */
    #bytes: number | undefined;

    constructor(root: string, maxBytes = DEFAULT_ITEM_STORE_MAX_BYTES) {
        this.root = root;
        this.maxBytes = maxBytes;
    }

    /** The entry under `key`, or `undefined` when there is none, or it is not a valid one. */
    get(key: string): EncodedItem | undefined {
        const path = this.#path(key);
        let text: string;
        try {
            text = readFileSync(path, 'utf8');
        } catch {
            return undefined;
        }
        const newline = text.indexOf('\n');
        if (newline < 0) return undefined;
        const body = text.slice(newline + 1);
        if (text.slice(0, newline) !== digest(body)) return undefined;
        let item: unknown;
        try {
            item = JSON.parse(body);
        } catch {
            return undefined;
        }
        if (!isEncodedItem(item)) return undefined;
        // A hit is recent: eviction goes by modification time, so this keeps it.
        try {
            const now = new Date();
            utimesSync(path, now, now);
        } catch {
            // Read-only or removed meanwhile: still a hit.
        }
        return item;
    }

    /** Store `item` under `key`. A write that fails is dropped. */
    set(key: string, item: EncodedItem): void {
        const path = this.#path(key);
        const temporary = `${path}.${process.pid}.${randomUUID()}${TEMPORARY}`;
        try {
            if (!this.#directoryMade) {
                mkdirSync(this.root, { recursive: true });
                this.#directoryMade = true;
            }
            const body = JSON.stringify(item);
            const text = `${digest(body)}\n${body}`;
            writeFileSync(temporary, text);
            try {
                renameSync(temporary, path);
            } catch (error) {
                rmSync(temporary, { force: true });
                throw error;
            }
            if (this.#bytes === undefined) this.#trim();
            else {
                this.#bytes += Buffer.byteLength(text);
                if (this.#bytes > this.maxBytes) this.#trim();
            }
        } catch {
            // The store is an optimization: a full or read-only disk costs a check, not a failure.
        }
    }

    #path(key: string): string {
        return join(this.root, `${digest(key)}${ENTRY}`);
    }

    /** Evicts the least recently used entries until the store is under 90% of its bound. */
    #trim(): void {
        const entries = listEntries(this.root);
        let total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
        if (total > this.maxBytes) {
            const target = this.maxBytes * 0.9;
            entries.sort((a, b) => a.time - b.time);
            for (const entry of entries) {
                if (total <= target) break;
                try {
                    unlinkSync(entry.path);
                    total -= entry.bytes;
                } catch {
                    // Already gone: another process evicted it.
                }
            }
        }
        this.#bytes = total;
    }
}

function isEncodedItem(value: unknown): value is EncodedItem {
    if (typeof value !== 'object' || value === null) return false;
    const { header, definitions } = value as Record<string, unknown>;
    return (
        typeof header === 'string' &&
        Array.isArray(definitions) &&
        definitions.every((text) => typeof text === 'string')
    );
}

export type ItemStoreStats = {
    location: string;
    entries: number;
    bytes: number;
    oldest?: number;
    newest?: number;
};

/** What the item store under `root` holds. */
export function itemStoreStats(root = itemStoreRoot()): ItemStoreStats {
    const entries = listEntries(root);
    const times = entries.map((entry) => entry.time);
    return {
        location: root,
        entries: entries.length,
        bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
        ...(times.length ? { oldest: Math.min(...times), newest: Math.max(...times) } : {}),
    };
}

/** Removes every entry under `root`, and the temporary files of writers that died. */
export function clearItemStore(root = itemStoreRoot()): {
    location: string;
    removed: number;
    bytes: number;
} {
    let removed = 0;
    let bytes = 0;
    let names: string[];
    try {
        names = readdirSync(root);
    } catch {
        return { location: root, removed, bytes };
    }
    for (const name of names) {
        if (!isEntry(name) && !isTemporary(name)) continue;
        const path = join(root, name);
        try {
            const size = statSync(path).size;
            unlinkSync(path);
            if (isEntry(name)) {
                removed++;
                bytes += size;
            }
        } catch {
            // Removed meanwhile, or not ours to remove.
        }
    }
    return { location: root, removed, bytes };
}
