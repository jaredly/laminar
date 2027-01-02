import { executionEnabled } from './backend/backends.ts';
import { expect, it } from 'bun:test';
import { testPlatformDirectory } from './platforms/test-platform.ts';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    CompileError,
    buildCompiled,
    checkSource,
    compileSource,
} from './backend/checked-source.ts';
import { goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';
import { detectTarget, type TargetName } from '../src/backend/host.ts';

const target = cTestTarget('test');
const failure = (work: () => unknown): CompileError => {
    try {
        work();
    } catch (error) {
        if (error instanceof CompileError) return error;
        throw error;
    }
    throw Error('Expected a compile error');
};

it('checks source into verified typed IR', () => {
    const program = checkSource('fn inc(x) {x + 1}\ninc(2)');
    expect(program.units.map((u) => !!u.definition)).toEqual([true, false]);
});

it('reports type errors with stage, code and source position', () => {
    const error = failure(() =>
        checkSource('fn f(x) x\n{let x = 1\n x + true}', {
            source: { id: 'a.lm', path: 'a.lm' },
        }),
    );
    expect([error.stage, error.code, error.location]).toEqual([
        'type',
        'type-mismatch',
        { line: 3, column: 6 },
    ]);
    // A file is named by the source it is checked as; the name given to `format` is a fallback.
    expect(error.format()).toBe(
        'a.lm:3:6: type error [type-mismatch]: the right side of `+` must be `Int`, but it is `Bool`',
    );
    expect(failure(() => checkSource('{let x = [1]\n (x, x)}', { pure: true })).code).toBe(
        'use-after-move',
    );
});

it('reports parse errors', () => {
    expect(failure(() => checkSource('match 1 {')).stage).toBe('parse');
    const error = failure(() => checkSource('1\n@@ ->'));
    expect([error.stage, error.location?.line]).toEqual(['parse', 2]);
});

it('emits deterministic C and Go for the last top-level expression', () => {
    const source = 'fn greet(n) {"hi ${n}"}\ngreet("a")';
    const c = compileSource(source, { target });
    expect(c.language).toBe('c');
    expect(compileSource(source, { target }).code).toBe(c.code);
    const go = compileSource(source, { target: goTarget('test') });
    expect(go.language).toBe('go');
    expect(go.code).toStartWith('package main');
    expect(compileSource(source, { target: goTarget('test') }).code).toBe(go.code);
});

it('requires an entry expression and maps backend diagnostics', () => {
    expect(failure(() => compileSource('fn f(x) x', { target })).code).toBe('missing-entry');
    const error = failure(() => compileSource('"${[1]}"', { target }));
    expect([error.stage, error.code]).toEqual(['type', 'not-displayable']);
});

it('rejects unknown target names', () => {
    expect(() => detectTarget('mips' as TargetName)).toThrow('Unknown target mips');
});

const cli = (args: string[], input = '') =>
    spawnSync('bun', [join(import.meta.dir, '../cli/laminar.ts'), ...args], {
        encoding: 'utf8',
        input,
    });
const directory = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-cli-')));
const file = (name: string, text: string) => {
    const path = join(directory, name);
    writeFileSync(path, text);
    return path;
};
const hello = file('hello.lm', 'fn greet(n) {"hi ${n}"}\nConsole.print(greet("bob"))\n');

it('checks, emits and runs from the command line', () => {
    expect(cli(['check', hello]).stdout).toBe(`${hello}: ok\n`);
    const bad = file('bad.lm', '{let x = 1\n x + true}\n');
    const shown = cli(['check', bad]);
    expect(shown.stderr).toContain(`  --> ${bad}:2:6\n`);
    expect(shown.stderr).toContain('2 |  x + true}');
    const checked = cli(['check', bad, '--error-format', 'short']);
    expect([checked.status, checked.stderr]).toEqual([
        1,
        `${bad}:2:6: type error [type-mismatch]: the right side of \`+\` must be \`Int\`, but it is \`Bool\`\n`,
    ]);
    const output = join(directory, 'hello-emit');
    expect(cli(['emit', hello, '--target', 'native', '-o', output]).status).toBe(0);
    expect(readFileSync(join(output, 'host/c/laminar_generated/bindings.h'), 'utf8')).toContain(
        'platform_run',
    );
    expect(cli(['run', hello, '--target', 'reference']).stdout).toBe('hi bob\n');
    const pure = file('pure.lm', '42');
    expect(cli(['emit', pure, '--platform', testPlatformDirectory, '--concrete']).stdout).toContain(
        'code ',
    );
    const usage = cli(['frob', hello]);
    expect([usage.status, usage.stderr.startsWith('usage: laminar check')]).toEqual([1, true]);
    expect(cli(['run', hello, '--target', 'mips']).stderr).toBe(
        'Unknown target mips; expected native, go, android, wasm, ts, reference, js\n',
    );
});

// Building needs the toolchains; opt in with LAMINAR_EXEC=1.
for (const name of ['native', 'go'] as const)
    (executionEnabled(name) ? it : it.skip)(
        `builds and runs on ${name}`,
        () => {
            const run = cli(['run', hello, '--target', name]);
            expect([run.status, run.stdout]).toEqual([0, 'hi bob\n']);
            if (name === 'native') {
                const standalone = cli([
                    'run',
                    file('pure-sanitize.lm', '42'),
                    '--platform',
                    testPlatformDirectory,
                    '--sanitize',
                ]);
                expect([standalone.status, standalone.stdout]).toEqual([0, '42\n']);
            }
            const trap = cli([
                'run',
                file(`trap-${name}.lm`, 'match 1 {2 -> 3}\n'),
                '--target',
                name,
            ]);
            expect(trap.status).not.toBe(0);
        },
        60000,
    );

(executionEnabled('native') ? it : it.skip)('keeps failed build directories', () => {
    const error = failure(() =>
        buildCompiled({ code: 'not c', language: 'c' }, detectTarget('native')),
    );
    expect(error.code).toBe('clang-build');
    rmSync(error.message.match(/Artifacts: (.+)/)![1]!, { recursive: true });
});
