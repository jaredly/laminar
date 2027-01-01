// Runs one REPL operation per worker. Output is streamed in bounded chunks; platform events and
// suspensions share the operation ID so the client can drop stale messages after Stop.
import './bundled-platform-files.ts';
import { createBrowserHostAdapter, type BrowserHostAdapter } from '../src/browser-host-adapter.ts';
import {
    hostedDefinitions,
    type BrowserPlatformHost,
    type BrowserPlatformWasmProgram,
} from '../src/browser-platform.ts';
import { remapCompileError } from '../src/source-origin.ts';
import { CompileError } from '../src/frontend.ts';
import { compileTsJavaScript } from '../src/backends/ts/javascript.ts';
import { tsValueToReplValue } from '../src/backends/ts/repl-value.ts';
import { runWasmStatus, runWasmValue, type WasmValue } from '../src/backends/wasm/run.ts';
import { startTypedProgram } from '../src/eval-typed.ts';
import type { HostRequest } from '../src/eval-tasks.ts';
import {
    formatReplValue,
    prepareReplCell,
    type ReplHosted,
    type ReplOutcome,
} from '../src/repl.ts';
import { referenceEngine, tsEngine, wasmEngine } from '../src/repl-engines.ts';
import type { SemanticType } from '../src/frontend/elaborated.ts';
import type { TypedProgram } from '../src/typed-ir/typed-ir.ts';
import {
    browserPlatform,
    defaultPlatformId,
    noBrowserHostMessage,
    type BrowserPlatformRun,
} from './browser-platforms.ts';
import { restoreChecked, type RunnableCheck } from './checked-run.ts';
import { EmitCache } from '../src/emit-cache.ts';
import {
    checkPlaygroundSource,
    playgroundPromptChecker,
    missingImportMessage,
    playgroundSession,
} from './platform.ts';
import type {
    ReplCellRequest,
    ReplDocumentOutcome,
    ReplDocumentRequest,
    ReplWorkerMessage,
    ReplWorkerRequest,
} from './repl-protocol.ts';
import { runtimeError } from './runtime-error.ts';
import { compileWebWasm, formatWasmDocumentValue, hostedWasmMessage } from './wasm-program.ts';
import { emitPlatformWasm } from './platform-wasm.ts';

/** The page no longer freezes, but a long non-yielding stretch must still end. */
const maxStepsBetweenPauses = 5_000_000;
/** Largest output message. A bigger write is split, so one message can never be unbounded. */
const outputChunkChars = 16 * 1024;

type RunState = {
    kind: 'document' | 'cell';
    operation: number;
    execution?: Generator<HostRequest, unknown, unknown>;
    /** How to report a standalone document's final value. Platform apps return a status instead. */
    documentValue?: (value: unknown) => ReplDocumentOutcome;
    platform: boolean;
    host?: BrowserPlatformRun;
    /** The platform's operations bound for both engines against this run's checked program. */
    adapter?: BrowserHostAdapter;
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
    cell?: {
        finish(value: unknown): ReplOutcome;
        fault(error: unknown): ReplOutcome;
    };
};

type CustomHost = Pick<BrowserPlatformHost, 'id' | 'createHost'>;
let send: (message: ReplWorkerMessage) => void;
let customHost: CustomHost | undefined;

/**
 * The Wasm binaries of the documents this worker has run. A document arrives from the checker
 * worker as a clone, with none of the keys its units had there, so a run is keyed by hashing the
 * whole program (`contentKeys`); running the same document again skips lowering and emission.
 */
const documentEmitCache = new EmitCache();

