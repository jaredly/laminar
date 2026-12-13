// The client side of the web REPL, free of React and of the `Worker` global so it can be tested
// with a fake worker. It owns the accepted declaration ledger, allows one in-flight cell, and
// commits a fragment only from a reply matching the current operation ID.
import { defaultReplLimits, type ReplFragment, type ReplOutcome } from '../src/repl.ts';
import type { ReplWorkerMessage, ReplWorkerRequest } from './repl-protocol.ts';

/** The part of `Worker` the session uses. */
export type ReplWorkerLike = {
    postMessage(request: ReplWorkerRequest): void;
    terminate(): void;
    onmessage: ((event: { data: ReplWorkerMessage }) => void) | null;
    onerror: ((event: { message?: string }) => void) | null;
    onmessageerror: ((event: unknown) => void) | null;
};

export type ReplEntryResult =
    | { kind: 'outcome'; outcome: ReplOutcome }
    | { kind: 'stopped'; reason: 'stop' | 'timeout' }
    | { kind: 'failed'; message: string };

export type ReplEntry = {
    /** Unique for the life of the session object, for React keys. */
    key: number;
    /** The cell's ID within the session; diagnostics name cells by it. */
    cell: string;
    text: string;
    /** Absent while the cell is in flight. */
    result?: ReplEntryResult;
    /** Rough retained size, for the transcript bound. */
    size: number;
};

export type ReplState = {
    entries: readonly ReplEntry[];
    /** Older entries dropped to stay within the transcript limits. */
    omitted: number;
    running: boolean;
    /** Characters of source retained by the session, and its limit. */
    sessionChars: number;
    sessionLimit: number;
    /** Plain text for a status live region: running, finished, stopped, failed. */
    announcement: string;
};

export type ReplSessionOptions = {
    createWorker: () => ReplWorkerLike;
    /** Wall-clock limit on one cell, covering worker start, checking and evaluation. */
    timeoutMs?: number;
    maxEntries?: number;
    maxTranscriptChars?: number;
};

/** `accepted`: the cell succeeded, so a draft can be cleared. `rejected`: keep it for editing. */
export type SubmitResult = 'accepted' | 'rejected';

type InFlight = {
    id: number;
    entry: ReplEntry;
    worker: ReplWorkerLike;
    timer: ReturnType<typeof setTimeout>;
    settle: (result: SubmitResult) => void;
};

export const defaultReplTimeoutMs = 20_000;
export const defaultMaxTranscriptEntries = 200;
export const defaultMaxTranscriptChars = 400_000;

const retainedChars = (ledger: readonly ReplFragment[]) =>
    ledger.reduce((n, f) => n + f.text.length + 1, 0);

export class ReplSession {
    readonly #options: Required<ReplSessionOptions>;
    #listeners = new Set<() => void>();
    #state: ReplState;
    #ledger: ReplFragment[] = [];
    #generation = 0;
    #nextCell = 1;
    #nextId = 1;
    #nextKey = 1;
    #entries: ReplEntry[] = [];
    #omitted = 0;
    #announcement = '';
    #inFlight: InFlight | undefined;

