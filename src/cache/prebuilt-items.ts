// The precompiled item cache the playground ships (docs/done/aggressive-caching.md, Phase 7):
// the format `scripts/precompile-examples.ts` writes under `dist/web/cache/`, and the
// `ItemBacking` that reads it in a browser. Browser-safe: it takes the fetch function.
//
// The cache is a set of immutable chunks and one index. A chunk is a JSON list of `[key, item]`
// and is named by a hash of its text, so it never changes under its name and the HTTP cache can
// keep it forever. The index names the compiler it was made by (`version`) and lists, for every
// picker example, the chunks that hold every item a check of that example looks up.
import type { ItemBacking } from '../item-cache.ts';
import type { EncodedItem } from './item-codec.ts';
import { stableHash } from '../stable-hash.ts';

export const PREBUILT_FORMAT = 1;

/** Where the cache sits below the playground's base URL. */
export const PREBUILT_DIRECTORY = 'cache';
export const PREBUILT_INDEX = 'index.json';

export type PrebuiltIndex = {
    format: typeof PREBUILT_FORMAT;
    /** The compiler that made the items: a cache of another compiler is not used. */
    version: string;
    /** Every chunk: its size in bytes, and how many items it holds. */
    chunks: Record<string, { bytes: number; items: number }>;
    /** Per picker example id: what a check of it reads. */
    examples: Record<string, PrebuiltExample>;
};

export type PrebuiltExample = {
    /** The chunks holding every item the example's checks look up. */
    chunks: string[];
    /** How many distinct items those chunks hold for it (they also hold other examples'). */
    items: number;
};

export type PrebuiltChunk = { items: [key: string, item: EncodedItem][] };

/** A chunk's file name: a prefix of the SHA-256 of its text. */
export const chunkName = (text: string): string => `${stableHash(text).slice(0, 24)}.json`;

/** Whether `text` is the chunk it is named as. */
export const chunkMatchesName = (name: string, text: string): boolean => chunkName(text) === name;

/** Parse an index, or say it is not one of this format. */
export function parseIndex(text: string): PrebuiltIndex | undefined {
    try {
        const value = JSON.parse(text) as Partial<PrebuiltIndex> | null;
        if (
            value?.format === PREBUILT_FORMAT &&
            typeof value.version === 'string' &&
            typeof value.chunks === 'object' &&
            typeof value.examples === 'object'
        )
            return value as PrebuiltIndex;
    } catch {
        // Not JSON: no index.
    }
    return undefined;
}

/** Parse and verify a chunk named `name`. Anything wrong with it makes it no chunk. */
export function parseChunk(name: string, text: string): PrebuiltChunk | undefined {
    if (!chunkMatchesName(name, text)) return undefined;
    try {
        const value = JSON.parse(text) as Partial<PrebuiltChunk> | null;
        if (
            Array.isArray(value?.items) &&
            value.items.every(
                (entry) =>
                    Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string',
            )
        )
            return value as PrebuiltChunk;
    } catch {
        // Not JSON: no chunk.
    }
    return undefined;
}

/** What the browser backing fetches with: the text of a file below the cache directory. */
export type FetchText = (path: string) => Promise<string | undefined>;

/** `fetch` against `base`, as `FetchText`: any failure or non-200 answer is no text. */
export function fetchTextFrom(base: string, fetcher: typeof fetch = fetch): FetchText {
    return async (path) => {
        try {
            const response = await fetcher(`${base}${path}`);
            return response.ok ? await response.text() : undefined;
        } catch {
            return undefined;
        }
    };
}

/**
 * The prebuilt cache as a second tier. Checking is synchronous and fetching is not, so a chunk is
 * fetched into memory first (`load`, `prepare`) and `get` reads what has arrived. A chunk that is
 * missing, does not match its name or is not a chunk is a miss for every key in it, never an
 * error, and is not asked for again. It is read-only: items a check makes are not kept here, so
 * that another tier (Phase 8) can sit beside it.
 */
export class PrebuiltItemBacking implements ItemBacking {
    readonly index: PrebuiltIndex;
    readonly #fetch: FetchText;
    readonly #items = new Map<string, EncodedItem>();
    readonly #pending = new Map<string, Promise<boolean>>();
    /** Chunks already asked for, and whether they arrived intact. */
    readonly #loaded = new Map<string, boolean>();

    constructor(index: PrebuiltIndex, fetchText: FetchText) {
        this.index = index;
        this.#fetch = fetchText;
    }

    /**
     * The backing for the cache at `base` (a URL ending in `/`, or empty), or `undefined` when
     * there is none, it is not of this format, or another compiler made it.
     */
    static async open(
        version: string,
        fetchText: FetchText,
    ): Promise<PrebuiltItemBacking | undefined> {
        const text = await fetchText(PREBUILT_INDEX);
        const index = text === undefined ? undefined : parseIndex(text);
        return index && index.version === version
            ? new PrebuiltItemBacking(index, fetchText)
            : undefined;
    }

    get(key: string): EncodedItem | undefined {
        return this.#items.get(key);
    }

    set(): void {}

    /** Whether the cache covers `example`, a picker example id. */
    has(example: string): boolean {
        return this.index.examples[example] !== undefined;
    }

    /** Fetch the chunks `example` reads. Resolves when they have all arrived or failed. */
    async prepare(example: string): Promise<void> {
        await this.load(this.index.examples[example]?.chunks ?? []);
    }

    /** Fetch chunks (by name) not fetched yet. */
    async load(names: readonly string[]): Promise<void> {
        await Promise.all(names.map((name) => this.#chunk(name)));
    }

    /** Whether a chunk was fetched and verified; `false` for one that failed or was not asked. */
    isLoaded(name: string): boolean {
        return this.#loaded.get(name) === true;
    }

    #chunk(name: string): Promise<boolean> {
        const known = this.#pending.get(name);
        if (known) return known;
        const fetched = (async () => {
            const text = await this.#fetch(name);
            const chunk = text === undefined ? undefined : parseChunk(name, text);
            if (chunk) for (const [key, item] of chunk.items) this.#items.set(key, item);
            this.#loaded.set(name, chunk !== undefined);
            return chunk !== undefined;
        })();
        this.#pending.set(name, fetched);
        return fetched;
    }
}
