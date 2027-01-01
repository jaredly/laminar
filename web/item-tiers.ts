// The tiers behind a playground worker's item cache (Phase 8 of docs/done/aggressive-caching.md).
// A check looks an item up in memory (the `ItemCache`), then in what IndexedDB held for the
// document, then in the precompiled chunks the build ships, and computes only what none has; what
// it computes goes back to memory and IndexedDB. Both lower tiers are read synchronously from
// memory, so before a check the worker fetches what the check will need (`prepare`), and after it
// remembers what the check read (`commit`) so that the next page load can fetch it again.
//
// Everything is optional and nothing here can fail a check: no database (a test, a private
// window, the dev server, whose compiler version is not a build's), no cache index or a failed
// fetch only means fewer tiers.
import type { ItemCache } from '../src/item-cache.ts';
import type { LanguageServerHooks } from '../src/lsp/browser.ts';
import {
    openIndexedItemDatabase,
    PersistentItemBacking,
    TieredItemBacking,
    type IndexedDbFactory,
    type ItemDatabase,
} from '../src/cache/persistent-items.ts';
import { PrebuiltItemBacking, type FetchText } from '../src/cache/prebuilt-items.ts';
import type { CheckerReplyBody, CheckerRequestBody } from './checker-protocol.ts';
import { playgroundMainPath } from './bundled-platforms.ts';

export type ItemTiers = {
    /** The IndexedDB tier, if there is a database. */
    persistent?: PersistentItemBacking;
    /** The precompiled chunks, if the build shipped them for this compiler. */
    prebuilt?: PrebuiltItemBacking;
};

export type ItemTierSources = {
    /** The cache's compiler version. A tier is not made for an empty one. */
    version: string;
    /** Where the precompiled cache is fetched from. */
    fetchText?: FetchText;
    /** The persistent database. */
    database?: Promise<ItemDatabase> | ItemDatabase;
};

/**
 * Open the tiers that can be had and make them the second tier of `cache`, persistent first. The
 * promise never rejects; it holds whatever opened.
 */
export async function openItemTiers(
    cache: ItemCache,
    { version, fetchText, database }: ItemTierSources,
): Promise<ItemTiers> {
    const [persistent, prebuilt] = await Promise.all([
        version !== '' && database !== undefined
            ? PersistentItemBacking.open(version, database).catch(() => undefined)
            : undefined,
        fetchText
            ? PrebuiltItemBacking.open(cache.version, fetchText).catch(() => undefined)
            : undefined,
    ]);
    const tiers = [persistent, prebuilt].filter((tier) => tier !== undefined);
    if (tiers.length) cache.setBacking(new TieredItemBacking(tiers));
    return { ...(persistent && { persistent }), ...(prebuilt && { prebuilt }) };
}

/** The page's IndexedDB as an item database, or `undefined` where there is none. */
export function pageItemDatabase(
    scope: { indexedDB?: unknown } = globalThis as { indexedDB?: unknown },
): Promise<ItemDatabase> | undefined {
    const factory = scope.indexedDB as IndexedDbFactory | undefined;
    if (!factory || typeof factory.open !== 'function') return undefined;
    return openIndexedItemDatabase(factory);
}

/**
 * What a check of `request` reads is remembered under its scope: the request's kind (an
 * inspection and a check differ in the type-error mode, which is in every key) and the
 * document's path. A hot-reload check is an inspection's, so a run worker prepares that scope.
 */
export const scopeOf = (
    kind: CheckerRequestBody['kind'] | 'edit',
    path: string | undefined,
): string => `${kind}|${path ?? playgroundMainPath}`;

/** Fetch what the tiers hold for a document, before the check that wants it. Never rejects. */
export async function prepareTiers(
    tiers: ItemTiers,
    scope: string,
    example: string | undefined,
): Promise<void> {
    await Promise.all([
        tiers.persistent?.prepare(scope).catch(() => {}),
        example !== undefined ? tiers.prebuilt?.prepare(example).catch(() => {}) : undefined,
    ]);
}

/** The tiers once they have opened, for code that cannot wait for them. */
function onceOpened(tiers: Promise<ItemTiers> | undefined): () => ItemTiers | undefined {
    let open: ItemTiers | undefined;
    void tiers?.then(
        (opened) => (open = opened),
        () => (open = {}),
    );
    return () => open;
}

/**
 * The language server's side of the tiers (`src/lsp/browser.ts`): what an analysis of a document
 * reads is fetched before it and remembered after it, under the `edit` scope of its path.
 */
export function createTieredEditor(
    cache: ItemCache,
    tiers: Promise<ItemTiers> | undefined,
): Required<Pick<LanguageServerHooks, 'prepare' | 'record'>> {
    const opened = onceOpened(tiers);
    return {
        async prepare(path, example) {
            await tiers
                ?.then((open) => prepareTiers(open, scopeOf('edit', path), example))
                .catch(() => {});
        },
        record(path, analyze) {
            const { result, keys } = cache.recordKeys(analyze);
            // A document that does not parse reads nothing; keep what its last analysis read.
            if (keys.size) opened()?.persistent?.commit(scopeOf('edit', path), keys);
            return result;
        },
    };
}

/**
 * The checker worker's request loop: fetch the tiers' items for the request, check, answer, then
 * remember what the check read. A request that has nothing to fetch (the tiers are open, it names
 * no example and its document was prepared before) is answered at once, as with no tiers at all;
 * otherwise it is answered after the fetch, whose failure is no reason not to check.
 */
export function createTieredServer(
    cache: ItemCache,
    tiers: Promise<ItemTiers> | undefined,
    handle: (request: CheckerRequestBody) => CheckerReplyBody,
): (request: CheckerRequestBody, reply: (body: CheckerReplyBody) => void) => void {
    const openedTiers = onceOpened(tiers);
    const answer = (
        request: CheckerRequestBody,
        reply: (body: CheckerReplyBody) => void,
        opened: ItemTiers | undefined,
    ) => {
        const { result, keys } = cache.recordKeys(() => handle(request));
        reply(result);
        // After the reply: the manifest is written behind the answer, not in front of it.
        opened?.persistent?.commit(scopeOf(request.kind, request.path), keys);
    };
    const exampleOf = (request: CheckerRequestBody) =>
        request.kind === 'inspect' ? request.example : undefined;
    return (request, reply) => {
        const open = openedTiers();
        const scope = scopeOf(request.kind, request.path);
        const example = exampleOf(request);
        if (
            !tiers ||
            (open !== undefined &&
                (example === undefined || !open.prebuilt) &&
                (open.persistent?.isPrepared(scope) ?? true))
        ) {
            answer(request, reply, open);
            return;
        }
        void tiers
            .then(async (opened) => {
                await prepareTiers(opened, scope, example);
                return opened;
            })
            .catch(() => undefined)
            .then((opened) => answer(request, reply, opened));
    };
}
