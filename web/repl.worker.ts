// Runs one web REPL operation per worker: a playground document (reference evaluator) or a prompt
// cell. The client seeds the in-memory file store and receives every file the program completes
// writing, so the authoritative store on the main thread stays current even if this worker is
// terminated. Output is streamed in bounded chunks. A `getInput` or `waitKey` pauses the program
// with a suspension request that the client answers; Stop simply terminates the worker.
import './bundled-platform-files.ts';
import { CompileError } from '../src/frontend.ts';
import { startTypedProgram, type Execution } from '../src/eval-typed.ts';
import type { HostReply } from '../src/eval-tasks.ts';
import { runReplCell, type ReplRuntimeOptions } from '../src/repl.ts';
import { demoIoForeign, MemoryFiles } from './demo-io-host.ts';
import {
    checkPlaygroundSource,
    playgroundPromptChecker,
    playgroundResult,
    platformOnlyMessage,
} from './platform.ts';
import type {
    ReplCellRequest,
    ReplDocumentRequest,
    ReplFileSnapshot,
    ReplWorkerMessage,
    ReplWorkerRequest,
} from './repl-protocol.ts';
import { runtimeError } from './runtime-error.ts';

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

type DocumentState = {
    kind: 'document';
    operation: number;
    execution?: Execution;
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
};

const send = (message: ReplWorkerMessage) => self.postMessage(message);

function seed(files: WorkerFiles, snapshot: ReplFileSnapshot) {
    for (const [path, bytes] of Object.entries(snapshot)) files.write(path, bytes);
}

/** Post output in bounded chunks, keeping any remainder for the next write or a flush. */
function emit(state: DocumentState, text: string) {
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

function flush(state: DocumentState) {
    if (!state.buffered) return;
    send({ kind: 'output', operation: state.operation, text: state.buffered });
    state.buffered = '';
}

/** Stream a cell's stdout; a cell runs synchronously, so it needs no retained remainder. */
function emitChunked(operation: number, text: string) {
    let rest = text;
    while (rest.length >= outputChunkChars) {
        send({ kind: 'output', operation, text: rest.slice(0, outputChunkChars) });
        rest = rest.slice(outputChunkChars);
    }
    if (rest) send({ kind: 'output', operation, text: rest });
}

function complete(state: DocumentState, result: string) {
    flush(state);
    state.done = true;
    state.awaiting = undefined;
    active = undefined;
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
function advance(state: DocumentState, answer?: HostReply) {
    const execution = state.execution;
    if (!execution || state.done) return;
    state.steps = 0;
    let step;
    try {
        step = answer === undefined ? execution.next() : execution.next(answer);
    } catch (error) {
        complete(state, runtimeError(error));
        return;
    }
    if (step.done) {
        complete(state, playgroundResult(state.platform, step.value, JSON.stringify));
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

function startDocument(request: ReplDocumentRequest) {
    const files = new WorkerFiles((path, bytes) =>
        send({
            kind: 'file',
            operation: request.operation,
            path,
            ...(bytes === undefined ? {} : { bytes }),
        }),
    );
    seed(files, request.files);
    files.reporting = true;

    const state: DocumentState = {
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
        complete(state, message);
        return;
    }
    state.platform = checked.platform;
    try {
        state.execution = startTypedProgram(checked.program, {
            // Input and keys arrive as `input`/`key` suspension requests, not blocking callbacks.
            stdout: (text) => emit(state, text),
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
        complete(state, runtimeError(error));
        return;
    }
    active = state;
    advance(state);
}

function startCell(request: ReplCellRequest) {
    const files = new WorkerFiles((path, bytes) =>
        send({
            kind: 'file',
            operation: request.operation,
            path,
            ...(bytes === undefined ? {} : { bytes }),
        }),
    );
    seed(files, request.files ?? {});
    files.reporting = true;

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
            stdout: (text) => emitChunked(request.operation, text),
            ...(documentCheck?.hosted && {
                foreign: demoIoForeign(documentCheck.hosted.operations, files),
            }),
        };
    }

    let outcome;
    try {
        outcome = runReplCell(request.accepted, request.cell, {
            ...(request.document !== undefined && {
                check: playgroundPromptChecker(request.document),
            }),
            ...(runtime && { runtime }),
        });
    } catch (error) {
        send({
            kind: 'failed',
            operation: request.operation,
            message: error instanceof Error ? error.message : String(error),
        });
        return;
    }
    send({ kind: 'cell-complete', operation: request.operation, outcome });
}

/** The one document operation this worker is running; a worker is created per operation. */
let active: DocumentState | undefined;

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
    else startCell(message);
};
