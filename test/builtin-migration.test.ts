import { expect, it } from 'bun:test';
import { checkSource as rawCheckSource, CompileError } from '../src/frontend.ts';
import { testPlatformSelection } from './platforms/test-platform.ts';
import type { SourceOptions } from '../src/frontend.ts';
import { builtinSourceBindings, movedBuiltinNames } from '../src/frontend/builtin-modules.ts';
import { movedHostServiceNames } from '../src/frontend/infer.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { MemoryModuleHost } from '../src/modules.ts';
import { executionEnabled } from './backend/backends.ts';

const checkSource = (source: string, options: SourceOptions = {}) =>
    rawCheckSource(source, { platform: testPlatformSelection(), ...options });

it('keeps the display operations out of every source binding map', () => {
    for (const linearTypes of [false, true]) {
        const bindings = builtinSourceBindings(linearTypes);
        expect(bindings.has('print')).toBe(false);
        expect(bindings.has('write')).toBe(false);
    }
});

const removedHostServices = [
    ['spawn', 'Task.spawn'],
    ['sleep', 'Clock.sleep'],
    ['chanNew', 'Channel.new'],
    ['chanSend', 'Channel.send'],
    ['chanRecv', 'Channel.recv'],
    ['listen', 'Network.listen'],
    ['accept', 'Network.accept'],
    ['recv', 'Network.recv'],
    ['send', 'Network.send'],
    ['closeHandle', 'Network.closeHandle'],
] as const;

it('keeps the task, channel and network operations out of every source binding map', () => {
    for (const [name] of removedHostServices) {
        expect(movedHostServiceNames.get(name)?.platform).toBe('demo-net');
        for (const linearTypes of [false, true])
            expect(builtinSourceBindings(linearTypes).has(name)).toBe(false);
    }
    for (const [name, operation] of removedHostServices)
        expect(movedHostServiceNames.get(name)?.operation).toBe(operation);
});

it('removes every old member spelling from the source prelude', () => {
    const bindings = builtinSourceBindings();
    for (const [old, replacement] of movedBuiltinNames) {
        expect(bindings.has(old)).toBe(false);
        expect(bindings.get(replacement)?.definition).toBe(`native/${old}`);
    }
});

for (const [old, replacement] of movedBuiltinNames) {
    // `not` is still an operator keyword, and has never been an ordinary source identifier.
    if (old === 'not') continue;
    it(`suggests ${replacement} only when ${old} has no binding`, () => {
        for (const host of [undefined, new MemoryModuleHost({})]) {
            try {
                checkSource(old, { host });
                throw Error('accepted');
            } catch (error) {
                expect(error).toBeInstanceOf(CompileError);
                const found = error as CompileError;
                expect(found.code).toBe('unbound-name');
                expect(found.render()).toContain(replacement);
                expect(found.render()).not.toContain('native/');
                expect(found.diagnostics[0]?.primary?.span.start).toBe(0);
            }
        }
        expect(executeTypedProgram(checkSource(`fn ${old}(x) { x }\n${old}(7)`))).toBe(7);
        expect(
            executeTypedProgram(checkSource(`{ let ${old} = fn (x) { x + 1 }\n${old}(7) }`)),
        ).toBe(8);
    });
}

for (const [old, operation] of [
    ['print', 'Console.print'],
    ['write', 'Console.write'],
] as const) {
    it(`reports the removed ${old} global as the demo-io Console operation`, () => {
        for (const source of [`${old}("x")`, `{ let p = ${old}\n p("x") }`]) {
            try {
                checkSource(source);
                throw Error('accepted');
            } catch (error) {
                expect(error).toBeInstanceOf(CompileError);
                const found = error as CompileError;
                expect(found.code).toBe('platform/unauthorized-operation');
                expect(found.render()).toContain('Selected platform does not grant');
                expect(found.render()).toContain(old);
                expect(found.render()).not.toContain('native/');
            }
        }
        // A local definition of the same name still resolves.
        expect(executeTypedProgram(checkSource(`fn ${old}(x) { x }\n${old}("local")`))).toBe(
            'local',
        );
    });
}

it('reports the removed random global as the demo-io Random operation', () => {
    try {
        checkSource('random(3)');
        throw Error('accepted');
    } catch (error) {
        expect(error).toBeInstanceOf(CompileError);
        const found = error as CompileError;
        expect(found.code).toBe('unbound-name');
        expect(found.render()).toContain('Random.below');
        expect(found.render()).toContain('demo-io');
        expect(found.render()).not.toContain('native/');
    }
    expect(executeTypedProgram(checkSource('fn random(x) { x + 1 }\nrandom(7)'))).toBe(8);
});

