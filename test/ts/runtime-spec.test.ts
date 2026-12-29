import { it } from 'bun:test';
import {
    runVectorOn,
    runtimeVectors,
    tsPinnedDifferences,
} from '../backend/runtime-spec-vectors.ts';

// Each vector runs as a standalone generated TypeScript module under Bun and Node, with exact
// integers.
for (const { name, vector } of runtimeVectors)
    it(`TS: ${name}`, async () => {
        await runVectorOn('ts', vector, tsPinnedDifferences[name]);
    }, 120000);
