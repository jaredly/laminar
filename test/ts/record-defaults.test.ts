import { test } from 'bun:test';
import { recordDefaultSamples } from '../backend/record-default-samples.ts';
import { gate } from './phase6-gate.ts';

// Stage 4 of docs/plans/record-field-defaults-plan.md: defaults lower as ordinary values,
// so the TypeScript backend needs no default-specific path. Run the same samples the other
// backends use, under Bun and Node, in both integer modes.
test('record field defaults lower like written literals', () => {
    gate(
        recordDefaultSamples.map(({ name, source }) => ({ name, source })),
        'record_defaults',
    );
}, 180_000);
