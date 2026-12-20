import { it } from 'bun:test';
import { runVectorOn, runtimeVectors } from '../backend/runtime-spec-vectors.ts';

// Each vector runs as a standalone generated TypeScript module under Bun and Node, with exact
// integers. No vector is pinned: unlike native C, Go and Wasm, the TS runtime builds the
// operands of a failed `assertEqual`, so every vector keeps its reference outcome.
for (const { name, vector } of runtimeVectors)
    it(`TS: ${name}`, async () => {
        await runVectorOn('ts', vector);
    }, 120000);