/** The compiler, not the caller, chooses the platform ID. Create only that platform's host. */
function selectHost(
    state: RunState,
    request: ReplDocumentRequest | ReplCellRequest,
    hosted: ReplHosted | undefined,
    program: TypedProgram,
) {
    const platform = hosted?.platform ?? defaultPlatformId;
    send({ kind: 'platform-selected', operation: state.operation, platform });
    const host = browserPlatform(platform);
    if (customHost && customHost.id !== platform)
        throw new Error(`The rebuilt host requires the \`${customHost.id}\` platform.`);
    // Wasm cells can use definitions from a hosted document without reaching any hosted operation.
    const hostFreeWasmCell = request.kind === 'cell' && request.engine === 'wasm';
    if (!hostFreeWasmCell) {
        if (!host) throw new Error(noBrowserHostMessage(platform));
        if (host.engines && !host.engines.includes(request.engine))
            throw new Error(
                request.engine === 'wasm'
                    ? hostedWasmMessage(platform)
                    : `The \`${platform}\` platform cannot run on ${request.engine}.`,
            );
        state.host = (customHost ?? host).createHost({
            operations: hosted?.operations ?? [],
            snapshot: request.snapshots?.get(platform),
            args: request.kind === 'document' ? request.args : undefined,
            stdout: (text) => emit(state, text),
            emit(event) {
                flush(state);
                send({ kind: 'platform', operation: state.operation, event });
            },
            suspend: (kind, payload) => ({ op: 'platform', kind, payload }),
        });
        state.adapter = createBrowserHostAdapter(state.host.operations ?? {}, { hosted, program });
    }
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
        const result = state.platform
            ? ({ kind: 'platform' } as const)
            : state.documentValue!(value);
        state.host?.finishDocument?.(value, state.platform);
        completeDocument(state, result);
    } else {
        const outcome = state.cell!.finish(value);
        endRun(state);
        send({ kind: 'cell-complete', operation: state.operation, outcome });
    }
}

/** A runtime fault: a document reports it as text, a cell as its own diagnostic outcome. */
function completeError(state: RunState, error: unknown) {
    if (state.kind === 'document') {
        documentError(state, runtimeError(error));
    } else {
        endRun(state);
        send({
            kind: 'cell-complete',
            operation: state.operation,
            outcome: state.cell!.fault(error),
        });
    }
}

function documentError(state: RunState, message: string) {
    completeDocument(state, { kind: 'error', message });
}

function completeDocument(state: RunState, result: ReplDocumentOutcome) {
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
function advance(state: RunState, answer?: { value: unknown }) {
    const execution = state.execution;
    if (!execution || state.done) return;
    state.steps = 0;
    let step;
    try {
        step = answer ? execution.next(answer.value) : execution.next();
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
        suspension:
            request.op === 'platform'
                ? { kind: request.kind, payload: request.payload }
                : {
                      kind: request.op,
                      ...(request.op === 'key' && {
                          payload: { milliseconds: request.milliseconds },
                      }),
                  },
    });
}

/** Unit is an empty tuple, not an empty record, collection, or text rendering. */
function documentValue(type: SemanticType | undefined, format: () => string): ReplDocumentOutcome {
    return !type || (type.tag === 'tuple' && type.items.length === 0)
        ? { kind: 'unit' }
        : { kind: 'value', value: format() };
}

/** What a failed compile, trap or missing engine says, as one terminal document result. */
function describeFailure(error: unknown): string {
    if (error instanceof CompileError) return error.render();
    return error instanceof Error ? runtimeError(error) : String(error);
}

type WasmLoaderModule = {
    createProgram(
        source: Uint8Array,
        operations: Record<string, (...args: unknown[]) => unknown>,
    ): BrowserPlatformWasmProgram;
};

/** Load the self-contained loader module text as ESM; the Blob URL avoids a network or file. */
async function importWasmLoader(text: string): Promise<WasmLoaderModule> {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
    try {
        return (await import(/* @vite-ignore */ url)) as WasmLoaderModule;
    } finally {
        URL.revokeObjectURL(url);
    }
}

/**
 * Run a hosted platform document on direct Wasm through its browser host's `wasm` generator. The
 * generated loader binds every declared hosted operation, the host's generator drives the exported
 * entries through the ordinary suspension loop, and every failure ends the document once.
 */
