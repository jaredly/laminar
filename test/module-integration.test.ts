import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MemoryModuleHost } from '../src/modules.ts';
import {
    compileSource,
    compileLinear,
    compileLibrary,
    checkSource,
    checkTests,
    CompileError,
} from './backend/checked-source.ts';
import { goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { formatReports } from '../src/test-runner.ts';
import { runTests } from './backend/checked-source.ts';
import { runJs } from '../src/backends/js/emit.ts';
import { highlightSource } from '../src/highlight.ts';
import { stackModule as stack, moduleOptions } from './backend/module-fixtures.ts';
import { legacyTaskSelection } from './platforms/test-host.ts';
const options = moduleOptions();
const source = 'import Stack as S\n{ let mut S.(xs) = S.push(S.of([1, 2]), 3)\n xs }';
it('routes source checking and both emitters through the same explicit host', () => {
    expect(executeTypedProgram(checkSource(source, options))).toEqual([3, 2, 1]);
    for (const target of [cTestTarget('test'), goTarget('test')])
        expect(compileSource(source, { ...options, target }).code.length).toBeGreaterThan(50);
    expect(runJs(compileLinear(source, options))).toEqual([3, 2, 1]);
});
it('retains absent-loader behavior for browser and legacy source APIs', () => {
    expect(() => checkSource('import Stack')).toThrow('Imports require an explicit module host');
    // A single file is the one-unit graph, so its ids are a module's.
    expect(checkSource('1').units[0]!.id).toContain('module/source/');
});
it('selects root tests by default and dependency tests once in dependency order', () => {
    const text = 'import Stack as S\ntest "same" { assertEqual(S.push(S.empty(), 1), S.of([1])) }';
    expect(runTests(text, options).map((t) => t.name)).toEqual(['same']);
    const reports = runTests(text, { ...options, dependencies: true });
    expect(reports.map((t) => t.name)).toEqual(['same', 'rejects type-mismatch (line 11)', 'same']);
    expect(reports.every((t) => !t.failure)).toBe(true);
    expect(reports.map((t) => t.source?.path)).toEqual([
        '/app/Stack.lm',
        '/app/Stack.lm',
        '/app/main.lm',
    ]);
});
it('rejects blocks inherit imports and local private definitions', () => {
    const text = `import Stack as S exposing [empty]
 fn privateHelper(mut x) { S.push(empty(), x) }
 rejects "type-mismatch" { privateHelper(1) == S.of([true]) }
 rejects "unknown-member" { S.fill(empty(), []) }
 rejects "type-mismatch" { S.push(empty(), 1) == S.of([true]) }`;
    const reports = runTests(text, options);
    expect(reports.map((t) => t.failure)).toEqual([undefined, undefined, undefined]);
});
it('keeps rejects last-item grouping and later-definition hiding with imports', () => {
    const text = `import Stack as S
 rejects "type-mismatch" { fn helper(mut x) { S.push(S.empty(), x) }
 helper(1) == S.of([true]) }
 fn helper(mut x) { x + 1 }
 test "later helper" { assertEqual(helper(1), 2) }
 rejects "not-numeric" { fn a() { b() }
 fn b() { a() + true } }`;
    expect(runTests(text, options).map((t) => t.failure)).toEqual([
        undefined,
        undefined,
        undefined,
    ]);
});
it('attributes failures raised in dependency helpers to their own file and source', () => {
    const host = new MemoryModuleHost({
        '/app/Fail.lm':
            'type Fail := []\nimpl Fail { fn fail() { assert(false) } }\ntest "same" { Fail.fail() }',
    });
    const reports = runTests('import Fail\ntest "root" { Fail.fail() }', {
        ...options,
        host,
        dependencies: true,
    });
    expect(reports).toHaveLength(2);
    expect(reports.every((t) => t.failure?.source?.path === '/app/Fail.lm')).toBe(true);
    expect(formatReports(reports, 'fallback.lm')).toContain('/app/Fail.lm:2:');
});
it('host exports select root private functions and members using root bindings', () => {
    const text =
        'import Stack as S\nfn privateHelper(mut x) { S.push(S.empty(), x) }\nfn take(mut x) { let mut S.(xs) = x\n xs }';
    const target = cTestTarget('test');
    const lib = compileLibrary(text, {
        ...options,
        target,
        exports: [
            { name: 'privateHelper', typeArguments: [{ tag: 'con', name: 'Int', args: [] }] },
        ],
    });
    expect(lib.header).toContain('laminar_privateHelper');
    expect(lib.code).not.toContain('int main(');
    expect(() =>
        compileLibrary(text, { ...options, target, exports: [{ name: 'S.push' }] }),
    ).toThrow('No top-level definition S.push');
});
it('highlights import keywords and alias types', () => {
    const text = 'import collections/Stack as S exposing [push]';
    const spans = highlightSource(text).spans;
    for (const word of ['import', 'as', 'exposing'])
        expect(spans.find((s) => text.slice(s.start, s.end) === word)?.role).toBe('keyword');
    expect(spans.find((s) => text.slice(s.start, s.end) === 'S')?.role).toBe('type');
});
it('CLI supplies canonical filesystem identity, source root, tests and diagnostics', () => {
    const dir = mkdtempSync(join(tmpdir(), 'laminar-modules-'));
    const cli = (args: string[]) =>
        spawnSync('bun', [join(import.meta.dir, '../cli/laminar.ts'), ...args], {
            encoding: 'utf8',
        });
    try {
        mkdirSync(join(dir, 'collections'));
        mkdirSync(join(dir, 'app'));
        writeFileSync(join(dir, 'collections', 'Stack.lm'), stack);
        const main = join(dir, 'app', 'main.lm');
        writeFileSync(
            main,
            'import collections/Stack as S\n{ let mut S.(xs) = S.push(S.empty(), 4)\n match xs { mut [n] -> Console.print("${n}")\n _ -> () } }',
        );
        for (const target of ['reference', 'js']) {
            const result = cli(['run', main, '--source-root', dir, '--target', target]);
            expect(result.stderr).toBe('');
            expect(result.status).toBe(0);
            expect(result.stdout).toBe('4\n');
        }
        expect(cli(['test', main, '--source-root', dir, '--dependencies']).stdout).toContain(
            '2 passed, 0 failed',
        );
        writeFileSync(
            main,
            'import ../collections/Stack as S\n{ let mut S.(xs) = S.push(S.empty(), 4)\n match xs { mut [n] -> Console.print("${n}")\n _ -> () } }',
        );
        expect(cli(['run', main, '--target', 'reference']).stdout).toBe('4\n');
        writeFileSync(main, 'import collections/STACK\n1');
        expect(
            cli(['check', main, '--source-root', dir, '--error-format', 'short']).stderr,
        ).toContain('import-case');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
it('keeps imported nominal handles distinct and generated ABI identifiers valid', () => {
    const host = new MemoryModuleHost({
        '/app/left/Cell.lm': 'type Cell := Int',
        '/app/right/Cell.lm': 'type Cell := Int',
    });
    const library = compileLibrary(
        `import left/Cell as A
import right/Cell as B
fn first'() { A.(1) }
fn second() { B.(2) }`,
        {
            ...options,
            host,
            target: cTestTarget('test'),
            exports: [{ name: "first'" }, { name: 'second' }],
        },
    );
    const handles = [...library.header.matchAll(/typedef struct (laminar_Cell_\w+) /g)].map(
        (m) => m[1],
    );
    expect(handles).toHaveLength(2);
    expect(new Set(handles).size).toBe(2);
    expect(library.header).toContain('laminar_first_');
    expect(library.header).not.toContain('/app/');
    expect(library.header).not.toContain('%2F');
});
it('maps backend failures in imported implementations to dependency origins', () => {
    const host = new MemoryModuleHost({
        '/app/Reader.lm': 'type Reader := []\nimpl Reader { fn read() { let _ = chanNew()\n () } }',
    });
    try {
        compileSource('import Reader\ntry { Reader.read() } catch { _ -> () }', {
            ...options,
            host,
            target: cTestTarget('test'),
            // The imported module uses the task/channel runtime service.
            platformSelection: legacyTaskSelection(),
        });
        throw Error('accepted unavailable capability');
    } catch (e) {
        expect(e).toBeInstanceOf(CompileError);
        const error = e as CompileError;
        expect(error.code).toBe('unsupported-import');
        expect(error.render()).toContain('/app/Reader.lm:2:');
        expect(error.render()).toContain('chanNew');
    }
});
it('diamond test selection deduplicates modules and keeps ordinary execution independent of tests', () => {
    const host = new MemoryModuleHost({
        '/app/Stack.lm': stack,
        '/app/Left.lm': 'import Stack\ntype Left := []',
        '/app/Right.lm': 'import Stack\ntype Right := []',
    });
    const text = 'import Left\nimport Right\n42';
    expect(executeTypedProgram(checkSource(text, { ...options, host }))).toBe(42);
    expect(checkTests(text, { ...options, host, dependencies: true })).toHaveLength(2);
});
it('explains incomplete and misplaced import syntax', () => {
    for (const text of [
        'import',
        'import Stack as',
        'import Stack exposing value',
        'fn f() { import Stack }',
    ]) {
        try {
            checkSource(text);
            throw Error('accepted invalid import');
        } catch (e) {
            expect(e).toBeInstanceOf(CompileError);
            const error = e as CompileError;
            expect(error.code).toBe('syntax');
            expect(error.render()).toContain('import');
            expect(error.diagnostics[0]?.help.join(' ')).toMatch(/import|file/);
        }
    }
});
it('uses imported spellings in rejection message matching and failures', () => {
    const reports = runTests(
        `import Stack as S
rejects "type-mismatch" "S" { S.of([1]) == true }
rejects "unbound-name" { S.of([1]) == true }`,
        options,
    );
    expect(reports[0]?.failure).toBeUndefined();
    expect(reports[1]?.failure?.message).toContain('S');
    expect(reports[1]?.failure?.message).not.toContain('%2F');
});
it('settles builtin declaration failures inside imported rejection contexts', () => {
    const reports = runTests(
        `import Stack
rejects "duplicate-type" { type Int := Bool }
rejects "type-mismatch" { fn value() { Stack.empty() }
 value() == true }`,
        options,
    );
    expect(reports.map((r) => r.failure)).toEqual([undefined, undefined]);
});

it('preserves legacy compiler diagnostic file formatting', () => {
    for (const text of ['1 + true', 'try { 1 + true } catch { _ -> () }']) {
        try {
            compileSource(text, {
                target: cTestTarget('test'),
                source: { id: 'legacy.lm', path: 'legacy.lm' },
            });
            throw Error('accepted invalid compilation');
        } catch (e) {
            expect(e).toBeInstanceOf(CompileError);
            expect((e as CompileError).render('legacy.lm')).toContain('legacy.lm:1:');
        }
    }
});
it('does not execute root production expressions while running dependency tests', () => {
    const reports = runTests(
        // Production expressions are checked but never added to a test's executable unit.
        'import Stack\nheapsize()\ntest "root" { assert(true) }',
        { ...options, dependencies: true, platformSelection: legacyTaskSelection() },
    );
    expect(reports).toHaveLength(3);
    expect(reports.every((r) => r.output === '' && !r.failure)).toBe(true);
    for (const test of checkTests('import Stack\n42', { ...options, dependencies: true }))
        if ('program' in test)
            expect(test.program.units.filter((u) => !u.definition)).toHaveLength(1);
});
