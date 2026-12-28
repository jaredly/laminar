// Drive the assembled browser program with a socket whose events the test controls.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildArtifact, prepareProject } from '@/src/platform-project.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'go-chat-browser-')));
const file = join(import.meta.dir, '../../examples/platforms/go-chat/apps/browser.lm');
const destination = join(root, 'client');
let createChat: (
    url: string,
    view: { ready(): void; line(text: string, error: boolean): void },
    makeSocket: (url: string) => WebSocket,
) => { submit(line: string): boolean; disconnect(): void; run(timeout: number): Promise<void> };

beforeAll(async () => {
    buildArtifact(
        prepareProject({
            file,
            sourceId: file,
            text: readFileSync(file, 'utf8'),
            target: 'ts-browser',
            typeErrors: 'strict',
        }),
        { destination },
    );
    ({ createChat } = await import(join(destination, 'dist/host/ts-browser/host.js')));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

class Socket extends EventTarget {
    readyState: number = WebSocket.CONNECTING;
    closes = 0;
    sent: string[] = [];
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: ((event: CloseEvent) => void) | null = null;

    open() {
        this.readyState = WebSocket.OPEN;
        this.dispatchEvent(new Event('open'));
    }

    receive(data: string) {
        this.onmessage?.(new MessageEvent('message', { data }));
    }

    fail() {
        this.onerror?.();
        this.dispatchEvent(new Event('error'));
    }

    peerClose(code = 1000) {
        this.readyState = WebSocket.CLOSED;
        this.onclose?.(new CloseEvent('close', { code, wasClean: true }));
        this.dispatchEvent(new Event('close'));
    }

    close() {
        this.closes++;
        this.readyState = WebSocket.CLOSED;
    }

    send(text: string) {
        this.sent.push(text);
    }
}

function start(timeout = 30000, onLine?: (text: string) => void) {
    const socket = new Socket();
    const opening = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    const lines: [string, boolean][] = [];
    const chat = createChat(
        'ws://localhost/ws',
        {
            ready: ready.resolve,
            line(text, error) {
                lines.push([text, error]);
                onLine?.(text);
            },
        },
        () => {
            opening.resolve();
            return socket as unknown as WebSocket;
        },
    );
    const finished = chat.run(timeout);
    return { socket, chat, opening: opening.promise, ready: ready.promise, lines, finished };
}

test('disconnect interrupts a WebSocket handshake', async () => {
    const { socket, chat, opening, lines, finished } = start();
    await opening;
    chat.disconnect();
    await finished;
    expect(socket.closes).toBe(1);
    expect(lines).toEqual([]);
});

test('the Laminar deadline cancels a pending handshake', async () => {
    const { socket, lines, finished } = start(10);
    await finished;
    expect(socket.closes).toBe(1);
    expect(lines).toEqual([['Connection timed out.', true]]);
});

test('a failed handshake cancels the deadline and reports a checked error', async () => {
    const { socket, opening, lines, finished } = start();
    await opening;
    socket.fail();
    await finished;
    expect(socket.closes).toBe(1);
    expect(lines).toEqual([['Could not open the WebSocket connection.', true]]);
});

test('send and receive proceed independently until Quit cancels the read', async () => {
    const message = Promise.withResolvers<void>();
    const { socket, chat, opening, ready, lines, finished } = start(30000, (text) => {
        if (text === '[lobby] ada: hello') message.resolve();
    });
    await opening;
    socket.open();
    await ready;
    chat.submit('/bogus');
    chat.submit('/register ada secret phrase');
    socket.receive(JSON.stringify({ tag: 'Failed', items: ['name is taken'] }));
    socket.receive('not JSON');
    socket.receive(JSON.stringify({ items: [1, 'lobby', 'ada', 'hello'], tag: 'Message' }));
    await message.promise;
    chat.submit('/quit');
    await finished;
    expect(lines).toContainEqual(['name is taken', true]);
    expect(lines).toContainEqual(['Invalid chat event from the server.', true]);
    expect(lines).toContainEqual(['[lobby] ada: hello', false]);
    expect(lines.some(([line, error]) => error && line.startsWith('Unknown command.'))).toBe(true);
    expect(socket.sent.map((text) => JSON.parse(text))).toEqual([
        { tag: 'Register', items: ['ada', 'secret phrase'] },
        { tag: 'Quit', items: [] },
    ]);
    expect(socket.closes).toBe(1);
});

test('Laminar checks the encoded UTF-8 size and keeps the session open', async () => {
    const rejected = Promise.withResolvers<void>();
    const { socket, chat, opening, ready, finished } = start(30000, (text) => {
        if (text.includes('4096-byte limit')) rejected.resolve();
    });
    await opening;
    socket.open();
    await ready;
    chat.submit('😀'.repeat(1024));
    await rejected.promise;
    chat.submit('Zoë says "hi".');
    chat.submit('/quit');
    await finished;
    expect(socket.sent.map((text) => JSON.parse(text))).toEqual([
        { tag: 'Say', items: ['Zoë says "hi".'] },
        { tag: 'Quit', items: [] },
    ]);
});

test('peer close drains queued events and cancels the pending command wait', async () => {
    const { socket, opening, ready, lines, finished } = start();
    await opening;
    socket.open();
    await ready;
    socket.receive(JSON.stringify({ tag: 'Rooms', items: [['lobby']] }));
    socket.peerClose();
    await finished;
    expect(lines).toEqual([
        ['Rooms: lobby', false],
        ['Server closed the connection.', false],
    ]);
});

test('disconnect cancels both sides of an idle session', async () => {
    const { socket, chat, opening, ready, lines, finished } = start();
    await opening;
    socket.open();
    await ready;
    chat.disconnect();
    await finished;
    expect(socket.closes).toBe(1);
    expect(socket.onmessage).toBeNull();
    expect(lines).toEqual([]);
});

test('an unexpected WebSocket close becomes a checked connection error', async () => {
    const { socket, opening, ready, lines, finished } = start();
    await opening;
    socket.open();
    await ready;
    socket.peerClose(1009);
    await finished;
    expect(lines).toEqual([['Connection closed unexpectedly (WebSocket 1009).', true]]);
});
