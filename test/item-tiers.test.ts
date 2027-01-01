// The playground's runtime tiers (docs/done/aggressive-caching.md, Phase 8): memory, then
// IndexedDB, then the precompiled chunks, with computed items written back to the first two; the
// edit path through the item cache; and the whole-document cache reduced to a short-circuit.
import { describe, expect, it } from 'bun:test';
import { pickerCatalog } from '../scripts/checked-examples.ts';
import { countElaborationsAsync } from '../scripts/count-elaborations.ts';
import { precompileExamples } from '../scripts/precompile-examples.ts';
import { sessionOf, ItemCache, type ItemBacking } from '../src/item-cache.ts';
import type { EncodedItem } from '../src/cache/item-codec.ts';
import {
    openIndexedItemDatabase,
    PersistentItemBacking,
    TieredItemBacking,
    type ItemDatabase,
    type PersistentItemOptions,
} from '../src/cache/persistent-items.ts';
import type { CheckerReplyBody, CheckerRequestBody } from '../web/checker-protocol.ts';
import { checkerCacheEntries, createChecker } from '../web/checker-core.ts';
import {
    createTieredEditor,
    createTieredServer,
    openItemTiers,
    pageItemDatabase,
    scopeOf,
} from '../web/item-tiers.ts';
import { checkPlaygroundSource } from '../web/platform.ts';
import { fakeIndexedDb } from './fake-indexeddb.ts';
// Registers the bundled platforms the checker resolves, as the worker entry does.
import '../web/bundled-platform-files.ts';

const item = (name: string): EncodedItem => ({ header: `header ${name}`, definitions: [name] });

/** An `ItemBacking` over a map that records what it was asked. */
function recording(initial: Record<string, EncodedItem> = {}) {
    const held = new Map(Object.entries(initial));
    const log: string[] = [];
    const backing: ItemBacking = {
        get(key) {
            log.push(`get ${key}`);
            return held.get(key);
        },
        set(key, value) {
            log.push(`set ${key}`);
            held.set(key, value);
        },
    };
    return { backing, held, log };
}

describe('TieredItemBacking', () => {
    it('asks its tiers in order and stops at the first that has the item', () => {
        const first = recording({ a: item('a1') });
        const second = recording({ a: item('a2'), b: item('b2') });
        const tiered = new TieredItemBacking([first.backing, second.backing]);
        expect(tiered.get('a')).toEqual(item('a1'));
        expect(second.log).toEqual([]);
        expect(tiered.get('b')).toEqual(item('b2'));
        expect(first.log).toEqual(['get a', 'get b']);
        expect(tiered.get('c')).toBeUndefined();
        expect(second.log).toEqual(['get b', 'get c']);
    });

    it('offers a stored item to every tier, and a tier that throws is no tier', () => {
        const first = recording();
        const second = recording();
        const broken: ItemBacking = {
            get() {
                throw new Error('broken');
            },
            set() {
                throw new Error('broken');
            },
        };
        const tiered = new TieredItemBacking([broken, first.backing, second.backing]);
        tiered.set('k', item('k'));
        expect(first.held.get('k')).toEqual(item('k'));
        expect(second.held.get('k')).toEqual(item('k'));
        expect(tiered.get('k')).toEqual(item('k'));
        expect(tiered.get('nothing')).toBeUndefined();
    });
});

/** A persistent tier on a fresh fake database; `later` opens another over the same data. */
async function openPersistent(
    db = fakeIndexedDb(),
    version = 'v1',
    options: PersistentItemOptions = {},
) {
    const backing = await PersistentItemBacking.open(
        version,
        openIndexedItemDatabase(db.factory),
        options,
    );
    if (!backing) throw new Error('the fake database did not open');
    await backing.tidied;
    return { db, backing };
}

