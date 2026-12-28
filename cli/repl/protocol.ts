/**
 * The messages of a detached REPL: newline-delimited JSON between `laminar attach` and the
 * running program's socket, and the thread messages between that socket and the hot loop.
 */
import { StringDecoder } from 'node:string_decoder';
import type { MessagePort } from 'node:worker_threads';

/** What an attached client sends. */
export type ReplClientMessage =
    /** A line typed at the prompt: a cell or a `:command`. */
    | { kind: 'line'; text: string }
    /** The reply to an `ask`. */
    | { kind: 'answer'; text: string }
    /** Disconnect once every earlier line has been handled; the program keeps running. */
    | { kind: 'detach' };

/** What the running program sends its client. */
export type ReplServerMessage =
    | { kind: 'output'; text: string }
    | { kind: 'error'; text: string }
    | { kind: 'ask'; text: string }
    | { kind: 'refused'; message: string }
    /** The program ended. */
    | { kind: 'exit' };

/** From the socket's thread to the hot loop. */
export type LinkEvent =
    | ReplClientMessage
    | { kind: 'listening' }
    | { kind: 'failed'; message: string }
    | { kind: 'attached' }
    | { kind: 'detached' };

/** From the hot loop to the socket's thread. */
export type LinkCommand =
    | { kind: 'send'; message: ReplServerMessage }
    | { kind: 'disconnect' }
    | { kind: 'close' };

export type ReplSocketWorkerData = { path: string; port: MessagePort; shared: SharedArrayBuffer };

/** Slots of the shared signal array: a count of link events, and whether `close` has flushed. */
export const RECEIVED = 0;
export const FLUSHED = 1;

export const encodeMessage = (message: ReplClientMessage | ReplServerMessage): string =>
    JSON.stringify(message) + '\n';

/** Split a byte stream into its complete lines, whatever chunks it arrives in. */
export function messageReader(onLine: (line: string) => void): (chunk: Buffer) => void {
    const decoder = new StringDecoder('utf8');
    let rest = '';
    return (chunk) => {
        const lines = (rest + decoder.write(chunk)).split('\n');
        rest = lines.pop()!;
        for (const line of lines) onLine(line);
    };
}

/** A client's message, or undefined for anything malformed: the socket accepts any local bytes. */
export function parseClientMessage(line: string): ReplClientMessage | undefined {
    let data: { kind?: unknown; text?: unknown } | null;
    try {
        data = JSON.parse(line);
    } catch {
        return undefined;
    }
    if (data?.kind === 'detach') return { kind: 'detach' };
    if ((data?.kind === 'line' || data?.kind === 'answer') && typeof data.text === 'string')
        return { kind: data.kind, text: data.text };
    return undefined;
}
