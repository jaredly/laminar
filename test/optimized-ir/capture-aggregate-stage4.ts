import { testPlatformDirectory } from '../platforms/test-platform.ts';
// Run from ts/: bun test/optimized-ir/capture-aggregate-stage4.ts
// Preserve historical captures and record checked-edge cleanup and routing independently.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { examplePath, aggregateNames } from './aggregate-fixtures.ts';
import { captureAggregate, run } from './capture-aggregate.ts';

if (import.meta.main) {
    const root = join(import.meta.dir, '../..');
    const captured = {
        ...captureAggregate(),
        stage: 'aggregate-4',
        checked:
            'Release-only disposal observations are filtered before TS catches and continuations. Semantic forwarding composes residual row routes; concrete targets retain storage releases and physical tag remapping.',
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
        join(import.meta.dir, 'aggregate-stage4.json'),
        run(
            ['node_modules/oxfmt/bin/oxfmt', '--stdin-filepath=aggregate-stage4.json'],
            JSON.stringify(captured, null, 2),
        ),
    );
}
