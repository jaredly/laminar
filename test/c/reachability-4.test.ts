import { it } from 'bun:test';
import { checkReachability } from './reachability.ts';

it(
    'never calls a function it dropped, across execution samples (batch 4)',
    () => checkReachability(3),
    60_000,
);
