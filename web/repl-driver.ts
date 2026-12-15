// The client side of a playground run, free of React and of the `Worker` global so it can
// be tested with a fake worker. It owns one in-flight operation and a worker per operation,
// streams output, answers input and key suspensions, applies completed file writes to the
// authoritative store, and enforces Stop and the compute watchdog.
import type {
    ReplCell,
    ReplDeclared,
    ReplFragment,
    ReplOutcome,
    ReplReplayDrop,
} from '../src/repl.ts';
import type { MemoryFiles } from './demo-io-host.ts';
import type { PlaygroundDocumentSummary } from './platform.ts';
import type {
    ReplCellEngine,
    ReplFileMessage,
    ReplSuspendedMessage,
    ReplWorkerMessage,
    ReplWorkerRequest,
} from './repl-protocol.ts';

/** The part of `Worker` the driver uses. */
export type ReplDriverWorker = {
    postMessage(request: ReplWorkerRequest): void;
    terminate(): void;
    onmessage: ((event: { data: ReplWorkerMessage }) => void) | null;
    onerror: ((event: { message?: string }) => void) | null;
    onmessageerror: ((event: unknown) => void) | null;
};

export type ReplDriverStatus = 'idle' | 'preparing' | 'running' | 'input' | 'key';

/** What a checked prompt cell needs to run; the driver owns the operation and file snapshot. */
export type ReplCellRun = {
    accepted: readonly ReplFragment[];
    cell: ReplCell;
    /** The engine that runs the cell's expression. */
    engine: ReplCellEngine;
    /** The active document whose platform, policy and definitions the cell inherits. */
    document?: string;
};

/** A candidate document and the retained ledger to replay against it. Never runs code. */
export type ReplPrepareRun = {
    source: string;
    accepted: readonly ReplFragment[];
};

/** What preparation found: a proposal's survivors and drops, or a rejected document. */
export type ReplPrepareOutcome =
    | {
          kind: 'prepared';
          document: PlaygroundDocumentSummary;
          survivors: ReplFragment[];
          declared: ReplDeclared[];
          drops: ReplReplayDrop[];
      }
    | { kind: 'rejected'; message: string };

/** How an operation ended, reported to its owner exactly once. */
export type ReplDriverEnd =
    | { kind: 'document'; result: string; typeErrors: string }
    | { kind: 'cell'; outcome: ReplOutcome }
    | { kind: 'prepare'; prepare: ReplPrepareOutcome }
    | { kind: 'stopped'; reason: 'stop' | 'timeout' }
    | { kind: 'failed'; message: string };

export type ReplDriverSettle = (end: ReplDriverEnd) => void;

export type ReplDriverState = {
    /** The visible screen: streamed output with clear-screen sequences applied. */
    output: string;
    /** The final value or error, once the operation ends. */
    result: string;
    /** Deferred type errors reported while checking the document. */
    typeErrors: string;
    status: ReplDriverStatus;
};

export type ReplDriverOptions = {
    /** A fresh worker per operation: Stop and timeouts terminate it. */
    createWorker: () => ReplDriverWorker;
    /** The one authoritative file store, shown in the Files panel. */
    files: MemoryFiles;
    /** Wall-clock limit on one compute stretch, paused while waiting for input. */
    timeoutMs?: number;
    /** Most output retained; older text is dropped from the front. */
    maxOutputChars?: number;
};

const clearScreen = '\x1b[H\x1b[2J';

const defaultReplComputeTimeoutMs = 20_000;
// Large compiled renders can take longer than the interactive interpreter budget.
const tsComputeTimeoutMs = 120_000;
export const defaultMaxOutputChars = 1_000_000;

type Suspension = {
    request: number;
    kind: 'input' | 'key';
};

type Active = {
    operation: number;
    worker: ReplDriverWorker;
    kind: 'document' | 'cell' | 'prepare';
    /** The retained screen, with clear-screen applied. */
    screen: string;
    keys: string[];
    suspension?: Suspension;
    /** Highest suspension request seen, to drop duplicate or late suspensions. */
    lastRequest: number;
    timeoutMs: number;
    computeTimer?: ReturnType<typeof setTimeout>;
    keyTimer?: ReturnType<typeof setTimeout>;
    /** Told once how the operation ended; absent for a caller that only reads the state. */
    settle?: ReplDriverSettle;
};