    constructor(options: ReplSessionOptions) {
        this.#options = {
            timeoutMs: defaultReplTimeoutMs,
            maxEntries: defaultMaxTranscriptEntries,
            maxTranscriptChars: defaultMaxTranscriptChars,
            ...options,
        };
        this.#state = this.#snapshot();
    }

    // Arrow functions so they can be passed straight to `useSyncExternalStore`.
    subscribe = (listener: () => void) => {
        this.#listeners.add(listener);
        return () => void this.#listeners.delete(listener);
    };
    getState = () => this.#state;

    #snapshot(): ReplState {
        return {
            entries: this.#entries,
            omitted: this.#omitted,
            running: this.#inFlight !== undefined,
            sessionChars: retainedChars(this.#ledger),
            sessionLimit: defaultReplLimits.maxSessionChars,
            announcement: this.#announcement,
        };
    }
    #publish(announcement?: string) {
        if (announcement !== undefined) this.#announcement = announcement;
        this.#state = this.#snapshot();
        for (const listener of [...this.#listeners]) listener();
    }

    /** The accepted declarations, for tests and display. */
    get ledger(): readonly ReplFragment[] {
        return this.#ledger;
    }
    get generation() {
        return this.#generation;
    }

    #trim() {
        let chars = this.#entries.reduce((n, e) => n + e.size, 0);
        let entries = this.#entries;
        // Never drop the newest entry: it may be in flight.
        while (
            entries.length > 1 &&
            (entries.length > this.#options.maxEntries || chars > this.#options.maxTranscriptChars)
        ) {
            chars -= entries[0]!.size;
            entries = entries.slice(1);
            this.#omitted++;
        }
        this.#entries = entries;
    }

    #replaceEntry(entry: ReplEntry, result: ReplEntryResult) {
        const size = entry.text.length + JSON.stringify(result).length;
        const next = { ...entry, result, size };
        this.#entries = this.#entries.map((e) => (e.key === entry.key ? next : e));
        this.#trim();
        return next;
    }

    #endFlight(flight: InFlight) {
        clearTimeout(flight.timer);
        flight.worker.onmessage = flight.worker.onerror = flight.worker.onmessageerror = null;
        flight.worker.terminate();
        this.#inFlight = undefined;
    }

    /** Settle the in-flight cell as something other than a worker reply. */
    #interrupt(result: ReplEntryResult, announcement: string) {
        const flight = this.#inFlight;
        if (!flight) return;
        this.#endFlight(flight);
        this.#replaceEntry(flight.entry, result);
        this.#publish(announcement);
        flight.settle('rejected');
    }

    /**
     * Submit one cell. Resolves when it settles. Nothing is retained unless a reply for this
     * submission and generation arrives with a success outcome.
     */
    submit(text: string): Promise<SubmitResult> {
        if (this.#inFlight || text.trim() === '') return Promise.resolve('rejected');
        const id = this.#nextId++;
        const cell = String(this.#nextCell++);
        const entry: ReplEntry = { key: this.#nextKey++, cell, text, size: text.length };
        this.#entries = [...this.#entries, entry];

        if (text.length > defaultReplLimits.maxCellChars) {
            this.#replaceEntry(entry, {
                kind: 'failed',
                message: `this cell has ${text.length} characters; the limit is ${defaultReplLimits.maxCellChars}`,
            });
            this.#publish(`Cell ${cell} is too large`);
            return Promise.resolve('rejected');
        }

        return new Promise<SubmitResult>((settle) => {
            let worker: ReplWorkerLike;
            try {
                worker = this.#options.createWorker();
            } catch (error) {
                this.#replaceEntry(entry, {
                    kind: 'failed',
                    message: `Could not start the REPL worker: ${String(error)}`,
                });
                this.#publish(`Cell ${cell} failed: the REPL worker could not start`);
                settle('rejected');
                return;
            }
            const flight: InFlight = {
                id,
                entry,
                worker,
                settle,
                timer: setTimeout(() => {
                    if (this.#inFlight !== flight) return;
                    this.#interrupt(
                        { kind: 'stopped', reason: 'timeout' },
                        `Cell ${cell} stopped: it ran past ${this.#options.timeoutMs / 1000} seconds`,
                    );
                }, this.#options.timeoutMs),
            };
            this.#inFlight = flight;
            const crashed = (detail: string) => {
                if (this.#inFlight !== flight) return;
                this.#interrupt(
                    { kind: 'failed', message: `The REPL worker failed: ${detail}` },
                    `Cell ${cell} failed: the REPL worker crashed`,
                );
            };
            worker.onmessage = (event) => this.#reply(flight, event.data);
            worker.onerror = (event) => crashed(event.message || 'no details were provided');
            worker.onmessageerror = () => crashed('a reply could not be read');
            this.#publish(`Running cell ${cell}`);
            try {
                worker.postMessage({
                    kind: 'cell',
                    operation: id,
                    accepted: [...this.#ledger],
                    cell: { id: cell, text },
                });
            } catch (error) {
                crashed(String(error));
            }
        });
    }

    #reply(flight: InFlight, message: ReplWorkerMessage) {
        // A reply for anything but the current in-flight operation is stale: ignore it entirely.
        if (this.#inFlight !== flight || message.operation !== flight.id) return;
        if (message.kind === 'failed') {
            this.#interrupt(
                { kind: 'failed', message: `The REPL worker failed: ${message.message}` },
                `Cell ${flight.entry.cell} failed: the REPL worker crashed`,
            );
            return;
        }
        if (message.kind !== 'cell-complete') return;
        const { outcome } = message;
        this.#endFlight(flight);
        const retained =
            outcome.kind === 'declared' || outcome.kind === 'value' ? outcome.fragment : undefined;
        if (retained) this.#ledger = [...this.#ledger, retained];
        this.#replaceEntry(flight.entry, { kind: 'outcome', outcome });
        const ok = outcome.kind !== 'error';
        this.#publish(
            ok ? `Cell ${flight.entry.cell} finished` : `Cell ${flight.entry.cell} failed`,
        );
        flight.settle(ok ? 'accepted' : 'rejected');
    }

    /** Terminate the in-flight cell's worker. The ledger is untouched. */
    stop() {
        const flight = this.#inFlight;
        if (flight)
            this.#interrupt(
                { kind: 'stopped', reason: 'stop' },
                `Cell ${flight.entry.cell} stopped`,
            );
    }

    /** Forget the ledger and transcript, and invalidate anything in flight. */
    reset() {
        const flight = this.#inFlight;
        if (flight) {
            this.#endFlight(flight);
            flight.settle('rejected');
        }
        this.#generation++;
        this.#ledger = [];
        this.#entries = [];
        this.#omitted = 0;
        this.#nextCell = 1;
        this.#publish('Session reset');
    }

    /** Release the worker (on unmount) without touching the ledger or transcript. */
    dispose() {
        const flight = this.#inFlight;
        if (!flight) return;
        this.#endFlight(flight);
        this.#replaceEntry(flight.entry, { kind: 'stopped', reason: 'stop' });
        this.#publish();
        flight.settle('rejected');
    }
}
