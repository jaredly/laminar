// The one long-lived checker: inspection views and the check half of Run. It lives for the page
// and answers one request at a time, so its caches (checked items and whole results) persist
// between edits. The client restarts it only when a request runs past the time limit.
//
// The item cache has a second tier, the precompiled examples the build ships (Phase 7 of
// docs/plans/aggressive-caching.md). Its index is fetched at startup, and the chunks an example
// reads are fetched when the page says it is showing that example, before it is checked.
import './bundled-platform-files.ts';
import { createChecker } from './checker-core.ts';
import type { CheckerReply, CheckerRequest, CheckerRequestBody } from './checker-protocol.ts';
import { openPrebuiltCache, prebuiltCacheUrl, prebuiltFetch } from './prebuilt-cache.ts';
import { playgroundItemCache } from './platform.ts';

const checker = createChecker();
// The build writes the cache beside the worker's `assets/`. Without a location (a test) or a
// cache (the dev server) there is no second tier.
const cacheUrl = prebuiltCacheUrl((self as { location?: { href: string } }).location?.href);
const prebuilt = cacheUrl
    ? openPrebuiltCache(playgroundItemCache, prebuiltFetch(cacheUrl))
    : Promise.resolve(undefined);

const answer = (id: number, request: CheckerRequestBody) =>
    self.postMessage({ id, ...checker.handle(request) } satisfies CheckerReply);

self.onmessage = (event: MessageEvent<CheckerRequest>) => {
    const { id, ...request } = event.data;
    const body = request as CheckerRequestBody;
    // Everything but an inspection of a picker example is answered at once. For one, the chunks
    // its items are in are fetched first, and a fetch that fails leaves the check to compute
    // what it would have found.
    if (body.kind === 'inspect' && body.example !== undefined) {
        const example = body.example;
        void prebuilt
            .then((backing) => backing?.prepare(example))
            .catch(() => {})
            .then(() => answer(id, body));
    } else answer(id, body);
};