export class ReplDriver {
    readonly #options: ReplDriverOptions & { maxOutputChars: number };
    #listeners = new Set<() => void>();
    #state: ReplDriverState = { output: '', result: '', typeErrors: '', status: 'idle' };
    #nextOperation = 1;
    /** The running or suspended operation. */
    #active: Active | undefined;
    /**
     * A stopped operation whose already-posted file messages may still arrive. It is released
     * when the next operation starts, so a stale worker cannot overwrite newer files.
     */
    #retained: Active | undefined;

    constructor(options: ReplDriverOptions) {
        this.#options = {
            maxOutputChars: defaultMaxOutputChars,
            ...options,
        };
    }

    // Arrow functions so they can be passed straight to `useSyncExternalStore`.
    subscribe = (listener: () => void) => {
        this.#listeners.add(listener);
        return () => void this.#listeners.delete(listener);
    };
    getState = () => this.#state;

    #publish(patch: Partial<ReplDriverState>) {
        this.#state = { ...this.#state, ...patch };
        for (const listener of [...this.#listeners]) listener();
    }

    /** Start a document run on one engine, replacing any previous one. */
    startDocument = (
        source: string,
        settle?: ReplDriverSettle,
        engine: ReplCellEngine = 'reference',
    ) => {
        this.#begin('document', engine, settle, (worker, operation) =>
            worker.postMessage({
                kind: 'document',
                engine,
                operation,
                source,
                files: this.#snapshot(),
            }),
        );
    };

    /** Check and run one prompt cell, inheriting the active document when one is given. */
    startCell = (request: ReplCellRun, settle?: ReplDriverSettle) => {
        this.#begin('cell', request.engine, settle, (worker, operation) =>
            worker.postMessage({
                kind: 'cell',
                engine: request.engine,
                operation,
                accepted: [...request.accepted],
                cell: request.cell,
                ...(request.document !== undefined ? { document: request.document } : {}),
                files: this.#snapshot(),
            }),
        );
    };

    /**
     * Prepare a reload without running anything. It shares the operation slot, so Stop and the
     * compute watchdog bound it, but it never touches the visible terminal.
     */
    startPrepare = (request: ReplPrepareRun, settle?: ReplDriverSettle) => {
        this.#begin('prepare', undefined, settle, (worker, operation) =>
            worker.postMessage({
                kind: 'prepare',
                operation,
                source: request.source,
                accepted: [...request.accepted],
            }),
        );
    };

    /** Shared operation setup: one fresh worker, one watchdog, one settle callback. */
    #begin(
        kind: 'document' | 'cell' | 'prepare',
        engine: ReplCellEngine | undefined,
        settle: ReplDriverSettle | undefined,
        post: (worker: ReplDriverWorker, operation: number) => void,
    ) {
        this.#discard();
        const operation = this.#nextOperation++;
        let worker: ReplDriverWorker;
        try {
            worker = this.#options.createWorker();
        } catch (error) {
            const message = `Could not start the program worker: ${String(error)}`;
            this.#publish(
                kind === 'prepare'
                    ? { status: 'idle' }
                    : { output: '', result: message, typeErrors: '', status: 'idle' },
            );
            settle?.({ kind: 'failed', message });
            return;
        }
        const active: Active = {
            operation,
            worker,
            kind,
            screen: '',
            keys: [],
            lastRequest: 0,
            timeoutMs:
                this.#options.timeoutMs ??
                (engine === 'ts' ? tsComputeTimeoutMs : defaultReplComputeTimeoutMs),
            settle,
        };
        this.#active = active;
        // Preparation is invisible: it must not clear the terminal the user is looking at.
        this.#publish(
            kind === 'prepare'
                ? { status: 'preparing' }
                : { output: '', result: '', typeErrors: '', status: 'running' },
        );
        worker.onmessage = (event) => this.#receive(active, event.data);
        worker.onerror = (event) =>
            this.#fail(active, `The program worker failed: ${event.message || 'no details'}`);
        worker.onmessageerror = () =>
            this.#fail(active, 'The program worker sent a reply that could not be read');
        this.#arm(active);
        try {
            post(worker, operation);
        } catch (error) {
            this.#fail(active, String(error));
        }
    }

    /** The authoritative files as a plain snapshot for a fresh worker. */
    #snapshot() {
        const snapshot: Record<string, Uint8Array> = {};
        for (const [path, bytes] of this.#options.files.getSnapshot()) snapshot[path] = bytes;
        return snapshot;
    }

    /** Terminate an operation: clear every timer and release the worker. */
    #release(active: Active, keepMessageHandler: boolean) {
        clearTimeout(active.computeTimer);
        clearTimeout(active.keyTimer);
        active.computeTimer = undefined;
        active.keyTimer = undefined;
        active.suspension = undefined;
        try {
            active.worker.terminate();
        } catch {
            // A worker that already failed may refuse to terminate; nothing remains to stop.
        }
        if (!keepMessageHandler)
            active.worker.onmessage = active.worker.onerror = active.worker.onmessageerror = null;
    }

    /** Drop the current and retained operations, so their later messages are ignored. */
    #discard() {
        if (this.#active) this.#release(this.#active, false);
        if (this.#retained) this.#release(this.#retained, false);
        this.#active = undefined;
        this.#retained = undefined;
    }

    #receive(active: Active, message: ReplWorkerMessage) {
        // File writes completed before a Stop may still arrive; apply them to the authoritative
        // store. Once the next operation starts this handler is detached, so a stale worker
        // cannot overwrite newer files.
        if (message.kind === 'file') {
            if (message.operation === active.operation) this.#applyFile(message);
            return;
        }
        if (this.#active !== active || message.operation !== active.operation) return;
        switch (message.kind) {
            case 'output':
                this.#write(active, message.text);
                break;
            case 'suspended':
                this.#suspend(active, message);
                break;
            case 'document-complete':
                this.#completeDocument(active, message.result, message.typeErrors);
                break;
            case 'cell-complete':
                this.#completeCell(active, message.outcome);
                break;
            case 'prepared':
                this.#completePrepare(active, {
                    kind: 'prepared',
                    document: message.document,
                    survivors: message.survivors,
                    declared: message.declared,
                    drops: message.drops,
                });
                break;
            case 'prepare-rejected':
                this.#completePrepare(active, { kind: 'rejected', message: message.message });
                break;
            case 'failed':
                this.#fail(active, message.message);
                break;
        }
    }

    #applyFile(message: ReplFileMessage) {
        if (message.bytes === undefined) this.#options.files.delete(message.path);
        else this.#options.files.write(message.path, message.bytes);
    }

    /** Append output, apply clear-screen, and keep the retained screen bounded. */
    #write(active: Active, text: string) {
        active.screen += text;
        const cleared = active.screen.lastIndexOf(clearScreen);
        if (cleared >= 0) active.screen = active.screen.slice(cleared + clearScreen.length);
        const limit = this.#options.maxOutputChars;
        if (active.screen.length > limit)
            active.screen = active.screen.slice(active.screen.length - limit);
        this.#publish({ output: active.screen });
    }

    /** The compute watchdog runs only while the worker is computing, never while waiting. */
    #arm(active: Active) {
        clearTimeout(active.computeTimer);
        active.computeTimer = setTimeout(() => {
            if (this.#active !== active) return;
            const seconds = active.timeoutMs / 1000;
            this.#halt(
                active,
                `Stopped: the program ran past ${seconds} seconds without pausing for input`,
                'timeout',
            );
        }, active.timeoutMs);
    }

    #suspend(active: Active, message: ReplSuspendedMessage) {
        // A duplicate or late suspension repeats a request already seen.
        if (message.request <= active.lastRequest) return;
        active.lastRequest = message.request;
        clearTimeout(active.computeTimer);
        active.computeTimer = undefined;
        this.#publish({ status: message.suspension });

        if (message.suspension === 'input') {
            active.suspension = { request: message.request, kind: 'input' };
            return;
        }

        // A key pressed before the program asked for one is buffered, as a terminal does. Claim
        // the request now so later presses buffer instead of replacing this one. Resume from a
        // timer either way, so the page can paint this screen first.
        const buffered = active.keys.shift();
        active.suspension =
            buffered === undefined ? { request: message.request, kind: 'key' } : undefined;
        active.keyTimer = setTimeout(
            () => this.#reply(active, message.request, buffered ?? ''),
            buffered === undefined ? Math.max(0, message.milliseconds ?? 0) : 0,
        );
    }

    /** Answer the suspension the driver just claimed, and restart the compute watchdog. */
    #reply(active: Active, request: number, value: string) {
        if (this.#active !== active) return;
        clearTimeout(active.keyTimer);
        active.keyTimer = undefined;
        active.suspension = undefined;
        this.#publish({ status: 'running' });
        this.#arm(active);
        try {
            active.worker.postMessage({
                kind: 'reply',
                operation: active.operation,
                request,
                value,
            });
        } catch (error) {
            this.#fail(active, String(error));
        }
    }

    /** Answer a `getInput`, echoing the line as a terminal would. */
    sendLine = (line: string) => {
        const active = this.#active;
        const suspension = active?.suspension;
        if (!active || this.#state.status !== 'input' || suspension?.kind !== 'input') return;
        active.suspension = undefined;
        active.screen += `${line}\n`;
        this.#write(active, '');
        this.#reply(active, suspension.request, line);
    };

    sendKey = (key: string) => {
        const active = this.#active;
        if (!active) return;
        const suspension = active.suspension;
        if (this.#state.status === 'key' && suspension?.kind === 'key') {
            // Claim the request, then let any further presses buffer for the next request.
            active.suspension = undefined;
            clearTimeout(active.keyTimer);
            active.keyTimer = setTimeout(() => this.#reply(active, suspension.request, key), 0);
        } else {
            active.keys.push(key);
        }
    };

    #completeDocument(active: Active, result: string, typeErrors: string) {
        if (this.#active !== active) return;
        this.#release(active, false);
        this.#active = undefined;
        this.#retained = undefined;
        this.#publish({ output: active.screen, result, typeErrors, status: 'idle' });
        active.settle?.({ kind: 'document', result, typeErrors });
    }

    #completeCell(active: Active, outcome: ReplOutcome) {
        if (this.#active !== active) return;
        this.#release(active, false);
        this.#active = undefined;
        this.#retained = undefined;
        this.#publish({ output: active.screen, result: '', typeErrors: '', status: 'idle' });
        active.settle?.({ kind: 'cell', outcome });
    }

    /** Preparation ends silently: the terminal and result stay exactly as they were. */
    #completePrepare(active: Active, prepare: ReplPrepareOutcome) {
        if (this.#active !== active) return;
        this.#release(active, false);
        this.#active = undefined;
        this.#retained = undefined;
        this.#publish({ status: 'idle' });
        active.settle?.({ kind: 'prepare', prepare });
    }

    /**
     * End an operation without waiting for it. Its worker is terminated, but already-posted file
     * writes may still arrive, so the handler stays until the next operation starts.
     */
    #halt(active: Active, result: string, reason: 'stop' | 'timeout') {
        if (this.#active !== active) return;
        this.#release(active, true);
        this.#active = undefined;
        this.#retained = active;
        this.#publish(
            active.kind === 'prepare'
                ? { status: 'idle' }
                : { output: active.screen, result, status: 'idle' },
        );
        active.settle?.({ kind: 'stopped', reason });
    }

    #fail(active: Active, message: string) {
        if (this.#active !== active) return;
        this.#release(active, false);
        this.#active = undefined;
        this.#retained = undefined;
        this.#publish(
            active.kind === 'prepare'
                ? { status: 'idle' }
                : {
                      output: active.screen,
                      result: message,
                      typeErrors: this.#state.typeErrors,
                      status: 'idle',
                  },
        );
        active.settle?.({ kind: 'failed', message });
    }

    /** Terminate the running operation. Its completed file writes are kept. */
    stop = () => {
        const active = this.#active;
        if (active) this.#halt(active, 'Stopped', 'stop');
    };

    /** Forget output and result, and invalidate anything in flight. Files are kept. */
    reset = () => {
        this.#discard();
        this.#publish({ output: '', result: '', typeErrors: '', status: 'idle' });
    };

    /** Release the worker on unmount without changing what was displayed. */
    dispose = () => {
        this.#discard();
    };
}