for (const [old, { operation, platform }] of movedHostServiceNames) {
    it(`reports ${old} as a platform operation, not an ambient global`, () => {
        try {
            checkSource(`${old}("x")`);
            throw Error('accepted');
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            const found = error as CompileError;
            if (
                found.code === 'platform/unauthorized-operation' ||
                found.code === 'platform/unauthorized-task'
            ) {
                expect(found.render()).toContain('Selected platform does not grant');
                expect(found.render()).toContain(old);
            } else {
                expect(found.code).toBe('unbound-name');
                expect(found.render()).toContain(operation);
                expect(found.render()).toContain(platform);
            }
            expect(found.render()).not.toContain('native/');
        }
        // A local definition of the same name still resolves normally.
        expect(executeTypedProgram(checkSource(`fn ${old}(x) { x }\n${old}("local")`))).toBe(
            'local',
        );
    });
}

it('keeps record fields and user members named after moved globals', () => {
    const source = `type Local := Int
impl Local { fn size(x) { x + 1 } }
{ let item = {size: 3, array: 4, slice: 5}
 (item.size, item.array, item.slice, Local.size(6)) }`;
    expect(executeTypedProgram(checkSource(source))).toEqual([3, 4, 5, 7]);
});

for (const mode of ['pure', 'dual'] as const) {
    it(`${mode}: all moved operations have qualified success examples`, () => {
        const source = `try {
 let ${mode === 'dual' ? 'mut ' : ''}v = Vector.array(3, 7)
 Vector.swapElements(0, 2, ~v)
 let n = { let s = ~Vector.slice(1, 3, ~v)\n Vector.size(~s) }
 (n, String.charList("a"), Char.code(Char.fromCode(97)), Float.fromInt(2),
  Float.round(2.5), Float.floor(2.5), Float.ceil(2.5), Float.trunc(2.5),
  Int.fromInteger(U8.fromInteger(257)), U32.fromInteger(2), U64.fromInteger(3), Bool.not(false))
} catch { _ -> (0, [], 0, 0.0, 0, 0, 0, 0, 0, U32.fromInteger(0), U64.fromInteger(0), false) }`;
        expect(executeTypedProgram(checkSource(source, { mode }))).toEqual([
            2,
            ['a'],
            97,
            2,
            3,
            2,
            3,
            2,
            1,
            2,
            3,
            true,
        ]);
    });
    it(`${mode}: recognizes the native reader while a removed spelling is bound locally`, () => {
        const source = `try {
 let size = fn (x) { x + 1 }
 let ${mode === 'dual' ? 'mut ' : ''}v = [:1, 2:]
 v[0] := Vector.size(~v)
 (v, size(6))
} catch { _ -> ([::], 0) }`;
        expect(executeTypedProgram(checkSource(source, { mode }))).toEqual([[2, 2], 7]);
    });
    it(`${mode}: preserves generated operators, indexing and vector literals under shadowing`, () => {
        const lexical = `fn array(x) { x }
fn size(x) { x }
fn slice(x) { x }
try { let ${mode === 'dual' ? 'mut ' : ''}v = [:1, 2:]
 (not false, dup(~v[0]) + 2, Vector.size(~v), array(size(slice(4))))
} catch { _ -> (false, 0, 0, 0) }`;
        expect(executeTypedProgram(checkSource(lexical, { mode }))).toEqual([true, 3, 2, 4]);
    });
}

for (const [body, code] of [
    ['try { Vector.array(2, Ticket.(1)) } catch { _ -> [:Ticket.(0):] }', 'dup-linear'],
    ['{ let mut v = [:Ticket.(1):]\n dup(~v) }', 'dup-linear'],
    ['{ let mut v = [:Ticket.(1):]\n () }', 'linear-unconsumed'],
] as const) {
    it(`preserves linear-element vector bounds: ${code}: ${body}`, () => {
        expect(() => checkSource(`type linear Ticket := Int\n${body}`, { mode: 'dual' })).toThrow(
            expect.objectContaining({ code }),
        );
    });
}

import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
it('CLI check, test, run and emit share the qualified source interface', () => {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-builtin-cli-'));
    const file = join(directory, 'main.lm');
    writeFileSync(
        file,
        `test "qualified builtin" { assertEqual(Bool.not(false), true) }
rejects "unbound-name" { size }
{ let n = try { let v = Vector.array(2, 7)
 Vector.size(~v) } catch { _ -> 0 }
 Console.print("\${n}") }`,
    );
    const run = (...args: string[]) => {
        const result = spawnSync(
            process.execPath,
            [join(import.meta.dir, '../cli/laminar.ts'), ...args],
            { encoding: 'utf8', timeout: 30_000 },
        );
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        return result.stdout;
    };
    try {
        run('check', file);
        expect(run('test', file)).toContain('2 passed');
        for (const target of ['reference', 'js'])
            expect(run('run', file, '--target', target).trim()).toBe('2');
        for (const target of ['native', 'go', 'wasm32', 'js'] as const) {
            if (target !== 'js' && !executionEnabled(target)) continue;
            const output = target === 'js' ? [] : ['-o', join(directory, `emit-${target}`)];
            expect(run('emit', file, '--target', target, ...output).length).toBeGreaterThan(0);
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}, 60_000);
