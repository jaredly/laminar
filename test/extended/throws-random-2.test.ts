import { it } from 'bun:test';
import { checkRandomBatch, compiledRandomCases } from '../backend/random-cases.ts';

it(
    'type checks and runs every generated program on the reference (batch 2)',
    () => checkRandomBatch('throws', 1),
    60_000,
);

for (const c of compiledRandomCases('throws', 1)) (c.enabled ? it : it.skip)(c.name, c.run, 60_000);