describe('PersistentItemBacking', () => {
    it('writes what is set behind the caller, and a later page prepares and reads it', async () => {
        const { db, backing } = await openPersistent();
        backing.set('a', item('a'));
        backing.set('b', item('b'));
        backing.commit('inspect|/p.lm', ['a', 'b', 'c']);
        // Nothing has been written yet, but the page's own `get` already sees it.
        expect(db.contents().items).toEqual({});
        expect(backing.get('a')).toEqual(item('a'));
        await backing.flush();
        expect(Object.keys(db.contents().items!).sort()).toEqual(['v1|a', 'v1|b']);
        expect(db.contents().manifests).toEqual({ 'v1|inspect|/p.lm': ['a', 'b', 'c'] });

        const { backing: later } = await openPersistent(db);
        // Before it is prepared, a new page has nothing.
        expect(later.get('a')).toBeUndefined();
        await later.prepare('inspect|/p.lm');
        expect(later.get('a')).toEqual(item('a'));
        expect(later.get('b')).toEqual(item('b'));
        expect(later.get('c')).toBeUndefined();
        expect(later.isPrepared('inspect|/p.lm')).toBe(true);
        // A scope nobody wrote is nothing, not an error.
        await later.prepare('inspect|/other.lm');
        expect(later.isPrepared('inspect|/other.lm')).toBe(true);
    });

    it('does not write again what it fetched, or wrote already', async () => {
        const { db, backing } = await openPersistent();
        backing.set('a', item('a'));
        await backing.flush();
        const puts = () => db.log.filter((entry) => entry === 'put items').length;
        expect(puts()).toBe(1);
        backing.set('a', item('a'));
        await backing.flush();
        expect(puts()).toBe(1);
    });

    it('batches the writes of a burst into one transaction', async () => {
        const { db, backing } = await openPersistent(fakeIndexedDb(), 'v1', { flushDelayMs: 5 });
        for (const name of ['a', 'b', 'c', 'd']) backing.set(name, item(name));
        backing.commit('check|/p.lm', ['a']);
        await Bun.sleep(50);
        expect(Object.keys(db.contents().items!)).toHaveLength(4);
        expect(db.log.filter((entry) => entry === 'put manifests')).toHaveLength(1);
        // The four items and the manifest went in one write transaction.
        expect(db.log.filter((entry) => entry.startsWith('open'))).toHaveLength(1);
    });

    it('drops the entries of other compiler versions when it opens', async () => {
        const db = fakeIndexedDb();
        const { backing: old } = await openPersistent(db, 'old');
        old.set('a', item('a'));
        old.commit('inspect|/p.lm', ['a']);
        await old.flush();
        expect(Object.keys(db.contents().items!)).toEqual(['old|a']);

        const { backing: current } = await openPersistent(db, 'new');
        expect(db.contents().items).toEqual({});
        expect(db.contents().manifests).toEqual({});
        // The new generation is untouched by being opened again.
        current.set('b', item('b'));
        current.commit('inspect|/p.lm', ['b']);
        await current.flush();
        await openPersistent(db, 'new');
        expect(Object.keys(db.contents().items!)).toEqual(['new|b']);
        // A prefix of another version is not that version.
        await openPersistent(db, 'ne');
        expect(db.contents().items).toEqual({});
    });

    it('clears a generation that has grown past its limit', async () => {
        const db = fakeIndexedDb();
        const { backing } = await openPersistent(db, 'v1');
        for (const name of ['a', 'b', 'c']) backing.set(name, item(name));
        backing.commit('inspect|/p.lm', ['a', 'b', 'c']);
        await backing.flush();
        const { backing: roomy } = await openPersistent(db, 'v1', { maxEntries: 3 });
        expect(Object.keys(db.contents().items!)).toHaveLength(3);
        expect(roomy.writable).toBe(true);
        await openPersistent(db, 'v1', { maxEntries: 2 });
        expect(db.contents().items).toEqual({});
        expect(db.contents().manifests).toEqual({});
    });

    it('ignores an entry that is not an item', async () => {
        const db = fakeIndexedDb();
        db.seed('manifests', { 'v1|inspect|/p.lm': ['good', 'bad', 7] });
        db.seed('items', { 'v1|good': item('good'), 'v1|bad': { header: 1 } });
        const { backing } = await openPersistent(db);
        await backing.prepare('inspect|/p.lm');
        expect(backing.get('good')).toEqual(item('good'));
        expect(backing.get('bad')).toBeUndefined();
    });

    it('bounds what it holds for reading', async () => {
        const db = fakeIndexedDb();
        db.seed('manifests', { 'v1|s': ['a', 'b', 'c'] });
        db.seed('items', { 'v1|a': item('a'), 'v1|b': item('b'), 'v1|c': item('c') });
        const { backing } = await openPersistent(db, 'v1', { maxWarm: 2 });
        await backing.prepare('s');
        expect([backing.get('a'), backing.get('b'), backing.get('c')].filter(Boolean)).toHaveLength(
            2,
        );
        expect(backing.get('c')).toBeDefined();
    });
});

