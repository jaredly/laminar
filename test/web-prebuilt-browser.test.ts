// Phase 9 of docs/done/aggressive-caching.md, in a real browser: the built playground's checker
// worker (the `checker.worker-*.js` the page's own bundle starts) runs in headless Chromium, and
// every picker example is selected in turn, as the playground does it.
//
// Each selection must fetch only the prebuilt chunks that example's index entry lists (a chunk an
// earlier selection fetched is in the worker already, so it is not fetched again), every fetch must
// succeed, and the chunks the whole run fetched must be exactly the chunks the index lists. The
// worker's hit and miss counts are not visible from the page, so misses are asserted where they can
// be read: `test/prebuilt-examples.test.ts` checks every example against the same chunks and reads
// `ItemCache.stats`.
//
// Uses the Chromium that `test/browser/chromium.ts` finds (the one `wasm-direct-browser` uses).
// Without a build or a Chromium the suite is a visible skip; `LAMINAR_REQUIRE_BROWSER=1` and
// `LAMINAR_REQUIRE_BUILD=1` (the CI job) make either one a failure.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { pickerCatalog } from '../scripts/checked-examples.ts';
import { findChromium } from './browser/chromium.ts';

const dist = new URL('../dist/web/', import.meta.url).pathname;
const requiredBrowser = process.env.LAMINAR_REQUIRE_BROWSER === '1';
const requiredBuild = process.env.LAMINAR_REQUIRE_BUILD === '1';
const built = existsSync(join(dist, 'index.html')) && existsSync(join(dist, 'cache', 'index.json'));
const lookup = findChromium();
const runnable = built && lookup.status === 'found';
if (!built)
    console.warn(
        `[web-prebuilt-browser] no built playground in ${dist}: run \`bun run web:build\`. The browser cases did not run.`,
    );
if (lookup.status === 'UNAVAILABLE')
    console.warn(`[web-prebuilt-browser] UNAVAILABLE chromium: ${lookup.reason}.`);
const suite = runnable || requiredBrowser || requiredBuild ? describe : describe.skip;

if ((requiredBrowser || requiredBuild) && !runnable)
    test('LAMINAR_REQUIRE_BROWSER / LAMINAR_REQUIRE_BUILD need a build and a Chromium', () => {
        throw Error(
            `required, but ${built ? '' : 'dist/web is not built; '}${lookup.status === 'UNAVAILABLE' ? lookup.reason : ''}`,
        );
    });

type Index = { examples: Record<string, { chunks: string[] }> };
type Selection = { id: number; source: string; path: string; example: string; timeoutMs: number };
type Reply = { kind: string; error?: string; ms: number };

const emptyPage = '/empty-page';

/** The worker's script, as the page's own bundle names it. */
function workerAsset(): string {
    const html = readFileSync(join(dist, 'index.html'), 'utf8');
    const entry = /src="\/?(assets\/[^"]+\.js)"/.exec(html)?.[1];
    if (!entry) throw new Error('index.html names no script');
    const name = /checker\.worker-[\w-]+\.js/.exec(readFileSync(join(dist, entry), 'utf8'))?.[0];
    if (!name) throw new Error(`${entry} does not start the checker worker`);
    if (!readdirSync(join(dist, 'assets')).includes(name))
        throw new Error(`${name} is missing from dist/web/assets`);
    return `/assets/${name}`;
}

// Functions run in the page. They are serialized, so they use only what the page has.
type PageWindow = {
    __laminarChecker?: Worker;
    __laminarReplies?: Map<
        number,
        (reply: Reply | { kind: string; inspection?: { error?: string } }) => void
    >;
};

function startWorker(url: string): void {
    const w = globalThis as unknown as PageWindow;
    w.__laminarReplies = new Map();
    w.__laminarChecker = new Worker(url);
    w.__laminarChecker.onmessage = (event: MessageEvent<{ id: number }>) => {
        const resolve = w.__laminarReplies!.get(event.data.id);
        if (!resolve) return;
        w.__laminarReplies!.delete(event.data.id);
        resolve(event.data as never);
    };
}