async function runHostedWasm(
    state: RunState,
    checked: RunnableCheck,
    request: ReplDocumentRequest,
) {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
        documentError(
            state,
            'Direct Wasm needs WebAssembly, which this browser does not provide. Choose Reference or TypeScript.',
        );
        return;
    }
    try {
        const prepared = emitPlatformWasm(request.source, {
            path: request.path,
            overlay: request.overlay,
            typeErrors: 'defer',
        });
        const loader = await importWasmLoader(prepared.loader);
        const hosted = checked.hosted!;
        const host = state.host!;
        const operations = host.operations ?? {};
        const qualified = new Map(
            [...hostedDefinitions(hosted.operations)].map(([name, id]) => [id, name]),
        );
        const loaderOperations: Record<string, (...args: unknown[]) => unknown> = {};
        for (const entry of prepared.hosts) {
            const name = qualified.get(entry.definition);
            const operation = name === undefined ? undefined : operations[name];
            if (name === undefined || typeof operation !== 'function')
                throw new Error(
                    `The \`${hosted.platform}\` host does not implement hosted operation \`${name ?? entry.definition}\` (loader symbol \`${entry.symbol}\`).`,
                );
            loaderOperations[entry.symbol] = (...args: unknown[]) => ({
                status: 'ok',
                value: operation(...args),
            });
        }
        const program = loader.createProgram(prepared.wasm, loaderOperations);
        state.execution = host.wasm!(program);
        advance(state);
    } catch (error) {
        if (!state.done) documentError(state, describeFailure(error));
    }
}

/**
 * Run a checked document on the direct Wasm emitter, to completion. A platform document is a
 * status entry: its stdout streams as the program writes it and its status is the result. A
 * standalone document is a single-value entry: stdout streams the same way and the returned
 * value, collected apart from it, is formatted for the document result. Every failure is one
 * terminal result, and the worker never retains the instance, so the next run starts clean.
 */
