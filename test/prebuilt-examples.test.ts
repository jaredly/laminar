// Phase 9 of docs/done/aggressive-caching.md: with the cache `bun run web:build` writes, every
// picker example that checks cleanly answers from it with no miss. This reads `dist/web/cache`
// from disk (the browser side is `test/web-prebuilt-browser.test.ts`) and checks each example as
// the playground does (`typeErrors: 'defer'`, its path) against an `ItemCache` whose only tier is
// the prebuilt chunks, then reads that cache's own hit and miss counts.
//
// Needs a build: without `dist/web/cache/index.json` the suite is skipped with a visible notice,
// or fails when `LAMINAR_REQUIRE_BUILD=1` (CI). An index made from other sources is a failure too:
// it is stale, and its misses would mean nothing.
import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import '../web/bundled-platform-files.ts';
import { checkPlaygroundSource } from '../web/platform.ts';
import { sessionOf, ItemCache } from '../src/item-cache.ts';
import { PrebuiltItemBacking, type FetchText } from '../src/cache/prebuilt-items.ts';
import { pickerCatalog } from '../scripts/checked-examples.ts';
import { bundleVersion } from '../scripts/precompile-examples.ts';

const cacheDirectory = new URL('../dist/web/cache/', import.meta.url).pathname;
const required = process.env.LAMINAR_REQUIRE_BUILD === '1';
const built = existsSync(join(cacheDirectory, 'index.json'));
if (!built)
    console.warn(
        `[prebuilt-examples] no ${cacheDirectory}index.json: run \`bun run web:build\`. The suite did not run.`,
    );
const suite = built || required ? describe : describe.skip;

/** The build's cache files, read from disk, as the fetcher the worker's tier takes. */
const fromDisk: FetchText = async (path) => {
    const file = join(cacheDirectory, path);
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
};

suite('the prebuilt cache answers every picker example', () => {
    it('was built from the sources this checkout has', async () => {
        if (!built) throw new Error('LAMINAR_REQUIRE_BUILD=1 but dist/web/cache is not built');
        const index = JSON.parse(readFileSync(join(cacheDirectory, 'index.json'), 'utf8'));
        expect(index.version).toBe(bundleVersion());
    });

    it('hits every item of each example that checks cleanly, and misses none', async () => {
        const catalog = pickerCatalog();
        const version = bundleVersion();
        const backing = await PrebuiltItemBacking.open(version, fromDisk);
        expect(backing).toBeDefined();
        const clean: string[] = [];
        const problems: string[] = [];
        const notClean: { id: string; misses: number; hits: number }[] = [];
        for (const id of Object.keys(catalog).sort()) {
            const example = catalog[id]!;
            await backing!.prepare(id);
            const itemCache = new ItemCache({ version, backing });
            let diagnostics: number | undefined;
            try {
                diagnostics = checkPlaygroundSource(example.source, {
                    typeErrors: 'defer',
                    path: example.path,
                    pure: example.pure,
                    session: sessionOf(itemCache),
                }).diagnostics.length;
            } catch {
                diagnostics = undefined;
            }
            const { hits, misses } = itemCache.stats;
            if (diagnostics === 0) {
                clean.push(id);
                if (misses > 0 || hits === 0)
                    problems.push(`${id}: ${hits} hits, ${misses} misses`);
            } else notClean.push({ id, misses, hits });
        }
        // The examples that do not check cleanly store nothing for their diagnostic items, so they
        // are allowed their misses; this count is what the playground pays for them each visit.
        console.log(
            `[prebuilt-examples] ${clean.length} examples check cleanly and hit with no miss; ${notClean.length} do not check cleanly (${notClean.reduce((sum, e) => sum + e.misses, 0)} misses in total)`,
        );
        expect(problems).toEqual([]);
        expect(clean.length).toBeGreaterThan(0);
    }, 600_000);
});
