/**
 * Compiled-TypeScript hot runtime (docs/plans/hot-reload.md, design decision 7).
 *
 * A hot module never allocates a runtime or a definition table of its own: `compileHotTs` passes
 * the caller's runtime and table as free parameters and returns `register`, which installs the
 * module's definitions without running its entry. A document keeps one runtime and table for its
 * swaps; a cell gets a fresh scheduler runtime but registers its declarations in the long-lived
 * REPL runtime, so a later cell can still call them.
 *
 * This module is browser-safe: it imports the compiler and the TS runtime, never Node.
 */
import { lowerTs } from '../backends/ts/lower.ts';
import * as numeric from '../backends/ts/numeric.ts';
import * as runtime from '../backends/ts/runtime.ts';
import { tsValueToReplValue } from '../backends/ts/repl-value.ts';
import { BackendDiagnostic } from '../backend/target.ts';
import { definitionTableKey, unitSchemeFingerprint } from '../runtime/fingerprint.ts';
import type { ReplPreparedExpression } from '../repl.ts';
import type { TypedProgram } from '../typed-ir/typed-ir.ts';
import type { EmitCache } from '../emit-cache.ts';
import type { OptimizationMemo } from '../cache-types.ts';

export type TsRuntime = ReturnType<typeof runtime.createRuntime>;
/** Definitions resolve by `definitionTableKey`, so a null prototype object is enough. */
export type HotTsDefinitions = Record<string, unknown>;

export type HotTsHost = {
    /** The platform host's operation record, by adapter symbol. */
    hostOperationsRecord?: Record<string, (...args: any[]) => unknown>;
    /** Hosted operation definition id -> adapter symbol. */
    hostOperationsMap?: ReadonlyMap<string, string>;
    /**
     * Keeps the emitted module by the optimized program, so loading, registering or swapping to a
     * program the host has emitted before skips emission. A program that has changed in any way
     * is emitted whole (`src/emit-cache.ts` says why emission is not per definition).
     */
    emitCache?: EmitCache;
    /**
     * Called at each function call and turn of a loop in compiled code, wherever it was compiled
     * from. It may throw to stop the code.
     */
    step?: () => void;
    /** The host's optimizer memo: the cache its checked programs were lowered through. */
    optimizationMemo?: OptimizationMemo;
};

/** A hot-compiled module: definition installation plus, for a document, its entry. */
export type HotTsCompiled = {
    /** Install definitions; `only` limits installation to the given table keys. */
    register(only?: readonly string[]): void;
    definitions: HotTsDefinitions;
    main?(host?: unknown): unknown;
    startProgram?(host?: unknown): Generator<runtime.HostRequest, unknown, unknown>;
    optimized: ReturnType<typeof lowerTs>['optimized'];
};

export type CompileHotTsOptions = HotTsHost & {
    rt: TsRuntime;
    defs: HotTsDefinitions;
    registerOnly?: boolean;
};

/** A fresh suspending runtime for the browser TS engine. */
export function createTsRuntime(): TsRuntime {
    return runtime.createRuntime({ suspending: true });
}

/**
 * Lower a program in hot mode and instantiate it against the caller's runtime and table. The
 * generated factory parameters are `rt`, `__lm_defs`, the host operation record and `__lm_step`; the numeric
 * and runtime helpers are ordinary free variables, exactly as `compileTsJavaScript` supplies them.
 */
