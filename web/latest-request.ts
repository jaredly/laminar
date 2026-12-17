// Request bookkeeping for one long-lived worker, free of the `Worker` global so it is testable.
// The worker is single-threaded, so requests queue behind whatever it is computing. Two rules keep
// that cheap while the user types: only the newest request of each kind is ever waiting, and a
// reply whose request has since been replaced is dropped. A request that exceeds the time limit
// ends the worker (the transport restarts it), because that is the only way to interrupt it.

/** How one request ended. A superseded request never gets a reply; a failed one carries why. */
export type RequestOutcome<Reply> =
    | { kind: 'reply'; reply: Reply }
    | { kind: 'superseded' }
    | { kind: 'failed'; message: string };

/** How the queue reaches the worker. `restart` replaces a hung or broken worker with a fresh one. */
export type RequestTransport<Request> = {
    post(id: number, request: Request): void;
    restart(): void;
};

export type LatestRequestOptions = {
    /** Longest an in-flight request may take before the worker is restarted. */
    timeoutMs: number;
};

type Entry<Request, Reply> = {
    request: Request;
    settle: (outcome: RequestOutcome<Reply>) => void;
    /** Set once the request has been posted. */
    id?: number;
    timer?: ReturnType<typeof setTimeout>;
};

/**
 * At most one request is in flight. A newer request of the same kind supersedes an older one: a
 * queued one is dropped without ever being posted, and an in-flight one is settled as superseded
 * at once while the worker is left to finish (its reply is dropped). Replies carry the ID they
 * were posted with; any other ID, such as one from before a restart, is ignored.
 */
export class LatestRequestQueue<Request extends { kind: string }, Reply> {
    readonly #transport: RequestTransport<Request>;
    readonly #timeoutMs: number;
    #nextId = 1;
    #inflight: Entry<Request, Reply> | undefined;
    #queued: Entry<Request, Reply>[] = [];
    #disposed = false;

    constructor(transport: RequestTransport<Request>, options: LatestRequestOptions) {
        this.#transport = transport;
        this.#timeoutMs = options.timeoutMs;
    }

    /** Number of requests waiting behind the in-flight one. */
    get queued(): number {
        return this.#queued.length;
    }

    submit(request: Request): Promise<RequestOutcome<Reply>> {
        return new Promise((resolve) => {
            if (this.#disposed) {
                resolve({ kind: 'failed', message: 'The checker was shut down' });
                return;
            }
            let settled = false;
            const entry: Entry<Request, Reply> = {
                request,
                settle: (outcome) => {
                    if (settled) return;
                    settled = true;
                    resolve(outcome);
                },
            };
            this.#queued = this.#queued.filter((older) => {
                if (older.request.kind !== request.kind) return true;
                older.settle({ kind: 'superseded' });
                return false;
            });
            if (this.#inflight?.request.kind === request.kind)
                this.#inflight.settle({ kind: 'superseded' });
            this.#queued.push(entry);
            this.#pump();
        });
    }

    /** A reply from the worker. Only the in-flight request's own ID is accepted. */
    receive(id: number, reply: Reply) {
        const entry = this.#inflight;
        if (!entry || entry.id !== id) return;
        this.#finish(entry);
        entry.settle({ kind: 'reply', reply });
        this.#pump();
    }

    /** The worker failed outright. Fail the in-flight request and replace the worker. */
    fail(message: string) {
        const entry = this.#inflight;
        if (!entry) return;
        this.#finish(entry);
        entry.settle({ kind: 'failed', message });
        this.#restart();
    }

    /** End everything: nothing is posted again and every waiting request is settled. */
    dispose() {
        this.#disposed = true;
        const entries = [...(this.#inflight ? [this.#inflight] : []), ...this.#queued];
        if (this.#inflight) this.#finish(this.#inflight);
        this.#queued = [];
        for (const entry of entries)
            entry.settle({ kind: 'failed', message: 'The checker was shut down' });
    }

    #finish(entry: Entry<Request, Reply>) {
        clearTimeout(entry.timer);
        entry.timer = undefined;
        if (this.#inflight === entry) this.#inflight = undefined;
    }

    #restart() {
        try {
            this.#transport.restart();
        } catch {
            // A transport that cannot restart has nothing better to offer; the next post reports it.
        }
        this.#pump();
    }

    #pump() {
        if (this.#disposed || this.#inflight) return;
        const entry = this.#queued.shift();
        if (!entry) return;
        entry.id = this.#nextId++;
        this.#inflight = entry;
        entry.timer = setTimeout(() => {
            if (this.#inflight !== entry) return;
            this.#finish(entry);
            entry.settle({
                kind: 'failed',
                message: `The checker took longer than ${this.#timeoutMs / 1000} seconds and was restarted`,
            });
            this.#restart();
        }, this.#timeoutMs);
        try {
            this.#transport.post(entry.id, entry.request);
        } catch (error) {
            this.#finish(entry);
            entry.settle({
                kind: 'failed',
                message: error instanceof Error ? error.message : String(error),
            });
            // Do not restart in a loop: the next submit retries, which is when it can matter.
            this.#pump();
        }
    }
}
