import { testPlatformDirectory } from '../platforms/test-platform.ts';
// Run from ts/: bun test/optimized-ir/capture-aggregate-stage5.ts
// Preserve historical captures and record target structure and declaration reuse independently.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { examplePath, aggregateNames } from './aggregate-fixtures.ts';
import { captureAggregate, run } from './capture-aggregate.ts';

if (import.meta.main) {
    const root = join(import.meta.dir, '../..');
    const captured = {
        ...captureAggregate(),
        stage: 'aggregate-5',
        presentation:
            'Semantic structural aliases, real throw/try/focus completions, singleton native injections, demanded Go result components, and retained module source display provenance. No error ABI changes or immutable backing claims.',
    };
    for (const name of aggregateNames)
        for (const target of ['ts', 'go', 'native']) {
            if (target !== 'ts' && !['bump', 'deep-update', 'errors'].includes(name)) continue;
            const path =
                target === 'go'
                    ? `examples/emitted/${name}.lm.go/main.go`
                    : `examples/emitted/${name}.lm.${target === 'ts' ? 'ts' : 'c'}`;
            writeFileSync(
                join(root, path),
                run([
                    'cli/laminar.ts',
                    'emit',
                    examplePath(name),
                    '--platform',
                    testPlatformDirectory,
                    '--target',
                    target,
                    ...(target === 'ts' ? ['--runtime', '../../src/backends/ts/'] : []),
                ]),
            );
        }
    writeFileSync(
        join(import.meta.dir, 'aggregate-stage5.json'),
        run(
            ['node_modules/oxfmt/bin/oxfmt', '--stdin-filepath=aggregate-stage5.json'],
            JSON.stringify(captured, null, 2),
        ),
    );
}
