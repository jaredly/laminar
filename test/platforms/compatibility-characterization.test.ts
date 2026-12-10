import { expect, test } from 'bun:test';
import { runtimeImports, runtimeImportErrors } from '../../src/runtime-imports.ts';
import { compatibilityOperationEffects, compatibilityEffectOwners } from '../../src/compatibility-platform.ts';
import { isHostService } from '../../src/host-services.ts';
import {
    backendAvailable,
    expectRun,
    selectedBackends,
    executionEnabled,
} from '../backend/backends.ts';
import { checkedEntry, returned } from '../backend/checked-entry.ts';
import { compileSource } from '../../src/compiler.ts';
import { wasm32Emscripten } from '../../src/backend/target.ts';
import { buildAndRun } from '../../src/backends/c/build.ts';
import { compatibilitySamples, effectMigrationInventory } from './compatibility-corpus.ts';

test('the complete effectful builtin inventory and backend contracts are characterized', () => {
    const actual: Record<string, string[]> = {};
    for (const [operation, effects] of Object.entries(compatibilityOperationEffects))
        for (const effect of effects) (actual[effect] ??= []).push(operation);
    const sorted = (entries: Record<string, readonly string[]>) =>
        Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, [...v].sort()]));
    expect(sorted(actual)).toEqual(sorted(effectMigrationInventory));
    expect(Object.keys(compatibilityEffectOwners).sort()).toEqual(Object.keys(actual).sort());
    expect(
        runtimeImports
            .filter((r) => isHostService(r.name))
            .map(({ name, backends, arguments: args, result, semantics }) => ({
                name,
                backends,
                arguments: args,
                result,
                semantics,
                checkedErrors: runtimeImportErrors(name),
            })),
    ).toMatchSnapshot();
});
for (const backend of selectedBackends())
    for (const sample of compatibilitySamples.filter((s) => s.backends.includes(backend)))
        (backendAvailable(backend) ? test : test.skip)(
            `${backend}: ${sample.name}`,
            async () => {
                await expectRun(backend, sample.source, sample);
            },
            60_000,
        );
for (const sample of compatibilitySamples.filter((s) => s.wasm)) {
    test(`Emscripten Node emission: ${sample.name}`, () => {
        expect(() =>
            compileSource(checkedEntry(sample.source), { target: wasm32Emscripten('test') }),
        ).not.toThrow();
    });
    (executionEnabled('wasm32') ? test : test.skip)(
        `Emscripten Node execution: ${sample.name}`,
        async () => {
            const target = wasm32Emscripten('test');
            const { code } = compileSource(checkedEntry(sample.source), { target });
            await buildAndRun(code, {
                compiler: 'emcc',
                target,
                wasm: true,
                expected: [returned(sample.expected)],
                stdin: sample.stdin,
                output: sample.output,
            });
        },
        60_000,
    );
}
// Browser input support is deliberately narrower than Node input support.
test('Emscripten browser preserves output support and rejects synchronous stdin', () => {
    const target = wasm32Emscripten('test', 'emscripten-browser');
    expect(() => compileSource(checkedEntry('print("browser")'), { target })).not.toThrow();
    expect(() => compileSource(checkedEntry('getInput("prompt")'), { target })).toThrow('stdin');
});

// Exercise the public driver's final-expression display and exit convention, separately
// from the corpus harness's explicit result protocol.
for (const backend of selectedBackends()) {
    const target = backend === 'linear' ? 'js' : backend;
    (backendAvailable(backend) ? test : test.skip)(
        `${target}: CLI result display and error lifecycle`,
        async () => {
            const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
            const { tmpdir } = await import('node:os');
            const { join } = await import('node:path');
            const directory = mkdtempSync(join(tmpdir(), 'laminar-compatibility-cli-'));
            try {
                for (const [source, output] of [
                    ['try print("unit") catch { IoError(_) -> () }', 'unit\nnull\n'],
                    ['try { write("before:")\n 42 } catch { IoError(_) -> 74 }', 'before:42\n'],
                    ['try {throw Boom} catch {Boom -> 74}', '74\n'],
                ]) {
                    const file = join(directory, 'main.lm');
                    writeFileSync(file, source!);
                    const run = Bun.spawn(
                        [
                            process.execPath,
                            join(import.meta.dir, '../../cli/laminar.ts'),
                            'run',
                            file,
                            '--target',
                            target,
                        ],
                        { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
                    );
                    const [stdout, stderr, status] = await Promise.all([
                        new Response(run.stdout).text(),
                        new Response(run.stderr).text(),
                        run.exited,
                    ]);
                    expect({ stdout, stderr, status }).toEqual({
                        stdout: output,
                        stderr: '',
                        status: 0,
                    });
                }
                const file = join(directory, 'main.lm');
                writeFileSync(file, 'throw Boom');
                const run = Bun.spawn(
                    [
                        process.execPath,
                        join(import.meta.dir, '../../cli/laminar.ts'),
                        'run',
                        file,
                        '--target',
                        target,
                    ],
                    { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
                );
                const [stdout, stderr, status] = await Promise.all([
                    new Response(run.stdout).text(),
                    new Response(run.stderr).text(),
                    run.exited,
                ]);
                expect(stdout).toBe('');
                expect(status).toBe(target === 'go' ? 2 : 1);
                expect(stderr).toContain(
                    target === 'ts' ? 'laminar uncaught error:' : 'uncaught-error',
                );
            } finally {
                rmSync(directory, { recursive: true, force: true });
            }
        },
        120_000,
    );
}
