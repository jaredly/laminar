import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { checkSource, compileSource, compileTs } from '../backend/checked-source.ts';
import { canonical, executionEnabled } from '../backend/backends.ts';
import { referenceRun } from '../backend/reference-run.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { goTarget } from '@/src/backend/target.ts';
import { buildAndRun } from '@/src/backends/c/build.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';
import { buildTs } from '@/src/backends/ts/build.ts';
import { entryOptions, entrySource, expectedOutput, expectedResult } from './random-fixture.ts';

// Each backend must print the reference's lines and return unit. A throw or an extra line fails.
it('reference prints the walk for seeds 7 and 12345', () => {
    const run = referenceRun(checkSource(entrySource, entryOptions()));
    expect(canonical(run.result)).toEqual(canonical(expectedResult));
    expect(run.output).toBe(expectedOutput);
});

it('TypeScript prints the walk', () => {
    const compiled = compileTs(checkSource(entrySource, entryOptions()));
    const build = buildTs([{ name: 'state_random', source: compiled.code, stdin: '' }]);
    try {
        for (const run of build.runs) {
            const outcome = run.result as { result?: unknown; trap?: string };
            expect({ runtime: run.runtime, trap: outcome.trap }).toEqual({
                runtime: run.runtime,
                trap: undefined,
            });
            expect(canonical(outcome.result)).toEqual(canonical(expectedResult));
            expect(run.stdout).toBe(expectedOutput);
        }
    } finally {
        build.cleanup();
    }
});

(executionEnabled('native') ? it : it.skip)(
    'native prints the walk under sanitizers at -O0 and at -O2',
    async () => {
        const target = detectTarget('native');
        const { code } = compileSource(entrySource, { ...entryOptions(), target });
        for (const build of [{ sanitize: true }, { optimize: true }])
            await buildAndRun(code, {
                compiler: 'clang',
                target,
                ...build,
                expected: [expectedResult],
                stdin: '',
                output: expectedOutput,
            });
    },
    120_000,
);

(executionEnabled('go') ? it : it.skip)(
    'Go prints the walk',
    async () => {
        const target = goTarget(spawnSync('go', ['version'], { encoding: 'utf8' }).stdout.trim());
        const { code } = compileSource(entrySource, { ...entryOptions(), target });
        await buildAndRunGo(code, {
            target,
            expected: [expectedResult],
            stdin: '',
            output: expectedOutput,
        });
    },
    120_000,
);