export function compileHotTs(program: TypedProgram, options: CompileHotTsOptions): HotTsCompiled {
    const lowered = lowerTs(program, {
        javascript: true,
        suspending: true,
        hot: true,
        ...(options.registerOnly ? { registerOnly: true as const } : {}),
        ...(options.hostOperationsMap ? { hostOperations: options.hostOperationsMap } : {}),
        ...(options.emitCache ? { emitCache: options.emitCache } : {}),
        ...(options.optimizationMemo ? { optimizationMemo: options.optimizationMemo } : {}),
    });
    const hasEntry =
        !options.registerOnly && lowered.optimized.body.units.some((unit) => !unit.definition);
    const values: Record<string, unknown> = { ...runtime, ...numeric };
    const names = Object.keys(values);
    const factory = new Function(
        'rt',
        '__lm_defs',
        '__laminar_host',
        '__lm_step',
        ...names,
        `${lowered.code}\nreturn {register: __lm_register, definitions: __lm_defs${
            hasEntry ? ', main, startProgram' : ''
        }};`,
    ) as (...args: unknown[]) => {
        register(only?: readonly string[]): void;
        definitions: HotTsDefinitions;
        main?(host?: unknown): unknown;
        startProgram?(host?: unknown): Generator<runtime.HostRequest, unknown, unknown>;
    };
    const module = factory(
        options.rt,
        options.defs,
        options.hostOperationsRecord ?? {},
        options.step ?? (() => {}),
        ...names.map((name) => values[name]),
    );
    return {
        register: module.register,
        definitions: module.definitions,
        optimized: lowered.optimized,
        ...(module.main ? { main: module.main } : {}),
        ...(module.startProgram ? { startProgram: module.startProgram } : {}),
    };
}

export type HotTsDocument = {
    rt: TsRuntime;
    defs: HotTsDefinitions;
    /** The paused entry, absent for a definitions-only document. */
    execution?: Generator<runtime.HostRequest, unknown, unknown>;
};

/**
 * Start a document: one runtime, one table, and the entry paused before its first step. With
 * `declarationsOnly`, only the definitions are compiled and installed (a document that runs its
 * top-level expressions as cells has no entry to start).
 */
export function startHotTsDocument(
    program: TypedProgram,
    options: HotTsHost & { stdout?: (text: string) => void; declarationsOnly?: boolean } = {},
): HotTsDocument {
    const { declarationsOnly = false, stdout, ...host } = options;
    const rt = createTsRuntime();
    const defs: HotTsDefinitions = Object.create(null);
    const compiled = compileHotTs(program, {
        ...host,
        rt,
        defs,
        ...(declarationsOnly ? { registerOnly: true } : {}),
    });
    compiled.register();
    if (declarationsOnly) return { rt, defs };
    return {
        rt,
        defs,
        ...(compiled.startProgram
            ? { execution: compiled.startProgram(stdout ? { stdout } : {}) }
            : {}),
    };
}

/** Install a program's definitions into an existing runtime and table. */
export function registerHotTsProgram(
    program: TypedProgram,
    options: HotTsHost & {
        rt: TsRuntime;
        defs: HotTsDefinitions;
        only?: readonly string[];
    },
): void {
    const compiled = compileHotTs(program, { ...options, registerOnly: true });
    compiled.register(options.only ? [...options.only] : undefined);
}

/** The table keys a cell should install: its own and its ledger's, never the document's. */
export function promptDefinitionKeys(
    program: TypedProgram,
    documentDefinitions: ReadonlySet<string>,
): string[] {
    return program.units.flatMap((unit) =>
        unit.definition && !documentDefinitions.has(unit.definition)
            ? [definitionTableKey(unit.definition, unitSchemeFingerprint(unit))]
            : [],
    );
}

export type EvalHotTsCellOptions = HotTsHost & {
    /** The long-lived runtime REPL definitions are compiled against. */
    replRt: TsRuntime;
    /** The REPL table layered over the document table. */
    replDefs: HotTsDefinitions;
    /** Definitions the running document owns; a cell never registers them in the REPL table. */
    documentDefinitions?: ReadonlySet<string>;
    stdout?: (text: string) => void;
};

/** Turn a compiled runtime trap into the diagnostic a cell outcome reports. */
export const hotTsCellError = (error: unknown): unknown =>
    error instanceof runtime.LaminarTrap
        ? new BackendDiagnostic(error.code, error.message, undefined, error.source)
        : error;

