import { it } from 'bun:test';
import { executionEnabled } from '../backend/backends.ts';
import {
    pinnedVectorDifferences,
    runVectorOn,
    runtimeVectors,
} from '../backend/runtime-spec-vectors.ts';

// Each vector runs through native C at -O0 under sanitizers and at -O2.
const execute = executionEnabled('native') ? it : it.skip;

for (const { name, vector } of runtimeVectors)
    execute(
        `native C: ${name}`,
        async () => {
            await runVectorOn('native', vector, pinnedVectorDifferences[name]);
        },
        120000,
    );
