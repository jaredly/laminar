// Stage 5 of docs/done/deferred-type-errors-plan.md: what the command, the test runners and
// the playground do with a program that has type errors. The library APIs stay strict.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { testPlatformDirectory } from './platforms/test-platform.ts';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executionEnabled } from './backend/backends.ts';
import { detectTarget } from '../src/backend/host.ts';
import {
    CompileError,
    checkSource,
    compileSource,
    runCompiledTests,
    runTests,
} from './backend/checked-source.ts';
import { inspectSource } from '../web/inspect.ts';
import { runtimeError } from '../web/runtime-error.ts';

const bad = `bad :: (Int) => Int
fn bad(x) { "no" }
`;
const tests = `${bad}test "unrelated" { assert(true) }
test "reaches" {
    let y = bad(1)
    ()
}
rejects "type-mismatch" {
    fn other() { 1 + true }
}
`;

describe('library APIs', () => {
    it('are strict unless asked, and report what they defer once', () => {
        expect(() => checkSource(`${bad}1`)).toThrow(CompileError);
        const reported: string[] = [];
        const onTypeErrors = (e: CompileError) => reported.push(e.format('main.lm'));
        const source = { id: 'main.lm', path: 'main.lm' };
        checkSource(`${bad}1`, { typeErrors: 'defer', onTypeErrors, source });
        compileSource(`${bad}1`, {
            target: detectTarget('native'),
            typeErrors: 'defer',
            onTypeErrors,
            source,
        });
        checkSource('1', { typeErrors: 'defer', onTypeErrors });
        expect(reported).toHaveLength(2);
        expect(reported[0]).toStartWith('main.lm:2:13: type error [type-mismatch]');
    });

    it('limit what is shown, not what is deferred', () => {
        const source = `${Array.from({ length: 25 }, (_, i) => `fn f${i}() { missing }`).join('\n')}
f24()`;
        let omitted = 0;
        const program = checkSource(source, {
            typeErrors: 'defer',
            onTypeErrors: (errors) => ({ omitted } = errors),
        });
        expect(omitted).toBeGreaterThan(0);
        expect(JSON.stringify(program).match(/"op":"trap"/g)!.length).toBeGreaterThanOrEqual(1);
    });
});

describe('test runners', () => {
    const expected = [
        ['unrelated', undefined],
        ['reaches', 'type-mismatch'],
        ['rejects type-mismatch (line 8)', undefined],
    ];
    const summary = (reports: ReturnType<typeof runTests>) =>
        reports.map((r) => [r.name, r.failure?.code]);

    it('fails only the test that reaches a trap, at the cause', () => {
        expect(() => runTests(tests)).toThrow(CompileError);
        const reports = runTests(tests, { typeErrors: 'defer' });
        expect(summary(reports)).toEqual(expected);
        expect(reports[1]!.failure!.location).toEqual({ line: 2, column: 13 });
    });

    for (const target of ['native', 'go'] as const)
        it.skipIf(!executionEnabled(target))(
            `does the same compiled for ${target}`,
            () => {
                const reports = runCompiledTests(tests, {
                    typeErrors: 'defer',
                    target: detectTarget(target),
                });
                expect(summary(reports)).toEqual(expected);
                expect(reports[1]!.failure!.location).toEqual({ line: 2, column: 13 });
            },
            90_000,
        );
});

