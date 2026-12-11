// Run explicitly: bun test/optimized-ir/capture-baseline.ts
// Historical Stage 0 snapshots stay fixed as later stages improve output.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkSource } from '../backend/checked-source.ts';
import { lowerTs } from '../../src/backends/ts/lower.ts';
import { printTypedProgram } from '../../src/typed-ir/print-typed.ts';
import { witnesses, programMetrics } from './fixtures.ts';
import { observe } from './observations.ts';

const observations = witnesses.map(({ name, source }) => {
    const program = checkSource(source);
    writeFileSync(
        join(import.meta.dir, 'baseline', `${name}.typed.txt`),
        printTypedProgram(program),
    );
    const body = lowerTs(program).code;
    const formatted = spawnSync(
        'node',
        ['node_modules/oxfmt/bin/oxfmt', '--stdin-filepath=program.ts'],
        { input: body, encoding: 'utf8' },
    );
    if (formatted.status !== 0) throw Error(formatted.stderr);
    return {
        name,
        rawMetrics: programMetrics(body),
        formattedMetrics: programMetrics(formatted.stdout),
        ...observe(program),
    };
});
writeFileSync(
    join(import.meta.dir, 'baseline/observations.json'),
    JSON.stringify(observations, null, 2) + '\n',
);
