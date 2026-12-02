import { describe, it } from 'bun:test';
import { backendAvailable, selectedBackends } from '../backend/backends.ts';
import { executionCases } from '../backend/corpus-cases.ts';

if (selectedBackends().includes('reference')) {
    const test = backendAvailable('reference') ? it : it.skip;
    describe('reference corpus', () => {
        for (const c of executionCases('reference', 2)) test(c.name, c.run, 60_000);
    });
}
