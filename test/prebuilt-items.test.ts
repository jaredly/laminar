import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../web/bundled-platform-files.ts';
import { checkPlaygroundSource } from '../web/platform.ts';
import { openPrebuiltCache, prebuiltCacheUrl, prebuiltFetch } from '../web/prebuilt-cache.ts';
import { printTypedProgram } from '../src/typed-ir/print-typed.ts';
import { sessionOf, ItemCache } from '../src/item-cache.ts';
import type { CompileSession } from '../src/cache-types.ts';
import type { EncodedItem } from '../src/cache/item-codec.ts';
import {
    chunkName,
    fetchTextFrom,
    parseIndex,
    PREBUILT_FORMAT,
    PrebuiltItemBacking,
    type PrebuiltIndex,
} from '../src/cache/prebuilt-items.ts';
import { pickerCatalog } from '../scripts/checked-examples.ts';
import {
    budgetViolations,
    bundleVersion,
    DEFAULT_BUDGET,
    precompileExamples,
    writeCache,
    type Precompiled,
} from '../scripts/precompile-examples.ts';

const VERSION = 'test-version';
const item = (n: number): EncodedItem => ({ header: `header ${n}`, definitions: [`def ${n}`] });

/** A cache directory as a fetch function over a table of files. */
function served(files: Record<string, string>, log: string[] = []) {
    return async (path: string) => {
        log.push(path);
        return files[path];
    };
}

function chunkOf(entries: [string, EncodedItem][]) {
    const text = JSON.stringify({ items: entries });
    return { name: chunkName(text), text };
}

function makeIndex(chunks: Record<string, string>, examples: PrebuiltIndex['examples']) {
    const index: PrebuiltIndex = {
        format: PREBUILT_FORMAT,
        version: VERSION,
        chunks: Object.fromEntries(
            Object.entries(chunks).map(([name, text]) => [name, { bytes: text.length, items: 1 }]),
        ),
        examples,
    };
    return JSON.stringify(index);
}

