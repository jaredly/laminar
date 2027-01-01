import type { ProjectOverlay } from '../src/project-files.ts';
// The client side of a persistent hot-reload worker (docs/plans/hot-reload.md, phase 4a). Free of
// React and of the `Worker` global, so a fake worker can drive it in tests. It owns one worker per
// running document, streams output, answers terminal suspensions, forwards swap checks and keeps
// the platform view's state in step. It never imports the hot session or the evaluator.
import type {
    ReplCell,
    ReplDeclared,
    ReplFragment,
    ReplOutcome,
    ReplReplayDrop,
} from '../src/repl.ts';
import type {
    HotCellChange,
    HotCellSwap,
    HotDisagreement,
    HotDocumentSummary,
    HotEngine,
    HotEvent,
    HotProgramOutcome,
    HotRequest,
    HotStatus,
} from '../src/hot/protocol.ts';
import { defaultPlatformId } from '../src/platform/manifest.ts';
import {
    type BrowserPlatformReducer,
    type BrowserPlatformSuspension,
    type TerminalSuspension,
} from '../src/browser-platform.ts';
import { browserPlatformReducer } from './browser-platforms.ts';
import type { CheckedRun } from './checked-run.ts';
import {
    defaultMaxOutputChars,
    suspendedDelayMs,
    type ReplDriverState,
    type ReplDriverStatus,
    type ReplDriverWorker,
} from './repl-driver.ts';
import type { ReplSuspensionToken } from './repl-protocol.ts';

/** The part of a worker the hot driver uses; its handler carries hot events, not REPL ones. */
export type HotDriverWorker = Omit<ReplDriverWorker, 'postMessage' | 'onmessage'> & {
    postMessage(request: HotRequest): void;
    onmessage: ((event: { data: HotEvent }) => void) | null;
};

/** How a document or cell ended, reported to its owner exactly once. */
export type HotDriverEnd =
    | { kind: 'document'; result: HotProgramOutcome; typeErrors: string }
    | { kind: 'cell'; outcome: ReplOutcome }
    /** One of a main-less document's expressions finished; the document has not ended. */
    | {
          kind: 'document-cell';
          cell: { id: string; text: string; line: number };
          outcome: ReplOutcome;
      }
    | { kind: 'failed'; message: string }
    | { kind: 'stopped' };

export type HotDriverSettle = (end: HotDriverEnd) => void;

/** A document start's optional inputs, alongside the source and its settle callback. */
export type HotStartOptions = {
    args?: unknown;
    path?: string;
    overlay?: ProjectOverlay;
    /** The engine to run; the driver's last engine, or `reference`, when omitted. */
    engine?: HotEngine;
    /** Structured-cloneable platform snapshots; the driver's own state is used when omitted. */
    snapshots?: unknown;
    /**
     * The checker's strict check of this source with `args`. The worker adopts it instead of
     * checking the source itself.
     */
    checked?: CheckedRun;
};

export type HotSwapCheckResult =
    | {
          ok: true;
          token: number;
          changed: string[];
          drops: ReplReplayDrop[];
          disagreements: HotDisagreement[];
          survivors: ReplFragment[];
          declared: ReplDeclared[];
          /** How the candidate's expressions differ from the running document's cells. */
          cells?: HotCellChange[];
          document?: HotDocumentSummary;
      }
    | { ok: false; message: string };

export type HotSwapApplyResult =
    | {
          ok: true;
          changed: string[];
          survivors: ReplFragment[];
          declared: ReplDeclared[];
          /** What the swap did to the document's cells. */
          cells?: HotCellSwap;
          document?: HotDocumentSummary;
      }
    | { ok: false; message: string };

export type HotReloadResult =
    | {
          ok: true;
          survivors: ReplFragment[];
          declared: ReplDeclared[];
          drops: ReplReplayDrop[];
          document?: HotDocumentSummary;
      }
    | { ok: false; message: string };

export type HotDriverOptions = {
    pure?: boolean;
    /** A persistent worker per running document; Stop, Reset and reload release it. */
    createWorker: () => HotDriverWorker;
    /** Pure reducers; defaults to the built-in platform reducers. */
    platformReducer?: (id: string) => BrowserPlatformReducer | undefined;
    /** Most output retained; older text is dropped from the front. */
    maxOutputChars?: number;
};

const clearScreen = '\x1b[H\x1b[2J';

type PendingSwap<T> = { request: number; resolve: (result: T) => void };

