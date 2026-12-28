import { executionEnabled } from './backend/backends.ts';
import { checkedEntry } from './backend/checked-entry.ts';
import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCompiled, checkSource, compileSource } from './backend/checked-source.ts';
import { detectTarget } from '../src/backend/host.ts';
import { referenceRun } from './backend/reference-run.ts';
import type { ReferenceValue } from '../src/eval-typed.ts';
import { typedProgram } from './backend/typed-program.ts';

const cases: [string, ReferenceValue][] = [
    ['{-1}', -1],
    ['{let x = 2\n -x}', -2],
    ['{1 - -1}', 2],
    ['{(-1, 2)}', [-1, 2]],
    ['{true && false}', false],
    ['{true || false}', true],
    ['{false && true || true}', true],
    ['{not true || true}', true],
    ['{not 1 == 1 && true}', false],
    ['{if true { 1 } else { 2 }}', 1],
    ['{if 1 < 2 { 1 + 1 } else { 2 }}', 2],
    ['{if 2 < 1 && true { 1 } else { 2 + 5 }}', 7],
    ['{let x = 3\n if x == 3 {let y = 1\n y} else { 0 }}', 1],
    ['{if {if true { false } else { true }} { 1 } else { 2 }}', 2],
    ['{if false { 1 } else if false { 2 } else { 3 }}', 3],
    ['{if false { 1 } else if true { 2 } else { 3 }}', 2],
    ['{if true && not false { 1 } else { 2 }}', 1],
    ['{if 1 < 2 {1} else {2}}', 1],
    ['{if not 1 < 2 {\n 1\n } else {\n let y = 2\n y\n }}', 2],
    ['{if false {1} else if true {2} else {3}}', 2],
    ['{if false {1} else if false { 2 } else { 3 }}', 3],
    ['{if false { 1 } else if true {2} else {3}}', 2],
    ['{if {a: 1} == {a: 1} {1} else {2}}', 1],
    ['{if true {}\n 4}', 4],
    ['{if false {()}\n 5}', 5],
    ['{if false { 1 }\nelse { 2 }}', 2],
    ['{if false { 1 }\nelse if true { 2 }\nelse { 3 }}', 2],
];

it('evaluates the sugar in the reference evaluator', () => {
    for (const [source, result] of cases)
        expect(referenceRun(typedProgram(source), '')).toEqual({ output: '', result });
});

it('short-circuits && and || and only runs the chosen branch', () => {
    const run = (source: string) => referenceRun(typedProgram(checkedEntry(source)), '').output;
    const say = 'fn say(b) {print("ran")\n b}\n';
    expect(run(`${say}{false && say(true)}`)).toBe('');
    expect(run(`${say}{true && say(true)}`)).toBe('ran\n');
    expect(run(`${say}{true || say(true)}`)).toBe('');
    expect(run(`${say}{false || say(true)}`)).toBe('ran\n');
    expect(run(`${say}{if true { 1 } else {say(true)\n 2}}`)).toBe('');
});

it('type-checks the sugar in both modes', () => {
    for (const pure of [false, true]) {
        for (const [source] of cases) expect(() => checkSource(source, { pure })).not.toThrow();
        expect(() => checkSource('{if 1 { 2 } else { 3 }}', { pure })).toThrow();
        expect(() => checkSource('{if true { 1 } else { true }}', { pure })).toThrow();
        expect(() => checkSource('{1 && true}', { pure })).toThrow();
        expect(() => checkSource('{let if = 1\n if}', { pure })).toThrow();
    }
});

const execute = (source: string, name: 'native' | 'go'): string => {
    const target = detectTarget(name);
    const compiled = compileSource(source, { target });
    const directory = mkdtempSync(join(tmpdir(), 'laminar-sugar-'));
    try {
        const { command, args } = buildCompiled(compiled, target, {
            directory,
            sanitize: name === 'native',
        });
        const run = spawnSync(command, args, { encoding: 'utf8' });
        if (run.status !== 0) throw new Error(run.stderr);
        return run.stdout;
    } finally {
        rmSync(directory, { recursive: true });
    }
};

for (const name of ['native', 'go'] as const)
    (executionEnabled(name) ? it : it.skip)(
        `agrees with the reference evaluator on ${name}`,
        () => {
            const source = `{let x = 3\n (-x, if x == 3 && not x < 2 { 1 } else { 2 }, false || x > 2, -1 * -2)}`;
            expect(JSON.parse(execute(source, name))).toEqual([-3, 1, true, 2]);
        },
        60000,
    );

it('runs a block without `else` only when its condition holds', () => {
    const run = (source: string) => referenceRun(typedProgram(checkedEntry(source)), '').output;
    expect(run('{if true {print("yes")}\n 1}')).toBe('yes\n');
    expect(run('{if false {print("no")}\n 1}')).toBe('');
});

it.each([
    ['a value where there is no `else`', '{if true {1}}'],
    ['`then` in an `if`', '{if true then ()}'],
    ['no braced branch', '{if true}'],
    ['a bare `else` after a block', '{if true {1} else 2}'],
])('rejects %s', (_, source) => {
    expect(() => checkSource(source)).toThrow();
});