// Each case starts several processes, which can outlast the default timeout under load.
describe('the command', () => {
    setDefaultTimeout(90_000);
    const directory = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-type-errors-')));
    afterAll(() => rmSync(directory, { recursive: true, force: true }));
    const write = (name: string, source: string) => {
        const file = join(directory, name);
        writeFileSync(file, source);
        return file;
    };
    const cli = join(import.meta.dir, '../cli/laminar.ts');
    const laminar = (...args: string[]) =>
        spawnSync(
            process.execPath,
            [cli, ...args, '--platform', testPlatformDirectory, '--error-format', 'short'],
            {
                encoding: 'utf8',
            },
        );
    const unused = write('unused.lm', `${bad}2`);
    const reached = write('reached.lm', `${bad}bad(1)`);
    const trap = `laminar trap [type-mismatch]: the result of \`bad\` must be \`Int\`, but it is \`String\`\n`;

    // The reference and js runs drop every expression value and print nothing; the TypeScript
    // module's host still prints its result protocol.
    for (const [target, printed] of [
        ['reference', ''],
        ['js', ''],
        ['ts', '2\n'],
    ] as const)
        it(`runs with --target ${target}, deferring by default`, () => {
            const ran = laminar('run', unused, '--target', target);
            expect(ran.stderr).toContain('type error [type-mismatch]');
            expect(ran.stdout).toBe(printed);
            expect(ran.status).toBe(0);
            const trapped = laminar('run', reached, '--target', target);
            expect(trapped.stderr).toContain(trap);
            expect(trapped.stderr).toContain(`${reached}:`);
            expect(trapped.status).toBe(1);
        });

    for (const target of ['native', 'go'] as const)
        it.skipIf(!executionEnabled(target))(
            `runs with --target ${target}`,
            () => {
                expect(laminar('run', unused, '--target', target).stdout).toBe('2\n');
                const trapped = laminar('run', reached, '--target', target, '--optimize');
                expect(trapped.stderr).toContain(trap);
                expect(trapped.status).not.toBe(0);
            },
            90_000,
        );

    it('emits for every target, and for a host library', () => {
        for (const target of ['native', 'go', 'ts', 'linear', 'js']) {
            const emitted = laminar('emit', reached, '--target', target);
            expect([target, emitted.status]).toEqual([target, 0]);
            expect(emitted.stderr).toContain('type error [type-mismatch]');
            expect(emitted.stdout).not.toBe('');
        }
        const header = join(directory, 'lib.h');
        const library = laminar('emit', reached, '--export', 'bad', '--header', header);
        expect(library.status).toBe(0);
        expect(readFileSync(header, 'utf8')).toContain('bad');
    });

    it('refuses with --type-errors strict', () => {
        for (const args of [
            ['run', unused, '--target', 'reference'],
            ['run', unused, '--target', 'ts'],
            ['emit', unused],
            ['emit', unused, '--target', 'js'],
            ['build', unused],
            ['test', unused],
        ]) {
            const refused = laminar(...args, '--type-errors', 'strict');
            expect(refused.status).toBe(1);
            expect(refused.stdout).toBe('');
            expect(refused.stderr).toContain('type error [type-mismatch]');
        }
    });

    it('keeps check strict, and rejects values it does not know', () => {
        expect(laminar('check', unused).status).toBe(1);
        expect(laminar('check', unused, '--type-errors', 'defer').stderr).toContain(
            'check is always strict',
        );
        expect(laminar('run', unused, '--type-errors', 'maybe').stderr).toContain(
            'expected strict or defer',
        );
        expect(laminar('help').stderr).toContain('--type-errors strict|defer');
    });

    it('runs the tests, failing those that reach a trap', () => {
        const ran = laminar('test', write('tests.lm', tests));
        expect(ran.stderr).toContain('type error [type-mismatch]');
        expect(ran.stdout).toContain('2 passed, 1 failed');
        expect(ran.status).toBe(1);
    });

    it('still refuses what has no recovery', () => {
        for (const source of [`${bad}1 +`, `import Missing\n${bad}1`])
            expect(
                laminar('run', write('blocked.lm', source), '--target', 'reference').status,
            ).toBe(1);
    });
});

describe('the playground', () => {
    it('shows deferred errors beside what compiled', () => {
        const result = inspectSource(`${bad}bad(1)\n()`, 'c', true, undefined, { pure: true });
        expect(result.error).toContain('type-mismatch');
        expect(result.typed).toContain('trap');
        expect(result.code).toContain('laminar_trap');
        expect(result.linear).not.toBe('');
        expect(result.linearError).toBeUndefined();
    });

    it('says that a stop was a type error', () => {
        const trapped = { message: 'wrong', code: 'type-mismatch', source: {} };
        expect(runtimeError(trapped)).toBe('Trap [type-mismatch]: wrong');
        expect(runtimeError(new Error('too many steps'))).toBe('too many steps');
    });
});
