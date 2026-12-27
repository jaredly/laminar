// `go-chat` (examples/platforms/go-chat): builds the server and drives it with real WebSocket
// clients. Skipped without Go, or when its Go modules cannot be vendored (no network and no cache).
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backendAvailable } from '../backend/backends.ts';

setDefaultTimeout(600_000);

const repoRoot = join(import.meta.dir, '../..');
const hostDir = join(repoRoot, 'examples/platforms/go-chat/platform/host/go');
const app = 'examples/platforms/go-chat/apps/chat.lm';

const ready =
    backendAvailable('go') &&
    (existsSync(join(hostDir, 'vendor/modules.txt')) ||
        // `go mod vendor` needs the generated package to know the imports, but not to compile it.
        spawnSync('go', ['mod', 'vendor'], { cwd: hostDir }).status === 0);

/** A `Command` or an `Event` as it is on the wire. */
const wire = (tag: string, ...items: unknown[]) => JSON.stringify({ items, tag });
const say = (text: string) => wire('Say', text);
const message = (id: number, room: string, author: string, body: string) =>
    wire('Message', id, room, author, body);
const failed = (why: string) => wire('Failed', why);

/** A connection that hands out incoming messages one at a time, in order. */
async function connect(url: string) {
    const socket = new WebSocket(url);
    const queued: string[] = [];
    const waiting: ((text: string) => void)[] = [];
    let closed = false;
    const deliver = (text: string) => {
        const next = waiting.shift();
        if (next) next(text);
        else queued.push(text);
    };
    socket.onmessage = (event) => deliver(String(event.data));
    socket.onclose = () => {
        closed = true;
        for (const next of waiting.splice(0)) next('<closed>');
    };
    await new Promise<void>((resolve, reject) => {
        socket.onopen = () => resolve();
        socket.onerror = () => reject(new Error('could not connect'));
    });
    const next = () =>
        new Promise<string>((resolve) => {
            const first = queued.shift();
            if (first !== undefined) resolve(first);
            else if (closed) resolve('<closed>');
            else waiting.push(resolve);
        });
    return {
        next,
        send: (text: string) => socket.send(text),
        ask: (text: string) => (socket.send(text), next()),
        close: () => socket.close(),
    };
}

