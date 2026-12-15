// Runs one web REPL operation per worker: a playground document (reference, compiled TypeScript or
// direct Wasm) or a prompt cell. The client seeds the in-memory file store and receives every file the program completes
// writing, so the authoritative store on the main thread stays current even if this worker is
// terminated. Output is streamed in bounded chunks. A `getInput` or `waitKey` pauses the program
// with a suspension request that the client answers; Stop simply terminates the worker.
import './bundled-platform-files.ts';
import { BackendDiagnostic } from '../src/backend/target.ts';
import { CompileError } from '../src/frontend.ts';
import { compileTsJavaScript } from '../src/backends/ts/javascript.ts';
import { tsValueToReplValue } from '../src/backends/ts/repl-value.ts';
import { LaminarTrap } from '../src/backends/ts/runtime.ts';
import { runWasmStatus, runWasmValue, type WasmValue } from '../src/backends/wasm/run.ts';
import { startTypedProgram } from '../src/eval-typed.ts';
import type { HostRequest, HostReply } from '../src/eval-tasks.ts';
import {
    formatReplValue,
    prepareReplCell,
    replayReplLedger,
    startReplCell,
    type ReplHosted,
    type ReplPreparedExpression,
    type ReplOutcome,
    type ReplRuntimeOptions,
} from '../src/repl.ts';
import type { TypedProgram } from '../src/typed-ir/typed-ir.ts';
import { demoIoForeign, demoIoHostOperations, MemoryFiles } from './demo-io-host.ts';
import {
    checkPlaygroundDocument,
    checkPlaygroundSource,
    playgroundPromptChecker,
    playgroundResult,
    platformOnlyMessage,
} from './platform.ts';
import type {
    ReplCellRequest,
    ReplDocumentRequest,
    ReplFileSnapshot,
    ReplPrepareRequest,
    ReplWorkerMessage,
    ReplWorkerRequest,
} from './repl-protocol.ts';
import { runtimeError } from './runtime-error.ts';
import { compileWebWasm, formatWasmDocumentValue } from './wasm-program.ts';

/** The page no longer freezes, but a long non-yielding stretch must still end. */
const maxStepsBetweenPauses = 5_000_000;
/** Largest output message. A bigger write is split, so one message can never be unbounded. */
const outputChunkChars = 16 * 1024;

/** The in-memory filesystem, reporting each completed write to the authoritative store. */
class WorkerFiles extends MemoryFiles {
    reporting = false;
    readonly #report: (path: string, bytes: Uint8Array | undefined) => void;
    constructor(report: (path: string, bytes: Uint8Array | undefined) => void) {
        super();
        this.#report = report;
    }
    override write(path: string, bytes: Uint8Array) {
        super.write(path, bytes);
        if (this.reporting) this.#report(path, bytes);
    }
    override delete(path: string) {
        const had = this.has(path);
        super.delete(path);
        if (this.reporting && had) this.#report(path, undefined);
    }
}

type RunState = {
    kind: 'document' | 'cell';
    operation: number;
    execution?: Generator<HostRequest, unknown, HostReply>;
    /** How to show a standalone document's final value. Platform apps return a status instead. */
    formatDocumentValue?: (value: unknown) => string;
    platform: boolean;
    typeErrors: string;
    /** Output produced but not yet posted as a message. */
    buffered: string;
    steps: number;
    /** The last suspension request number this operation issued. */
    nextRequest: number;
    /** The request currently waiting for a reply, if any. */
    awaiting?: number;
    done: boolean;
    /** A cell run's outcome formatters; a document run formats its own value. */
    cell?: { finish(value: unknown): ReplOutcome; fault(error: unknown): ReplOutcome };
};

const send = (message: ReplWorkerMessage) => self.postMessage(message);

function seed(files: WorkerFiles, snapshot: ReplFileSnapshot) {
    for (const [path, bytes] of Object.entries(snapshot)) files.write(path, bytes);
}

/** Post output in bounded chunks, keeping any remainder for the next write or a flush. */
function emit(state: RunState, text: string) {
    state.buffered += text;
    while (state.buffered.length >= outputChunkChars) {
        send({
            kind: 'output',
            operation: state.operation,
            text: state.buffered.slice(0, outputChunkChars),
        });
        state.buffered = state.buffered.slice(outputChunkChars);
    }
}

function flush(state: RunState) {
    if (!state.buffered) return;
    send({ kind: 'output', operation: state.operation, text: state.buffered });
    state.buffered = '';
}

/** End the operation and flush its last output, whatever the outcome. */
function endRun(state: RunState) {
    flush(state);
    state.done = true;
    state.awaiting = undefined;
    active = undefined;
}