/** One checked cell compiled and ready to run, with its verdict formatters. */
export type StartedHotTsCell = {
    /** The cell's expression paused before its first step; absent when there is nothing to run. */
    execution?: Generator<runtime.HostRequest, unknown, unknown>;
    /** Format the cell's raw compiled result as its outcome. */
    finish(value: unknown): ReturnType<ReplPreparedExpression['finish']>;
    /** Format a thrown value, trap or refusal as the cell's outcome. */
    fault(error: unknown): ReturnType<ReplPreparedExpression['fault']>;
};

export type StartHotTsCellOptions = EvalHotTsCellOptions & {
    /**
     * The runtime the cell's expression runs on. A prompt cell gets a fresh scheduler runtime;
     * a document cell runs on the live document runtime, so its definitions share the host.
     */
    runRt?: TsRuntime;
};

/**
 * Register a checked cell's declarations and compile its expression, paused before its first
 * step. The declarations are registered by a register-only module compiled against the
 * long-lived REPL runtime; the expression is compiled against the REPL table over the document's.
 */
export function startHotTsCell(
    prepared: ReplPreparedExpression,
    options: StartHotTsCellOptions,
): StartedHotTsCell {
    const hostOperationsMap = prepared.hosted?.hostOperations ?? options.hostOperationsMap;
    const host: HotTsHost = {
        ...(options.hostOperationsRecord
            ? { hostOperationsRecord: options.hostOperationsRecord }
            : {}),
        ...(hostOperationsMap ? { hostOperationsMap } : {}),
        ...(options.optimizationMemo ? { optimizationMemo: options.optimizationMemo } : {}),
        ...(options.step ? { step: options.step } : {}),
    };
    registerHotTsProgram(prepared.program, {
        ...host,
        rt: options.replRt,
        defs: options.replDefs,
        only: promptDefinitionKeys(
            prepared.program,
            options.documentDefinitions ?? new Set<string>(),
        ),
    });
    const runRt = options.runRt ?? createTsRuntime();
    const compiled = compileHotTs(prepared.program, {
        ...host,
        rt: runRt,
        defs: options.replDefs,
    });
    const body = compiled.optimized.body;
    const root = body.units.findLast((unit) => !unit.definition);
    const fault = (error: unknown) => prepared.fault(hotTsCellError(error));
    const finish = (value: unknown): ReturnType<ReplPreparedExpression['finish']> => {
        try {
            return prepared.finish(
                root ? tsValueToReplValue(value, root.signature.type, body.imports) : value,
            );
        } catch (error) {
            return fault(error);
        }
    };
    if (!compiled.startProgram) return { finish, fault };
    const execution = compiled.startProgram(options.stdout ? { stdout: options.stdout } : {});
    return { execution, finish, fault };
}

/**
 * Run one checked cell against the live REPL table. Its declarations are registered first (by a
 * register-only module compiled against the long-lived REPL runtime), then the expression runs on
 * a fresh scheduler runtime. A cell may not suspend for input, key or a platform operation: the
 * running program owns them.
 */
export function evalHotTsCell(
    prepared: ReplPreparedExpression,
    options: EvalHotTsCellOptions,
): ReturnType<ReplPreparedExpression['fault']> {
    try {
        const started = startHotTsCell(prepared, options);
        if (!started.execution) return prepared.finish(undefined);
        for (;;) {
            const step = started.execution.next();
            if (step.done) return started.finish(step.value);
            // The TS engine yields only host requests; there is no poll operation.
            if ((step.value as { op: string }).op === 'poll') continue;
            return started.fault(
                new BackendDiagnostic(
                    'hot-cell-suspends',
                    'A REPL cell cannot wait for input; the running program owns input',
                ),
            );
        }
    } catch (error) {
        return prepared.fault(hotTsCellError(error));
    }
}