describe('when the database does not work', () => {
    it('is no tier when it cannot be opened', async () => {
        for (const failures of [{ open: true }, { blocked: true }]) {
            const db = fakeIndexedDb(failures);
            expect(
                await PersistentItemBacking.open('v1', openIndexedItemDatabase(db.factory)),
            ).toBeUndefined();
        }
        const throws = {
            open() {
                throw new Error('SecurityError');
            },
        };
        expect(
            await PersistentItemBacking.open('v1', openIndexedItemDatabase(throws as never)),
        ).toBeUndefined();
        // And nothing at all is not a database.
        expect(pageItemDatabase({})).toBeUndefined();
        expect(pageItemDatabase({ indexedDB: null })).toBeUndefined();
    });

    it('stops writing after a quota error, and still serves what it holds', async () => {
        const db = fakeIndexedDb();
        db.seed('manifests', { 'v1|s': ['a'] });
        db.seed('items', { 'v1|a': item('a') });
        const { backing } = await openPersistent(db);
        await backing.prepare('s');
        db.failures.quota = true;
        backing.set('b', item('b'));
        backing.commit('s', ['a', 'b']);
        await backing.flush();
        expect(backing.writable).toBe(false);
        // Nothing was written, nothing threw, and the reads go on.
        expect(Object.keys(db.contents().items!)).toEqual(['v1|a']);
        expect(backing.get('a')).toEqual(item('a'));
        backing.set('c', item('c'));
        await backing.flush();
        expect(backing.get('c')).toBeUndefined();
    });

    it('stops writing when a value cannot be stored', async () => {
        const db = fakeIndexedDb({ clone: true });
        const { backing } = await openPersistent(db);
        backing.set('a', item('a'));
        await backing.flush();
        expect(backing.writable).toBe(false);
    });

    it('treats a read that fails as a miss, and may try the scope again', async () => {
        const db = fakeIndexedDb();
        db.seed('manifests', { 'v1|s': ['a'] });
        db.seed('items', { 'v1|a': item('a') });
        const { backing } = await openPersistent(db);
        db.failures.read = true;
        await backing.prepare('s');
        expect(backing.get('a')).toBeUndefined();
        expect(backing.isPrepared('s')).toBe(false);
        db.failures.read = false;
        await backing.prepare('s');
        expect(backing.get('a')).toEqual(item('a'));
    });

    it('never throws for a database that rejects everything', async () => {
        const rejecting: ItemDatabase = {
            get: () => Promise.reject(new Error('no')),
            put: () => Promise.reject(new Error('no')),
            keys: () => Promise.reject(new Error('no')),
            delete: () => Promise.reject(new Error('no')),
        };
        const backing = await PersistentItemBacking.open('v1', rejecting);
        expect(backing).toBeDefined();
        await backing!.tidied;
        await backing!.prepare('s');
        backing!.set('a', item('a'));
        backing!.commit('s', ['a']);
        await backing!.flush();
        expect(backing!.writable).toBe(false);
        expect(backing!.get('a')).toBeUndefined();
    });

    it('checks as it does with no database', async () => {
        const source = 'fn double(x: Int) { x * 2 }\nConsole.print("hi")';
        const plain = new ItemCache({ version: 'v1' });
        const baseline = createChecker((s, o, d) =>
            checkPlaygroundSource(s, { ...o, session: sessionOf(plain) }, d),
        ).handle({ kind: 'inspect', source, backend: 'reference' });
        for (const failures of [{ quota: true }, { read: true }, { clone: true }]) {
            const db = fakeIndexedDb(failures);
            const page = await tieredPage(db);
            const reply = await page.ask({ kind: 'inspect', source, backend: 'reference' });
            await page.flush();
            expect(reply).toEqual(baseline);
        }
    });
});