describe('the browser backing', () => {
    const a = chunkOf([
        ['k1', item(1)],
        ['k2', item(2)],
    ]);
    const b = chunkOf([['k3', item(3)]]);
    const index = makeIndex(
        { [a.name]: a.text, [b.name]: b.text },
        { one: { chunks: [a.name], items: 2 }, both: { chunks: [a.name, b.name], items: 3 } },
    );

    it('hits for the items of the chunks an example reads, and misses for the rest', async () => {
        const log: string[] = [];
        const backing = (await PrebuiltItemBacking.open(
            VERSION,
            served({ 'index.json': index, [a.name]: a.text, [b.name]: b.text }, log),
        ))!;
        expect(backing.get('k1')).toBeUndefined(); // not fetched yet
        await backing.prepare('one');
        expect(backing.get('k1')).toEqual(item(1));
        expect(backing.get('k2')).toEqual(item(2));
        expect(backing.get('k3')).toBeUndefined(); // in a chunk this example does not read
        expect(backing.get('unknown')).toBeUndefined();
        await backing.prepare('both');
        expect(backing.get('k3')).toEqual(item(3));
        // Each chunk was fetched once, however many examples read it.
        expect(log).toEqual(['index.json', a.name, b.name]);
        expect(backing.has('one')).toBe(true);
        expect(backing.has('absent')).toBe(false);
    });

    it('fetches a chunk once when examples ask for it together', async () => {
        const log: string[] = [];
        const backing = (await PrebuiltItemBacking.open(
            VERSION,
            served({ 'index.json': index, [a.name]: a.text, [b.name]: b.text }, log),
        ))!;
        await Promise.all([
            backing.prepare('one'),
            backing.prepare('both'),
            backing.prepare('one'),
        ]);
        expect(log.filter((path) => path === a.name)).toHaveLength(1);
    });

    it('ignores a chunk that is missing, damaged or not the chunk its name says', async () => {
        const tampered = a.text.replace('header 1', 'header X');
        const damaged = {
            'index.json': index,
            [a.name]: tampered, // same name, other bytes
            // b is absent: a failed fetch
        };
        const backing = (await PrebuiltItemBacking.open(VERSION, served(damaged)))!;
        await backing.prepare('both');
        for (const key of ['k1', 'k2', 'k3']) expect(backing.get(key)).toBeUndefined();
        expect(backing.isLoaded(a.name)).toBe(false);
        expect(backing.isLoaded(b.name)).toBe(false);
        // Not JSON, though its name matches its text: also no chunk.
        const garbage = 'not json';
        const named = chunkName(garbage);
        const other = (await PrebuiltItemBacking.open(
            VERSION,
            served({
                'index.json': makeIndex({}, { x: { chunks: [named], items: 1 } }),
                [named]: garbage,
            }),
        ))!;
        await other.prepare('x');
        expect(other.isLoaded(named)).toBe(false);
        // A chunk that is JSON of the wrong shape.
        const wrong = JSON.stringify({ items: [['k', 1, 2]] });
        const wrongName = chunkName(wrong);
        const third = (await PrebuiltItemBacking.open(
            VERSION,
            served({
                'index.json': makeIndex({}, { x: { chunks: [wrongName], items: 1 } }),
                [wrongName]: wrong,
            }),
        ))!;
        await third.prepare('x');
        expect(third.isLoaded(wrongName)).toBe(false);
    });

    it('is no cache when the index is missing, damaged or another compiler made it', async () => {
        expect(await PrebuiltItemBacking.open(VERSION, served({}))).toBeUndefined();
        expect(
            await PrebuiltItemBacking.open(VERSION, served({ 'index.json': '<!doctype html>' })),
        ).toBeUndefined();
        expect(parseIndex('{"format":99}')).toBeUndefined();
        expect(
            await PrebuiltItemBacking.open('another-compiler', served({ 'index.json': index })),
        ).toBeUndefined();
    });

    it('is read-only, so that another tier can sit beside it', async () => {
        const backing = new PrebuiltItemBacking(JSON.parse(index), served({}));
        backing.set();
        expect(backing.get('anything')).toBeUndefined();
    });

    it('fetches over `fetch`, taking any failure or non-200 answer as no text', async () => {
        const seen: string[] = [];
        const fake = (async (url: string) => {
            seen.push(url);
            if (url.endsWith('missing')) return new Response('nope', { status: 404 });
            if (url.endsWith('throws')) throw new Error('offline');
            return new Response('body');
        }) as unknown as typeof fetch;
        const text = fetchTextFrom('/base/cache/', fake);
        expect(await text('index.json')).toBe('body');
        expect(await text('missing')).toBeUndefined();
        expect(await text('throws')).toBeUndefined();
        expect(seen[0]).toBe('/base/cache/index.json');
        expect(prebuiltCacheUrl('https://x.test/play/assets/checker.worker-1.js')).toBe(
            'https://x.test/play/cache/',
        );
        expect(prebuiltCacheUrl(undefined)).toBeUndefined();
        const direct = prebuiltFetch('https://x.test/play/cache/', fake);
        expect(await direct('abc.json')).toBe('body');
        expect(seen.at(-1)).toBe('https://x.test/play/cache/abc.json');
    });

    it('becomes the second tier of an item cache', async () => {
        const cache = new ItemCache({ version: VERSION });
        const backing = await openPrebuiltCache(
            cache,
            served({ 'index.json': index, [a.name]: a.text }),
        );
        expect(backing).toBeDefined();
        const other = new ItemCache({ version: 'else' });
        expect(await openPrebuiltCache(other, served({ 'index.json': index }))).toBeUndefined();
    });
});

describe('determinism', () => {
    const catalog = pickerCatalog();
    const some = (id: string) => ['hello', 'examples/snake.lm', 'benchmarks/crc32.lm'].includes(id);
    const text = (result: Precompiled) => [...result.files].sort(([a], [b]) => (a < b ? -1 : 1));

    it('groups the same items the same way when checks run again in one process', () => {
        // The bytes of an item embed numbers from process-global counters (the effect sets of its
        // schemes), which a second run in one process has moved on, so only a fresh process
        // reproduces the files (the next test). The keys and the grouping do not depend on them.
        const shape = (result: Precompiled) => ({
            examples: Object.fromEntries(
                Object.entries(result.index.examples).map(([id, e]) => [id, e.chunks.length]),
            ),
            chunks: result.chunks.map((c) => [c.items, c.examples]).sort(),
        });
        const first = precompileExamples({ version: VERSION, catalog, include: some });
        const second = precompileExamples({ version: VERSION, catalog, include: some });
        expect(first.chunks.length).toBeGreaterThan(2);
        expect(shape(second)).toEqual(shape(first));
        expect(first.failures).toEqual(second.failures);
    }, 120_000);

    it('gives the same bytes from two runs of the script, which also writes them', () => {
        const base = mkdtempSync(join(tmpdir(), 'laminar-precompile-'));
        try {
            const run = (name: string) => {
                const out = join(base, name);
                const done = Bun.spawnSync(
                    [
                        process.execPath,
                        join(import.meta.dirname, '../scripts/precompile-examples.ts'),
                        '--out',
                        out,
                        '--only',
                        '^(hello|examples/snake\\.lm|benchmarks/crc32\\.lm)$',
                    ],
                    { stderr: 'pipe', stdout: 'pipe' },
                );
                expect(done.exitCode).toBe(0);
                return out;
            };
            const a = run('a');
            const b = run('b');
            const names = readdirSync(a).sort();
            expect(names).toEqual(readdirSync(b).sort());
            expect(names.length).toBeGreaterThan(3);
            for (const name of names)
                expect(
                    readFileSync(join(a, name), 'utf8') === readFileSync(join(b, name), 'utf8'),
                ).toBe(true);
            // And it is the cache the library function describes, in the index's own version.
            const index = JSON.parse(readFileSync(join(a, 'index.json'), 'utf8'));
            expect(Object.keys(index.examples).sort()).toEqual([
                'benchmarks/crc32.lm',
                'examples/snake.lm',
                'hello',
            ]);
            expect(index.version).toBe(bundleVersion());
        } finally {
            rmSync(base, { recursive: true, force: true });
        }
    }, 120_000);

    it('replaces what the output directory held, so no old chunk lingers', () => {
        const base = mkdtempSync(join(tmpdir(), 'laminar-precompile-'));
        try {
            const result = precompileExamples({ version: VERSION, catalog, include: some });
            writeCache(join(base, 'cache'), result);
            writeFileSync(join(base, 'cache', 'stale.json'), '{}');
            writeCache(join(base, 'cache'), result);
            expect(readdirSync(join(base, 'cache')).sort()).toEqual(
                [...result.files.keys()].sort(),
            );
        } finally {
            rmSync(base, { recursive: true, force: true });
        }
    }, 120_000);
});

