import { test } from 'bun:test';
import { forLoopSamples } from './backend/for-loop-samples.ts';
import { gate } from './ts/phase6-gate.ts';
test('TypeScript for loops agree with the reference', () => {
    gate(forLoopSamples, 'for_loops');
}, 180_000);
