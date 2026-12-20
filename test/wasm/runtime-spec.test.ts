import { it } from 'bun:test';
import {
    pinnedVectorDifferences,
    runVectorOn,
    runtimeVectors,
} from '../backend/runtime-spec-vectors.ts';

// Each vector runs through the direct Wasm backend.
for (const { name, vector } of runtimeVectors)
    it(`Wasm: ${name}`, async () => {
        await runVectorOn('wasm', vector, pinnedVectorDifferences[name]);
    }, 120000);