function runWasmDocument(state: RunState, checked: RunnableCheck) {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
        documentError(
            state,
            'Direct Wasm needs WebAssembly, which this browser does not provide. Choose Reference or TypeScript.',
        );
        return;
    }
    let bytes;
    try {
        bytes = compileWebWasm(checked, checked.platform ? 'status' : 'value', {
            emitCache: documentEmitCache,
            optimizationMemo: playgroundSession.optimization,
        }).bytes;
    } catch (error) {
        documentError(state, describeFailure(error));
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
        const type = checked.program.units.findLast((unit) => !unit.definition)?.signature.type;
        state.documentValue = (value) =>
            documentValue(type, () => formatWasmDocumentValue(value as WasmValue));
        completeValue(
            state,
            checked.platform
                ? runWasmStatus(bytes, options).status
                : runWasmValue(bytes, options).value,
        );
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
    let checked: RunnableCheck;
    try {
        checked =
            // The checker already checked this source with these arguments, strictly, so there are
            // no deferred type errors to report either.
            request.checked !== undefined
                ? restoreChecked(request.checked)
                : checkPlaygroundSource(request.source, {
                      typeErrors: 'defer',
                      onTypeErrors: (errors: CompileError) => {
                          state.typeErrors = errors.render();
                      },
                      path: request.path,
                      overlay: request.overlay,
                      pure: request.pure,
                      // The platform's browser host turns the view's input into the entry call.
                      args: request.args,
                  });
    } catch (error) {
        const message =
            error instanceof CompileError
                ? ((error.code === 'import-loader-required' ||
                  (Object.keys(request.overlay ?? {}).length === 0 &&
                      error.code === 'import-not-found')
                      ? missingImportMessage(request.source, request.path)
                      : undefined) ?? remapCompileError(error).render())
                : error instanceof Error
                  ? error.message
                  : String(error);
        documentError(state, message);
        return;
    }
    state.platform = checked.platform;
    try {
        selectHost(state, request, checked.hosted, checked.program);
        if (request.engine === 'wasm') {
            if (checked.hosted && state.host?.wasm) {
                active = state;
                void runHostedWasm(state, checked, request);
                return;
            }
            runWasmDocument(state, checked);
            return;
        }
        const stdout = (text: string) => emit(state, text);
        const type = checked.program.units.findLast((unit) => !unit.definition)?.signature.type;
        if (request.engine === 'ts') {
            const { execution, decode } = startTs(
                checked.program,
                checked.hosted,
                stdout,
                state.adapter,
            );
            state.execution = execution;
            state.documentValue = (value) =>
                documentValue(type, () => formatReplValue(decode(value).decoded, type).text);
        } else {
            state.documentValue = (value) =>
                documentValue(type, () => formatReplValue(value, type).text);
            state.execution = startTypedProgram(checked.program, {
                // Input and keys arrive as `input`/`key` suspension requests, not blocking callbacks.
                stdout,
                maxSteps: Infinity,
                foreign: state.adapter?.foreign,
                onStep: () => {
                    if (++state.steps > maxStepsBetweenPauses)
                        throw new Error('Stopped: too many steps without pausing for input');
                },
            });
        }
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
    adapter: BrowserHostAdapter | undefined,
) {
    const compiled = compileTsJavaScript(
        program,
        {
            suspending: true,
            hostOperations: hosted?.hostOperations,
            optimizationMemo: playgroundSession.optimization,
        },
        adapter?.hostOperations ?? {},
    );
    // A document may have several expression roots; TS returns the last one's value.
    const { units, imports } = compiled.optimized.body;
    const type = units.findLast((unit) => !unit.definition)!.signature.type;
    return {
        execution: compiled.program.startProgram({ stdout }) as Generator<
            HostRequest,
            unknown,
            unknown
        >,
        decode: (value: unknown) => ({ decoded: tsValueToReplValue(value, type, imports), type }),
    };
}

const webEngines = { reference: referenceEngine, ts: tsEngine, wasm: wasmEngine() };

const wasmUnavailable =
    'Direct Wasm needs WebAssembly, which this browser does not provide. Choose Reference to run this cell.';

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
    // Deferred type errors match document execution; declarations and no-ops need no backend.
    let prepared;
    try {
        const check =
            request.document !== undefined || request.pure
                ? playgroundPromptChecker(request.document ?? '', {
                      pure: request.pure,
                      typeErrors: 'defer',
                      path: request.documentPath,
                      overlay: request.overlay,
                  })
                : undefined;
        prepared = prepareReplCell(request.accepted, request.cell, { check });
    } catch (error) {
        send({ kind: 'failed', operation: request.operation, message: describeFailure(error) });
        return;
    }
    if (prepared.kind === 'done') {
        send({ kind: 'cell-complete', operation: request.operation, outcome: prepared.outcome });
        return;
    }
    state.cell = { finish: prepared.finish, fault: prepared.fault };
    try {
        selectHost(state, request, prepared.hosted, prepared.program);
        active = state;
        if (
            request.engine === 'wasm' &&
            (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function')
        ) {
            endRun(state);
            send({ kind: 'failed', operation: request.operation, message: wasmUnavailable });
            return;
        }
        const started = webEngines[request.engine].start(prepared, {
            stdout: (text) => emit(state, text),
            foreign: state.adapter?.foreign,
            hostOperations: state.adapter?.hostOperations,
            optimizationMemo: playgroundSession.optimization,
        });
        if (started.kind === 'done') {
            endRun(state);
            send({ kind: 'cell-complete', operation: state.operation, outcome: started.outcome });
            return;
        }
        state.cell = { finish: started.finish, fault: started.fault };
        state.execution = started.execution;
        advance(state);
    } catch (error) {
        completeError(state, error);
    }
}

/** The one document or cell operation this worker is running; a worker is created per operation. */
let active: RunState | undefined;

function receive(message: ReplWorkerRequest) {
    if (message.kind === 'reply') {
        const state = active;
        if (!state || state.operation !== message.operation) return;
        // Accept exactly one reply for the pending request; drop duplicates and late replies.
        if (state.awaiting !== message.request) return;
        state.awaiting = undefined;
        advance(state, message);
        return;
    }
    if (message.kind === 'prepare') {
        // Checking a candidate is the checker's job; a run worker never prepares.
        send({
            kind: 'failed',
            operation: message.operation,
            message: 'A run worker does not prepare reloads',
        });
        return;
    }
    if (active) return;
    if (message.kind === 'document') startDocument(message);
    else startCell(message);
}

export function installReplWorker(options: {
    send: (message: ReplWorkerMessage) => void;
    receive: (handler: (message: ReplWorkerRequest) => void) => void;
    host?: CustomHost;
}) {
    send = options.send;
    customHost = options.host;
    options.receive(receive);
}