function selectExample(request: Selection): Promise<Reply> {
    const w = globalThis as unknown as PageWindow;
    if (!w.__laminarChecker || !w.__laminarReplies) throw new Error('no checker worker');
    return new Promise<Reply>((resolve, reject) => {
        const started = performance.now();
        const timer = setTimeout(() => {
            w.__laminarReplies!.delete(request.id);
            reject(new Error(`no reply for ${request.example} within ${request.timeoutMs} ms`));
        }, request.timeoutMs);
        w.__laminarReplies!.set(request.id, (reply) => {
            clearTimeout(timer);
            const inspection = (reply as { inspection?: { error?: string } }).inspection;
            resolve({
                kind: (reply as { kind: string }).kind,
                error: inspection?.error,
                ms: performance.now() - started,
            });
        });
        w.__laminarChecker!.postMessage({
            id: request.id,
            kind: 'inspect',
            source: request.source,
            backend: 'ts',
            path: request.path,
            example: request.example,
        });
    });
}

suite('the built playground selects every picker example from its prebuilt chunks', () => {
    let server: ReturnType<typeof Bun.serve> | undefined;
    let browser: Browser | undefined;
    let page: Page;
    const served: { path: string; status: number }[] = [];
    let index: Index;

    beforeAll(async () => {
        if (!runnable) return;
        index = JSON.parse(readFileSync(join(dist, 'cache', 'index.json'), 'utf8'));
        const worker = workerAsset();
        server = Bun.serve({
            port: 0,
            hostname: '127.0.0.1',
            fetch(request) {
                const { pathname } = new URL(request.url);
                if (pathname === emptyPage)
                    return new Response('<!doctype html>', {
                        headers: { 'content-type': 'text/html' },
                    });
                const relative =
                    pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
                const file = join(dist, relative);
                const isFile =
                    !relative.split('/').includes('..') &&
                    existsSync(file) &&
                    statSync(file).isFile();
                served.push({ path: pathname, status: isFile ? 200 : 404 });
                return isFile
                    ? new Response(Bun.file(file))
                    : new Response('not found', { status: 404 });
            },
        });
        const origin = `http://127.0.0.1:${server.port}`;
        browser = await chromium.launch({
            executablePath: (lookup as { executable: string }).executable,
            headless: true,
        });
        page = await browser.newPage();
        // The app checks its first example when it starts, and nothing says when those fetches are
        // over. The worker needs only the origin, so run it in a page without the app.
        await page.goto(`${origin}${emptyPage}`, { waitUntil: 'load' });
        await page.evaluate(startWorker, `${origin}${worker}`);
    }, 120_000);

    afterAll(async () => {
        await browser?.close();
        server?.stop(true);
    });

    test('each selection fetches only the chunks its example lists, and every fetch succeeds', async () => {
        const catalog = pickerCatalog();
        const ids = Object.keys(catalog).sort();
        const fetched = new Set<string>();
        const timings: number[] = [];
        const unanswered: string[] = [];
        let errors = 0;
        let id = 1;
        for (const exampleId of ids) {
            const example = catalog[exampleId]!;
            const before = served.length;
            const reply = await page
                .evaluate(selectExample, {
                    id: id++,
                    source: example.source,
                    path: example.path,
                    example: exampleId,
                    timeoutMs: 60_000,
                })
                .catch(() => undefined);
            if (!reply) unanswered.push(exampleId);
            else {
                timings.push(reply.ms);
                if (reply.error) errors++;
            }
            const listed = new Set(index.examples[exampleId]?.chunks ?? []);
            for (const request of served.slice(before)) {
                if (!request.path.startsWith('/cache/') || request.path === '/cache/index.json')
                    continue;
                const name = request.path.slice('/cache/'.length);
                expect(request.status).toBe(200);
                expect(listed.has(name)).toBe(true);
                fetched.add(name);
            }
        }
        const everyListed = new Set(
            ids.flatMap((example) => index.examples[example]?.chunks ?? []),
        );
        expect(unanswered).toEqual([]);
        expect([...fetched].sort()).toEqual([...everyListed].sort());
        const sorted = [...timings].sort((a, b) => a - b);
        console.log(
            `[web-prebuilt-browser] ${ids.length} selections answered, ${fetched.size} chunks fetched; median ${Math.round(sorted[sorted.length >> 1] ?? 0)} ms, max ${Math.round(sorted.at(-1) ?? 0)} ms; ${errors} replies carry an inspection error`,
        );
    }, 900_000);
});
