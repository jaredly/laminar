/**
 * The engines of `laminar repl` that run a cell in another process: C, Go, and Direct Wasm with a
 * time limit. C and Go build the cell with the local toolchain. None of them counts steps, so a
 * time limit bounds a cell.
 */
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectTarget, type TargetName } from '../../src/backend/host.ts';
import { writeStackGuard } from '@/src/backends/c/stack-guard.ts';
import { BackendDiagnostic, type TargetConfig } from '../../src/backend/target.ts';
import type { WasmValue } from '../../src/backends/wasm/run.ts';
import { compileProgram } from '../../src/compiler-core.ts';
import {
    compileRefusal,
    replEngineTraits,
    wasmEngine,
    type ReplEngine,
} from '../../src/repl-engines.ts';
import { parseCellValue, splitRecord } from './compiled-result.ts';

/** How long one cell may run. Building it is not counted. */
export const cellTimeLimitMs = 10_000;
/** How long a toolchain may take to build one cell; a first Go build compiles its runtime. */
const buildTimeLimitMs = 180_000;
const maxOutputBytes = 16 * 1024 * 1024;

type Write = (text: string) => void;

const stopped = (result: SpawnSyncReturns<string>, limit: number): void => {
    const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ETIMEDOUT')
        throw new BackendDiagnostic(
            'repl-time-limit',
            `Stopped: the cell ran past ${limit / 1000} seconds`,
        );
    if (code === 'ENOBUFS')
        throw new BackendDiagnostic('repl-output-limit', 'Stopped: the cell wrote too much output');
    if (result.error) throw result.error;
};

/** Run a built C or Go cell, pass its output on, and read the value it printed. */
function runBinary(path: string, stdout: Write, timeLimitMs: number): WasmValue {
    const result = spawnSync(path, [], {
        encoding: 'utf8',
        input: '',
        timeout: timeLimitMs,
        killSignal: 'SIGKILL',
        maxBuffer: maxOutputBytes,
    });
    stopped(result, timeLimitMs);
    // U+001E introduces the result when the program also writes output of its own.
    const { output, record } = splitRecord(result.stdout, '\x1e');
    if (result.status !== 0) {
        if (output) stdout(output);
        throw new BackendDiagnostic(
            'compiled-runtime',
            result.stderr.trim() ||
                `the compiled cell crashed (${result.signal ?? `status ${result.status}`})`,
        );
    }
    if (record === undefined) return parseCellValue(output);
    stdout(output);
    return parseCellValue(record);
}

type Toolchain = {
    file: string;
    /** The command that builds `file` into `program`, in their directory. */
    build: (target: TargetConfig) => [string, string[]];
};

const toolchains: Record<TargetName, Toolchain> = {
    native: {
        file: 'cell.c',
        build: () => [
            'clang',
            ['-std=c11', '-O0', 'cell.c', 'stack-guard.c', '-o', 'program', '-lm'],
        ],
    },
    go: { file: 'cell.go', build: () => ['go', ['build', '-o', 'program', 'cell.go']] },
};

/** C (`native`) or Go cells, built with the toolchain on the PATH. */
export function compiledEngine(name: TargetName, timeLimitMs = cellTimeLimitMs): ReplEngine {
    let target: TargetConfig | undefined;
    const { file, build } = toolchains[name];
    return {
        ...replEngineTraits[name],
        start(prepared, { stdout = () => {}, optimizationMemo }) {
            let directory: string | undefined;
            const remove = () => {
                if (directory) rmSync(directory, { recursive: true, force: true });
            };
            try {
                target ??= detectTarget(name);
                const { code } = compileProgram(prepared.program, prepared.sources, {
                    target,
                    optimizationMemo,
                });
                directory = mkdtempSync(join(tmpdir(), 'laminar-repl-cell-'));
                writeFileSync(join(directory, file), code);
                if (name === 'native') writeStackGuard(directory);
                const [command, args] = build(target);
                const built = spawnSync(command, args, {
                    cwd: directory,
                    encoding: 'utf8',
                    timeout: buildTimeLimitMs,
                });
                if (built.error || built.status !== 0)
                    throw new BackendDiagnostic(
                        'compiled-build',
                        `${command} could not build the cell: ${built.error?.message ?? built.stderr}`,
                    );
            } catch (error) {
                remove();
                const refused = compileRefusal(error, this.label, prepared);
                return { kind: 'done', outcome: prepared.fault(refused) };
            }
            const program = join(directory, 'program');
            return {
                kind: 'run',
                execution: (function* () {
                    try {
                        return runBinary(program, stdout, timeLimitMs);
                    } finally {
                        remove();
                    }
                })(),
                finish: prepared.finish,
                fault: prepared.fault,
            };
        },
    };
}

const wasmScript = fileURLToPath(new URL('./wasm-process.ts', import.meta.url));

/** Direct Wasm cells, each in a process that is killed at the time limit. */
export function timedWasmEngine(timeLimitMs = cellTimeLimitMs): ReplEngine {
    return wasmEngine((bytes, { stdout }) => {
        const result = spawnSync(process.execPath, [wasmScript], {
            encoding: 'utf8',
            input: Buffer.from(bytes),
            timeout: timeLimitMs,
            killSignal: 'SIGKILL',
            maxBuffer: maxOutputBytes,
        });
        stopped(result, timeLimitMs);
        const trap = splitRecord(result.stdout, '\x1f');
        if (trap.record !== undefined) {
            if (trap.output) stdout(trap.output);
            const { code, message, source, node } = JSON.parse(trap.record);
            throw new BackendDiagnostic(code, message, node, source);
        }
        const { output, record } = splitRecord(result.stdout, '\x1e');
        if (record === undefined)
            throw new BackendDiagnostic(
                'runtime-fault',
                result.stderr.trim() || 'the Wasm cell process ended without a result',
            );
        if (output) stdout(output);
        return parseCellValue(record);
    });
}
