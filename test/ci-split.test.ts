import { expect, it } from 'bun:test';
import { join } from 'node:path';
import { jobs as planned, jobsFor } from './ci-plan.ts';
import { dedicatedTests } from './dedicated-tests.ts';

type Job = { 'timeout-minutes'?: number; steps: { run?: string }[] };

const { jobs } = Bun.YAML.parse(
    await Bun.file(join(import.meta.dir, '../.github/workflows/backend.yml')).text(),
) as { jobs: Record<string, Job> };

it('runs every test file that the corpus jobs skip in a job of its own', () => {
    const commands = Object.values(jobs).flatMap((job) => job.steps.map((step) => step.run ?? ''));
    for (const [file, command] of Object.entries(dedicatedTests))
        expect(
            commands.some((run) => run === command || run.startsWith(`${command} `)),
            `no step runs ${file}`,
        ).toBe(true);
});

it('gives no job longer than 15 minutes', () => {
    for (const [name, job] of Object.entries(jobs))
        expect(job['timeout-minutes'], name).toBeLessThanOrEqual(15);
});

it('runs only the jobs a change can affect, and every job for a path no rule names', () => {
    expect(jobsFor(['docs/architecture.md'])).toEqual([]);
    expect(jobsFor(['web/App.tsx'])).toEqual(['regression', 'playground']);
    expect(jobsFor(['test/go/names.test.ts', 'test/wasm/engine.test.ts'])).toEqual([
        'regression',
        'wasm',
        'go',
    ]);
    for (const path of ['src/build.ts', 'test/c/phase5-samples.ts', 'bun.lock', 'new-thing'])
        expect(jobsFor(['web/App.tsx', path]), path).toEqual([...planned]);
});
