// The page's side of the checker worker: one long-lived worker, spawned on first use and restarted
// only when a request runs past the time limit or the worker fails. Free of the `Worker` global
// (the caller supplies a factory) so tests can drive it with a fake. Request bookkeeping lives in
// `latest-request.ts`.
import type { ReplFragment } from '../src/repl.ts';
import type { Backend } from './backends.ts';
import type {
    CheckerPreparedReply,
    CheckerReply,
    CheckerRequest,
    CheckerRequestBody,
} from './checker-protocol.ts';
import type { Inspection } from './inspect.ts';
import { LatestRequestQueue, type RequestOutcome } from './latest-request.ts';
import type { ReplDriverWorker } from './repl-driver.ts';
import type { ReplWorkerMessage } from './repl-protocol.ts';

/** The part of `Worker` the client uses. */
export type CheckerWorkerLike = {
    postMessage(request: CheckerRequest): void;
    terminate(): void;
    onmessage: ((event: { data: CheckerReply }) => void) | null;
    onerror: ((event: CheckerWorkerErrorEvent) => void) | null;
    onmessageerror: ((event: unknown) => void) | null;
};

export type CheckerWorkerErrorEvent = {
    message?: string;
    filename?: string;
    lineno?: number;
    colno?: number;
    error?: unknown;
};

/** Longest one request may take before the checker is restarted. */
export const checkerTimeoutMs = 10_000;

/** An inspection that carries only an error, for when the checker could not produce one. */
export function failedInspection(error: string): Inspection {
    return {
        typed: '',
        optimized: '',
        linear: '',
        concrete: '',
        code: '',
        items: [],
        throwProvenance: { definitions: [] },
        effectProvenance: { definitions: [] },
        error,
    };
}

function describeWorkerError(event: CheckerWorkerErrorEvent): string {
    const location = event.filename ? ` (${event.filename}:${event.lineno}:${event.colno})` : '';
    const detail = event.message || 'No error details were provided by the browser.';
    console.error('Checker worker failed:', event.error ?? detail, location);
    return `Checker worker failed: ${detail}${location}`;
}

/** What a check found: the proposal, or why the candidate document was rejected. */
export type CheckOutcome =
    | ({ kind: 'prepared' } & Omit<CheckerPreparedReply, 'kind'>)
    | { kind: 'rejected'; message: string }
    | { kind: 'failed'; message: string };

export class CheckerClient {
    readonly #createWorker: () => CheckerWorkerLike;
    readonly #queue: LatestRequestQueue<CheckerRequestBody, CheckerReply>;
    #worker: CheckerWorkerLike | undefined;

    constructor(createWorker: () => CheckerWorkerLike, options: { timeoutMs?: number } = {}) {
        this.#createWorker = createWorker;
        this.#queue = new LatestRequestQueue(
            {
                post: (id, request) =>
                    this.#spawn().postMessage({ id, ...request } as CheckerRequest),
                restart: () => this.#terminate(),
            },
            { timeoutMs: options.timeoutMs ?? checkerTimeoutMs },
        );
    }

    /** Whether a worker is currently alive. */
    get running(): boolean {
        return this.#worker !== undefined;
    }

    #spawn(): CheckerWorkerLike {
        if (this.#worker) return this.#worker;
        const worker = this.#createWorker();
        worker.onmessage = (event) => {
            if (this.#worker === worker) this.#queue.receive(event.data.id, event.data);
        };
        worker.onerror = (event) => {
            if (this.#worker !== worker) return;
            this.#queue.fail(describeWorkerError(event));
        };
        worker.onmessageerror = () => {
            if (this.#worker === worker)
                this.#queue.fail('The checker sent a reply that could not be read');
        };
        this.#worker = worker;
        return worker;
    }

    #terminate() {
        const worker = this.#worker;
        this.#worker = undefined;
        if (!worker) return;
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        try {
            worker.terminate();
        } catch {
            // A worker that already failed may refuse to terminate; nothing remains to stop.
        }
    }

    /**
     * The inspection views of a document. `undefined` means a newer inspection replaced this one;
     * a failure of the checker itself is reported as an inspection with an error.
     */
    async inspect(request: {
        source: string;
        backend: Backend;
        path?: string;
        pure?: boolean;
        example?: string;
    }): Promise<Inspection | undefined> {
        const outcome = await this.#queue.submit({ kind: 'inspect', ...request });
        if (outcome.kind === 'superseded') return undefined;
        if (outcome.kind === 'failed') return failedInspection(outcome.message);
        const { reply } = outcome;
        return reply.kind === 'inspected'
            ? reply.inspection
            : failedInspection(
                  reply.kind === 'failed' ? reply.message : 'Unexpected checker reply',
              );
    }

    /** Check a candidate document and replay the ledger on it. `undefined`: a newer check won. */
    async check(request: {
        source: string;
        path?: string;
        pure?: boolean;
        accepted: readonly ReplFragment[];
        args?: unknown;
    }): Promise<CheckOutcome | undefined> {
        const outcome: RequestOutcome<CheckerReply> = await this.#queue.submit({
            kind: 'check',
            source: request.source,
            ...(request.pure ? { pure: true } : {}),
            ...(request.path !== undefined ? { path: request.path } : {}),
            accepted: [...request.accepted],
            ...(request.args !== undefined ? { args: request.args } : {}),
        });
        if (outcome.kind === 'superseded') return undefined;
        if (outcome.kind === 'failed') return { kind: 'failed', message: outcome.message };
        const { reply } = outcome;
        switch (reply.kind) {
            case 'prepared': {
                const { id: _id, ...prepared } = reply;
                return prepared;
            }
            case 'prepare-rejected':
                return { kind: 'rejected', message: reply.message };
            case 'failed':
                return { kind: 'failed', message: reply.message };
            default:
                return { kind: 'failed', message: 'Unexpected checker reply' };
        }
    }

    /** Stop the worker for good, for example when the page's session ends. */
    dispose() {
        this.#queue.dispose();
        this.#terminate();
    }
}

/**
 * Present the checker as the one-shot worker a `ReplDriver` expects for a prepare operation, so
 * the driver keeps owning the operation slot, Stop and the watchdog. Terminating it abandons the
 * operation but leaves the shared checker running.
 */
export function checkerPreparer(client: CheckerClient): () => ReplDriverWorker {
    return () => {
        let ended = false;
        const worker: ReplDriverWorker = {
            onmessage: null,
            onerror: null,
            onmessageerror: null,
            terminate() {
                ended = true;
            },
            postMessage(request) {
                if (request.kind !== 'prepare') return;
                const { operation } = request;
                void client.check(request).then((outcome) => {
                    if (ended) return;
                    const message: ReplWorkerMessage =
                        outcome?.kind === 'prepared'
                            ? { ...outcome, operation }
                            : outcome?.kind === 'rejected'
                              ? { kind: 'prepare-rejected', operation, message: outcome.message }
                              : {
                                    kind: 'failed',
                                    operation,
                                    message: outcome?.message ?? 'The check was replaced',
                                };
                    worker.onmessage?.({ data: message });
                });
            },
        };
        return worker;
    };
}