/** A browser program status, as the shared driver state displays it. */
const driverStatus = (status: HotStatus): ReplDriverStatus =>
    status.kind === 'running'
        ? 'running'
        : status.kind === 'input'
          ? 'input'
          : status.kind === 'key'
            ? 'key'
            : status.kind === 'suspended'
              ? 'suspended'
              : 'idle';

export class HotDriver {
    readonly #options: HotDriverOptions & { maxOutputChars: number };
    #listeners = new Set<() => void>();
    #state: ReplDriverState;
    #platformStates = new Map<string, unknown>();
    #nextRequest = 1;
    /** The load request that started the running document. */
    #operation: number | undefined;
    #worker: HotDriverWorker | undefined;
    /** A stopped worker whose already-posted durable events may still arrive. */
    #retained: { worker: HotDriverWorker; platform: string } | undefined;
    #documentSettle: HotDriverSettle | undefined;
    /** The settle of a document that has ended, in case a swap gives it cells to run again. */
    #endedSettle: HotDriverSettle | undefined;
    #pendingCell: { request: number; settle: HotDriverSettle } | undefined;
    #pendingCheck: PendingSwap<HotSwapCheckResult> | undefined;
    #pendingApply: PendingSwap<HotSwapApplyResult> | undefined;
    #pendingReload: PendingSwap<HotReloadResult> | undefined;
    #keys: string[] = [];
    #suspension: { request: number; terminal?: TerminalSuspension } | undefined;
    #keyTimer: ReturnType<typeof setTimeout> | undefined;
    /** Publishes `suspended` once the wait outlasts `suspendedDelayMs`. */
    #suspendedTimer: ReturnType<typeof setTimeout> | undefined;
    /** The engine the running document was started on; a reload keeps it unless overridden. */
    #engine: HotEngine = 'reference';
    /** The program's status, restored when a cell that ran alongside it finishes. */
    #programStatus: ReplDriverStatus = 'idle';

    constructor(options: HotDriverOptions) {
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
        this.#state = { ...this.#state, ...patch, operation: this.#operation };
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

    /** Select a document's platform, even if it only adds scope and has no entry. */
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

    #snapshots(): Map<string, unknown> {
        const snapshots = new Map<string, unknown>();
        for (const [id, state] of this.#platformStates) {
            const reducer = this.#reducer(id);
            if (reducer?.snapshot) snapshots.set(id, reducer.snapshot(state));
        }
        return snapshots;
    }

