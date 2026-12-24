/**
 * The socket side of a detached REPL (`./repl-socket.ts`), on its own thread.
 *
 * The hot loop is synchronous and never returns to its event loop, so it cannot serve a socket
 * itself. This worker owns the listener and at most one client, and forwards messages both ways.
 */
import { createServer, type Socket } from 'node:net';
import { workerData } from 'node:worker_threads';
import {
    encodeMessage,
    FLUSHED,
    messageReader,
    parseClientMessage,
    RECEIVED,
    type LinkCommand,
    type LinkEvent,
    type ReplSocketWorkerData,
} from './repl-socket-protocol.ts';

const { path, port, shared } = workerData as ReplSocketWorkerData;
const signals = new Int32Array(shared);

const notify = (event: LinkEvent): void => {
    port.postMessage(event);
    Atomics.add(signals, RECEIVED, 1);
    Atomics.notify(signals, RECEIVED);
};

let client: Socket | undefined;

const server = createServer((socket) => {
    // A client that vanishes mid-write is reported by `close`.
    socket.on('error', () => {});
    if (client) {
        socket.end(encodeMessage({ kind: 'refused', message: 'a REPL is already attached' }));
        return;
    }
    client = socket;
    notify({ kind: 'attached' });
    socket.on(
        'data',
        messageReader((line) => {
            const message = parseClientMessage(line);
            if (message) notify(message);
        }),
    );
    socket.on('close', () => {
        client = undefined;
        notify({ kind: 'detached' });
    });
});
server.on('error', (error) => notify({ kind: 'failed', message: error.message }));
server.listen(path, () => notify({ kind: 'listening' }));

port.on('message', (command: LinkCommand) => {
    if (command.kind === 'send') {
        client?.write(encodeMessage(command.message));
        return;
    }
    if (command.kind === 'disconnect') {
        client?.end();
        return;
    }
    // The main thread is about to exit, which kills this worker: say when the output has left.
    const flushed = (): void => {
        Atomics.store(signals, FLUSHED, 1);
        Atomics.notify(signals, FLUSHED);
    };
    server.close();
    if (client) client.end(encodeMessage({ kind: 'exit' }), flushed);
    else flushed();
});
