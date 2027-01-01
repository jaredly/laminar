import { testPlatformDirectory } from '../platforms/test-platform.ts';
// Run from ts/: bun test/optimized-ir/capture-aggregate.ts
// This baseline is separate from the historical shared-generic Stage 0/5/7 records.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { checkSource, compileSource } from '../backend/checked-source.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { goTarget } from '@/src/backend/target.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import {
    aggregateNames,
    aggregateSamples,
    examplePath,
    exampleSource,
} from './aggregate-fixtures.ts';
import { aggregateIrMetrics, decomposedMetrics } from './aggregate-metrics.ts';
import { observe } from './observations.ts';

const root = join(import.meta.dir, '../..');
export const run = (args: string[], input?: string) => {
    const r = spawnSync(process.execPath, args, {
        cwd: root,
        encoding: 'utf8',
        input,
        maxBuffer: 8 * 1024 * 1024,
    });
    if (r.status !== 0) throw Error(r.stderr || r.stdout);
    return r.stdout;
};
export const formatted = (code: string) =>
    run(['node_modules/oxfmt/bin/oxfmt', '--stdin-filepath=program.ts'], code);
export const fingerprint = (code: string) => createHash('sha256').update(code).digest('hex');
export function captureAggregate() {
    return {
        stage: 'aggregate-0',
        scope: 'CLI measurements include imports; API TS measurements exclude imports. External-runtime CLI assembly is checked exactly. Text counts are observations, IR counts include unknown completions.',
        metrics: aggregateNames.map((name) => {
            const source = exampleSource(name),
                program = checkSource(source);
            const cli = Object.fromEntries(
                ['ts', 'go', 'native'].map((target) => {
                    const args = [
                        'cli/laminar.ts',
                        'emit',
                        examplePath(name),
                        '--platform',
                        testPlatformDirectory,
                        '--target',
                        target,
                        ...(target === 'ts' ? ['--runtime', '../../src/backends/ts/'] : []),
                    ];
                    const code = run(args);
                    if (run(args) !== code) throw Error(`Nondeterministic ${target} CLI: ${name}`);
                    if (target === 'ts') {
                        const [a, b, blank, ...body] = code.split('\n');
                        if (
                            !a?.startsWith('import ') ||
                            !b?.startsWith('import ') ||
                            blank !== '' ||
                            body.join('\n') !== formatted(lowerTs(program).code)
                        )
                            throw Error(`External-runtime assembly: ${name}`);
                    }
                    return [
                        target,
                        { sha256: fingerprint(code), ...decomposedMetrics(code, source) },
                    ];
                }),
            );
            const modes = [false, true].map((optimize) => ({
                optimize,
                ir: aggregateIrMetrics(program, optimize),
                targets: Object.fromEntries(
                    ['ts', 'go', 'native'].map((target) => {
                        const code =
                            target === 'ts'
                                ? formatted(lowerTs(program, { optimization: { optimize } }).code)
                                : compileSource(source, {
                                      target:
                                          target === 'go'
                                              ? goTarget('baseline')
                                              : detectTarget('native'),
                                      optimization: { optimize },
                                  }).code;
                        return [
                            target,
                            { sha256: fingerprint(code), ...decomposedMetrics(code, source) },
                        ];
                    }),
                ),
            }));
            return { name, cli, modes };
        }),
        witnesses: aggregateSamples.map((s) => ({
            name: s.name,
            ...observe(checkSource(s.source)),
        })),
    };
}
if (import.meta.main)
    writeFileSync(
        join(import.meta.dir, 'aggregate-stage0.json'),
        run(
            ['node_modules/oxfmt/bin/oxfmt', '--stdin-filepath=aggregate-stage0.json'],
            JSON.stringify(captureAggregate(), null, 2),
        ),
    );
