// The playground's prebuilt item cache, on the page's side of the worker: see
// `src/cache/prebuilt-items.ts` for the format and `scripts/precompile-examples.ts` for how it is made.
import type { ItemCache } from '../src/item-cache.ts';
import {
    fetchTextFrom,
    PREBUILT_DIRECTORY,
    PrebuiltItemBacking,
    type FetchText,
} from '../src/cache/prebuilt-items.ts';

/**
 * Where the build puts the cache relative to a worker script (`assets/<worker>.js`): the build
 * writes it to `cache/` beside `assets/`. `undefined` where the worker has no location (tests).
 */
export function prebuiltCacheUrl(workerLocation: string | undefined): string | undefined {
    return workerLocation ? new URL(`../${PREBUILT_DIRECTORY}/`, workerLocation).href : undefined;
}

/** The fetcher for the cache served at `directory` (a URL ending in `/`). */
export const prebuiltFetch = (directory: string, fetcher?: typeof fetch): FetchText =>
    fetchTextFrom(directory, fetcher);

/**
 * Read the index and, if there is one made by this cache's compiler, make it the cache's second
 * tier. Resolves to the backing (for `prepare`), or `undefined`: no cache is no error, a check
 * simply computes what it would have found.
 */
export async function openPrebuiltCache(
    cache: ItemCache,
    fetchText: FetchText,
): Promise<PrebuiltItemBacking | undefined> {
    const backing = await PrebuiltItemBacking.open(cache.version, fetchText);
    if (backing) cache.setBacking(backing);
    return backing;
}
