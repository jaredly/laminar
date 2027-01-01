// The one long-lived checker: inspection views, the check half of Run, and the editor's language
// server. It lives for the page and answers one request at a time, so its caches (checked items and whole results) persist
// between edits. The client restarts it only when a request runs past the time limit.
//
// The item cache has two more tiers (Phase 8 of docs/done/aggressive-caching.md), read in this
// order after memory: what IndexedDB kept of earlier visits, then the precompiled examples the
// build ships. Both are fetched before a request is checked (`web/item-tiers.ts`), and what a
// check computes is written back to memory and IndexedDB.
import './bundled-platform-files.ts';
import { serveLanguageServer } from '../src/lsp/browser.ts';
import { browserPlatform } from './browser-platforms.ts';
import { createChecker } from './checker-core.ts';
import type { CheckerMessage, CheckerReply, CheckerRequestBody } from './checker-protocol.ts';
import { compilerBuildVersion } from './build-version.ts';
import {
    createTieredEditor,
    createTieredServer,
    openItemTiers,
    pageItemDatabase,
} from './item-tiers.ts';
import { prebuiltCacheUrl, prebuiltFetch } from './prebuilt-cache.ts';
import { playgroundItemCache, playgroundSession } from './platform.ts';

const checker = createChecker();
// The build writes the cache beside the worker's `assets/`. Without a location (a test) or a
// cache (the dev server) there is no prebuilt tier; without IndexedDB, or a build version for
// its entries to be kept under, no persistent one.
const cacheUrl = prebuiltCacheUrl((self as { location?: { href: string } }).location?.href);
const database = compilerBuildVersion === '' ? undefined : pageItemDatabase();
const tiers =
    cacheUrl || database
        ? openItemTiers(playgroundItemCache, {
              version: compilerBuildVersion,
              ...(cacheUrl && { fetchText: prebuiltFetch(cacheUrl) }),
              ...(database && { database }),
          })
        : undefined;
const serve = createTieredServer(playgroundItemCache, tiers, (request) => checker.handle(request));

const editor = {
    platformHost: browserPlatform,
    ...createTieredEditor(playgroundItemCache, tiers),
};
let languageServer: { dispose(): void } | undefined;

self.onmessage = (event: MessageEvent<CheckerMessage>) => {
    // The language server has its own port; only one page-side client is connected at a time.
    if ('kind' in event.data && event.data.kind === 'lsp-connect') {
        languageServer?.dispose();
        languageServer = serveLanguageServer(event.data.port, playgroundSession, editor);
        return;
    }
    const { id, ...request } = event.data;
    serve(request as CheckerRequestBody, (body) =>
        self.postMessage({ id, ...body } satisfies CheckerReply),
    );
};
