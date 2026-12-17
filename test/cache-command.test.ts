// `laminar cache stats` and `laminar cache clear` (docs/plans/aggressive-caching.md, Phase 5).
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
    cacheStores,
    formatBytes,
    runCacheCommand,
    type CacheCommandIO,
    type CacheStore,
} from '../src/cache-command.ts';

let directory: string;
let original: string | undefined;
let originalItems: string | undefined;
beforeEach(() => {
    original = process.env.LAMINAR_BUILD_CACHE_DIR;
    originalItems = process.env.LAMINAR_CACHE;
    directory = mkdtempSync(join(tmpdir(), 'laminar-cache-command-'));
    process.env.LAMINAR_BUILD_CACHE_DIR = join(directory, 'builds');
    process.env.LAMINAR_CACHE = join(directory, 'laminar');
});
afterEach(() => {
    if (original === undefined) delete process.env.LAMINAR_BUILD_CACHE_DIR;
    else process.env.LAMINAR_BUILD_CACHE_DIR = original;
    if (originalItems === undefined) delete process.env.LAMINAR_CACHE;
    else process.env.LAMINAR_CACHE = originalItems;
    rmSync(directory, { recursive: true, force: true });
});

const key = (n: number) => n.toString(16).padStart(64, '0');

/** A build as `src/build-cache.ts` publishes it: a directory of its key. */
function entry(n: number, bytes = 100) {
    const path = join(process.env.LAMINAR_BUILD_CACHE_DIR!, key(n));
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'program'), 'x'.repeat(bytes));
    writeFileSync(join(path, 'manifest.json'), '{}');
    return path;
}

function run(...args: string[]) {
    let stdout = '';
    let stderr = '';
    const io: CacheCommandIO = {
        stdout: (text) => (stdout += text),
        stderr: (text) => (stderr += text),
    };
    return { status: runCacheCommand(args, io), stdout, stderr };
}

describe('cache stats', () => {
    it('reports an empty or missing cache as empty', () => {
        const result = run('stats', '--json');
        expect(result.status).toBe(0);
        expect(JSON.parse(result.stdout).build).toMatchObject({
            location: process.env.LAMINAR_BUILD_CACHE_DIR,
            entries: 0,
            bytes: 0,
        });
        mkdirSync(process.env.LAMINAR_BUILD_CACHE_DIR!, { recursive: true });
        expect(JSON.parse(run('stats', '--json').stdout).build.entries).toBe(0);
    });

    it('counts the builds, their size and their ages, and not what is not one', () => {
        entry(1, 1000);
        entry(2, 2000);
        mkdirSync(join(process.env.LAMINAR_BUILD_CACHE_DIR!, 'unrelated'));
        writeFileSync(join(process.env.LAMINAR_BUILD_CACHE_DIR!, 'notes.txt'), 'x');
        mkdirSync(join(process.env.LAMINAR_BUILD_CACHE_DIR!, `${key(3)}.lock`));
        const { build } = JSON.parse(run('stats', '--json').stdout);
        expect(build.entries).toBe(2);
        expect(build.bytes).toBe(3000 + 2 * 2);
        expect(build.notes['in progress']).toBe(1);
        expect(build.newest).toBeGreaterThanOrEqual(build.oldest);
        const text = run('stats');
        expect(text.stdout).toContain('build: ');
        expect(text.stdout).toContain('entries: 2');
        expect(text.stdout).toContain('size: 2.93 KB');
        expect(text.stdout).toContain(process.env.LAMINAR_BUILD_CACHE_DIR!);
    });

    it('refuses what it does not know', () => {
        const result = run('stats', '--bogus');
        expect(result.status).toBe(2);
        expect(result.stderr).toContain('Unknown argument --bogus');
    });
});

describe('cache clear', () => {
    it('removes every build and nothing else', () => {
        const first = entry(1);
        const second = entry(2, 5000);
        const other = join(process.env.LAMINAR_BUILD_CACHE_DIR!, 'unrelated');
        mkdirSync(other);
        const result = run('clear');
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('build: removed 2 entries');
        expect(existsSync(first) || existsSync(second)).toBe(false);
        expect(existsSync(other)).toBe(true);
        expect(JSON.parse(run('stats', '--json').stdout).build.entries).toBe(0);
        expect(run('clear').stdout).toContain('removed 0 entries');
    });

    it('leaves a build that is being built', () => {
        const busy = entry(1);
        mkdirSync(`${busy}.lock`);
        const free = entry(2);
        const result = run('clear', 'build');
        expect(result.stdout).toContain('removed 1 entry');
        expect(result.stdout).toContain('left 1 in use');
        expect(existsSync(busy)).toBe(true);
        expect(existsSync(free)).toBe(false);
    });

    it('works with no cache directory at all', () => {
        expect(run('clear').stdout).toContain('removed 0 entries');
        expect(existsSync(process.env.LAMINAR_BUILD_CACHE_DIR!)).toBe(false);
    });

    it('names its stores, and refuses one it has not got', () => {
        entry(1);
        const result = run('clear', 'nothing');
        expect(result.status).toBe(2);
        expect(result.stderr).toContain('Unknown cache store nothing');
        expect(existsSync(join(process.env.LAMINAR_BUILD_CACHE_DIR!, key(1)))).toBe(true);
        expect(run().status).toBe(2);
        expect(run('bogus').stderr).toContain('usage: laminar cache stats');
    });
});

describe('the stores', () => {
    it('are a list a store can be added to', () => {
        const stores = cacheStores();
        expect(stores.map((store) => store.name)).toEqual(['build', 'items']);
        // What a store has to provide, and the command works over, as `build` does.
        const kept: CacheStore = {
            name: 'other',
            summary: 'something else',
            stats: () => ({ location: '/nowhere', entries: 3, bytes: 2048, notes: { evicted: 1 } }),
            clear: () => ({ location: '/nowhere', removed: 3, bytes: 2048, skipped: 0 }),
        };
        expect(kept.stats().entries).toBe(3);
    });

    it('format their sizes', () => {
        expect(formatBytes(0)).toBe('0 B');
        expect(formatBytes(1023)).toBe('1023 B');
        expect(formatBytes(1536)).toBe('1.50 KB');
        expect(formatBytes(5 * 1024 * 1024)).toBe('5.00 MB');
        expect(formatBytes(123 * 1024 * 1024 * 1024)).toBe('123.0 GB');
    });
});

describe('laminar cache', () => {
    const cli = join(import.meta.dir, '../cli/laminar.ts');
    const laminar = (...args: string[]) =>
        spawnSync(process.execPath, [cli, 'cache', ...args], {
            encoding: 'utf8',
            env: process.env,
        });

    it('runs from the command line', () => {
        entry(1, 300);
        const stats = laminar('stats', '--json');
        expect(stats.status).toBe(0);
        expect(JSON.parse(stats.stdout).build.entries).toBe(1);
        const cleared = laminar('clear');
        expect(cleared.status).toBe(0);
        expect(cleared.stdout).toContain('build: removed 1 entry');
        expect(existsSync(join(process.env.LAMINAR_BUILD_CACHE_DIR!, key(1)))).toBe(false);
        const bad = laminar('clear', 'nothing');
        expect(bad.status).toBe(2);
        expect(bad.stderr).toContain('Unknown cache store nothing');
    });
});