/** A document run's final value, or a cell run's formatted result. */
function completeValue(state: RunState, value: unknown) {
    if (state.kind === 'document') {
        completeDocument(
            state,
            playgroundResult(state.platform, value, state.formatDocumentValue ?? JSON.stringify),
        );
    } else {
        const outcome = state.cell!.finish(value);
        endRun(state);
        send({ kind: 'cell-complete', operation: state.operation, outcome });
    }
}

/** A runtime fault: a document reports it as text, a cell as its own diagnostic outcome. */
function completeError(state: RunState, error: unknown) {
    endRun(state);
    if (state.kind === 'document')
        send({
            kind: 'document-complete',
            operation: state.operation,
            result: runtimeError(error),
            typeErrors: state.typeErrors,
        });
    else
        send({
            kind: 'cell-complete',
            operation: state.operation,
            outcome: state.cell!.fault(error),
        });
}

/** A document that could not even start, such as a module the playground cannot host. */
function completeDocument(state: RunState, result: string) {
    endRun(state);
    send({
        kind: 'document-complete',
        operation: state.operation,
        result,
        typeErrors: state.typeErrors,
    });
}

/**
 * Run to the next pause or the end, answering the last request. Each pause gets a fresh request
 * ID; a reply is accepted only while that same request is pending. The client owns key timing:
 * it may answer a `key` request with `""` at the terminal timeout.
 */
function advance(state: RunState, answer?: HostReply) {
    const execution = state.execution;
    if (!execution || state.done) return;
    state.steps = 0;
    let step;
    try {
        step = answer === undefined ? execution.next() : execution.next(answer);
        if (step.done) {
            completeValue(state, step.value);
            return;
        }
    } catch (error) {
        completeError(state, error);
        return;
    }
    flush(state);
    const request = step.value;
    const id = ++state.nextRequest;
    state.awaiting = id;
    send({
        kind: 'suspended',
        operation: state.operation,
        request: id,
        suspension: request.op,
        ...(request.op === 'key' ? { milliseconds: request.milliseconds } : {}),
    });
}

/** What a failed compile, trap or missing engine says, as one terminal document result. */
function describeFailure(error: unknown): string {
    if (error instanceof CompileError) return error.render();
    return error instanceof Error ? runtimeError(error) : String(error);
}

/**
 * Run a checked document on the direct Wasm emitter, to completion. A platform document is a
 * status entry: its stdout streams as the program writes it and its status is the result. A
 * standalone document is a single-value entry: stdout streams the same way and the returned
 * value, collected apart from it, is formatted for the document result. Every failure is one
 * terminal result, and the worker never retains the instance, so the next run starts clean.
 */
function runWasmDocument(state: RunState, checked: ReturnType<typeof checkPlaygroundSource>) {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
        completeDocument(
            state,
            'Direct Wasm needs WebAssembly, which this browser does not provide. Choose Reference or TypeScript.',
        );
        return;
    }
    let bytes;
    try {
        bytes = compileWebWasm(checked, checked.platform ? 'status' : 'value').bytes;
    } catch (error) {
        completeDocument(state, describeFailure(error));
        return;
    }
    try {
        // Input is never answered with EOF: a program that reads gets an actionable failure.
        const options = {
            stdin: () => {
                throw new Error(
                    'Direct Wasm cannot read input yet. Choose Reference or TypeScript.',
                );
            },
            stdout: (text: string) => emit(state, text),
        };
        const result = checked.platform
            ? playgroundResult(true, runWasmStatus(bytes, options).status, String)
            : playgroundResult(false, runWasmValue(bytes, options).value, (value) =>
                  formatWasmDocumentValue(value as WasmValue),
              );
        completeDocument(state, result);
    } catch (error) {
        // Output written before a trap is real and has already streamed.
        completeError(state, error);
    }
}

function startDocument(request: ReplDocumentRequest) {
    const state: RunState = {
        kind: 'document',
        operation: request.operation,
        platform: false,
        typeErrors: '',
        buffered: '',
        steps: 0,
        nextRequest: 0,
        done: false,
    };
    let checked;
    try {
        checked = checkPlaygroundSource(request.source, {
            typeErrors: 'defer',
            onTypeErrors: (errors: CompileError) => {
                state.typeErrors = errors.render();
            },
        });
    } catch (error) {
        const message =
            error instanceof CompileError && error.code === 'import-loader-required'
                ? (platformOnlyMessage(request.source) ?? error.render())
                : error instanceof CompileError
                  ? error.render()
                  : error instanceof Error
                    ? error.message
                    : String(error);
        completeDocument(state, message);
        return;
    }
    state.platform = checked.platform;
    if (request.engine === 'wasm') {
        runWasmDocument(state, checked);
        return;
    }

    const files = filesFor(state, request.files);
    try {
        const stdout = (text: string) => emit(state, text);
        if (request.engine === 'ts') {
            const { execution, decode } = startTs(checked.program, checked.hosted, stdout, files);
            state.execution = execution;
            state.formatDocumentValue = (value) => {
                const { decoded, type } = decode(value);
                return formatReplValue(decoded, type).text;
            };
        } else
            state.execution = startTypedProgram(checked.program, {
                // Input and keys arrive as `input`/`key` suspension requests, not blocking callbacks.
                stdout,
                maxSteps: Infinity,
                ...(checked.hosted && {
                    foreign: demoIoForeign(checked.hosted.operations, files),
                }),
                onStep: () => {
                    if (++state.steps > maxStepsBetweenPauses)
                        throw new Error('Stopped: too many steps without pausing for input');
                },
            });
    } catch (error) {
        completeError(state, error);
        return;
    }
    active = state;
    advance(state);
}

