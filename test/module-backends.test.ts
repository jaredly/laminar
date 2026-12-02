import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { moduleSamples, moduleOptions, opaqueSentinel } from './backend/module-fixtures.ts';
import { checkSource } from '../src/frontend.ts';
import { compileSource, compileLinear } from '../src/compiler-core.ts';
import { buildCompiled } from '../src/build.ts';
import { detectTarget } from '../src/backend/host.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { runJs } from '../src/backends/js/emit.ts';
for (const sample of moduleSamples) {
    const options = { ...moduleOptions(sample.files), mode: sample.mode };
    it(`reference: ${sample.name}`, () => {
        const program = checkSource(sample.source, options);
        verifyTypedProgram(program);
        const result = executeTypedProgram(program);
        expect<unknown>(result).toEqual(sample.expected);
        expect(JSON.stringify(result)).not.toContain(opaqueSentinel);
    });
    if (sample.mode === 'pure')
        it(`linear/JS: ${sample.name}`, () => {
            if (sample.linearError)
                expect(() => compileLinear(sample.source, options)).toThrow(sample.linearError);
            else expect(runJs(compileLinear(sample.source, options))).toEqual(sample.expected);
        });
    for (const [name, flags] of [
        ['native', { sanitize: true }],
        ['native', { optimize: true }],
        ['go', {}],
        ['wasm32', {}],
    ] as const)
        (process.env.LAMINAR_EXEC ? it : it.skip)(
            `${name} ${JSON.stringify(flags)}: ${sample.name}`,
            () => {
                const target = detectTarget(name);
                const compiled = compileSource(sample.source, { ...options, target });
                verifyTypedProgram(compiled.program);
                const built = buildCompiled(compiled, target, flags);
                try {
                    const result = spawnSync(built.command, built.args, {
                        encoding: 'utf8',
                        timeout: 30_000,
                    });
                    expect(result.stderr).toBe('');
                    expect(result.status).toBe(0);
                    expect(JSON.parse(result.stdout.trim())).toEqual(
                        sample.compiledExpected ?? sample.expected,
                    );
                    expect(result.stdout).not.toContain(opaqueSentinel);
                } finally {
                    rmSync(built.directory, { recursive: true, force: true });
                }
            },
            60_000,
        );
}
import { runCompiledTests } from '../src/compiled-test-runner.ts';
for (const name of ['native', 'go'] as const)
    (process.env.LAMINAR_EXEC ? it : it.skip)(
        `compiled module tests and rejects: ${name}`,
        () => {
            const reports = runCompiledTests(
                'import Stack as S\ntest "same" { assertEqual(S.of([1]), S.push(S.empty, 1)) }',
                {
                    ...moduleOptions(),
                    dependencies: true,
                    target: detectTarget(name),
                    sanitize: name === 'native',
                },
            );
            expect(reports).toHaveLength(3);
            expect(reports.map((r) => r.failure)).toEqual([undefined, undefined, undefined]);
            expect(reports.map((r) => r.source?.path)).toEqual([
                '/app/Stack.lm',
                '/app/Stack.lm',
                '/app/main.lm',
            ]);
        },
        60_000,
    );
import { compileLibrary } from '../src/compiler-core.ts';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
(process.env.LAMINAR_EXEC ? it : it.skip)(
    'native host consumes an imported generic nominal handle through root private exports',
    () => {
        const library = compileLibrary(
            `import Stack as S
fn maker(n) { S.push(S.empty, n + 0) }
fn first(s) { let S.(items) = s
match items { [] -> 0
 [item, ...rest] -> item } }`,
            {
                ...moduleOptions(),
                target: detectTarget('native'),
                exports: [{ name: 'maker' }, { name: 'first' }],
            },
        );
        const handle = library.header.match(/typedef struct (laminar_Stack_\w+) /)?.[1];
        expect(handle).toBeDefined();
        const dir = mkdtempSync(join(tmpdir(), 'laminar-module-host-'));
        try {
            writeFileSync(join(dir, 'library.h'), library.header);
            writeFileSync(join(dir, 'library.c'), library.code);
            writeFileSync(
                join(dir, 'host.c'),
                `#include "library.h"\nint main(void) { ${handle} *s = laminar_maker(9); return laminar_first(s) == 9 && laminar_live_allocations() == 0 ? 0 : 1; }`,
            );
            const env = { ...process.env };
            delete env.CPATH;
            delete env.C_INCLUDE_PATH;
            delete env.CPLUS_INCLUDE_PATH;
            const built = spawnSync(
                'clang',
                [
                    '-std=c11',
                    '-Wall',
                    '-Wextra',
                    '-Werror',
                    '-pedantic',
                    '-fsanitize=address,undefined',
                    '-fno-sanitize-recover=all',
                    'library.c',
                    'host.c',
                    '-o',
                    'host',
                    '-lm',
                ],
                { cwd: dir, encoding: 'utf8', env },
            );
            expect(built.stderr).toBe('');
            expect(built.status).toBe(0);
            const ran = spawnSync(join(dir, 'host'), [], { encoding: 'utf8' });
            expect(ran.stderr).toBe('');
            expect(ran.status).toBe(0);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    },
    60_000,
);

import { compileTs } from '../src/compiler.ts';
import { buildTs } from '../src/backends/ts/build.ts';
(process.env.LAMINAR_EXEC ? it : it.skip)(
    'TypeScript module execution on Bun and Node',
    () => {
        const built = buildTs(
            moduleSamples.map((sample, index) => ({
                name: `module-${index}`,
                source: compileTs(
                    checkSource(sample.source, {
                        ...moduleOptions(sample.files),
                        mode: sample.mode,
                    }),
                ).code,
            })),
        );
        const normalize = (value: any): any =>
            Array.isArray(value)
                ? value.map(normalize)
                : value && typeof value === 'object' && 'tag' in value
                  ? { kind: 'variant', name: value.tag, items: value.items.map(normalize) }
                  : value;
        try {
            for (const run of built.runs) {
                const sample = moduleSamples[Number(run.name.slice(7))]!;
                expect(normalize((run.result as { result: unknown }).result)).toEqual(
                    sample.expected,
                );
                expect(JSON.stringify(run)).not.toContain(opaqueSentinel);
            }
        } finally {
            built.cleanup();
        }
    },
    60_000,
);
