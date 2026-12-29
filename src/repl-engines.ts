/**
 * One interface over the engines that run a checked REPL cell: a prepared cell goes in, and a
 * paused execution with its outcome formatters comes out. The reference evaluator, compiled
 * TypeScript and Direct Wasm are here and run in any host; C and Go need a toolchain, so the CLI
 * supplies them (`cli/repl/native-engines.ts`) behind the same interface.
 */
import { BackendDiagnostic } from './backend/target.ts';
import type { OptimizationMemo } from './cache-types.ts';
import { runWasmValue, type WasmValue } from './backends/wasm/run.ts';
import { startTypedProgram, type ForeignOperation } from './eval-typed.ts';
import type { HostRequest } from './eval-tasks.ts';
import { CompileError } from './frontend.ts';
import { createTsRuntime, hotTsCellError, startHotTsCell } from './hot/ts-runtime.ts';
import { replEngineTraits, type ReplEngineTraits } from './repl-engine-traits.ts';
import { defaultReplLimits, type ReplOutcome, type ReplPreparedExpression } from './repl.ts';
import { compileWebWasm } from './wasm-program.ts';

export * from './repl-engine-traits.ts';

/** What a host gives a cell to run with. */
export type ReplEngineHost = {
    stdout?: (text: string) => void;
    /** Platform operations for the reference evaluator, by canonical identity. */
    foreign?: ReadonlyMap<string, ForeignOperation>;
    /** The same operations for compiled TypeScript, by adapter symbol. */
    hostOperations?: Record<string, (...args: any[]) => unknown>;
    /** The step budget of an engine that counts steps. */
    maxSteps?: number;
    optimizationMemo?: OptimizationMemo;
};

export type ReplStart =
    /** There is nothing to run: the engine refused to compile the cell, say. */
    | { kind: 'done'; outcome: ReplOutcome }
    | {
          kind: 'run';
          /** Paused before its first step; it yields the program's host requests. */
          execution: Generator<HostRequest, unknown, unknown>;
          /** Format the value the execution returns as the cell's outcome. */
          finish: (value: unknown) => ReplOutcome;
          /** Format a fault raised while running as the cell's outcome. */
          fault: (error: unknown) => ReplOutcome;
      };

export type ReplEngine = ReplEngineTraits & {
    start(prepared: ReplPreparedExpression, host: ReplEngineHost): ReplStart;
};

/** A refusal to compile keeps the backend's code and message, and says what to do next. */
export function compileRefusal(
    error: unknown,
    engine: string,
    prepared: ReplPreparedExpression,
): unknown {
    if (error instanceof BackendDiagnostic)
        error = new CompileError('backend', error.code, error.message);
    if (!(error instanceof CompileError)) return error;
    const notes = [
        `${engine} could not compile this cell; choose Reference to run it`,
        ...(engine === replEngineTraits.wasm.label && prepared.hosted?.operations.length
            ? [
                  `the \`${prepared.hosted.platform}\` platform's hosted operations have no direct Wasm adapter yet`,
              ]
            : []),
    ];
    return new CompileError(error.stage, error.code, error.message, error.location, {
        diagnostics: error.diagnostics.map((one, index) =>
            index === 0 ? { ...one, help: [...one.help, ...notes] } : one,
        ),
        ...(error.source !== undefined && { source: error.source }),
        ...(error.sources && { sources: error.sources }),
        omitted: error.omitted,
    });
}

export const referenceEngine: ReplEngine = {
    ...replEngineTraits.reference,
    start(prepared, { stdout, foreign, maxSteps = defaultReplLimits.maxSteps }) {
        return {
            kind: 'run',
            execution: startTypedProgram(prepared.program, { stdout, foreign, maxSteps }),
            finish: prepared.finish,
            fault: prepared.fault,
        };
    },
};

/**
 * Compiled TypeScript, as a hot session compiles a cell, so the step budget is the same with or
 * without a program running: every function call and turn of a loop is a step.
 */
export const tsEngine: ReplEngine = {
    ...replEngineTraits.ts,
    start(prepared, { stdout, hostOperations, optimizationMemo, maxSteps }) {
        let left = maxSteps ?? defaultReplLimits.maxSteps;
        const step = () => {
            if (--left < 0)
                throw new BackendDiagnostic(
                    'reference-step-limit',
                    'Compiled execution step limit exceeded',
                );
        };
        const rt = createTsRuntime();
        rt.setHost(stdout ? { stdout } : {});
        try {
            const { execution, finish, fault } = startHotTsCell(prepared, {
                ...(hostOperations ? { hostOperationsRecord: hostOperations } : {}),
                ...(optimizationMemo ? { optimizationMemo } : {}),
                ...(stdout ? { stdout } : {}),
                replRt: rt,
                replDefs: Object.create(null),
                step,
            });
            if (!execution) return { kind: 'done', outcome: finish(undefined) };
            return { kind: 'run', execution, finish, fault };
        } catch (error) {
            const refused = compileRefusal(hotTsCellError(error), this.label, prepared);
            return { kind: 'done', outcome: prepared.fault(refused) };
        }
    },
};

/** Run a compiled cell to its value. A host that can bound the time does it here. */
export type WasmCellRunner = (
    bytes: Uint8Array<ArrayBuffer>,
    host: { stdin: () => string; stdout: (text: string) => void },
) => WasmValue;

/**
 * Direct Wasm. Only the checked prompt root is compiled, in single-value mode, so a document's
 * own entry never runs again. Input is never answered with end of file.
 */
export function wasmEngine(
    run: WasmCellRunner = (bytes, host) => runWasmValue(bytes, host).value,
): ReplEngine {
    return {
        ...replEngineTraits.wasm,
        start(prepared, { stdout = () => {}, optimizationMemo }) {
            let bytes: Uint8Array<ArrayBuffer>;
            try {
                // No `hosted`: a platform does not refuse the whole cell. An operation the root
                // reaches that has no adapter fails the lowering itself.
                bytes = compileWebWasm(
                    { program: prepared.program, sources: prepared.sources },
                    'value',
                    { optimizationMemo },
                ).bytes;
            } catch (error) {
                const refused = compileRefusal(error, this.label, prepared);
                return { kind: 'done', outcome: prepared.fault(refused) };
            }
            const stdin = (): string => {
                throw new Error(
                    'Direct Wasm cannot read input yet. Choose Reference to run this cell.',
                );
            };
            return {
                kind: 'run',
                execution: (function* () {
                    return run(bytes, { stdin, stdout });
                })(),
                finish: prepared.finish,
                fault: prepared.fault,
            };
        },
    };
}
