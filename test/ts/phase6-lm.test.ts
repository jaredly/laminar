import { expect, test } from 'bun:test';
import { corpusFiles, corpusCases, rejection } from '../backend/lm-corpus.ts';
import coverage from './phase6-lm-coverage.json' with { type: 'json' };
import { gate, type Sample } from './phase6-gate.ts';
test('Phase 6 legacy lm corpus accounts for every checker-accepted body', () => {
    const accepted: Sample[] = [];
    for (const file of corpusFiles) {
        const result = corpusCases(file),
            manifest = coverage[file as keyof typeof coverage];
        expect(result.rejectedDefinitions).toEqual(manifest.rejectedDefinitions);
        expect([...manifest.claimed, ...manifest.rejected.map((r) => r.name)].sort()).toEqual(
            result.cases.map((c) => c.name).sort(),
        );
        for (const s of result.cases) {
            const rejected = manifest.rejected.find((r) => r.name === s.name);
            if (rejected) expect(rejection(s.source)).toBe(rejected.code);
            else accepted.push(s);
        }
    }
    gate(accepted, 'lm');
}, 180_000);
