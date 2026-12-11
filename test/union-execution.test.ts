/**
 * Structural unions on every selected backend (`LAMINAR_BACKENDS=reference,native,go`).
 */
import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileLibrary } from './backend/checked-source.ts';
import {
    backendAvailable,
    expectRun,
    selectedBackends,
    executionEnabled,
} from './backend/backends.ts';
import { unionSamples } from './backend/union-samples.ts';
import { compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { typedProgram } from './backend/typed-program.ts';
import { wasm32Emscripten } from '../src/backend/target.ts';
import { deriveNominalLayoutDefinitions } from '../src/concrete-ir/layout-definitions.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';

describe('structural unions: layouts', () => {
    const compile = (source: string) => {
        const p = typedProgram(source);
        return compileConcreteProgram(p, wasm32Emscripten('test'), [
            { unit: p.units.at(-1)!.id, arguments: [] },
        ]);
    };
    it('gives each set of labels and arities one nominal union, tagged in label order', () => {
        const { semantic } = compile('(B(1), A, B(true), B(1, 2), A)');
        const unions = deriveNominalLayoutDefinitions(semantic.program.imports)
            .filter((d) => d.name.startsWith('$'))
            .map((d) => [d.name, d.fields.map((f) => f.name)]);
        expect(unions).toEqual([
            ['$A.0', ['A']],
            ['$B.1', ['B']],
            ['$B.2', ['B']],
        ]);
    });
    it('stores a case by value', () => {
        const { semantic } = compile('(A([1]), C)');
        const union = deriveNominalLayoutDefinitions(semantic.program.imports).find(
            (d) => d.name === '$A.1',
        )!;
        expect(union.fields.every((f) => !f.indirect)).toBe(true);
    });
});

describe('structural unions: the IR verifier', () => {
    const source = `fn f(x) {
    match x {
        A(1) -> 1
        B -> 2
        ...r -> 3
    }
}
f(B)`;
    it('does not let `...rest` leave out a case that may still arrive', () => {
        const p = structuredClone(typedProgram(source));
        verifyTypedProgram(p);
        const find = (value: unknown): { excluded: string[] } | undefined => {
            if (!value || typeof value !== 'object') return undefined;
            if ((value as { kind?: string }).kind === 'others')
                return value as { excluded: string[] };
            return Object.values(value).map(find).find(Boolean);
        };
        const arm = find(p)!;
        expect(arm.excluded).toEqual(['B']);
        arm.excluded.push('A');
        expect(() => verifyTypedProgram(p)).toThrow('earlier arms do not fully cover');
    });
});

describe('structural unions: host exports', () => {
    const source = `fn make(b) {
    match b {
        true -> Empty
        false -> Full(7)
    }
}
get :: ([Empty, Full(Int)]) => Int
fn get(x) {
    match x {
        Empty -> 0
        Full(n) -> n
    }
}
fn first(x) {
    match x {
        A -> 1
        ...r -> 2
    }
}
a :: () => [A(Int), B]
fn a() {
    B
}
b :: () => [A, B(Int)]
fn b() {
    A
}`;
    const number = { tag: 'con' as const, name: 'Int', args: [] };
    const library = () =>
        compileLibrary(source, {
            target: wasm32Emscripten('test'),
            exports: [
                // A row nothing constrains is empty: `make` builds just its own two cases.
                { name: 'make', typeArguments: [{ tag: 'record', fields: [] }] },
                { name: 'get' },
                {
                    name: 'first',
                    typeArguments: [
                        {
                            tag: 'record',
                            fields: [{ name: 'B', type: { tag: 'tuple', items: [number] } }],
                        },
                    ],
                },
                { name: 'a' },
                { name: 'b' },
            ],
        });
    it('names a handle after its cases and what each holds', () => {
        const { header } = library();
        for (const line of [
            'laminar_Union_Empty_Full_Int *laminar_make(bool arg0);',
            'int64_t laminar_get(laminar_Union_Empty_Full_Int *arg0);',
            'int64_t laminar_first(laminar_Union_A_B_Int *arg0);',
            'laminar_Union_A_Int_B *laminar_a(void);',
            'laminar_Union_A_B_Int *laminar_b(void);',
        ])
            expect(header).toContain(line);
    });
    (executionEnabled('native') ? it : it.skip)(
        'runs a native C host against the library',
        () => {
            const directory = mkdtempSync(join(tmpdir(), 'laminar-union-host-'));
            const { code, header } = library();
            writeFileSync(join(directory, 'laminar.c'), code);
            writeFileSync(join(directory, 'laminar.h'), header);
            writeFileSync(
                join(directory, 'host.c'),
                `#include <stdio.h>
#include "laminar.h"
int main(void) {
    printf("%lld %lld\\n", (long long)laminar_get(laminar_make(true)),
           (long long)laminar_get(laminar_make(false)));
    printf("%lld\\n", (long long)laminar_first(laminar_b()));
    laminar_drop_Union_A_Int_B(laminar_a());
    return laminar_live_allocations() != 0;
}
`,
            );
            const flags = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic'];
            // Include paths from the environment break a strict build.
            const env = { ...process.env };
            delete env.CPATH;
            delete env.C_INCLUDE_PATH;
            const build = spawnSync(
                'clang',
                [...flags, '-fsanitize=address,undefined', 'host.c', 'laminar.c', '-o', 'host'],
                { cwd: directory, encoding: 'utf8', env },
            );
            expect(build.stderr).toBe('');
            const run = spawnSync(join(directory, 'host'), { encoding: 'utf8' });
            expect([run.status, run.stdout]).toEqual([0, '0 7\n1\n']);
            rmSync(directory, { recursive: true });
        },
        60_000,
    );
});

for (const backend of selectedBackends())
    describe.skipIf(!backendAvailable(backend))(`structural unions: ${backend}`, () => {
        for (const sample of unionSamples)
            it(sample.name, () => expectRun(backend, sample.source, sample), 120_000);
    });
