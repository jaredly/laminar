import { describe, it } from 'bun:test';
import { backendAvailable, selectedBackends } from '../backend/backends.ts';
import { executionCases, emissionCases } from '../backend/corpus-cases.ts';

if (selectedBackends().includes('native')) {
    const test = backendAvailable('native') ? it : it.skip;
    describe('native corpus', () => {
        for (const c of executionCases('native', 1)) test(c.name, c.run, 60_000);
    });
} else {
    describe('emission', () => {
        for (const c of emissionCases('native', 1)) it(c.name, c.run);
    });
}
