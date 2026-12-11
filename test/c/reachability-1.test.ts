import { it } from 'bun:test';
import { checkReachability } from './reachability.ts';

it(
    'never calls a function it dropped, across execution samples (batch 1)',
    () => checkReachability(0),
    60_000,
);