    #wire(worker: HotDriverWorker) {
        worker.onmessage = (event) => this.#receive(event.data);
        worker.onerror = (event) =>
            this.#failWorker(`The program worker failed: ${event.message || 'no details'}`);
        worker.onmessageerror = () =>
            this.#failWorker('The program worker sent a reply that could not be read');
        this.#worker = worker;
    }

    /** Terminate a worker and detach its handlers, so no later message reaches this driver. */
    #terminate(worker: HotDriverWorker) {
        try {
            worker.terminate();
        } catch {
            // A worker that already failed may refuse to terminate; nothing remains to stop.
        }
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
    }

    /** Resolve in-flight check/apply/reload promises; callers of a gone worker cannot hang. */
    #resolvePendings(result: { ok: false; message: string }) {
        this.#pendingCheck?.resolve(result);
        this.#pendingApply?.resolve(result);
        this.#pendingReload?.resolve(result);
        this.#pendingCheck = undefined;
        this.#pendingApply = undefined;
        this.#pendingReload = undefined;
    }

    /** Drop the current and retained workers. Cell/document settles are not called. */
    #discard() {
        clearTimeout(this.#keyTimer);
        this.#keyTimer = undefined;
        clearTimeout(this.#suspendedTimer);
        this.#suspendedTimer = undefined;
        this.#suspension = undefined;
        this.#keys = [];
        if (this.#worker) this.#terminate(this.#worker);
        if (this.#retained) this.#terminate(this.#retained.worker);
        this.#worker = undefined;
        this.#retained = undefined;
        this.#resolvePendings({ ok: false, message: 'Superseded by a newer operation' });
        this.#pendingCell = undefined;
        this.#documentSettle = undefined;
        this.#endedSettle = undefined;
    }

    /** Start a document on a fresh worker, replacing any previous one. Clears the console. */
    start = (source: string, settle?: HotDriverSettle, options: HotStartOptions = {}) => {
        const snapshots = options.snapshots ?? this.#snapshots();
        const platform = this.#state.platform;
        this.#engine = options.engine ?? this.#engine;
        this.#discard();
        const operation = this.#nextRequest++;
        this.#operation = operation;
        this.#documentSettle = settle;
        this.#programStatus = 'running';
        let worker: HotDriverWorker;
        try {
            worker = this.#options.createWorker();
        } catch (error) {
            this.#operation = undefined;
            this.#programStatus = 'idle';
            this.#publish({
                output: '',
                status: 'idle',
                suspension: undefined,
                platformState: this.#beginPlatform(platform),
            });
            settle?.({
                kind: 'failed',
                message: `Could not start the program worker: ${String(error)}`,
            });
            return;
        }
        this.#wire(worker);
        this.#publish({
            output: '',
            status: 'running',
            suspension: undefined,
            platformState: this.#beginPlatform(platform),
        });
        try {
            worker.postMessage({
                kind: 'load',
                ...(this.#options.pure ? { pure: true } : {}),
                request: operation,
                source,
                engine: this.#engine,
                ...(options.path !== undefined ? { path: options.path } : {}),
                ...(options.overlay !== undefined ? { overlay: options.overlay } : {}),
                args: options.args,
                ...(options.checked !== undefined ? { checked: options.checked } : {}),
                snapshots,
            });
        } catch (error) {
            this.#failWorker(String(error));
        }
    };

    /** Check and run one cell against the live program. Output appends; nothing is cleared. */
    evalCell = (accepted: readonly ReplFragment[], cell: ReplCell, settle?: HotDriverSettle) => {
        const worker = this.#worker;
        if (!worker) {
            settle?.({ kind: 'failed', message: 'No running program to evaluate against' });
            return;
        }
        this.#pendingCell?.settle({ kind: 'failed', message: 'Superseded by a newer cell' });
        const request = this.#nextRequest++;
        this.#pendingCell = { request, settle: settle ?? (() => {}) };
        this.#publish({ status: 'running' });
        try {
            worker.postMessage({ kind: 'eval', request, accepted: [...accepted], cell });
        } catch (error) {
            this.#pendingCell = undefined;
            this.#publish({ status: this.#programStatus });
            settle?.({ kind: 'failed', message: String(error) });
        }
    };

    /** Check a candidate against the running program. Never mutates; resolves on its reply. */
    checkSwap = (
        source: string,
        path: string | undefined,
        accepted: readonly ReplFragment[],
        overlay?: ProjectOverlay,
    ): Promise<HotSwapCheckResult> => {
        const worker = this.#worker;
        if (!worker) return Promise.resolve({ ok: false, message: 'No running program' });
        this.#pendingCheck?.resolve({ ok: false, message: 'Superseded by a newer check' });
        const request = this.#nextRequest++;
        return new Promise((resolve) => {
            this.#pendingCheck = { request, resolve };
            try {
                worker.postMessage({
                    kind: 'swap-check',
                    request,
                    source,
                    ...(path !== undefined ? { path } : {}),
                    accepted: [...accepted],
                    ...(overlay !== undefined ? { overlay } : {}),
                });
            } catch (error) {
                this.#pendingCheck = undefined;
                resolve({ ok: false, message: String(error) });
            }
        });
    };

    /** Commit the last checked candidate; the running program keeps its state. */
    applySwap = (token: number): Promise<HotSwapApplyResult> => {
        const worker = this.#worker;
        if (!worker) return Promise.resolve({ ok: false, message: 'No running program' });
        this.#pendingApply?.resolve({ ok: false, message: 'Superseded by a newer apply' });
        const request = this.#nextRequest++;
        return new Promise((resolve) => {
            this.#pendingApply = { request, resolve };
            try {
                worker.postMessage({ kind: 'swap-apply', request, token });
            } catch (error) {
                this.#pendingApply = undefined;
                resolve({ ok: false, message: String(error) });
            }
        });
    };

    /**
     * Full-reload a document: release the old runtime, start a fresh worker with the ledger, and
     * resolve once it reports the survivors. The console is cleared; platform state survives.
     */
    reload = (
        source: string,
        accepted: readonly ReplFragment[],
        options: HotStartOptions = {},
        /** Reports how the restarted document's entry ends, as `start`'s settle does. */
        settle?: HotDriverSettle,
    ): Promise<HotReloadResult> => {
        const snapshots = options.snapshots ?? this.#snapshots();
        const platform = this.#state.platform;
        this.#engine = options.engine ?? this.#engine;
        this.#discard();
        const request = this.#nextRequest++;
        this.#operation = request;
        this.#documentSettle = settle;
        this.#programStatus = 'running';
        let worker: HotDriverWorker;
        try {
            worker = this.#options.createWorker();
        } catch (error) {
            this.#operation = undefined;
            this.#programStatus = 'idle';
            return Promise.resolve({
                ok: false,
                message: `Could not start the program worker: ${String(error)}`,
            });
        }
        this.#wire(worker);
        const result = new Promise<HotReloadResult>((resolve) => {
            this.#pendingReload = { request, resolve };
        });
        this.#publish({
            output: '',
            status: 'running',
            suspension: undefined,
            platformState: this.#beginPlatform(platform),
        });
        try {
            worker.postMessage({
                kind: 'load',
                ...(this.#options.pure ? { pure: true } : {}),
                request,
                source,
                full: true,
                accepted: [...accepted],
                engine: this.#engine,
                ...(options.path !== undefined ? { path: options.path } : {}),
                ...(options.overlay !== undefined ? { overlay: options.overlay } : {}),
                args: options.args,
                ...(options.checked !== undefined ? { checked: options.checked } : {}),
                snapshots,
            });
        } catch (error) {
            this.#failWorker(String(error));
        }
        return result;
    };

    #receive(message: HotEvent) {
        if (!this.#worker) {
            // Its first messages may already be queued when the user presses Stop. Only a
            // durable platform event the reducer claims may still apply.
            if (
                this.#retained &&
                message.kind === 'platform' &&
                this.#reducer(this.#retained.platform)?.retainAfterStop?.(message.event)
            )
                this.dispatchPlatform(this.#retained.platform, message.event);
            return;
        }
        switch (message.kind) {
            case 'output':
                this.#write(message.text);
                break;
            case 'platform-selected':
                this.#publish({
                    platform: message.platform,
                    platformState: this.#beginPlatform(message.platform),
                });
                break;
            case 'platform':
                this.dispatchPlatform(this.#state.platform, message.event);
                break;
            case 'suspended':
                this.#suspend(message);
                break;
            case 'cell-complete': {
                const pending = this.#pendingCell;
                if (!pending || pending.request !== message.request) return;
                this.#pendingCell = undefined;
                this.#publish({ status: this.#programStatus });
                pending.settle({ kind: 'cell', outcome: message.outcome });
                break;
            }
            case 'document-cell':
                this.#documentSettle?.({
                    kind: 'document-cell',
                    cell: message.cell,
                    outcome: message.outcome,
                });
                break;
            case 'document-complete': {
                if (this.#operation !== undefined && message.request !== this.#operation) return;
                this.#programStatus = 'idle';
                this.#publish({ status: 'idle', suspension: undefined });
                const settle = this.#documentSettle;
                this.#documentSettle = undefined;
                this.#endedSettle = settle ?? this.#endedSettle;
                settle?.({
                    kind: 'document',
                    result: message.result,
                    typeErrors: message.typeErrors,
                });
                break;
            }
            case 'ready': {
                if (message.request !== this.#operation) return;
                this.#programStatus = driverStatus(message.status);
                this.#publish({ status: this.#programStatus });
                break;
            }
            case 'reloaded': {
                const pending = this.#pendingReload;
                if (!pending || pending.request !== message.request) return;
                this.#pendingReload = undefined;
                pending.resolve({
                    ok: true,
                    survivors: message.survivors,
                    declared: message.declared,
                    drops: message.drops,
                    ...(message.document !== undefined ? { document: message.document } : {}),
                });
                break;
            }
            case 'swap-checked': {
                const pending = this.#pendingCheck;
                if (!pending || pending.request !== message.request) return;
                this.#pendingCheck = undefined;
                pending.resolve({
                    ok: true,
                    token: message.token,
                    changed: message.changed,
                    drops: message.drops,
                    disagreements: message.disagreements,
                    survivors: message.survivors,
                    declared: message.declared,
                    ...(message.cells !== undefined ? { cells: message.cells } : {}),
                    ...(message.document !== undefined ? { document: message.document } : {}),
                });
                break;
            }
            case 'swap-rejected': {
                const pending = this.#pendingCheck;
                if (!pending || pending.request !== message.request) return;
                this.#pendingCheck = undefined;
                pending.resolve({ ok: false, message: message.message });
                break;
            }
            case 'swapped': {
                const pending = this.#pendingApply;
                if (!pending || pending.request !== message.request) return;
                this.#pendingApply = undefined;
                pending.resolve({
                    ok: true,
                    changed: message.changed,
                    survivors: message.survivors,
                    declared: message.declared,
                    ...(message.cells !== undefined ? { cells: message.cells } : {}),
                    ...(message.document !== undefined ? { document: message.document } : {}),
                });
                if (message.cells?.resumed) {
                    // The document runs its queued cells, and ends again when they are done.
                    this.#documentSettle ??= this.#endedSettle;
                    this.#programStatus = 'running';
                    this.#publish({ status: 'running' });
                }
                break;
            }
            case 'failed':
                this.#failed(message.request, message.message);
                break;
            case 'exit':
                this.#exit();
                break;
            case 'status':
                this.#programStatus = driverStatus(message.status);
                if (!this.#pendingCell) this.#publish({ status: this.#programStatus });
                break;
        }
    }

    /** Append output, apply clear-screen, and keep the retained screen bounded. */
    #write(text: string) {
        let output = this.#state.output + text;
        const cleared = output.lastIndexOf(clearScreen);
        if (cleared >= 0) output = output.slice(cleared + clearScreen.length);
        const limit = this.#options.maxOutputChars;
        if (output.length > limit) output = output.slice(output.length - limit);
        this.#publish({ output });
    }

    #suspend(message: Extract<HotEvent, { kind: 'suspended' }>) {
        clearTimeout(this.#keyTimer);
        this.#keyTimer = undefined;
        clearTimeout(this.#suspendedTimer);
        this.#suspendedTimer = undefined;
        const terminal = this.#reducer(this.#state.platform)?.terminal?.(message.suspension);
        this.#suspension = { request: message.request, terminal };
        this.#programStatus = terminal?.kind ?? 'suspended';
        if (terminal?.kind === 'key') {
            // Claim buffered keys now, so newer presses are saved for the next request.
            const buffered = this.#keys.shift();
            if (buffered !== undefined) this.#suspension = undefined;
            this.#keyTimer = setTimeout(
                () => this.#reply(message.request, buffered ?? ''),
                buffered === undefined ? Math.max(0, terminal.milliseconds) : 0,
            );
        }
        const suspension = {
            operation: this.#operation ?? 0,
            request: message.request,
            ...message.suspension,
        } as ReplSuspensionToken & BrowserPlatformSuspension;
        if (terminal) {
            this.#publish({ status: terminal.kind, suspension });
            return;
        }
        // The status waits: a frame the driver or view answers at once never reads as a wait.
        this.#publish({ suspension });
        const { request } = message;
        this.#suspendedTimer = setTimeout(() => {
            this.#suspendedTimer = undefined;
            if (this.#suspension?.request !== request) return;
            this.#publish({ status: 'suspended' });
        }, suspendedDelayMs);
    }

    /** Answer the suspension the driver claimed, and restart the program. */
    #reply(request: number, value: unknown) {
        const worker = this.#worker;
        if (!worker) return;
        clearTimeout(this.#keyTimer);
        this.#keyTimer = undefined;
        clearTimeout(this.#suspendedTimer);
        this.#suspendedTimer = undefined;
        this.#suspension = undefined;
        this.#programStatus = 'running';
        this.#publish({ status: 'running', suspension: undefined });
        try {
            worker.postMessage({ kind: 'reply', request, value });
        } catch (error) {
            this.#failWorker(String(error));
        }
    }

    /** Reply to exactly the pending operation/request pair; stale view callbacks are harmless. */
    send = (token: ReplSuspensionToken, value: unknown) => {
        const suspension = this.#suspension;
        if (
            !this.#worker ||
            token.operation !== this.#operation ||
            suspension?.request !== token.request
        )
            return;
        if (suspension.terminal && typeof value !== 'string') return;
        this.#suspension = undefined;
        if (suspension.terminal?.kind === 'input') this.#write(`${value}\n`);
        this.#reply(token.request, value);
    };

    /** The compatibility terminal may submit its current line without an explicit token. */
    sendLine = (line: string) => {
        const suspension = this.#state.suspension;
        if (this.#state.status === 'input' && suspension) this.send(suspension, line);
    };

    sendKey = (key: string, operation?: number) => {
        if (
            !this.#worker ||
            (operation !== undefined && operation !== this.#operation) ||
            key.length !== 1 ||
            key.charCodeAt(0) > 127
        )
            return;
        const suspension = this.#suspension;
        if (suspension?.terminal?.kind === 'key') {
            // Claim the request, then let any further presses buffer for the next request.
            this.#suspension = undefined;
            clearTimeout(this.#keyTimer);
            this.#keyTimer = setTimeout(() => this.#reply(suspension.request, key), 0);
        } else {
            this.#keys.push(key);
        }
    };

    /** `exit` without a document result still ends the document, as a platform run does. */
    #exit() {
        this.#programStatus = 'idle';
        this.#publish({ status: 'idle', suspension: undefined });
        const settle = this.#documentSettle;
        if (!settle) return;
        this.#documentSettle = undefined;
        settle({ kind: 'document', result: { kind: 'platform' }, typeErrors: '' });
    }

    /**
     * A failure names the operation it belongs to when it has one: its check, apply, reload or
     * cell is resolved. Without a matching operation it fails the current document.
     */
    #failed(request: number | undefined, message: string) {
        if (request !== undefined) {
            const check = this.#pendingCheck;
            if (check?.request === request) {
                this.#pendingCheck = undefined;
                check.resolve({ ok: false, message });
                return;
            }
            const apply = this.#pendingApply;
            if (apply?.request === request) {
                this.#pendingApply = undefined;
                apply.resolve({ ok: false, message });
                return;
            }
            const reload = this.#pendingReload;
            if (reload?.request === request) {
                this.#pendingReload = undefined;
                reload.resolve({ ok: false, message });
                return;
            }
            const cell = this.#pendingCell;
            if (cell?.request === request) {
                this.#pendingCell = undefined;
                this.#publish({ status: this.#programStatus });
                cell.settle({ kind: 'failed', message });
                return;
            }
            if (request !== this.#operation) return;
        }
        this.#programStatus = 'idle';
        this.#publish({ status: 'idle', suspension: undefined });
        const settle = this.#documentSettle;
        this.#documentSettle = undefined;
        settle?.({ kind: 'failed', message });
    }

    /** The worker itself failed: nothing it owned can reply again. */
    #failWorker(message: string) {
        const worker = this.#worker;
        const retained = this.#retained;
        this.#worker = undefined;
        this.#retained = undefined;
        if (worker) this.#terminate(worker);
        if (retained) this.#terminate(retained.worker);
        clearTimeout(this.#keyTimer);
        this.#keyTimer = undefined;
        clearTimeout(this.#suspendedTimer);
        this.#suspendedTimer = undefined;
        this.#suspension = undefined;
        this.#resolvePendings({ ok: false, message });
        const cell = this.#pendingCell;
        const settle = this.#documentSettle;
        this.#pendingCell = undefined;
        this.#documentSettle = undefined;
        this.#programStatus = 'idle';
        this.#publish({ status: 'idle', suspension: undefined });
        cell?.settle({ kind: 'failed', message });
        settle?.({ kind: 'failed', message });
    }

    /** Stop the program. Already-posted durable platform events are still applied. */
    stop = () => {
        const worker = this.#worker;
        if (!worker) return;
        clearTimeout(this.#keyTimer);
        this.#keyTimer = undefined;
        clearTimeout(this.#suspendedTimer);
        this.#suspendedTimer = undefined;
        this.#suspension = undefined;
        this.#keys = [];
        try {
            worker.postMessage({ kind: 'stop', request: this.#nextRequest++ });
        } catch {
            // A worker that cannot take the request is terminated below anyway.
        }
        try {
            worker.terminate();
        } catch {
            // Nothing remains to stop.
        }
        this.#worker = undefined;
        this.#retained = { worker, platform: this.#state.platform };
        this.#operation = undefined;
        this.#resolvePendings({ ok: false, message: 'Stopped' });
        const cell = this.#pendingCell;
        const settle = this.#documentSettle;
        this.#pendingCell = undefined;
        this.#documentSettle = undefined;
        this.#programStatus = 'idle';
        this.#publish({ status: 'idle', suspension: undefined });
        cell?.settle({ kind: 'stopped' });
        settle?.({ kind: 'stopped' });
    };

    /** Reset every platform's state and invalidate anything in flight. */
    reset = () => {
        this.#discard();
        this.#platformStates.clear();
        this.#operation = undefined;
        this.#programStatus = 'idle';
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
