import type { ProjectOverlay } from '../src/project-files.ts';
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
import { defaultPlatformId } from '../src/platform/manifest.ts';
import {
    type BrowserPlatformReducer,
    type BrowserPlatformSuspension,
    type TerminalSuspension,
} from '../src/browser-platform.ts';
import { browserPlatformReducer } from './browser-platforms.ts';
import type { CheckedRun } from './checked-run.ts';
import type { PlaygroundDocumentSummary } from './platform.ts';
import type {
    ReplCellEngine,
    ReplDocumentOutcome,
    ReplSuspendedMessage,
    ReplSuspensionToken,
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

export type ReplDriverStatus = 'idle' | 'preparing' | 'running' | 'input' | 'key' | 'suspended';

/**
 * How long a wait the program has not answered may run before its status reads `suspended`. A
 * frame the view answers at once (or on its own clock) never shows as a wait.
 */
export const suspendedDelayMs = 250;

/** What a checked prompt cell needs to run; the driver owns the operation and platform snapshots. */
export type ReplCellRun = {
    accepted: readonly ReplFragment[];
    cell: ReplCell;
    /** The engine that runs the cell's expression. */
    engine: ReplCellEngine;
    /** The active document whose platform, policy and definitions the cell inherits. */
    document?: string;
    /** The authored virtual path of `document`. */
    documentPath?: string;
    overlay?: ProjectOverlay;
};

/** A candidate document and the retained ledger to replay against it. Never runs code. */
export type ReplPrepareRun = {
    source: string;
    path?: string;
    overlay?: ProjectOverlay;
    accepted: readonly ReplFragment[];
    /** The input of the run this prepares; the checked program is built with it. */
    args?: unknown;
};

/** What preparation found: a proposal's survivors and drops, or a rejected document. */
export type ReplPrepareOutcome =
    | {
          kind: 'prepared';
          document: PlaygroundDocumentSummary;
          survivors: ReplFragment[];
          declared: ReplDeclared[];
          drops: ReplReplayDrop[];
          /** The checked program for the run, to hand to the runner so it need not check. */
          checked?: CheckedRun;
      }
    | { kind: 'rejected'; message: string };

/** How an operation ended, reported to its owner exactly once. */
export type ReplDriverEnd =
    | { kind: 'document'; result: ReplDocumentOutcome; typeErrors: string }
    | { kind: 'cell'; outcome: ReplOutcome }
    | { kind: 'prepare'; prepare: ReplPrepareOutcome }
    | { kind: 'stopped'; reason: 'stop' | 'timeout'; message: string }
    | { kind: 'failed'; message: string };

export type ReplDriverSettle = (end: ReplDriverEnd) => void;

export type ReplDriverState = {
    /** The visible screen: streamed output with clear-screen sequences applied. */
    output: string;
    status: ReplDriverStatus;
    platform: string;
    platformState: unknown;
    /** Operation owning this console, including gaps between key requests. */
    operation?: number;
    suspension?: ReplSuspensionToken & BrowserPlatformSuspension;
};

export type ReplDriverOptions = {
    pure?: boolean;
    /** A fresh worker per operation: Stop and timeouts terminate it. */
    createWorker: () => ReplDriverWorker;
    /**
     * What answers a prepare operation: the shared checker, presented as a worker (see
     * `checkerPreparer`). Terminating it abandons the operation without stopping the checker.
     */
    createPreparer: () => ReplDriverWorker;
    /** Pure reducers; defaults to the built-in platform reducers. */
    platformReducer?: (id: string) => BrowserPlatformReducer | undefined;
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

type Active = {
    operation: number;
    worker: ReplDriverWorker;
    kind: 'document' | 'cell' | 'prepare';
    /** The retained screen, with clear-screen applied. */
    screen: string;
    keys: string[];
    suspension?: { request: number; terminal?: TerminalSuspension };
    platform: string;
    /** Highest suspension request seen, to drop duplicate or late suspensions. */
    lastRequest: number;
    timeoutMs: number;
    computeTimer?: ReturnType<typeof setTimeout>;
    keyTimer?: ReturnType<typeof setTimeout>;
    /** Publishes `suspended` once the wait outlasts `suspendedDelayMs`. */
    suspendedTimer?: ReturnType<typeof setTimeout>;
    /** Told once how the operation ended; absent for a caller that only reads the state. */
    settle?: ReplDriverSettle;
};

export class ReplDriver {
    readonly #options: ReplDriverOptions & { maxOutputChars: number };
    #listeners = new Set<() => void>();
    #state: ReplDriverState;
    #platformStates = new Map<string, unknown>();
    #nextOperation = 1;
    /** The running or suspended operation. */
    #active: Active | undefined;
    /**
     * A stopped operation whose already-posted durable events may still arrive. It is released
     * when the next operation starts, so a stale worker cannot overwrite newer state.
     */
    #retained: Active | undefined;

    constructor(options: ReplDriverOptions) {
        this.#options = {
            maxOutputChars: defaultMaxOutputChars,
            ...options,
        };
        this.#state = {
            output: '',
            status: 'idle',
            platform: defaultPlatformId,
            platformState: this.getPlatformState(defaultPlatformId),
        };
    }

    // Arrow functions so they can be passed straight to `useSyncExternalStore`.
    subscribe = (listener: () => void) => {
        this.#listeners.add(listener);
        return () => void this.#listeners.delete(listener);
    };
    getState = () => this.#state;

    #publish(patch: Partial<ReplDriverState>) {
        const active = this.#active;
        const operation = active?.kind !== 'prepare' ? active?.operation : undefined;
        this.#state = { ...this.#state, ...patch, operation };
        for (const listener of [...this.#listeners]) listener();
    }

    #reducer(id: string) {
        return (this.#options.platformReducer ?? browserPlatformReducer)(id);
    }

    getPlatformState = (id: string): unknown => {
        if (!this.#platformStates.has(id))
            this.#platformStates.set(id, this.#reducer(id)?.initial());
        return this.#platformStates.get(id);
    };

    /** Select an adopted document's platform, even if it only adds scope and has no entry. */
    setPlatform = (platform: string) => {
        if (platform !== this.#state.platform)
            this.#publish({ platform, platformState: this.getPlatformState(platform) });
    };

    /** A scope-only reload has no worker to clear the console. Keep persistent platform data. */
    clearConsole() {
        this.#publish({
            output: '',
            platformState: this.#beginPlatform(this.#state.platform),
        });
    }

    #beginPlatform(platform: string): unknown {
        const reducer = this.#reducer(platform);
        const current = this.getPlatformState(platform);
        const next = reducer?.begin ? reducer.begin(current) : current;
        this.#platformStates.set(platform, next);
        return next;
    }

    dispatchPlatform = (id: string, event: unknown) => {
        const reducer = this.#reducer(id);
        if (reducer) this.#setPlatformState(id, reducer.reduce(this.getPlatformState(id), event));
    };

    #setPlatformState(id: string, state: unknown) {
        this.#platformStates.set(id, state);
        this.#publish(this.#state.platform === id ? { platformState: state } : {});
    }

    /** Start a document run on one engine, replacing any previous one. */
    startDocument = (
        source: string,
        settle?: ReplDriverSettle,
        engine: ReplCellEngine = 'reference',
        args?: unknown,
        path?: string,
        /** The checker's result for this source and `args`; the worker then does not check. */
        checked?: CheckedRun,
        overlay?: ProjectOverlay,
        readyWorker?: ReplDriverWorker,
    ) => {
        this.#begin(
            'document',
            engine,
            settle,
            (worker, operation) =>
                worker.postMessage({
                    kind: 'document',
                    ...(this.#options.pure ? { pure: true } : {}),
                    engine,
                    operation,
                    source,
                    ...(overlay !== undefined ? { overlay } : {}),
                    ...(path !== undefined ? { path } : {}),
                    args,
                    ...(checked !== undefined ? { checked } : {}),
                    snapshots: this.#snapshots(),
                }),
            readyWorker,
        );
    };

    /** Check and run one prompt cell, inheriting the active document when one is given. */
    startCell = (request: ReplCellRun, settle?: ReplDriverSettle) => {
        this.#begin('cell', request.engine, settle, (worker, operation) =>
            worker.postMessage({
                kind: 'cell',
                ...(this.#options.pure ? { pure: true } : {}),
                engine: request.engine,
                operation,
                accepted: [...request.accepted],
                cell: request.cell,
                ...(request.overlay !== undefined ? { overlay: request.overlay } : {}),
                ...(request.document !== undefined ? { document: request.document } : {}),
                ...(request.documentPath !== undefined
                    ? { documentPath: request.documentPath }
                    : {}),
                snapshots: this.#snapshots(),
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
                ...(this.#options.pure ? { pure: true } : {}),
                operation,
                source: request.source,
                ...(request.path !== undefined ? { path: request.path } : {}),
                ...(request.overlay !== undefined ? { overlay: request.overlay } : {}),
                accepted: [...request.accepted],
                ...(request.args !== undefined ? { args: request.args } : {}),
            }),
        );
    };

    /** Shared operation setup: one fresh worker, one watchdog, one settle callback. */
    #begin(
        kind: 'document' | 'cell' | 'prepare',
        engine: ReplCellEngine | undefined,
        settle: ReplDriverSettle | undefined,
        post: (worker: ReplDriverWorker, operation: number) => void,
        readyWorker?: ReplDriverWorker,
    ) {
        this.#discard();
        const operation = this.#nextOperation++;
        const platform = this.#state.platform;
        const consolePatch =
            kind === 'prepare'
                ? {}
                : {
                      output: '',
                      ...(kind === 'document' && {
                          platformState: this.#beginPlatform(platform),
                      }),
                  };
        let worker: ReplDriverWorker;
        try {
            worker =
                readyWorker ??
                (kind === 'prepare'
                    ? this.#options.createPreparer()
                    : this.#options.createWorker());
        } catch (error) {
            const message = `Could not start the program worker: ${String(error)}`;
            this.#publish({ ...consolePatch, status: 'idle', suspension: undefined });
            settle?.({ kind: 'failed', message });
            return;
        }
        const active: Active = {
            operation,
            worker,
            kind,
            screen: '',
            keys: [],
            platform,
            lastRequest: 0,
            timeoutMs:
                this.#options.timeoutMs ??
                (engine === 'ts' ? tsComputeTimeoutMs : defaultReplComputeTimeoutMs),
            settle,
        };
        this.#active = active;
        // Preparation is check-only: it must not clear the terminal the user is looking at.
        this.#publish({
            ...consolePatch,
            status: kind === 'prepare' ? 'preparing' : 'running',
        });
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

    #snapshots() {
        const snapshots = new Map<string, unknown>();
        for (const [id, state] of this.#platformStates) {
            const reducer = this.#reducer(id);
            if (reducer?.snapshot) snapshots.set(id, reducer.snapshot(state));
        }
        return snapshots;
    }

    /** Terminate an operation: clear every timer and release the worker. */
    #release(active: Active, keepMessageHandler: boolean) {
        clearTimeout(active.computeTimer);
        clearTimeout(active.keyTimer);
        clearTimeout(active.suspendedTimer);
        active.computeTimer = undefined;
        active.keyTimer = undefined;
        active.suspendedTimer = undefined;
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
        if (message.operation !== active.operation) return;
        if (message.kind === 'platform') {
            if (
                this.#active === active ||
                (this.#retained === active &&
                    this.#reducer(active.platform)?.retainAfterStop?.(message.event))
            )
                this.dispatchPlatform(active.platform, message.event);
            return;
        }
        if (this.#active !== active) {
            // Its first messages may already be queued when the user presses Stop.
            if (this.#retained === active && message.kind === 'platform-selected')
                active.platform = message.platform;
            return;
        }
        switch (message.kind) {
            case 'platform-selected': {
                const { platform } = message;
                // A document already cleared its expected console, but the worker may pick another.
                if (active.kind !== 'document' || platform !== active.platform) {
                    active.platform = platform;
                    this.#publish({
                        platform,
                        platformState: this.#beginPlatform(platform),
                    });
                }
                break;
            }
            case 'output':
                this.#write(active, message.text);
                break;
            case 'suspended':
                this.#suspend(active, message);
                break;
            case 'document-complete':
                this.#complete(active, {
                    kind: 'document',
                    result: message.result,
                    typeErrors: message.typeErrors,
                });
                break;
            case 'cell-complete':
                this.#complete(active, { kind: 'cell', outcome: message.outcome });
                break;
            case 'prepared':
                this.#complete(active, {
                    kind: 'prepare',
                    prepare: {
                        kind: 'prepared',
                        document: message.document,
                        survivors: message.survivors,
                        declared: message.declared,
                        drops: message.drops,
                        ...(message.checked !== undefined ? { checked: message.checked } : {}),
                    },
                });
                break;
            case 'prepare-rejected':
                this.#complete(active, {
                    kind: 'prepare',
                    prepare: { kind: 'rejected', message: message.message },
                });
                break;
            case 'failed':
                this.#fail(active, message.message);
                break;
        }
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

    /**
     * The compute watchdog runs only while the worker is computing, never while waiting. It does
     * not cover preparation: the checker limits its own requests, and a prepare may also wait
     * behind another one there.
     */
    #arm(active: Active) {
        clearTimeout(active.computeTimer);
        if (active.kind === 'prepare') return;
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

    #suspend(active: Active, { operation, request, suspension }: ReplSuspendedMessage) {
        if (request <= active.lastRequest) return;
        active.lastRequest = request;
        clearTimeout(active.computeTimer);
        active.computeTimer = undefined;
        const terminal = this.#reducer(active.platform)?.terminal?.(suspension);
        active.suspension = { request, terminal };
        if (terminal?.kind === 'key') {
            // Claim buffered keys now, so newer presses are saved for the next request.
            const buffered = active.keys.shift();
            if (buffered !== undefined) active.suspension = undefined;
            active.keyTimer = setTimeout(
                () => this.#reply(active, request, buffered ?? ''),
                buffered === undefined ? Math.max(0, terminal.milliseconds) : 0,
            );
        }
        const token = { operation, request, ...suspension };
        if (terminal) {
            this.#publish({ status: terminal.kind, suspension: token });
            return;
        }
        // The status waits: a frame the driver or view answers at once never reads as a wait.
        this.#publish({ suspension: token });
        clearTimeout(active.suspendedTimer);
        active.suspendedTimer = setTimeout(() => {
            active.suspendedTimer = undefined;
            if (this.#active !== active || active.suspension?.request !== request) return;
            this.#publish({ status: 'suspended' });
        }, suspendedDelayMs);
    }

    /** Answer the suspension the driver just claimed, and restart the compute watchdog. */
    #reply(active: Active, request: number, value: unknown) {
        if (this.#active !== active) return;
        clearTimeout(active.keyTimer);
        clearTimeout(active.suspendedTimer);
        active.keyTimer = undefined;
        active.suspendedTimer = undefined;
        active.suspension = undefined;
        this.#publish({ status: 'running', suspension: undefined });
        if (this.#active !== active) return;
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

    /** Reply to exactly the pending operation/request pair; stale view callbacks are harmless. */
    send = (token: ReplSuspensionToken, value: unknown) => {
        const active = this.#active;
        const suspension = active?.suspension;
        if (
            !active ||
            active.operation !== token.operation ||
            suspension?.request !== token.request
        )
            return;
        if (suspension.terminal && typeof value !== 'string') return;
        active.suspension = undefined;
        if (suspension.terminal?.kind === 'input') this.#write(active, `${value}\n`);
        this.#reply(active, token.request, value);
    };

    /** The compatibility terminal may submit its current line without an explicit token. */
    sendLine = (line: string) => {
        const suspension = this.#state.suspension;
        if (this.#state.status === 'input' && suspension) this.send(suspension, line);
    };

    sendKey = (key: string, operation?: number) => {
        const active = this.#active;
        if (
            !active ||
            active.kind === 'prepare' ||
            (operation !== undefined && active.operation !== operation) ||
            key.length !== 1 ||
            key.charCodeAt(0) > 127
        )
            return;
        const suspension = active.suspension;
        if (suspension?.terminal?.kind === 'key') {
            // Claim the request, then let any further presses buffer for the next request.
            active.suspension = undefined;
            clearTimeout(active.keyTimer);
            active.keyTimer = setTimeout(() => this.#reply(active, suspension.request, key), 0);
        } else {
            active.keys.push(key);
        }
    };

    #complete(active: Active, end: ReplDriverEnd) {
        if (this.#active !== active) return;
        this.#release(active, false);
        this.#active = undefined;
        this.#retained = undefined;
        this.#publish({ status: 'idle', suspension: undefined });
        active.settle?.(end);
    }

    /**
     * End an operation without waiting for it. Already-posted durable events may still arrive,
     * so the handler survives worker termination until another operation starts.
     */
    #halt(active: Active, message: string, reason: 'stop' | 'timeout') {
        if (this.#active !== active) return;
        this.#release(active, true);
        this.#active = undefined;
        this.#retained = active;
        this.#publish({ status: 'idle', suspension: undefined });
        active.settle?.({ kind: 'stopped', reason, message });
    }

    #fail(active: Active, message: string) {
        this.#complete(active, { kind: 'failed', message });
    }

    /** Terminate the running operation. Its completed durable events are kept. */
    stop = () => {
        const active = this.#active;
        if (active) this.#halt(active, 'Stopped', 'stop');
    };

    /** Reset every platform's state and invalidate anything in flight. */
    reset = () => {
        this.#discard();
        this.#platformStates.clear();
        this.#publish({
            platformState: this.getPlatformState(this.#state.platform),
            output: '',
            status: 'idle',
            suspension: undefined,
        });
    };

    /** Release the worker on unmount without changing what was displayed. */
    dispose = () => {
        this.#discard();
    };
}
