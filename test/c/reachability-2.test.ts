import { it } from 'bun:test';
import { checkReachability } from './reachability.ts';

it(
    'never calls a function it dropped, across execution samples (batch 2)',
    () => checkReachability(1),
    60_000,
);