describe('the editor tiers', () => {
    it('keeps what an analysis read under the edit scope, for the next page', async () => {
        const db = fakeIndexedDb();
        const load = async () => {
            const cache = new ItemCache({ version: 'v1' });
            const tiers = openItemTiers(cache, {
                version: 'v1',
                database: openIndexedItemDatabase(db.factory),
            });
            const editor = createTieredEditor(cache, tiers);
            await editor.prepare('/playground/main.lm', undefined);
            return { cache, editor, opened: await tiers };
        };
        const analyze = (page: Awaited<ReturnType<typeof load>>) =>
            page.editor.record('/playground/main.lm', () =>
                checkPlaygroundSource('fn main() { Console.print("x") }\n', {
                    session: sessionOf(page.cache),
                }),
            );

        const first = await load();
        analyze(first);
        expect(first.cache.stats.stores).toBeGreaterThan(0);
        await first.opened.persistent!.flush();

        const second = await load();
        expect(second.opened.persistent!.isPrepared(scopeOf('edit', '/playground/main.lm'))).toBe(
            true,
        );
        analyze(second);
        expect(second.cache.stats.stores).toBe(0);
        expect(second.cache.stats.hits).toBeGreaterThan(0);
    });
});

/** A checker worker's page load: a fresh item cache with its tiers, and the request loop. */
async function tieredPage(
    db: ReturnType<typeof fakeIndexedDb>,
    options: { version?: string; prebuilt?: Map<string, string> } = {},
) {
    const version = options.version ?? 'v1';
    const cache = new ItemCache({ version });
    const tiers = openItemTiers(cache, {
        version,
        database: openIndexedItemDatabase(db.factory),
        ...(options.prebuilt && {
            fetchText: async (path: string) => options.prebuilt!.get(path),
        }),
    });
    const checker = createChecker((source, checkOptions, defaultPlatform) =>
        checkPlaygroundSource(
            source,
            { ...checkOptions, session: sessionOf(cache) },
            defaultPlatform,
        ),
    );
    const serve = createTieredServer(cache, tiers, (request) => checker.handle(request));
    const ask = (request: CheckerRequestBody) =>
        new Promise<CheckerReplyBody>((resolve) => serve(request, resolve));
    const opened = await tiers;
    return {
        cache,
        ask,
        opened,
        checker,
        /** Write what is queued, as the timer would. */
        flush: async () => {
            await opened.persistent?.flush();
        },
    };
}

/** What a request costs: the definitions elaborated, and the cache's hits and misses. */
async function measured(page: Awaited<ReturnType<typeof tieredPage>>, request: CheckerRequestBody) {
    const before = { ...page.cache.stats };
    const counted = await countElaborationsAsync(() => page.ask(request));
    return {
        reply: counted.value,
        elaborated: counted.elaborations,
        hits: page.cache.stats.hits - before.hits,
        misses: page.cache.stats.misses - before.misses,
        stores: page.cache.stats.stores - before.stores,
        rebased: page.cache.stats.rebased - before.rebased,
    };
}

// A default-platform check reads every group twice (its two passes over the root and the
// document), so an item that is checked is elaborated this many times.
const passes = 2;

const doc = (changes: { base?: string; other?: string; comment?: string } = {}) =>
    [
        changes.comment ?? '// a document',
        changes.base ?? 'fn base(x: Int) { x + 1 }',
        'fn user1(x: Int) { base(x) }',
        'fn user2(x: Int) { user1(x) }',
        changes.other ?? 'fn unrelated(x: Int) { x * 3 }',
        'fn alone(x: Int) { x - 1 }',
        'Console.print("go")',
    ].join('\n');

