import { testPlatformDirectory } from '../platforms/test-platform.ts';
// Run from ts/: bun test/optimized-ir/capture-aggregate-stage6.ts
// Preserve historical captures and record target structure and declaration reuse independently.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { aggregateNames, examplePath } from './aggregate-fixtures.ts';
import { captureAggregate, run } from './capture-aggregate.ts';

if (import.meta.main) {
    const root = join(import.meta.dir, '../..');
    const captured = {
        ...captureAggregate(),
        stage: 'aggregate-6',
        presentation:
            'Final integration: functional symbolic views retain per-cons restoration; shared copy/error proofs and structural target passes reduce executable scaffolding. Public lens and checked-error ABIs remain intact.',
    };
    for (const name of aggregateNames) {
        // `errors` is a platform application now, so its generated siblings are not committed.
        if (name === 'errors') continue;
        for (const target of ['ts', 'go', 'native']) {
            if (target !== 'ts' && !['bump', 'deep-update'].includes(name)) continue;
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
    }
    writeFileSync(
        join(import.meta.dir, 'aggregate-stage6.json'),
        run(
            ['node_modules/oxfmt/bin/oxfmt', '--stdin-filepath=aggregate-stage6.json'],
            JSON.stringify(captured, null, 2),
        ),
    );
}
