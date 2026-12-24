/**
 * A REPL in another terminal, for platforms that use stdio themselves (`usesStdio` in the
 * manifest). The program listens on a Unix socket and `laminar attach <socket>` connects to it.
 *
 * The hot loop reads this link synchronously, as it does the terminal; a worker thread
 * (`./repl-socket-worker.ts`) owns the socket.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import type { HotReplLink } from './cli.ts';
import {
    FLUSHED,
    RECEIVED,
    type LinkCommand,
    type LinkEvent,
    type ReplClientMessage,
    type ReplSocketWorkerData,
} from './repl-socket-protocol.ts';

/** How long to let the last output leave before exiting anyway. */
const FLUSH_MS = 1_000;

export type ReplSocket = HotReplLink & {
    readonly path: string;
    /** Resolve once a client is attached. Only this phase leaves the event loop running. */
    attached(): Promise<void>;
    /** Tell the client the program ended and remove the socket. Idempotent. */
    close(): void;
};

/** Listen on a fresh socket in a directory only this user can enter. */
export async function openReplSocket(): Promise<ReplSocket> {
    // `mkdtemp` creates the directory with mode 0700: connecting to the socket runs code.
    const directory = mkdtempSync(join(tmpdir(), 'laminar-repl-'));
    const path = join(directory, 'repl.sock');
    const { port1: port, port2 } = new MessageChannel();
    const shared = new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT);
    const signals = new Int32Array(shared);
    const data: ReplSocketWorkerData = { path, port: port2, shared };
    const worker = new Worker(new URL('./repl-socket-worker.ts', import.meta.url), {
        workerData: data,
        transferList: [port2],
    });
    worker.unref();

    let listening = false;
    let connected = false;
    let failure: string | undefined;
    let closed = false;
    let seen = 0;
    /** Prompt lines not yet handled, and where among them the client asked to leave. */
    const lines: Exclude<ReplClientMessage, { kind: 'answer' }>[] = [];
    let answer: string | undefined;

    const command = (message: LinkCommand): void => port.postMessage(message);

    /** Take in everything the worker has forwarded. Cheap when there is nothing new. */
    const drain = (): void => {
        const count = Atomics.load(signals, RECEIVED);
        if (count === seen) return;
        seen = count;
        for (let next; (next = receiveMessageOnPort(port));) {
            const event = next.message as LinkEvent;
            if (event.kind === 'listening') listening = true;
            else if (event.kind === 'failed') failure = event.message;
            else if (event.kind === 'attached') connected = true;
            else if (event.kind === 'detached') connected = false;
            else if (event.kind === 'answer') answer = event.text;
            else lines.push(event);
        }
    };

    const poll = (): string | undefined => {
        drain();
        while (lines.length) {
            const next = lines.shift()!;
            if (next.kind === 'line') return next.text;
            command({ kind: 'disconnect' });
        }
        return undefined;
    };

    /** Block until `take` has a value; undefined once no client is left to supply one. */
    const block = (take: () => string | undefined): string | undefined => {
        for (;;) {
            const value = take();
            if (value !== undefined || !connected) return value;
            Atomics.wait(signals, RECEIVED, seen);
        }
    };

    const close = (): void => {
        if (closed) return;
        closed = true;
        process.off('exit', close);
        command({ kind: 'close' });
        Atomics.wait(signals, FLUSHED, 0, FLUSH_MS);
        rmSync(directory, { recursive: true, force: true });
    };
    process.on('exit', close);

    const until = async (ready: () => boolean): Promise<void> => {
        for (drain(); !ready(); drain()) {
            if (failure !== undefined) throw new Error(`cannot open the REPL socket: ${failure}`);
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
    };
    worker.on('error', (error) => (failure ??= String(error)));
    await until(() => listening);

    return {
        path,
        attached: () => until(() => connected),
        poll,
        line: () => block(poll),
        ask: (text) => {
            drain();
            answer = undefined;
            command({ kind: 'send', message: { kind: 'ask', text } });
            return block(() => {
                drain();
                return answer;
            });
        },
        write: (text) => command({ kind: 'send', message: { kind: 'output', text } }),
        error: (text) => command({ kind: 'send', message: { kind: 'error', text } }),
        close,
    };
}
