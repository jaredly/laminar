// The server of `laminar dev` (docs/done/browser-dev-server.md, phase 3): what it serves, the
// headers and hosts it accepts, and what a page is told about each build. Each server here runs on
// a copy of tea-ui, and every wait is for a message or a response, never for a fixed time.
import { afterAll, afterEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { CompileError } from '@/src/frontend.ts';
import { DevSession } from '@/src/dev/session.ts';
import { injectClient, startDevServer, type DevServer } from '@/cli/dev/server.ts';
import type { DevMessage } from '@/cli/dev/protocol.ts';
import type { DevBuild } from '@/src/dev/session.ts';
import {
    Project,
    ledgerIn,
    ledgerMain,
    sharedSession,
    teaUiIn,
    teaUiMain,
    temporaryDirectory,
} from './helpers.ts';

setDefaultTimeout(120_000);

const temporary = temporaryDirectory();
const cache = sharedSession();
const servers: DevServer[] = [];
const sockets: Socket[] = [];
afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.ws.close();
    for (const server of servers.splice(0)) await server.close();
});
afterAll(() => rmSync(temporary, { recursive: true, force: true }));

const PAGE = 'host/ts-browser/index.html';
const PAGE_SOURCE = `platform/${PAGE}`;
// The URL in the page is an attribute, so its `&` is written `&amp;`.
const CLIENT =
    /\/@laminar\/client\.js\?server=([0-9a-f-]+)&(?:amp;)?generation=(\d+)(?:&(?:amp;)?swapKey=(\w+))?&(?:amp;)?stateKey=laminar-dev-state-[0-9a-f]+(?:&(?:amp;)?session=([^"]+))?"/;

/** A copy of tea-ui (fresh unless given), served on a free port unless another is asked for. */
function serve(
    project = teaUiIn(temporary),
    options: {
        port?: number;
        verify?: (build: DevBuild) => void;
        file?: string;
        page?: string;
    } = { port: 0 },
) {
    const logs: string[] = [];
    const server = startDevServer({
        session: new DevSession({
            file: project.path(options.file ?? teaUiMain),
            page: options.page,
            session: cache,
        }),
        port: options.port,
        verify: options.verify,
        log: (line) => logs.push(line),
    });
    servers.push(server);
    return { project, server, logs, base: `http://127.0.0.1:${server.port}` };
}

/** Messages from a socket, consumed in order: `next` returns the first unread one that matches. */
type Socket = {
    ws: WebSocket;
    next(match: (message: DevMessage) => boolean, what: string): Promise<DevMessage>;
};

function socketTo(port: number, origin = `http://127.0.0.1:${port}`): Socket {
    const received: DevMessage[] = [];
    let cursor = 0;
    const waiting: { match(m: DevMessage): boolean; resolve(m: DevMessage): void }[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/@laminar/socket`, {
        headers: { Origin: origin },
    } as unknown as string[]);
    ws.addEventListener('message', (event) => {
        const message = JSON.parse(String(event.data)) as DevMessage;
        received.push(message);
        const index = waiting.findIndex((w) => w.match(message));
        if (index >= 0) {
            const [one] = waiting.splice(index, 1);
            cursor = received.length;
            one!.resolve(message);
        }
    });
    const socket: Socket = {
        ws,
        next(match, what) {
            const found = received.findIndex((m, i) => i >= cursor && match(m));
            if (found >= 0) {
                cursor = found + 1;
                return Promise.resolve(received[found]!);
            }
            return new Promise((resolve, reject) => {
                const timer = setTimeout(
                    () => reject(new Error(`no ${what}; received ${JSON.stringify(received)}`)),
                    30_000,
                );
                waiting.push({
                    match,
                    resolve(message) {
                        clearTimeout(timer);
                        cursor = received.indexOf(message) + 1;
                        resolve(message);
                    },
                });
            });
        },
    };
    sockets.push(socket);
    return socket;
}

/** The status of a WebSocket upgrade made with raw headers, which `WebSocket` will not send. */
function upgrade(port: number, headers: Record<string, string>): Promise<number> {
    return new Promise((resolve, reject) => {
        const request = http.request({
            host: '127.0.0.1',
            port,
            path: '/@laminar/socket',
            headers: {
                Connection: 'Upgrade',
                Upgrade: 'websocket',
                'Sec-WebSocket-Version': '13',
                'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
                ...headers,
            },
        });
        request.on('upgrade', (response, socket) => {
            socket.destroy();
            resolve(response.statusCode ?? 0);
        });
        request.on('response', (response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
        });
        request.on('error', reject);
        request.end();
    });
}

/** A request whose Host header is set to `host`, which `fetch` will not do. */
function withHost(port: number, host: string, path = '/'): Promise<number> {
    return new Promise((resolve, reject) => {
        const request = http.get(
            { host: '127.0.0.1', port, path, headers: { host } },
            (response) => {
                response.resume();
                resolve(response.statusCode ?? 0);
            },
        );
        request.on('error', reject);
    });
}

/** The relative imports of a page and of every module it reaches, as URLs under `base`. */
async function moduleGraph(base: string, page: string): Promise<Map<string, string>> {
    const seen = new Map<string, string>();
    const queue = [new URL(page, base).href];
    const transpiler = new Bun.Transpiler({ loader: 'js' });
    while (queue.length) {
        const url = queue.shift()!;
        if (seen.has(url)) continue;
        const response = await fetch(url);
        expect(response.status).toBe(200);
        const type = response.headers.get('content-type') ?? '';
        const text = await response.text();
        seen.set(url, type);
        const imports = url.endsWith('.html')
            ? [...text.matchAll(/import\s[^'"]*from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!)
            : transpiler.scanImports(text).map((i) => i.path);
        for (const path of imports) {
            if (!path.startsWith('.')) continue;
            queue.push(new URL(path, url).href);
        }
    }
    return seen;
}

describe('the page', () => {
    it('redirects / to the platform page, with the security headers', async () => {
        const { server, base } = serve();
        const response = await fetch(`${base}/`, { redirect: 'manual' });
        expect(response.status).toBe(302);
        expect(response.headers.get('location')).toBe(`/${PAGE}`);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.headers.get('x-content-type-options')).toBe('nosniff');
        expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
        expect(response.headers.get('access-control-allow-origin')).toBeNull();
        expect(server.url).toBe(`${base}/`);
    });

    it('puts the client first in the head, after the doctype, and changes nothing else', async () => {
        const { project, base } = serve();
        const served = await fetch(`${base}/${PAGE}`);
        expect(served.status).toBe(200);
        expect(served.headers.get('content-type')).toContain('text/html');
        const html = await served.text();
        const original = project.read(`platform/${PAGE}`);
        const tag = html.match(/<script type="module" src="([^"]+)"><\/script>/)![0];
        expect(html.startsWith('<!doctype html>')).toBe(true);
        expect(html.indexOf(tag)).toBeGreaterThan(html.indexOf('<head>'));
        expect(html.indexOf(tag)).toBeLessThan(html.search(/<script type="module">\s*import/));
        expect(html.replace(tag, '')).toBe(original);
        expect(html).toMatch(CLIENT);
    });

    it('injects after the doctype when there is no head, and at the start without either', () => {
        const tag = (src: string) => `<script type="module" src="${src}"></script>`;
        expect(injectClient('<!doctype html>\n<p>x</p>', '/c.js')).toBe(
            `<!doctype html>${tag('/c.js')}\n<p>x</p>`,
        );
        expect(injectClient('<HEAD lang="en">x', '/c.js')).toBe(`<HEAD lang="en">${tag('/c.js')}x`);
        expect(injectClient('<header>x</header>', '/c.js')).toBe(
            `${tag('/c.js')}<header>x</header>`,
        );
        expect(injectClient('<p>x</p>', '/a&b"c.js')).toBe(`${tag('/a&amp;b&quot;c.js')}<p>x</p>`);
    });

    it('answers HEAD with the headers of GET and no body', async () => {
        const { base } = serve();
        const get = await fetch(`${base}/${PAGE}`);
        await get.text();
        const head = await fetch(`${base}/${PAGE}`, { method: 'HEAD' });
        expect(head.status).toBe(200);
        expect(head.headers.get('content-type')).toBe(get.headers.get('content-type'));
        expect(head.headers.get('cache-control')).toBe('no-store');
        expect(await head.text()).toBe('');
    });

    it('serves every module of the page as JavaScript, following each relative import', async () => {
        const { base } = serve();
        const graph = await moduleGraph(base, `/${PAGE}`);
        const paths = [...graph.keys()].map((url) => new URL(url).pathname).sort();
        expect(paths).toEqual([
            '/@laminar/gen/1.js',
            '/host/ts-browser/dom.js',
            `/${PAGE}`,
            '/host/ts-browser/index.js',
            '/host/ts-browser/laminar_generated/bindings.js',
            '/host/ts-browser/laminar_generated/dev-session.js',
            '/host/ts-browser/laminar_generated/errors.js',
            '/host/ts-browser/laminar_generated/hot-runtime.js',
            '/host/ts-browser/laminar_generated/open-table.js',
            '/host/ts-browser/laminar_generated/program.js',
            '/host/ts-browser/laminar_generated/resource-limits.js',
            '/host/ts-browser/laminar_generated/runtime.js',
            '/host/ts-browser/laminar_generated/scalars.js',
            '/host/ts-browser/laminar_generated/schema/model.js',
            '/host/ts-browser/laminar_generated/structural-hash.js',
            '/host/ts-browser/vdom.js',
            '/host/ts-browser/view.js',
        ]);
        for (const [url, type] of graph)
            if (!url.endsWith('.html')) expect(type).toStartWith('text/javascript');
    });
});

describe('the paths it refuses', () => {
    it('answers 404 for anything that is not in the build, including encoded traversal', async () => {
        const { base } = serve();
        for (const path of [
            '/package.json',
            '/host/ts-browser/missing.js',
            '/..%2f..%2fpackage.json',
            '/%2e%2e/%2e%2e/package.json',
            '/host%2Fts-browser%2Findex.html%00',
            '/%E0%A4%A',
        ]) {
            const response = await fetch(`${base}${path}`);
            expect([path, response.status]).toEqual([path, 404]);
            expect(response.headers.get('cache-control')).toBe('no-store');
        }
    });

    it('answers 405 to anything but GET and HEAD', async () => {
        const { base } = serve();
        const response = await fetch(`${base}/${PAGE}`, { method: 'POST', body: 'x' });
        expect(response.status).toBe(405);
        expect(response.headers.get('allow')).toBe('GET, HEAD');
    });

    it('answers 403 to any Host but its own address, for pages and sockets alike', async () => {
        const { server } = serve();
        expect(await withHost(server.port, 'evil.example')).toBe(403);
        expect(await withHost(server.port, `evil.example:${server.port}`, `/${PAGE}`)).toBe(403);
        expect(await withHost(server.port, `127.0.0.1:${server.port + 1}`)).toBe(403);
        expect(await withHost(server.port, `localhost:${server.port}`)).toBe(302);
        expect(await withHost(server.port, `127.0.0.1:${server.port}`)).toBe(302);
    });

    it('refuses a socket from another origin or with no origin, and accepts its own', async () => {
        const { server } = serve();
        const { port } = server;
        expect(await upgrade(port, { Origin: 'http://evil.example' })).toBe(403);
        expect(await upgrade(port, { Origin: `http://127.0.0.1:${port + 1}` })).toBe(403);
        expect(await upgrade(port, { Origin: `https://127.0.0.1:${port}` })).toBe(403);
        expect(await upgrade(port, {})).toBe(403);
        expect(await upgrade(port, { Origin: `http://127.0.0.1:${port}` })).toBe(101);
        expect(await upgrade(port, { Origin: `http://localhost:${port}` })).toBe(101);
    });
});

describe('the socket', () => {
    it('says hello with the server id, generation and swap key the page was given', async () => {
        const { server, base } = serve();
        const html = await (await fetch(`${base}/${PAGE}`)).text();
        const [, id, generation, swapKey, sessionPath] = html.match(CLIENT)!;
        const socket = socketTo(server.port);
        const hello = await socket.next((m) => m.kind === 'hello', 'hello');
        expect(hello).toEqual({
            kind: 'hello',
            server: id,
            generation: Number(generation),
            swapKey,
        });
        expect(generation).toBe('1');
        expect(swapKey).toBeString();
        // The program's own session says the same.
        expect(decodeURIComponent(sessionPath!)).toBe(
            '/host/ts-browser/laminar_generated/dev-session.js',
        );
        const session = await (await fetch(new URL(decodeURIComponent(sessionPath!), base))).text();
        for (const text of [id, swapKey]) expect(session).toContain(`"${text}"`);
    });

    it('updates each page on an edit of code, and reports a broken edit while the last good build still serves', async () => {
        const { project, server, base, logs } = serve();
        const socket = socketTo(server.port);
        const hello = await socket.next((m) => m.kind === 'hello', 'hello');
        const update = (generation: number) =>
            ({ ...hello, kind: 'update', generation }) as DevMessage;

        project.edit(teaUiMain, '"count: ', '"total: ');
        expect(await socket.next(() => true, 'an update')).toEqual(update(2));
        const page = await (await fetch(`${base}/${PAGE}`)).text();
        expect(page.match(CLIENT)![2]).toBe('2');
        expect(logs.some((line) => /generation 2 in \d+ ms, swapping$/.test(line))).toBe(true);

        project.edit(teaUiMain, 'model.count}', 'model.count + "x"}');
        const error = await socket.next((m) => m.kind === 'error', 'an error');
        expect(error).toMatchObject({ kind: 'error' });
        expect((error as { diagnostics: string }).diagnostics).toContain('main.lm');
        // The page still served is the last good one.
        const still = await (await fetch(`${base}/${PAGE}`)).text();
        expect(still.match(CLIENT)![2]).toBe('2');

        project.edit(teaUiMain, 'model.count + "x"}', 'model.count}');
        expect(await socket.next((m) => m.kind !== 'error', 'an update after the fix')).toEqual(
            update(3),
        );
        const fixed = await (await fetch(`${base}/${PAGE}`)).text();
        expect(fixed.match(CLIENT)![2]).toBe('3');
    });

    it('keeps serving the last build it accepted when a later build is refused', async () => {
        const { project, server, base } = serve(teaUiIn(temporary), {
            // Refuses the third build, whatever it contains.
            verify: (build) => {
                if (build.generation === 3) throw new Error('refused for the test');
            },
        });
        const socket = socketTo(server.port);
        await socket.next((m) => m.kind === 'hello', 'hello');

        project.edit(teaUiMain, '"count: ', '"total: ');
        await socket.next((m) => m.kind === 'update', 'generation 2');
        const session = () =>
            fetch(`${base}/host/ts-browser/laminar_generated/dev-session.js`).then((r) => r.text());
        const accepted = await session();
        expect(accepted).toContain('gen/2.js');

        project.edit(teaUiMain, '"total: ', '"sum: ');
        const refused = await socket.next((m) => m.kind === 'error', 'the refusal');
        expect((refused as { diagnostics: string }).diagnostics).toContain('refused for the test');
        // Generation 3 exists in the session, but the page is still generation 2, and its program
        // is the one that was accepted.
        const page = await (await fetch(`${base}/${PAGE}`)).text();
        expect(page.match(CLIENT)![2]).toBe('2');
        expect(await session()).toBe(accepted);
        expect((await fetch(`${base}/@laminar/gen/3.js`)).status).toBe(404);
        expect(await fetch(`${base}/`, { redirect: 'manual' }).then((r) => r.status)).toBe(302);

        project.edit(teaUiMain, '"sum: ', '"fixed: ');
        expect(
            await socket.next((m) => m.kind !== 'error', 'an update after the fix'),
        ).toMatchObject({ kind: 'update', generation: 4 });
        const fixed = await (await fetch(`${base}/${PAGE}`)).text();
        expect(fixed.match(CLIENT)![2]).toBe('4');
    });

    it('tells a page loaded during a failed first build to wait, and recovers when it builds', async () => {
        const project = teaUiIn(temporary);
        project.edit(teaUiMain, 'model.count}', 'model.count + "x"}');
        const { server, base } = serve(project, { port: 0 });

        const placeholder = await fetch(`${base}/`, { redirect: 'manual' });
        expect(placeholder.status).toBe(200);
        const html = await placeholder.text();
        expect(html.startsWith('<!doctype html>')).toBe(true);
        expect(html.match(CLIENT)![2]).toBe('0');
        expect(html).not.toContain('<head');
        expect(await fetch(`${base}/${PAGE}`).then((r) => r.status)).toBe(404);

        const socket = socketTo(server.port);
        const hello = await socket.next((m) => m.kind === 'hello', 'hello');
        expect(hello).toMatchObject({ kind: 'hello', generation: 0 });
        const error = await socket.next((m) => m.kind === 'error', 'an error');
        expect((error as { diagnostics: string }).diagnostics).toContain('main.lm');

        project.edit(teaUiMain, 'model.count + "x"}', 'model.count}');
        expect(await socket.next((m) => m.kind === 'reload', 'a reload')).toMatchObject({
            kind: 'reload',
        });
        expect(await fetch(`${base}/`, { redirect: 'manual' }).then((r) => r.status)).toBe(302);
    });

    it('reloads each page when the host or a type it holds changes, and says so', async () => {
        const { project, server, logs } = serve();
        const socket = socketTo(server.port);
        // Host-type results arrive too; this test is about what the page is told to do.
        const next = () => socket.next((m) => m.kind !== 'host-types', 'a message');
        const hello = await next();
        const helloNow = () => socketTo(server.port).next((m) => m.kind === 'hello', 'hello');

        project.edit('apps/counter/Model.lm', 'handled: Int = 0,', 'handled: Int = 0, n: Int = 5,');
        // The constructor needs the field, so this and the next edit are one build.
        project.edit(teaUiMain, 'handled: 0}', 'handled: 0, n: 5}');
        project.edit(teaUiMain, 'handled: model.handled + 1}', 'handled: model.handled + 1, n: 5}');
        const types = 'the types that the host sees changed';
        expect(await next()).toEqual({ kind: 'reload', reason: types });
        expect(logs.at(-1)).toMatch(/^generation 2 in \d+ ms, reloading, since the types/);
        const second = await helloNow();
        expect(second).toMatchObject({ kind: 'hello', generation: 2 });
        const key = (message: DevMessage) => (message as { swapKey?: string }).swapKey;
        expect(key(second)).not.toBe(key(hello));

        const dom = 'platform/host/ts-browser/dom.ts';
        const text = project.read(dom);
        const host = 'the host, the page or the platform changed';
        project.write(dom, `${text}\nexport const added = 1;\n`);
        expect(await next()).toEqual({ kind: 'reload', reason: host });
        // A page that missed that message is told of a key that is not its own, from now on.
        project.edit(teaUiMain, '"count: ', '"total: ');
        const update = await next();
        expect(update).toMatchObject({ kind: 'update', generation: 4 });
        expect(key(update)).not.toBe(key(second));
        expect(await helloNow()).toEqual({ ...update, kind: 'hello' } as DevMessage);

        project.edit(PAGE_SOURCE, '<title>Counter', '<title>The counter');
        expect(await next()).toEqual({ kind: 'reload', reason: host });
    });

    it('always reloads a program without generations', async () => {
        const project = new Project(dirname(teaUiIn(temporary).path('hello/x')));
        project.write('hello.lm', 'Console.print("one")\n');
        const { server, base } = serve(project, { port: 0, file: 'hello.lm' });
        const page = await (await fetch(base)).text();
        const [, , generation, swapKey] = page.match(CLIENT)!;
        expect(generation).toBe('1');
        expect(swapKey).toBeUndefined();
        const socket = socketTo(server.port);
        const hello = await socket.next((m) => m.kind === 'hello', 'hello');
        expect(Object.keys(hello).sort()).toEqual(['generation', 'kind', 'server']);
        expect(
            (await fetch(`${base}/host/ts-browser/laminar_generated/dev-session.js`)).status,
        ).toBe(404);
        for (const [from, to] of [
            ['one', 'two'],
            ['two', 'three'],
        ] as const) {
            project.edit('hello.lm', from, to);
            const message = await socket.next(() => true, 'a message');
            expect(message).toMatchObject({ kind: 'reload' });
        }
    });

    it('serves the last eight generations, for a page that is just behind', async () => {
        const project = ledgerIn(temporary);
        project.write('page.html', '<!doctype html>\n<p>ledger</p>\n');
        const page = project.path('page.html');
        const { server, base } = serve(project, { port: 0, file: ledgerMain, page });
        const socket = socketTo(server.port);
        const first = await (await fetch(`${base}/@laminar/gen/1.js`)).text();
        const status = async (n: number) => (await fetch(`${base}/@laminar/gen/${n}.js`)).status;
        let at = ' over $';
        for (let generation = 2; generation <= 9; generation++) {
            if (generation === 9)
                expect(await (await fetch(`${base}/@laminar/gen/1.js`)).text()).toBe(first);
            const next = ` over ${generation} $`;
            project.edit(ledgerMain, at, next);
            at = next;
            await socket.next(
                (m) => m.kind === 'update' && m.generation === generation,
                `generation ${generation}`,
            );
        }
        expect([await status(1), await status(2), await status(9)]).toEqual([404, 200, 200]);
        expect(await status(10)).toBe(404);
        const newest = await fetch(`${base}/@laminar/gen/9.js`);
        expect(newest.headers.get('cache-control')).toBe('no-store');
        expect(newest.headers.get('content-type')).toStartWith('text/javascript');
    });

    it('closes its sockets and stops listening on close', async () => {
        const { server, base } = serve();
        const socket = socketTo(server.port);
        await socket.next((m) => m.kind === 'hello', 'hello');
        const closed = new Promise<void>((resolve) =>
            socket.ws.addEventListener('close', () => resolve()),
        );
        await server.close();
        await closed;
        await expect(fetch(`${base}/`)).rejects.toThrow();
        // The port is free again, so the same one binds.
        const again = Bun.serve({
            hostname: '127.0.0.1',
            port: server.port,
            fetch: () => new Response(''),
        });
        again.stop(true);
    });
});

describe('the port', () => {
    it('takes the one asked for, and a free one for 0', () => {
        const { server } = serve(teaUiIn(temporary), { port: 0 });
        expect(server.port).toBeGreaterThan(0);
    });

    it('is an error when an explicit one is taken', () => {
        const taken = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
        try {
            expect(() => serve(teaUiIn(temporary), { port: taken.port })).toThrow(CompileError);
            expect(() => serve(teaUiIn(temporary), { port: taken.port })).toThrow(/already in use/);
        } finally {
            taken.stop(true);
        }
    });

    it('starts at 5180 when no port is given, and keeps to the next 20 if taken', () => {
        const { server } = serve(teaUiIn(temporary), {});
        expect(server.port).toBeGreaterThanOrEqual(5180);
        expect(server.port).toBeLessThan(5200);
    });
});
