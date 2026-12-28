import { expect, it } from 'bun:test';
import { compileWasmSource } from '../backend/checked-source.ts';
import { canonical } from '../backend/backends.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import {
    entryOptions,
    entrySource,
    expectedOutput,
    expectedResult,
} from '../state/random-fixture.ts';

// Wasm frees no memory during a run, and both seeds together need between 200 and 256 pages (13 to
// 16 MiB), so the default 16 MiB limit has no margin. The limit is raised to 1024 pages (64 MiB),
// so both seeds run in one program as on the other backends, with room for library changes.
it('direct Wasm prints the walk for seeds 7 and 12345', () => {
    const { bytes } = compileWasmSource(entrySource, {
        ...entryOptions(),
        maxMemoryPages: 1024,
    });
    const run = runWasm(bytes, { stdin: () => '' });
    expect(canonical(run.results)).toEqual(canonical([expectedResult]));
    expect(run.output).toBe(expectedOutput);
}, 120_000);