(ready ? describe : describe.skip)('go-chat', () => {
    const root = mkdtempSync(join(tmpdir(), 'go-chat-'));
    let server: ChildProcess | undefined;
    let url = '';

    const start = async () => {
        server = spawn(
            join(root, 'out/bin/program'),
            ['-addr', '127.0.0.1:0', '-db', join(root, 'chat.db')],
            { stdio: ['ignore', 'pipe', 'inherit'] },
        );
        url = await new Promise<string>((resolve, reject) => {
            server!.stdout!.on('data', (chunk) => {
                const found = /listening http:\/\/(\S+)/.exec(String(chunk));
                if (found) resolve(`ws://${found[1]}/ws`);
            });
            server!.on('exit', (code) => reject(new Error(`server exited with ${code}`)));
        });
    };
    const stop = async () => {
        const exited = new Promise((resolve) => server!.once('exit', resolve));
        server!.kill('SIGTERM');
        expect(await exited).toBe(0);
    };

    beforeAll(async () => {
        const built = spawnSync(
            'bun',
            [
                'cli/laminar.ts',
                'build',
                app,
                '--target',
                'go',
                '--type-errors',
                'strict',
                '-o',
                join(root, 'out'),
            ],
            { cwd: repoRoot, encoding: 'utf8' },
        );
        expect(built.stderr + built.stdout).toContain('built');
        await start();
    });
    afterAll(() => {
        server?.kill('SIGKILL');
        rmSync(root, { recursive: true, force: true });
    });

    it('authenticates, keeps rooms apart and replays history after a restart', async () => {
        const invalid = await connect(url);
        expect(await invalid.ask(wire('Register', 'bad name', 'x'))).toBe(failed('invalid name'));
        expect(await invalid.ask(wire('Register', 'é', 'x'))).toBe(failed('invalid name'));
        expect(await invalid.ask(wire('Register', 'x'.repeat(33), 'x'))).toBe(
            failed('invalid name'),
        );
        expect(await invalid.ask(wire('Register', 'x'.repeat(32), 'x'))).toBe(
            wire('LoggedIn', 'x'.repeat(32)),
        );
        invalid.close();
        const allowed = await connect(url);
        expect(await allowed.ask(wire('Register', 'a_b-9', 'x'))).toBe(wire('LoggedIn', 'a_b-9'));
        allowed.close();
        const ada = await connect(url);
        expect(await ada.ask(say('hello'))).toBe(failed('log in first'));
        expect(await ada.ask('hello')).toBe(failed('not JSON'));
        expect(await ada.ask('{"tag": "Register", "items": [1, 2]}')).toBe(failed('not a command'));
        expect(await ada.ask(wire('Register', 'ada', 'secret phrase'))).toBe(
            wire('LoggedIn', 'ada'),
        );
        const bob = await connect(url);
        expect(await bob.ask(wire('Register', 'ada', 'other'))).toBe(failed('name is taken'));
        expect(await bob.ask(wire('Register', 'bob', 'hunter2'))).toBe(wire('LoggedIn', 'bob'));
        expect(await bob.ask(say('hi'))).toBe(failed('join a room first'));
        const eve = await connect(url);
        expect(await eve.ask(wire('Login', 'ada', 'wrong'))).toBe(failed('wrong name or password'));
        expect(await eve.ask(wire('Login', 'nobody', 'wrong'))).toBe(
            failed('wrong name or password'),
        );
        expect(await eve.ask(wire('Register', 'eve', 'x'.repeat(73)))).toBe('<closed>');

        expect(await ada.ask(wire('Join', 'nowhere'))).toBe(failed('no such room'));
        expect(await ada.ask(wire('Join', 'lobby'))).toBe(wire('Joined', 'lobby', 'ada'));
        expect(await bob.ask(wire('Create', 'side'))).toBe(wire('Joined', 'side', 'bob'));
        expect(await bob.ask(say('over here'))).toBe(message(1, 'side', 'bob', 'over here'));
        expect(await bob.ask(wire('Join', 'lobby'))).toBe(wire('Joined', 'lobby', 'bob'));
        expect(await ada.next()).toBe(wire('Joined', 'lobby', 'bob'));
        expect(await ada.ask(wire('Who'))).toBe(wire('Present', ['ada', 'bob']));
        const unicode = message(2, 'lobby', 'ada', "Zoë says 'hi'; -- 😀");
        expect(await ada.ask(say("Zoë says 'hi'; -- 😀"))).toBe(unicode);
        expect(await bob.next()).toBe(unicode);
        expect(await ada.ask(wire('ListRooms'))).toBe(wire('Rooms', ['lobby', 'side']));
        // A case without values may leave out `items`, and key order does not matter.
        expect(await ada.ask('{"tag":"ListRooms"}')).toBe(wire('Rooms', ['lobby', 'side']));

        bob.close();
        expect(await ada.next()).toBe(wire('Left', 'lobby', 'bob'));

        // Shutdown ends open connections; the accounts and messages are still there afterwards.
        await stop();
        expect(await ada.next()).toBe('<closed>');
        await start();
        const again = await connect(url);
        expect(await again.ask(wire('Login', 'bob', 'hunter2'))).toBe(wire('LoggedIn', 'bob'));
        expect(await again.ask(wire('Join', 'lobby'))).toBe(wire('Joined', 'lobby', 'bob'));
        expect(await again.next()).toBe(unicode);
        again.close();
    });

    it('serves a long conversation and many connections at once', async () => {
        const users = await Promise.all(
            Array.from({ length: 8 }, async (_, i) => {
                const user = await connect(url);
                expect(await user.ask(wire('Register', `u${i}`, 'pw'))).toBe(
                    wire('LoggedIn', `u${i}`),
                );
                return user;
            }),
        );
        for (const user of users) expect(await user.ask(wire('ListRooms'))).toContain('lobby');
        const [first] = users;
        expect(await first!.ask(wire('Create', 'busy'))).toBe(wire('Joined', 'busy', 'u0'));
        for (let i = 0; i < 2000; i++)
            expect(await first!.ask(wire('Who'))).toBe(wire('Present', ['u0']));
        for (const user of users) user.close();
    });

    it('refuses other origins and oversized messages', async () => {
        const origin = await fetch(url.replace('ws:', 'http:'), {
            headers: {
                connection: 'upgrade',
                upgrade: 'websocket',
                origin: 'http://elsewhere.invalid',
                'sec-websocket-version': '13',
                'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
            },
        });
        expect(origin.status).toBe(403);
        const user = await connect(url);
        expect(await user.ask('x'.repeat(5000))).toBe('<closed>');
    });
});
