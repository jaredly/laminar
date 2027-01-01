// The on-disk item store (docs/done/aggressive-caching.md, Phase 6): round trips, corrupt and
// stale entries as misses, eviction, concurrent writers, and a second check that hits the store.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { testPlatformDirectory } from './platforms/test-platform.ts';
import { createHash } from 'node:crypto';
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    utimesSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sessionOf, ItemCache } from '../src/item-cache.ts';
import { ITEM_CODEC_VERSION, encodeValue, type EncodedItem } from '../src/cache/item-codec.ts';
import {
    clearItemStore,
    DirectoryItemBacking,
    itemStoreRoot,
    itemStoreStats,
} from '../src/cache/item-store.ts';
import { analyzeProgram, lowerCheckedProgram, MemoryModuleHost } from './module-check.ts';
import { canonical, difference, settled } from './cache-equivalence.ts';

let directory: string;
beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'laminar-item-store-'));
});
afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
});

let counter = 0;
/** A fresh store directory, so that tests do not see each other's entries. */
const freshRoot = () => join(directory, `store-${counter++}`);

const item = (name: string, size = 200): EncodedItem => ({
    header: `${name}:${'h'.repeat(size)}`,
    definitions: [`${name}-definition-0`, `${name}-definition-1`],
});

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
/** The file a key is stored in, as the store names it. */
const fileOf = (root: string, key: string) => join(root, `${sha(key)}.item`);

