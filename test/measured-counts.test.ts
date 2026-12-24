// Counts that a compile or a check may not exceed. Each ceiling is what the code does today, read
// from these counters: a count that rises means work was repeated, not that the machine got slower.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileWasmSource } from './backend/checked-source.ts';
import { ItemCache, sessionOf } from '@/src/item-cache.ts';
import { checkPlaygroundSource } from '@/web/platform.ts';
import { importedSchemes } from '@/src/core/ir-scheme.ts';
import { verifierRuns } from '@/src/verified-memo.ts';

const unions = readFileSync(join(import.meta.dir, '../examples/unions.lm'), 'utf8');

test('a check parses each distinct text once, and an unchanged recheck parses none', () => {
    const cache = new ItemCache();
    const check = (text: string): number => {
        const before = cache.parses.stats.misses;
        const { diagnostics } = checkPlaygroundSource(text, { session: sessionOf(cache) });
        expect(diagnostics).toEqual([]);
        return cache.parses.stats.misses - before;
    };
    // The first check parses five texts, one for each the program reads; the memo answers the rest.
    expect(check(unions)).toBeLessThanOrEqual(5);
    expect(check(unions)).toBe(0);
    // An edit of the document parses it and the root that links it.
    expect(check(`${unions}\n// edit\n`)).toBeLessThanOrEqual(2);
});

test('a warm compile runs each verifier at most this often, and imports this many schemes', () => {
    // The first compile in a process fills the builtin tables, so it is not counted.
    compileWasmSource(unions);
    const runs = { ...verifierRuns };
    const imported = importedSchemes.count;
    compileWasmSource(unions);
    const done = (name: keyof typeof verifierRuns) => verifierRuns[name] - runs[name];
    expect(done('typed')).toBeGreaterThan(0);
    expect(done('typed')).toBeLessThanOrEqual(8);
    expect(done('optimized')).toBeLessThanOrEqual(1);
    expect(done('representations')).toBeLessThanOrEqual(2);
    expect(done('concrete')).toBeLessThanOrEqual(1);
    expect(importedSchemes.count - imported).toBeLessThanOrEqual(108);
});
