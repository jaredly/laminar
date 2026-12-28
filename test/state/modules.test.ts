import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { executionEnabled } from '../backend/backends.ts';

// The `test` blocks inside the library modules. Each target runs them through `laminar test`, so
// a failure shows the same output a person sees.
const root = fileURLToPath(new URL('../../', import.meta.url));

function runModuleTests(file: string, target: 'reference' | 'native' | 'go') {
    const child = spawnSync(
        process.execPath,
        ['cli/laminar.ts', 'test', file, '--target', target, '--type-errors', 'strict'],
        { cwd: root, encoding: 'utf8' },
    );
    expect(child.status, child.stdout + child.stderr).toBe(0);
    expect(child.stdout.trim().split('\n').at(-1)).toMatch(/^\d+ passed, 0 failed$/);
}

for (const file of ['lib/state/Seq.lm', 'lib/state/History.lm']) {
    it(
        `${file} test blocks pass on the reference`,
        () => runModuleTests(file, 'reference'),
        120_000,
    );
    (executionEnabled('native') ? it : it.skip)(
        `${file} test blocks pass natively`,
        () => runModuleTests(file, 'native'),
        300_000,
    );
    (executionEnabled('go') ? it : it.skip)(
        `${file} test blocks pass in Go`,
        () => runModuleTests(file, 'go'),
        300_000,
    );
}