describe('DirectoryItemBacking', () => {
    it('returns what was stored, under the key it was stored under', () => {
        const root = freshRoot();
        const store = new DirectoryItemBacking(root);
        expect(store.get('a')).toBeUndefined();
        store.set('a', item('a'));
        store.set('b', item('b', 10));
        expect(store.get('a')).toEqual(item('a'));
        expect(store.get('b')).toEqual(item('b', 10));
        // A new process (a new store on the same directory) finds it too.
        expect(new DirectoryItemBacking(root).get('a')).toEqual(item('a'));
        expect(readdirSync(root).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    });

    it('keeps entries whose key is not a plain name', () => {
        const root = freshRoot();
        const store = new DirectoryItemBacking(root);
        const key = '../../escape/ key with spaces\n' + 'k'.repeat(300);
        store.set(key, item('odd'));
        expect(store.get(key)).toEqual(item('odd'));
        expect(readdirSync(root).sort()).toEqual([`${sha(key)}.item`, 'size']);
    });

    it('treats a truncated, altered or foreign file as a miss', () => {
        const root = freshRoot();
        const store = new DirectoryItemBacking(root);
        store.set('t', item('t'));
        const path = fileOf(root, 't');
        const text = readFileSync(path, 'utf8');

        writeFileSync(path, text.slice(0, text.length - 40));
        expect(store.get('t')).toBeUndefined();

        writeFileSync(path, text.replace('t:h', 't:z'));
        expect(store.get('t')).toBeUndefined();

        writeFileSync(path, 'not an entry at all');
        expect(store.get('t')).toBeUndefined();

        // A correct digest over a body that is not an item.
        const body = JSON.stringify(['an', 'array']);
        writeFileSync(path, `${sha(body)}\n${body}`);
        expect(store.get('t')).toBeUndefined();

        // Unreadable: something other than a file is in the way.
        rmSync(path);
        mkdirSync(path);
        expect(store.get('t')).toBeUndefined();
        expect(() => store.set('t', item('t'))).not.toThrow();
    });

    it('drops a failed write without raising', () => {
        freshRoot();
        // A file where the store's directory should be: every write fails.
        const blocked = join(directory, `blocked-${counter++}`);
        writeFileSync(blocked, 'not a directory');
        const store = new DirectoryItemBacking(join(blocked, 'items'));
        expect(() => store.set('x', item('x'))).not.toThrow();
        expect(store.get('x')).toBeUndefined();
    });

    it('evicts the least recently used entries past its bound, and a read keeps an entry', () => {
        const root = freshRoot();
        const writer = new DirectoryItemBacking(root);
        const keys = Array.from({ length: 10 }, (_, i) => `k${i}`);
        for (const key of keys) writer.set(key, item(key, 1000));
        // Age the entries: k0 is the oldest, k9 the newest.
        const old = new Date('2000-01-01T00:00:00Z').getTime();
        keys.forEach((key, i) => {
            const when = new Date(old + i * 1000 * 60);
            utimesSync(fileOf(root, key), when, when);
        });
        const unit = statSync(fileOf(root, 'k5')).size;

        const bounded = new DirectoryItemBacking(root, unit * 5);
        // Reading k0 makes it the most recent, so it survives the eviction its write causes.
        expect(bounded.get('k0')).toBeDefined();
        bounded.set('k10', item('k10', 1000));

        const left = readdirSync(root).filter((name) => name.endsWith('.item'));
        const total = left.reduce((sum, name) => sum + statSync(join(root, name)).size, 0);
        expect(total).toBeLessThanOrEqual(unit * 5);
        expect(existsSync(fileOf(root, 'k0'))).toBe(true);
        expect(existsSync(fileOf(root, 'k10'))).toBe(true);
        expect(existsSync(fileOf(root, 'k9'))).toBe(true);
        for (const key of ['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7']) {
            expect(existsSync(fileOf(root, key))).toBe(false);
        }
        expect(bounded.get('k1')).toBeUndefined();
        expect(bounded.get('k0')).toEqual(item('k0', 1000));
    });

    it('indexes its size, and scans again when the index is missing or cut short', () => {
        const root = freshRoot();
        const index = () =>
            readFileSync(join(root, 'size'), 'utf8')
                .split('\n')
                .reduce((sum, line) => sum + Number(line), 0);
        new DirectoryItemBacking(root).set('a', item('a'));
        new DirectoryItemBacking(root).set('b', item('b', 1000));
        expect(index()).toBe(itemStoreStats(root).bytes);
        for (const damaged of [undefined, '', '12', 'x\n']) {
            if (damaged === undefined) rmSync(join(root, 'size'));
            else writeFileSync(join(root, 'size'), damaged);
            new DirectoryItemBacking(root).set('c', item('c'));
            expect(index()).toBe(itemStoreStats(root).bytes);
        }
        clearItemStore(root);
        expect(readdirSync(root)).toEqual([]);
    });

    it('stays correct when several processes write and read one store', async () => {
        const root = freshRoot();
        const helper = join(import.meta.dir, 'item-store-writer.ts');
        const workers = 4;
        const runs = Array.from({ length: workers }, (_, worker) =>
            Bun.spawn([process.execPath, helper, root, String(worker), '25'], {
                stdout: 'ignore',
                stderr: 'ignore',
            }),
        );
        await Promise.all(runs.map((run) => run.exited));
        for (const run of runs) expect(run.exitCode).toBe(0);

        const store = new DirectoryItemBacking(root);
        for (let i = 0; i < 5; i++) {
            const key = `shared-${i}`;
            const expected = {
                header: sha(key).repeat(2000),
                definitions: [key, `${key}!`],
            };
            expect(store.get(key)).toEqual(expected);
        }
        for (let worker = 0; worker < workers; worker++) {
            for (let round = 0; round < 25; round++) {
                const key = `own-${worker}-${round}`;
                expect(store.get(key)?.definitions[0]).toBe(key);
            }
        }
        expect(readdirSync(root).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    });

    it('counts and clears what it holds, for the cache command', () => {
        const root = freshRoot();
        expect(new DirectoryItemBacking(root).get('x')).toBeUndefined();
        expect(existsSync(root)).toBe(false);
        const store = new DirectoryItemBacking(root);
        store.set('a', item('a'));
        store.set('b', item('b'));
        writeFileSync(join(root, 'unrelated.txt'), 'x');
        const stats = itemStoreStats(root);
        expect(stats.entries).toBe(2);
        expect(stats.bytes).toBeGreaterThan(0);
        expect(clearItemStore(root)).toMatchObject({ removed: 2 });
        expect(itemStoreStats(root).entries).toBe(0);
        expect(existsSync(join(root, 'unrelated.txt'))).toBe(true);
    });

    it('is under LAMINAR_CACHE when that is set, and under node_modules otherwise', () => {
        expect(itemStoreRoot({ LAMINAR_CACHE: '/tmp/somewhere' })).toBe('/tmp/somewhere/items');
        expect(itemStoreRoot({ LAMINAR_CACHE: '' })).toBe(
            join(process.cwd(), 'node_modules', '.cache', 'laminar', 'items'),
        );
    });
});

describe('ItemCache over a directory', () => {
    const files = {
        '/app/Dep.lm':
            'type Dep = Int\nimpl Dep {\n    fn one() { 1 }\n    fn two() { one() + 1 }\n}\n',
    };
    const text = 'import Dep\nDep.two() + 2';
    const root = (source: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text: source });
    const check = (options: Parameters<typeof analyzeProgram>[1]) =>
        analyzeProgram(root(text), { host: new MemoryModuleHost(files), ...options });

    it('restores what a second process checked, and what a fresh check makes', () => {
        const dir = freshRoot();
        const first = new ItemCache({ version: 'test', backing: new DirectoryItemBacking(dir) });
        const made = check({ session: sessionOf(first) });
        expect(first.stats.stores).toBeGreaterThan(0);

        // A second process: nothing in memory, everything from the directory.
        const second = new ItemCache({ version: 'test', backing: new DirectoryItemBacking(dir) });
        const restored = check({ session: sessionOf(second) });
        expect(second.stats.misses).toBe(0);
        expect(second.stats.hits).toBeGreaterThan(0);

        const uncached = check({});
        expect(
            difference(
                canonical(lowerCheckedProgram(settled(restored))),
                canonical(lowerCheckedProgram(settled(uncached))),
            ),
        ).toBeUndefined();
        expect(
            difference(
                canonical(lowerCheckedProgram(settled(made))),
                canonical(lowerCheckedProgram(settled(uncached))),
            ),
        ).toBeUndefined();
    });

    it('misses everything under another compiler version', () => {
        const dir = freshRoot();
        check({
            session: sessionOf(
                new ItemCache({ version: 'one', backing: new DirectoryItemBacking(dir) }),
            ),
        });
        const other = new ItemCache({ version: 'two', backing: new DirectoryItemBacking(dir) });
        check({ session: sessionOf(other) });
        expect(other.stats.hits).toBe(0);
        expect(other.stats.misses).toBeGreaterThan(0);
    });

    it('misses an entry of another codec version, and one that does not decode', () => {
        const dir = freshRoot();
        const backing = new DirectoryItemBacking(dir);
        const header = encodeValue({ published: [], layout: [], delta: {} }, 'item');
        const stale = header.replace(`[${ITEM_CODEC_VERSION},`, `[${ITEM_CODEC_VERSION + 1},`);
        expect(stale).not.toBe(header);
        backing.set('stale', { header: stale, definitions: [] });
        backing.set('broken', { header, definitions: ['not an encoded definition'] });
        const cache = new ItemCache({ version: 'test', backing });
        expect(cache.get('stale')).toBeUndefined();
        expect(cache.get('broken')).toBeUndefined();
    });
});

describe('laminar check with the item store', () => {
    const cli = join(import.meta.dir, '../cli/laminar.ts');
    const example = join(import.meta.dir, '../examples/language/flow.lm');
    const standalone = join(import.meta.dir, '../examples/pure/1-plain-fns.lm');

    /** One CLI run with its own store, and the item cache's counters from stderr. */
    function laminar(root: string, args: string[], extra: Record<string, string> = {}) {
        const result = Bun.spawnSync([process.execPath, cli, ...args], {
            env: { ...process.env, LAMINAR_CACHE: root, LAMINAR_CACHE_STATS: '1', ...extra },
        });
        return {
            status: result.exitCode,
            stdout: result.stdout.toString(),
            stderr: result.stderr.toString(),
        };
    }
    /** The item cache's counters, as `LAMINAR_CACHE_STATS=1` prints them at exit. */
    function counters(stderr: string) {
        const found = stderr.match(/item cache: (\d+) hits, (\d+) misses, (\d+) stores/);
        return found
            ? { hits: Number(found[1]), misses: Number(found[2]), stores: Number(found[3]) }
            : undefined;
    }
    const entries = (root: string) => {
        const items = join(root, 'items');
        return existsSync(items) ? readdirSync(items).filter((name) => name.endsWith('.item')) : [];
    };

    it('stores on the first check, and a second check of the same file hits the store', () => {
        const root = freshRoot();
        const first = laminar(root, ['check', standalone, '--platform', testPlatformDirectory]);
        expect(first.status).toBe(0);
        expect(first.stdout).toContain('ok');
        const cold = counters(first.stderr);
        expect(cold?.misses).toBeGreaterThan(0);
        expect(cold?.stores).toBe(cold?.misses);
        expect(entries(root).length).toBeGreaterThan(0);

        // Every group the first run stored is found by the second, which checks nothing.
        const second = laminar(root, ['check', standalone, '--platform', testPlatformDirectory]);
        expect(second.status).toBe(0);
        expect(counters(second.stderr)).toEqual({ hits: cold!.misses, misses: 0, stores: 0 });
    });

    it('hits the store for a platform application too', () => {
        const root = freshRoot();
        expect(laminar(root, ['check', example]).status).toBe(0);
        const second = laminar(root, ['check', example]);
        expect(second.status).toBe(0);
        expect(counters(second.stderr)?.misses).toBe(0);
        expect(counters(second.stderr)?.hits).toBeGreaterThan(0);
    });

    it('bypasses the store with --no-cache', () => {
        const root = freshRoot();
        const result = laminar(root, [
            'check',
            standalone,
            '--platform',
            testPlatformDirectory,
            '--no-cache',
        ]);
        expect(result.status).toBe(0);
        expect(counters(result.stderr)).toBeUndefined();
        expect(existsSync(join(root, 'items'))).toBe(false);
    });

    it('is emptied by cache clear items', () => {
        const root = freshRoot();
        expect(
            laminar(root, ['check', standalone, '--platform', testPlatformDirectory]).status,
        ).toBe(0);
        expect(entries(root).length).toBeGreaterThan(0);
        const cleared = laminar(root, ['cache', 'clear', 'items']);
        expect(cleared.status).toBe(0);
        expect(cleared.stdout).toContain('items: removed');
        expect(entries(root)).toEqual([]);
        expect(statSync(join(root, 'items')).isDirectory()).toBe(true);
    });
});
