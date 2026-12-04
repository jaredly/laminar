import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executionEnabled } from './backend/backends.ts';
import { createExampleCatalog } from '../web/example-catalog.ts';
import { inspectSource } from '../web/inspect.ts';
import { checkSource } from '../src/frontend.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';

const source = readFileSync(new URL('../examples/where-clauses.lm', import.meta.url), 'utf8');

it('browser catalog checks and emits where clauses without a module loader', () => {
    const catalog = createExampleCatalog({ '../examples/where-clauses.lm': source }, {});
    const sample = catalog['examples/where-clauses.lm']!;
    expect(executeTypedProgram(checkSource(sample.source))).toEqual([7, true]);
    for (const backend of ['c', 'go', 'wasm'] as const) {
        const result = inspectSource(sample.source, backend);
        expect(result.error).toBeUndefined();
        expect(result.linearError).toBeUndefined();
        expect(result.typed).toContain('constraint[0]');
        expect(result.typed).toContain('unit/definition/Box.get');
        expect(result.code.length).toBeGreaterThan(0);
    }
});

it('CLI check/test/run/emit supports imported constraints and opaque evidence', () => {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-where-cli-'));
    const file = join(directory, 'main.lm');
    writeFileSync(
        join(directory, 'Counter.lm'),
        `type opaque Counter := Int
impl Counter {
 fn make(n) { Counter.(n) }
 fn add(Counter.(n), amount) { Counter.(n + amount) }
 fn value(Counter.(n)) { n }
}
test "dependency method" { assertEqual(Counter.make(2).value(), 2) }`,
    );
    writeFileSync(
        join(directory, 'Access.lm'),
        `type Access := []
impl Access {
 get :: (a) => item where [a.value : (a) => item]
 fn get(x) x.value()
}`,
    );
    writeFileSync(
        file,
        `import Counter as C exposing [make]
import Access as A
test "constraint" { assertEqual(A.get(make(4)), 4) }
rejects "unsatisfied-method" { A.get(1) }
rejects "opaque-representation" { C.(1) }
(A.get(make(4)) + 3, A.get(make(1)) == 1)`,
    );
    const cli = (...args: string[]) => {
        const result = spawnSync(
            process.execPath,
            [join(import.meta.dir, '../cli/laminar.ts'), ...args],
            { encoding: 'utf8', timeout: 30_000 },
        );
        expect(result.status, `${args.join(' ')}\n${result.stderr}`).toBe(0);
        expect(result.stderr).toBe('');
        return result.stdout;
    };
    try {
        cli('check', file);
        expect(cli('test', file, '--dependencies', '--type-errors', 'strict')).toContain(
            '4 passed',
        );
        for (const target of ['reference', 'js', 'ts'])
            expect(
                JSON.parse(cli('run', file, '--target', target, '--type-errors', 'strict')),
            ).toEqual([7, true]);
        for (const target of ['native', 'go', 'wasm32', 'js', 'ts'] as const) {
            if (target !== 'js' && target !== 'ts' && !executionEnabled(target)) continue;
            expect(
                cli('emit', file, '--target', target, '--type-errors', 'strict').length,
            ).toBeGreaterThan(0);
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}, 60_000);