/** Start TS with the same adapters and suspension loop for either executable root. */
function startTs(
    program: TypedProgram,
    hosted: ReplHosted | undefined,
    stdout: (text: string) => void,
    files: MemoryFiles,
) {
    const compiled = compileTsJavaScript(
        program,
        { suspending: true, hostOperations: hosted?.hostOperations },
        hosted ? demoIoHostOperations(stdout, files) : {},
    );
    // A document may have several expression roots; TS returns the last one's value.
    const { units, imports } = compiled.optimized.body;
    const type = units.findLast((unit) => !unit.definition)!.signature.type;
    return {
        execution: compiled.program.startProgram({ stdout }) as Generator<
            HostRequest,
            unknown,
            HostReply
        >,
        decode: (value: unknown) => ({ decoded: tsValueToReplValue(value, type, imports), type }),
    };
}

function runTsCell(state: RunState, prepared: ReplPreparedExpression, files: MemoryFiles) {
    state.cell = { finish: prepared.finish, fault: prepared.fault };
    try {
        const { execution, decode } = startTs(
            prepared.program,
            prepared.hosted,
            (text) => emit(state, text),
            files,
        );
        state.execution = execution;
        state.cell = {
            finish: (value) => prepared.finish(decode(value).decoded),
            fault: (error) =>
                prepared.fault(
                    error instanceof LaminarTrap
                        ? new BackendDiagnostic(error.code, error.message, undefined, error.source)
                        : error,
                ),
        };
    } catch (error) {
        completeError(state, compileRefusal(error, 'ts', prepared));
        return;
    }
    advance(state);
}

const wasmUnavailable =
    'Direct Wasm needs WebAssembly, which this browser does not provide. Choose Reference to run this cell.';

/**
 * Run a checked prompt expression on the direct Wasm emitter. Only the checked prompt root is
 * compiled, in single-value mode, so a document's own entry never runs again and its stdout
 * never repeats. Every definition stays available to the root. The decoded value goes through the
 * same finisher the reference engine uses, and every failure is one terminal outcome, so the
 * session ledger stays as it was. Input is never answered with EOF.
 */
function runWasmCell(state: RunState, prepared: ReplPreparedExpression) {
    state.cell = { finish: prepared.finish, fault: prepared.fault };
    let bytes;
    try {
        bytes = compileWebWasm(
            // A hosted platform does not refuse the whole cell: only the prompt root is lowered,
            // and an operation it reaches that has no adapter fails the lowering itself.
            { program: prepared.program, sources: prepared.sources },
            'value',
        ).bytes;
    } catch (error) {
        completeError(state, compileRefusal(error, 'wasm', prepared));
        return;
    }
    try {
        const { value } = runWasmValue(bytes, {
            stdin: () => {
                throw new Error(
                    'Direct Wasm cannot read input yet. Choose Reference to run this cell.',
                );
            },
            stdout: (text: string) => emit(state, text),
        });
        completeValue(state, value);
    } catch (error) {
        // Output written before a trap is real and has already streamed.
        completeError(state, error);
    }
}

/**
 * A refusal to compile says what to do next, and a hosted platform names the adapter that is
 * missing. The backend's own code and message are kept.
 */