describe('the tiers behind the checker', () => {
    it('finds in IndexedDB what an earlier page computed, and computes nothing', async () => {
        const db = fakeIndexedDb();
        const first = await tieredPage(db);
        const cold = await measured(first, {
            kind: 'inspect',
            source: doc(),
            backend: 'reference',
        });
        expect(cold.elaborated).toBeGreaterThan(0);
        expect(cold.misses).toBeGreaterThan(0);
        await first.flush();
        expect(Object.keys(db.contents().items!).length).toBeGreaterThan(0);
        expect(Object.keys(db.contents().manifests!)).toEqual([
            `v1|${scopeOf('inspect', undefined)}`,
        ]);

        // The next page load has an empty memory and finds everything in IndexedDB.
        const second = await tieredPage(db);
        const warm = await measured(second, {
            kind: 'inspect',
            source: doc(),
            backend: 'reference',
        });
        expect(warm.misses).toBe(0);
        expect(warm.elaborated).toBe(0);
        expect(warm.hits).toBe(cold.hits + cold.misses);
        expect(warm.reply).toEqual(cold.reply);
    });

    it('answers a request at once when there is nothing to fetch', async () => {
        const db = fakeIndexedDb();
        const page = await tieredPage(db);
        const replies: CheckerReplyBody[] = [];
        const request: CheckerRequestBody = {
            kind: 'inspect',
            source: doc(),
            backend: 'reference',
        };
        const serve = createTieredServer(page.cache, Promise.resolve(page.opened), (r) =>
            page.checker.handle(r),
        );
        // The first request of a scope fetches its manifest.
        serve(request, (body) => replies.push(body));
        expect(replies).toHaveLength(0);
        await Bun.sleep(20);
        expect(replies).toHaveLength(1);
        // Once the scope is prepared, the next is answered before `serve` returns.
        serve({ ...request, source: `${request.source}\n` }, (body) => replies.push(body));
        expect(replies).toHaveLength(2);
    });

    it('reads IndexedDB before the precompiled chunks, and writes back only what it computed', async () => {
        const catalog = pickerCatalog();
        const made = precompileExamples({
            version: 'v1',
            catalog,
            include: (id) => id === 'hello',
        });
        const prebuilt = made.files as Map<string, string>;
        const hello = catalog.hello!;
        const db = fakeIndexedDb();

        const first = await tieredPage(db, { prebuilt });
        expect(first.opened.prebuilt).toBeDefined();
        const plain = await measured(first, {
            kind: 'inspect',
            source: hello.source,
            backend: 'reference',
            path: hello.path,
            example: 'hello',
        });
        // Every item came from the chunks: nothing computed, nothing written back.
        expect(plain.misses).toBe(0);
        expect(plain.elaborated).toBe(0);
        await first.flush();
        expect(db.contents().items).toEqual({});

        // An edit computes its item; that one goes to IndexedDB, the rest stay in the chunks.
        const edited = `${hello.source}\nfn added(x: Int) { x + 40 }`;
        const edit = await measured(first, {
            kind: 'inspect',
            source: edited,
            backend: 'reference',
            path: hello.path,
            example: 'hello',
        });
        expect(edit.misses).toBeGreaterThan(0);
        expect(edit.misses).toBeLessThan(plain.hits);
        await first.flush();
        const written = Object.keys(db.contents().items!);
        // The checked items, and the unchanged ones the edit moved (the entry the platform links
        // after the document's end): a hit that is found elsewhere in the file is stored as it is
        // now, which writes it back too.
        expect(edit.rebased).toBeGreaterThan(0);
        expect(written).toHaveLength(edit.stores + edit.rebased);

        // A new page with both tiers computes nothing for the edited document.
        const second = await tieredPage(db, { prebuilt });
        const back = await measured(second, {
            kind: 'inspect',
            source: edited,
            backend: 'reference',
            path: hello.path,
            example: 'hello',
        });
        expect(back.misses).toBe(0);
        expect(back.elaborated).toBe(0);
        expect(back.reply).toEqual(edit.reply);

        // Without the chunks, what IndexedDB holds (the edited item and the moved ones) is still
        // found there, and what only the chunks had is computed.
        const third = await tieredPage(db);
        const without = await measured(third, {
            kind: 'inspect',
            source: edited,
            backend: 'reference',
            path: hello.path,
        });
        expect(without.hits).toBeGreaterThanOrEqual(written.length);
        expect(without.misses).toBeGreaterThan(0);
        expect(without.misses).toBeLessThan(plain.hits);
    }, 60_000);

    it('does not use entries another compiler version left', async () => {
        const db = fakeIndexedDb();
        const old = await tieredPage(db, { version: 'old' });
        await measured(old, { kind: 'inspect', source: doc(), backend: 'reference' });
        await old.flush();
        const next = await tieredPage(db, { version: 'new' });
        await next.opened.persistent!.tidied;
        expect(db.contents().items).toEqual({});
        const cold = await measured(next, { kind: 'inspect', source: doc(), backend: 'reference' });
        // What a check with nothing stored does: the same lookups, the same misses.
        const nothing = await measured(await tieredPage(fakeIndexedDb(), { version: 'new' }), {
            kind: 'inspect',
            source: doc(),
            backend: 'reference',
        });
        expect(cold.misses).toBeGreaterThan(0);
        expect({ hits: cold.hits, misses: cold.misses }).toEqual({
            hits: nothing.hits,
            misses: nothing.misses,
        });
    });

    it('is no tier without a version or a database', async () => {
        const cache = new ItemCache({ version: '' });
        const db = fakeIndexedDb();
        const none = await openItemTiers(cache, {
            version: '',
            database: openIndexedItemDatabase(db.factory),
        });
        expect(none).toEqual({});
        const failing = await openItemTiers(new ItemCache({ version: 'v1' }), {
            version: 'v1',
            database: openIndexedItemDatabase(fakeIndexedDb({ open: true }).factory),
        });
        expect(failing).toEqual({});
    });
});

