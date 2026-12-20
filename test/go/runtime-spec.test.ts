import { it } from 'bun:test';
import { executionEnabled } from '../backend/backends.ts';
import {
    pinnedVectorDifferences,
    runVectorOn,
    runtimeVectors,
} from '../backend/runtime-spec-vectors.ts';

const execute = executionEnabled('go') ? it : it.skip;

for (const { name, vector } of runtimeVectors)
    execute(
        `Go: ${name}`,
        async () => {
            await runVectorOn('go', vector, pinnedVectorDifferences[name]);
        },
        120000,
    );
