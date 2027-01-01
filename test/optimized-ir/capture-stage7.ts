import { examplePath } from './aggregate-fixtures.ts';
import { testPlatformDirectory } from '../platforms/test-platform.ts';
// Run from ts/: bun test/optimized-ir/capture-stage7.ts
// Refresh review modules from the actual CLI; preserve historical stage metrics.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkSource } from '../backend/checked-source.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import { programMetrics } from './fixtures.ts';

const root = join(import.meta.dir, '../..');
const names = ['1-plain-fns', '2-little-lens', 'generic'];
const run = (args: string[], input?: string) => {
    const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', input });
    if (result.status !== 0) throw Error(result.stderr || result.stdout);
    return result.stdout;
};

export function captureReviewArtifacts() {
    return names.map((name) => {
        const source = readFileSync(examplePath(name), 'utf8');
        const code = run([
            'cli/laminar.ts',
            'emit',
            examplePath(name),
            '--platform',
            testPlatformDirectory,
            '--target',
            'ts',
            '--runtime',
            '../../src/backends/ts/',
        ]);
        // External-runtime CLI assembly has exactly two independent import lines.
        const [runtime, numeric, blank, ...body] = code.split('\n');
        if (!runtime?.startsWith('import ') || !numeric?.startsWith('import ') || blank !== '')
            throw Error('Unexpected external-runtime CLI assembly');
        const raw = lowerTs(checkSource(source)).code;
        const formatted = run(['node_modules/oxfmt/bin/oxfmt', '--stdin-filepath=program.ts'], raw);
        if (body.join('\n') !== formatted)
            throw Error(`CLI program body differs from the independent lowerer: ${name}`);
        return { name, code, raw: programMetrics(raw), cli: programMetrics(body.join('\n')) };
    });
}

export function reviewMetrics(artifacts = captureReviewArtifacts()) {
    return {
        stage: 7,
        date: '2026-12-03',
        scope: 'Program bodies only, excluding external-runtime imports; includes entry adapters',
        metrics: artifacts.map(({ name, raw, cli }) => ({ name, raw, cli })),
    };
}

if (import.meta.main) {
    const artifacts = captureReviewArtifacts();
    for (const { name, code } of artifacts)
        writeFileSync(join(root, `examples/emitted/${name}.lm.ts`), code);
    writeFileSync(
        join(import.meta.dir, 'stage7-metrics.json'),
        run(
            ['node_modules/oxfmt/bin/oxfmt', '--stdin-filepath=stage7-metrics.json'],
            JSON.stringify(reviewMetrics(artifacts), null, 2),
        ),
    );
}