describe('editing a document', () => {
    /** One page, one document, edited. Each row is checked against the same checker. */
    async function edits() {
        const page = await tieredPage(fakeIndexedDb());
        const check = (source: string) =>
            measured(page, { kind: 'inspect', source, backend: 'reference' });
        const first = await check(doc());
        return { page, check, first };
    }

    it('elaborates nothing for an identical, or a comment-only, edit', async () => {
        const { check, first } = await edits();
        expect(first.elaborated).toBeGreaterThan(5);
        expect((await check(doc())).elaborated).toBe(0);
        const comment = await check(doc({ comment: '// a different\n// comment\n' }));
        expect(comment.elaborated).toBe(0);
        expect(comment.misses).toBe(0);
    });

    it('elaborates exactly the edited function when its interface is unchanged', async () => {
        const { check } = await edits();
        const body = await check(doc({ base: 'fn base(x: Int) { x + 2 }' }));
        expect(body.elaborated).toBe(passes);
        expect(body.misses).toBe(passes);
        // And one function added elaborates one function.
        const added = await check(doc({ base: 'fn base(x: Int) { x + 2 }\nfn fresh() { 7 }' }));
        expect(added.elaborated).toBe(passes);
    });

    it('elaborates a function and what its changed interface reaches', async () => {
        const { check } = await edits();
        // `base` now returns a String, so `user1` and `user2` follow it. `unrelated` and `alone`
        // do not, and the top-level expression does not use any of them.
        const interfaceChange = await check(doc({ base: 'fn base(x: Int) { "s" }' }));
        expect(interfaceChange.reply.kind).toBe('inspected');
        expect(interfaceChange.misses).toBe(3 * passes);
        expect(interfaceChange.elaborated).toBe(3 * passes);
        // Going back is free: those items are still held.
        const back = await check(doc());
        expect(back.elaborated).toBe(0);
        expect(back.misses).toBe(0);
    });

    it('does the same work whether the edit comes from this page or an earlier one', async () => {
        const db = fakeIndexedDb();
        const first = await tieredPage(db);
        await measured(first, { kind: 'inspect', source: doc(), backend: 'reference' });
        await first.flush();
        // A second page load: its first check is of the edited document.
        const second = await tieredPage(db);
        const edited = await measured(second, {
            kind: 'inspect',
            source: doc({ other: 'fn unrelated(x: Int) { x * 5 }' }),
            backend: 'reference',
        });
        expect(edited.elaborated).toBe(passes);
        expect(edited.misses).toBe(passes);
    });
});

describe('the whole-document cache', () => {
    it('is only a short-circuit for identical re-requests', async () => {
        expect(checkerCacheEntries).toBe(2);
        const page = await tieredPage(fakeIndexedDb());
        const real = page.checker.check;
        // Three documents through a cache of two: the first is forgotten ...
        const docs = [
            doc(),
            doc({ comment: '// 2' }),
            doc({ other: 'fn unrelated(x: Int) { x }' }),
        ];
        for (const source of docs)
            await page.ask({ kind: 'inspect', source, backend: 'reference' });
        expect(real.size).toBeLessThanOrEqual(checkerCacheEntries);
        // ... and asking for it again is a re-check, which the item cache answers.
        const again = await measured(page, {
            kind: 'inspect',
            source: docs[0]!,
            backend: 'reference',
        });
        expect(again.elaborated).toBe(0);
        expect(again.misses).toBe(0);
        expect(again.hits).toBeGreaterThan(0);
        // An identical request in a row does not even look the items up.
        const same = await measured(page, {
            kind: 'inspect',
            source: docs[0]!,
            backend: 'reference',
        });
        expect(same.hits).toBe(0);
        expect(same.misses).toBe(0);
    });

    it('serves the strict check of a clean document from the inspection', async () => {
        const page = await tieredPage(fakeIndexedDb());
        await page.ask({ kind: 'inspect', source: doc(), backend: 'reference' });
        const run = await measured(page, { kind: 'check', source: doc(), accepted: [] });
        expect(run.reply.kind).toBe('prepared');
        // No item was even looked up for the strict check.
        expect(run.hits + run.misses).toBe(0);
    });
});