describe('the precompiled examples', () => {
    const catalog = pickerCatalog();
    let result: Precompiled;
    beforeAll(() => {
        result = precompileExamples({ version: VERSION, catalog });
    }, 300_000);

    it('has an index entry for every picker example, naming chunks that exist', () => {
        expect(Object.keys(result.index.examples).sort()).toEqual(Object.keys(catalog).sort());
        expect(Object.keys(catalog).length).toBeGreaterThan(100);
        for (const { chunks } of Object.values(result.index.examples))
            for (const name of chunks) expect(result.files.has(name)).toBe(true);
        for (const name of Object.keys(result.index.chunks))
            expect(result.files.has(name)).toBe(true);
        // Every chunk is the chunk its name says.
        for (const [name, text] of result.files)
            if (name !== 'index.json') expect(chunkName(text)).toBe(name);
    });

    it('stays within the build budget, which it can fail', () => {
        expect(budgetViolations(result, DEFAULT_BUDGET)).toEqual([]);
        expect(budgetViolations(result, { ...DEFAULT_BUDGET, totalGzipBytes: 1000 })).toHaveLength(
            1,
        );
        const smallest = { ...DEFAULT_BUDGET, largestChunkGzipBytes: 1000 };
        expect(budgetViolations(result, smallest).length).toBeGreaterThan(0);
        expect(
            budgetViolations(result, { ...DEFAULT_BUDGET, chunksPerExample: 0 }).length,
        ).toBeGreaterThan(0);
    });

    it('lets every example check with no miss, to the result an uncached check gives', async () => {
        let compared = 0;
        let clean = 0;
        for (const [id, example] of Object.entries(catalog)) {
            const cache = new ItemCache({ version: VERSION });
            const backing = (await openPrebuiltCache(
                cache,
                served(Object.fromEntries(result.files)),
            ))!;
            await backing.prepare(id);
            const check = (session?: CompileSession) => {
                try {
                    return checkPlaygroundSource(
                        example.source,
                        { typeErrors: 'defer', path: example.path, session, pure: example.pure },
                        true,
                    );
                } catch (error) {
                    return error instanceof Error ? error.message : String(error);
                }
            };
            const cached = check(sessionOf(cache));
            // The playground never checks without an item cache, so "uncached" is a cold one (which
            // `item-cache.test.ts` compares with a check that has none, over every example).
            const fresh = new ItemCache({ version: VERSION });
            const uncached = check(sessionOf(fresh));
            // A check misses only for what no check can store: a group with a diagnostic.
            expect(cache.stats.misses).toBe(fresh.stats.misses - fresh.stats.stores);
            if (result.index.examples[id]!.items) expect(cache.stats.hits).toBeGreaterThan(0);
            if (typeof cached === 'string' || typeof uncached === 'string') {
                expect(cached).toBe(uncached);
                continue;
            }
            expect(cached.diagnostics.map((d) => d.message)).toEqual(
                uncached.diagnostics.map((d) => d.message),
            );
            expect(cached.items).toEqual(uncached.items);
            expect(printTypedProgram(cached.program)).toBe(printTypedProgram(uncached.program));
            compared++;
            if (cached.diagnostics.length === 0 && !cache.stats.misses) clean++;
        }
        // The examples that check without a diagnostic find every item in the prebuilt cache.
        expect(compared).toBeGreaterThan(60);
        expect(clean).toBeGreaterThan(50);
    }, 600_000);
});
