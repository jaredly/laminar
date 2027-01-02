import { expect, test } from 'bun:test';
import { compileTs, checkSource } from '../backend/checked-source.ts';
import { checkedEntry } from '@/src/entry-boundary.ts';
import { gate, type Sample } from './phase6-gate.ts';
import coverage from './phase6-coverage.json' with { type: 'json' };
const sources = new Map<string, Sample>();
const paths = [...new Bun.Glob('*samples.ts').scanSync(import.meta.dir + '/../backend')].sort();
const keys: string[] = [];
for (const path of [...paths, 'corpus.ts']) {
    const module = await import('../backend/' + path);
    for (const [family, raw] of Object.entries(module)) {
        const records = Array.isArray(raw) ? raw : [raw];
        const samples = records
            .map((s: any) => (Array.isArray(s) ? { name: s[0], source: s[1] } : s))
            // A fixture that the checker must refuse has no program to run.
            .filter((s: any) => !s?.feature?.rejects);
        if (
            !samples.length ||
            !samples.every(
                (s: any) => s && typeof s.name === 'string' && typeof s.source === 'string',
            )
        )
            continue;
        const key = path + ':' + family;
        keys.push(key);
        const manifest = coverage[key as keyof typeof coverage];
        test('Phase 6 complete enumeration: ' + key, () => {
            expect(manifest).toBeDefined();
            expect([...manifest.claimed, ...Object.keys(manifest.deferred)].sort()).toEqual(
                samples.map((s) => s.name).sort(),
            );
            for (const s of samples)
                if (Object.hasOwn(manifest.deferred, s.name))
                    expect(() => compileTs(checkSource(checkedEntry(s.source)))).toThrow(
                        expect.objectContaining({ code: 'unsupported-import' }),
                    );
        });
        for (const s of samples)
            if (manifest?.claimed.includes(s.name as never))
                sources.set(s.source, { ...s, name: key + ': ' + s.name });
    }
}
test('Phase 6 family inventory has no stale entries', () =>
    expect(Object.keys(coverage).sort()).toEqual(keys.sort()));
const samples = [...sources.values()];
for (let start = 0; start < samples.length; start += 100) {
    const batch = samples.slice(start, start + 100);
    test(
        `Phase 6 full synchronous corpus ${start}..${start + batch.length} of ${samples.length}`,
        () => gate(batch, 'corpus_' + start),
        180_000,
    );
}
