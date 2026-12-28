// Run a checked module program's entry expression on the compiled backends and compare its
// result. Schema tests use this because their programs need a module host (the Schema library).
import { expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { compileProgram, compileTs, compileWasmProgram } from '@/src/compiler.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { goTarget } from '@/src/backend/target.ts';
import { buildAndRun } from '@/src/backends/c/build.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';
import { buildTs } from '@/src/backends/ts/build.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import type { TypedProgram } from '@/src/typed-ir/typed-ir.ts';
import { backendAvailable, normalize } from './backends.ts';

export type ModuleBackend = 'reference' | 'native' | 'go' | 'ts' | 'wasm';
export const moduleBackends: readonly ModuleBackend[] = ['reference', 'native', 'go', 'ts'];
/** The module backends plus direct Wasm, for fixtures that cover both. */
export const moduleBackendsWithWasm: readonly ModuleBackend[] = [...moduleBackends, 'wasm'];

/**
 * Run `program` on one backend and check its entry result. `undefined` means the backend's
 * toolchain is not installed, so the caller skips it.
 */
export async function runModuleBackend(
    name: ModuleBackend,
    program: TypedProgram,
    expected: unknown,
): Promise<unknown> {
    const wanted = normalize(expected);
    if (name === 'reference') return normalize(executeTypedProgram(program));
    if (name === 'ts') {
        const compiled = compileTs(program);
        const build = buildTs([{ name: 'module_run', source: compiled.code, stdin: '' }]);
        try {
            const results: unknown[] = [];
            for (const run of build.runs) {
                const outcome = run.result as { result?: unknown; trap?: string };
                if (outcome.trap) throw Error(`TypeScript trapped: ${outcome.trap}`);
                results.push(normalize(outcome.result));
            }
            return results[0];
        } finally {
            build.cleanup();
        }
    }
    if (name === 'wasm') {
        // The JSON fixtures build 1 MiB documents, whose arena allocations need room beyond the
        // 16 MiB default.
        const compiled = compileWasmProgram(program, '', { maxMemoryPages: 1024 });
        const run = runWasm(compiled.bytes, {});
        if (run.results.length !== 1)
            throw Error(`Wasm returned ${run.results.length} results, expected 1`);
        return normalize(run.results[0]);
    }
    if (!backendAvailable(name)) return undefined;
    if (name === 'native') {
        const target = detectTarget('native');
        const { code } = compileProgram(program, '', { target });
        // The sanitized build runs at -O0 under ASan/UBSan, so a leaked intermediate fails.
        for (const options of [{ sanitize: true }, { optimize: true }])
            await buildAndRun(code, {
                compiler: 'clang',
                target,
                ...options,
                expected: [wanted],
                stdin: '',
                output: '',
            });
        return wanted;
    }
    const target = goTarget(spawnSync('go', ['version'], { encoding: 'utf8' }).stdout.trim());
    const { code } = compileProgram(program, '', { target });
    await buildAndRunGo(code, { target, expected: [wanted], stdin: '', output: '' });
    return wanted;
}

export async function compareModuleBackends(
    backends: readonly ModuleBackend[],
    program: TypedProgram,
    expected: unknown,
): Promise<void> {
    for (const name of backends) {
        const actual = await runModuleBackend(name, program, expected);
        if (actual === undefined) continue;
        expect({ backend: name, actual: actual as never }).toEqual({
            backend: name,
            actual: expected as never,
        });
    }
}
