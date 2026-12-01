import { describe, it } from 'bun:test';
import { backendAvailable, selectedBackends } from '../backend/backends.ts';
import { executionCases, emissionCases } from '../backend/corpus-cases.ts';

if (selectedBackends().includes('go')) {
    const test = backendAvailable('go') ? it : it.skip;
    describe('go corpus', () => {
        for (const c of executionCases('go', 3)) test(c.name, c.run, 60_000);
    });
} else {
    describe('emission', () => {
        for (const c of emissionCases('go', 3)) it(c.name, c.run);
    });
}
