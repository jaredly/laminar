// Run from ts/: bun test/optimized-ir/capture-stage5.ts
// Program-only observations; the CLI review artifacts have independent freshness tests.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkSource } from '../backend/checked-source.ts';
import { lowerTs } from '../../src/backends/ts/lower.ts';
import { witnesses, programMetrics } from './fixtures.ts';

const metrics = witnesses.map(({ name, source, result }) => {
    const code = lowerTs(checkSource(source)).code;
    const formatted = spawnSync(
        'node',
        ['node_modules/oxfmt/bin/oxfmt', '--stdin-filepath=program.ts'],
        { input: code, encoding: 'utf8' },
    );
    if (formatted.status !== 0) throw Error(formatted.stderr);
    return { name, raw: programMetrics(code), formatted: programMetrics(formatted.stdout), result };
});
const formattedMetrics = spawnSync(
    'node',
    ['node_modules/oxfmt/bin/oxfmt', '--stdin-filepath=stage5-metrics.json'],
    { input: JSON.stringify({ stage: 5, date: '2026-12-02', metrics }, null, 2), encoding: 'utf8' },
);
if (formattedMetrics.status !== 0) throw Error(formattedMetrics.stderr);
writeFileSync(join(import.meta.dir, 'stage5-metrics.json'), formattedMetrics.stdout);
