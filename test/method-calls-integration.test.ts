import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { executionEnabled } from './backend/backends.ts';
import { createExampleCatalog } from '../web/example-catalog.ts';
import { inspectSource } from '../web/inspect.ts';
import { checkPlaygroundSource } from '../web/platform.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';

const source = readFileSync(
    new URL('../examples/language/method-calls.lm', import.meta.url),
    'utf8',
);

it('browser catalog checks and emits receiver calls without a module loader', () => {
    const catalog = createExampleCatalog({ '../examples/language/method-calls.lm': source }, {});
    const sample = catalog['examples/language/method-calls.lm']!;
    let output = '';
    const { program } = checkPlaygroundSource(sample.source);
    expect(executeTypedProgram(program, { stdout: (chunk) => (output += chunk) })).toBe(0);
    expect(output).toBe('9\nabc\n');
    for (const backend of ['c', 'go', 'wasm'] as const) {
        const result = inspectSource(sample.source, backend);
        expect(result.error).toBeUndefined();
        expect(result.linearError).toBeUndefined();
        expect(result.typed).toContain('native/charList');
        expect(result.typed).toContain('Counter.add');
        expect(result.code.length).toBeGreaterThan(0);
    }
});

it('CLI check/test/run/emit supports imported opaque and builtin receiver calls', () => {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-method-cli-'));
    const file = join(directory, 'main.lm');
    writeFileSync(
        join(directory, 'Counter.lm'),
        `type opaque Counter = Int
impl Counter {
 fn make(mut n) { Counter.(n) }
 fn add(mut Counter.(n), mut amount) { Counter.(n + amount) }
 fn value(mut Counter.(n)) { n }
}
test "dependency method" { assertEqual(Counter.make(2).value(), 2) }`,
    );
    writeFileSync(
        file,
        `import Counter as C exposing [make]
test "method" { assertEqual(make(4).add(3).value(), 7) }
rejects "unknown-member" { make(1).missing() }
rejects "opaque-representation" { C.(1) }
Console.print("\${make(4).add(3).value()}")
match "abc".charList() {
 mut [a, b, c] -> Console.print("\${a}\${b}\${c}")
 _ -> ()
}`,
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
            expect(cli('run', file, '--target', target, '--type-errors', 'strict')).toBe(
                '7\nabc\n',
            );
        for (const target of ['native', 'go', 'js', 'ts'] as const) {
            if (target !== 'js' && target !== 'ts' && !executionEnabled(target)) continue;
            const args = ['emit', file, '--target', target, '--type-errors', 'strict'];
            const destination = join(directory, `emit-${target}`);
            const emitted = cli(...args, ...(target === 'js' ? [] : ['-o', destination]));
            expect(emitted).toContain(target === 'js' ? 'export default' : basename(destination));
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}, 60_000);
