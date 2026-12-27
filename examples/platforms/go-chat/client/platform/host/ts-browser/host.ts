import type { LmHostOperations } from '../../laminar_generated/bindings.js';
import { createProgram, LaminarThrow } from '../../laminar_generated/program.js';
import { parseJson, printJson } from './json.js';

// A task owns only its wait. Aborting it unregisters the waiter before the race can finish.
async function wait<T>(
    signal: AbortSignal,
    subscribe: (resolve: (value: T) => void, reject: (error: unknown) => void) => () => void,
): Promise<T> {
    signal.throwIfAborted();
    let cleanup = () => {};
    try {
        return await new Promise<T>((resolve, reject) => {
            const abort = () => reject(signal.reason);
            const unsubscribe = subscribe(resolve, reject);
            signal.addEventListener('abort', abort, { once: true });
            cleanup = () => {
                signal.removeEventListener('abort', abort);
                unsubscribe();
            };
        });
    } finally {
        cleanup();
    }
}

class Inbox<T> {
    #queue: T[] = [];
    #deliver?: (value: T) => void;
    #end?: T;

    offer(value: T): boolean {
        if (this.#deliver) {
            const deliver = this.#deliver;
            this.#deliver = undefined;
            deliver(value);
        } else {
            if (this.#queue.length === 256) return false;
            this.#queue.push(value);
        }
        return true;
    }

    finish(value: T): void {
        if (this.#end !== undefined) return;
        this.#end = value;
        if (this.#deliver) this.offer(value);
    }

    take(signal: AbortSignal): Promise<T> {
        signal.throwIfAborted();
        if (this.#queue.length) return Promise.resolve(this.#queue.shift()!);
        if (this.#end !== undefined) return Promise.resolve(this.#end);
        return wait(signal, (deliver) => {
            this.#deliver = deliver;
            return () => {
                this.#deliver = undefined;
            };
        });
    }
}

type End = { tag: 'End'; error?: string };

export function createChat(
    url: string,
    view: { ready(): void; line(text: string, error: boolean): void },
    makeSocket: (url: string) => WebSocket = (address) => new WebSocket(address),
) {
    type Incoming = Awaited<ReturnType<LmHostOperations['socketReceive']>>;
    const incoming = new Inbox<Incoming | End>();
    const commands = new Inbox<string>();
    const stop = new Inbox<null>();
    let socket: WebSocket | undefined;
    let end: End | undefined;

    const close = () => {
        if (!socket) return;
        socket.onmessage = socket.onerror = socket.onclose = null;
        socket.close();
        socket = undefined;
    };

    const failure = (message: string) =>
        new LaminarThrow({ tag: 'ConnectionFailed', items: [message] });
    const finish = (error?: string) => {
        if (end) return;
        end = { tag: 'End', error };
        incoming.finish(end);
    };

    const operations: LmHostOperations = {
        socketConnect: async (signal: AbortSignal) => {
            signal.throwIfAborted();
            const failed = () => failure('Could not open the WebSocket connection.');
            let connection: WebSocket;
            try {
                connection = makeSocket(url);
            } catch {
                throw failed();
            }
            socket = connection;
            connection.onmessage = ({ data }) => {
                const frame: Incoming =
                    typeof data === 'string'
                        ? { tag: 'Text', items: [data] }
                        : { tag: 'Binary', items: [] };
                if (!end && !incoming.offer(frame)) {
                    finish('Too many pending WebSocket frames.');
                    close();
                }
            };
            connection.onclose = ({ wasClean, code }) => {
                const normal = wasClean && (code === 1000 || code === 1001);
                finish(normal ? undefined : `Connection closed unexpectedly (WebSocket ${code}).`);
            };
            connection.onerror = () => finish('WebSocket connection failed.');

            try {
                return await wait<null>(signal, (resolve, reject) => {
                    const opened = () => resolve(null);
                    const closed = () => reject(failed());
                    connection.addEventListener('open', opened);
                    connection.addEventListener('close', closed);
                    connection.addEventListener('error', closed);
                    return () => {
                        connection.removeEventListener('open', opened);
                        connection.removeEventListener('close', closed);
                        connection.removeEventListener('error', closed);
                    };
                });
            } catch (error) {
                if (signal.aborted) close();
                throw error;
            }
        },
        socketReceive: async (signal: AbortSignal): Promise<Incoming> => {
            const next = await incoming.take(signal);
            if (next.tag !== 'End') return next;
            if (next.error) throw failure(next.error);
            return { tag: 'Closed', items: [] };
        },
        socketSend(text) {
            if (socket?.readyState !== WebSocket.OPEN)
                throw failure('The WebSocket connection is closed.');
            try {
                socket.send(text);
            } catch {
                throw failure('Could not send the WebSocket frame.');
            }
            return null;
        },
        jsonParse(text) {
            try {
                return program.values.host.Json.fromHost(parseJson(text));
            } catch {
                throw new LaminarThrow({ tag: 'InvalidJson', items: [] });
            }
        },
        jsonPrint(value) {
            try {
                return printJson(program.values.host.Json.toHost(value));
            } catch {
                throw new LaminarThrow({ tag: 'InvalidJson', items: [] });
            }
        },
        pageReady: () => {
            view.ready();
            return null;
        },
        pageLine: (text: string, error: boolean) => {
            view.line(text, error);
            return null;
        },
        pageCommand: (signal: AbortSignal) => commands.take(signal),
        pageDisconnect: (signal: AbortSignal) => stop.take(signal),
        clockDelay: (milliseconds: number, signal: AbortSignal) =>
            wait<null>(signal, (resolve) => {
                const timer = setTimeout(() => resolve(null), milliseconds);
                return () => clearTimeout(timer);
            }),
    };

    const program = createProgram(operations);
    return {
        submit: (line: string) => commands.offer(line),
        disconnect: () => stop.offer(null),
        async run(connectMillis: number) {
            try {
                await program.platformRun(connectMillis);
            } finally {
                close();
            }
        },
    };
}
