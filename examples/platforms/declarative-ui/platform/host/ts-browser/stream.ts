type FetchStream = (url: string, options: { signal: AbortSignal }) => Promise<Response>;

interface Stream {
    url: string;
    lifetime: AbortController;
    decoder: TextDecoder;
    reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    reading: boolean;
}

function cancelReader(
    reader: ReadableStreamDefaultReader<Uint8Array> | undefined,
    reason: unknown,
): void {
    if (!reader) return;
    // Cancelling closes the readable side immediately. An errored body rejects cancellation,
    // but its lock still belongs to this adapter and must be released.
    void reader.cancel(reason).catch(() => {});
    reader.releaseLock();
}

/** A stream table owned by one mount. Each Laminar scope closes its own stream. */
export class HttpStreams {
    #next = 0n;
    #streams = new Map<bigint, Stream>();

    constructor(
        private readonly request: FetchStream = (url, options) =>
            fetch(url, { ...options, cache: 'no-store' }),
    ) {}

    /** Reserve a handle synchronously. The first read starts the request after cleanup is in scope. */
    open(url: string): bigint {
        const handle = ++this.#next;
        this.#streams.set(handle, {
            url,
            lifetime: new AbortController(),
            decoder: new TextDecoder(),
            reader: undefined,
            reading: false,
        });
        return handle;
    }

    async read(handle: bigint, signal: AbortSignal): Promise<string | null> {
        const stream = this.#streams.get(handle);
        if (!stream) {
            signal.throwIfAborted();
            return null;
        }
        if (stream.reading) throw new Error('An HTTP stream read is already pending');

        const abort = () => this.#abort(handle, stream, signal.reason);
        if (signal.aborted) {
            abort();
            throw signal.reason;
        }
        signal.addEventListener('abort', abort, { once: true });
        stream.reading = true;
        try {
            const lifetime = stream.lifetime.signal;
            if (!stream.reader) {
                const response = await this.request(stream.url, { signal: lifetime });
                const reader = response.body?.getReader();
                if (lifetime.aborted) {
                    // Headers can arrive as the task is cancelled, before the body was acquired.
                    cancelReader(reader, lifetime.reason);
                    throw lifetime.reason;
                }
                stream.reader = reader;
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
            }

            while (stream.reader) {
                const { done, value } = await stream.reader.read();
                lifetime.throwIfAborted();
                if (done) break;
                const text = stream.decoder.decode(value, { stream: true });
                if (text) return text;
            }

            const tail = stream.decoder.decode();
            stream.reader?.releaseLock();
            this.#streams.delete(handle);
            return tail || null;
        } catch (error) {
            const { aborted, reason } = stream.lifetime.signal;
            this.#abort(handle, stream, error);
            if (signal.aborted) throw signal.reason;
            if (aborted) throw reason;
            const message = error instanceof Error ? error.message : String(error);
            throw new Error(`${stream.url}: ${message}`, { cause: error });
        } finally {
            stream.reading = false;
            signal.removeEventListener('abort', abort);
        }
    }

    close(handle: bigint): null {
        const stream = this.#streams.get(handle);
        if (stream) this.#abort(handle, stream);
        return null;
    }

    closeAll(): void {
        for (const handle of this.#streams.keys()) this.close(handle);
    }

    #abort(handle: bigint, stream: Stream, reason?: unknown): void {
        this.#streams.delete(handle);
        stream.lifetime.abort(reason);
        const reader = stream.reader;
        stream.reader = undefined;
        cancelReader(reader, stream.lifetime.signal.reason);
    }
}