it('records the keys a check read', () => {
    const cache = new ItemCache({ version: 'v1' });
    const check = (source: string) =>
        cache.recordKeys(() => checkPlaygroundSource(source, { session: sessionOf(cache) }));
    const first = check(doc());
    expect(first.keys.size).toBeGreaterThan(5);
    // Hits are recorded too, so the second check reads the same keys.
    const second = check(doc());
    expect([...second.keys].sort()).toEqual([...first.keys].sort());
    // An edited function has a new key in each of the two passes of the check.
    const edited = check(doc({ base: 'fn base(x: Int) { x + 9 }' }));
    expect(edited.keys.size).toBe(first.keys.size);
    expect([...edited.keys].filter((key) => !first.keys.has(key))).toHaveLength(passes);
});

describe('the hot-reload worker', () => {
    it('fetches the persistent items at load, and writes what it checks back', async () => {
        const version = 'hot-test';
        const build = await Bun.build({
            entrypoints: [new URL('../web/hot.worker.ts', import.meta.url).pathname],
            target: 'browser',
            format: 'iife',
            define: { __LAMINAR_COMPILER_VERSION__: JSON.stringify(version) },
        });
        expect(build.success).toBe(true);
        const bundle = await build.outputs[0]!.text();

        const db = fakeIndexedDb();
        const source = 'fn double(x: Int) { x * 2 }\nConsole.print("go")';
        // The checker worker's side: it checked the document for an inspection and for Run.
        const page = await tieredPage(db, { version });
        await page.ask({ kind: 'inspect', source, backend: 'reference' });
        const prepared = await page.ask({ kind: 'check', source, accepted: [] });
        if (prepared.kind !== 'prepared') throw new Error(`unexpected ${prepared.kind}`);
        await page.flush();
        const seeded = Object.keys(db.contents().items!);
        expect(seeded.length).toBeGreaterThan(0);

        const messages: { kind: string }[] = [];
        const worker = {
            onmessage: null as null | ((event: { data: unknown }) => void),
            postMessage: (message: { kind: string }) => messages.push(message),
        };
        const original = (globalThis as { indexedDB?: unknown }).indexedDB;
        (globalThis as { indexedDB?: unknown }).indexedDB = db.factory;
        try {
            new Function('self', bundle)(worker);
            // The load adopts the checker's program, so the worker checks nothing of its own.
            db.log.length = 0;
            worker.onmessage!({
                data: {
                    kind: 'load',
                    request: 1,
                    source,
                    engine: 'reference',
                    checked: prepared.checked,
                },
            });
            await Bun.sleep(50);
            expect(messages.find((message) => message.kind === 'ready')).toBeDefined();
            // It asked for the manifest of the document's inspection and then for its items.
            expect(db.log.filter((entry) => entry === 'get manifests')).toHaveLength(1);
            expect(db.log.filter((entry) => entry === 'get items').length).toBeGreaterThan(0);

            // A swap checks the edited document in the worker; the edited item is written back.
            const edited = source.replace('x * 2', 'x * 3');
            worker.onmessage!({
                data: { kind: 'swap-check', request: 2, source: edited, accepted: [] },
            });
            expect(messages.some((message) => message.kind === 'swap-checked')).toBe(true);
            await Bun.sleep(300);
            expect(Object.keys(db.contents().items!).length).toBeGreaterThan(seeded.length);
        } finally {
            (globalThis as { indexedDB?: unknown }).indexedDB = original;
        }
    }, 60_000);
});