function compileRefusal(
    error: unknown,
    engine: 'ts' | 'wasm',
    prepared: ReplPreparedExpression,
): unknown {
    if (error instanceof BackendDiagnostic)
        error = new CompileError('backend', error.code, error.message);
    if (!(error instanceof CompileError)) return error;
    const label = engine === 'ts' ? 'TypeScript' : 'Direct Wasm';
    const notes = [
        `${label} could not compile this cell; choose Reference to run it`,
        ...(engine === 'wasm' && prepared.hosted?.operations.length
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

/** Seed the files before reporting changes, so only completed program writes are sent. */
function filesFor(state: RunState, snapshot: ReplFileSnapshot = {}) {
    const files = new WorkerFiles((path, bytes) =>
        send({
            kind: 'file',
            operation: state.operation,
            path,
            ...(bytes === undefined ? {} : { bytes }),
        }),
    );
    seed(files, snapshot);
    files.reporting = true;
    return files;
}

function startCell(request: ReplCellRequest) {
    const state: RunState = {
        kind: 'cell',
        operation: request.operation,
        platform: false,
        typeErrors: '',
        buffered: '',
        steps: 0,
        nextRequest: 0,
        done: false,
    };
    // Deferred type errors match document execution: an uncaught platform error is a runtime
    // fault, not a reason to refuse the cell (e.g. calling `game()` in Snake).
    const checker = () =>
        request.document !== undefined
            ? { check: playgroundPromptChecker(request.document, { typeErrors: 'defer' }) }
            : {};

    if (request.engine !== 'reference') {
        // Checking, declarations and no-ops never need a backend; only expressions do.
        let prepared;
        try {
            prepared = prepareReplCell(request.accepted, request.cell, checker());
        } catch (error) {
            send({
                kind: 'failed',
                operation: request.operation,
                message: error instanceof Error ? error.message : String(error),
            });
            return;
        }
        if (prepared.kind === 'done') {
            send({
                kind: 'cell-complete',
                operation: request.operation,
                outcome: prepared.outcome,
            });
            return;
        }
        if (request.engine === 'ts') {
            active = state;
            runTsCell(state, prepared, filesFor(state, request.files));
            return;
        }
        if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
            send({ kind: 'failed', operation: request.operation, message: wasmUnavailable });
            return;
        }
        active = state;
        runWasmCell(state, prepared);
        return;
    }

    const files = filesFor(state, request.files);
    let runtime: ReplRuntimeOptions | undefined;
    if (request.document !== undefined) {
        let documentCheck;
        try {
            documentCheck = checkPlaygroundSource(request.document);
        } catch {
            // The prompt checker reports the document's own diagnostics; the runtime just lacks
            // the platform's foreign operations, so a prompt using them fails as usual.
            documentCheck = undefined;
        }
        runtime = {
            stdout: (text) => emit(state, text),
            ...(documentCheck?.hosted && {
                foreign: demoIoForeign(documentCheck.hosted.operations, files),
            }),
        };
    } else {
        runtime = { stdout: (text) => emit(state, text) };
    }

    let started;
    try {
        started = startReplCell(request.accepted, request.cell, {
            ...checker(),
            runtime,
        });
    } catch (error) {
        send({
            kind: 'failed',
            operation: request.operation,
            message: error instanceof Error ? error.message : String(error),
        });
        return;
    }
    if (started.kind === 'done') {
        send({ kind: 'cell-complete', operation: request.operation, outcome: started.outcome });
        return;
    }
    // A prompt cell runs through the same advance loop as a document, so it can pause at
    // `getInput`/`waitKey` and stream output while it does.
    state.execution = started.execution;
    state.cell = { finish: started.finish, fault: started.fault };
    active = state;
    advance(state);
}

/**
 * Prepare a reload: check the candidate strictly on its own, then replay the retained fragments
 * on top of it. Neither step runs any code, and the candidate is never adopted here; the client
 * decides whether to apply the survivors. A candidate that fails its own check is a rejection,
 * not a proposal, so the old document stays usable.
 */
function startPrepare(request: ReplPrepareRequest) {
    try {
        const candidate = checkPlaygroundDocument(request.source);
        if (!candidate.ok) {
            send({
                kind: 'prepare-rejected',
                operation: request.operation,
                message: candidate.message,
            });
            return;
        }
        // The same deferred mode under which cells were accepted; the document's own strict
        // check above is what guarantees its types before any fragment is replayed.
        const checker = playgroundPromptChecker(request.source, { typeErrors: 'defer' });
        const replay = replayReplLedger(request.accepted, checker);
        if (replay.kind === 'aborted') {
            send({ kind: 'failed', operation: request.operation, message: replay.message });
            return;
        }
        send({
            kind: 'prepared',
            operation: request.operation,
            document: candidate.document,
            survivors: replay.survivors,
            declared: replay.declared,
            drops: replay.drops,
        });
    } catch (error) {
        send({
            kind: 'failed',
            operation: request.operation,
            message: error instanceof Error ? error.message : String(error),
        });
    }
}

/** The one document or cell operation this worker is running; a worker is created per operation. */
let active: RunState | undefined;

self.onmessage = (event: MessageEvent<ReplWorkerRequest>) => {
    const message = event.data;
    if (message.kind === 'reply') {
        const state = active;
        if (!state || state.operation !== message.operation) return;
        // Accept exactly one reply for the pending request; drop duplicates and late replies.
        if (state.awaiting !== message.request) return;
        state.awaiting = undefined;
        advance(state, message.value);
        return;
    }
    if (active) return;
    if (message.kind === 'document') startDocument(message);
    else if (message.kind === 'prepare') startPrepare(message);
    else startCell(message);
};
