import { testPlatformDirectory } from '../platforms/test-platform.ts';
// Run from ts/: bun test/optimized-ir/capture-aggregate-stage2.ts
// Preserve Stage 0; refresh current review modules and record the same decomposition.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { examplePath, aggregateNames } from './aggregate-fixtures.ts';
import { captureAggregate, run } from './capture-aggregate.ts';

const root = join(import.meta.dir, '../..');
export function captureAggregateStage2() {
    return {
        ...captureAggregate(),
        stage: 'aggregate-2',
        backing: 'Immutable functional update plans; readonly JS payload privacy is not proven.',
        remaining:
            'One ordered restoration entry per traversed cons. The executing 10000-element Bun/Node witness measures 10000 pending pushes; constant auxiliary storage is not achieved. Incoming and escaping lenses retain the public ABI.',
    };
}
if (import.meta.main) {
    const captured = captureAggregateStage2();
    for (const name of aggregateNames)
        writeFileSync(
            join(root, `examples/emitted/${name}.lm.ts`),
            run([
                'cli/laminar.ts',
                'emit',
                examplePath(name),
                '--platform',
                testPlatformDirectory,
                '--target',
                'ts',
                '--runtime',
                '../../src/backends/ts/',
            ]),
        );
    writeFileSync(
        join(import.meta.dir, 'aggregate-stage2.json'),
        run(
            ['node_modules/oxfmt/bin/oxfmt', '--stdin-filepath=aggregate-stage2.json'],
            JSON.stringify(captured, null, 2),
        ),
    );
}
