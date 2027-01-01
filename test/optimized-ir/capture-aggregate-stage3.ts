import { testPlatformDirectory } from '../platforms/test-platform.ts';
// Run from ts/: bun test/optimized-ir/capture-aggregate-stage3.ts
// Preserve historical captures and record canonical copy/native adoption independently.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { examplePath, aggregateNames } from './aggregate-fixtures.ts';
import { captureAggregate, run } from './capture-aggregate.ts';

if (import.meta.main) {
    const root = join(import.meta.dir, '../..');
    const captured = {
        ...captureAggregate(),
        stage: 'aggregate-3',
        copy: 'Generic copy-read preserves runtime language copy; scalar-read retains its stronger identity proof. Native direct invocation preserves argument materialization and completion.',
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
        join(import.meta.dir, 'aggregate-stage3.json'),
        run(
            ['node_modules/oxfmt/bin/oxfmt', '--stdin-filepath=aggregate-stage3.json'],
            JSON.stringify(captured, null, 2),
        ),
    );
}
