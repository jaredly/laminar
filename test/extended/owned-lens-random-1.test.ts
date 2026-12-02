import { it } from 'bun:test';
import { checkRandomBatch, compiledRandomCases } from '../backend/random-cases.ts';

it(
    'type checks and runs every generated program on the reference (batch 1)',
    () => checkRandomBatch('owned-lens', 0),
    60_000,
);
it(
    'type checks and runs every generated task program on the reference (batch 1)',
    () => checkRandomBatch('owned-lens', 0, true),
    60_000,
);

for (const c of compiledRandomCases('owned-lens', 0))
    (c.enabled ? it : it.skip)(c.name, c.run, 60_000);
