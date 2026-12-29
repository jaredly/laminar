// The HTTP and WebSocket server of `laminar dev` (docs/done/browser-dev-server.md). It serves the
// files of the session's last good build from memory, injects the page's client, and tells each page
// about every build. The client decides from that whether its page swaps or reloads.
import { readFileSync } from 'node:fs';
import { CompileError } from '../../src/frontend.ts';
import { generationPath } from '../../src/dev/facade.ts';
import { createHostChecker, type HostChecker } from '../../src/dev/host-check.ts';
import { mirrorBuild } from '../../src/dev/mirror.ts';
import type { BuildId, DevMessage } from './protocol.ts';
import type { DevBuild, DevResult, DevSession, ServedFile } from '../../src/dev/session.ts';
import { watch } from '../../src/dev/watch.ts';

export const DEFAULT_PORT = 5180;
/** How many consecutive ports, from the default, an unspecified port may try. */
const PORTS_TRIED = 20;
const HOST = '127.0.0.1';
const CLIENT_PATH = '/@laminar/client.js';
const SOCKET_PATH = '/@laminar/socket';
/** How many generations are served, for a page that asks for one just as the next is built. */
const GENERATIONS_KEPT = 8;

export type DevServerOptions = {
    session: DevSession;
    /** Exactly this port (0 for a free one), or the default and the ports after it if omitted. */
    port?: number;
    /**
     * Checks a good build, and throws to refuse it. Before the server starts, a refused first
     * build stops the start. Later, a refused build is reported to the page as a failure, and the
     * page keeps running what it has.
     */
    verify?(build: DevBuild): void;
    /** A line for the terminal. Defaults to `console.log`. */
    log?(line: string): void;
    /** Whether the host's TypeScript is checked after each accepted build. Defaults to true. */
    checkHosts?: boolean;
    /** Whether an accepted build's declarations are written into the platform package. Defaults to true. */
    mirror?: boolean;
    /** Runs in place of the pinned `tsc`, for tests. */
    tscCommand?: readonly string[];
};

export type DevServer = {
    readonly url: string;
    readonly port: number;
    /** Stops the watcher and the server, and closes every socket. Resolves when the port is free. */
    close(): Promise<void>;
};

type Socket = Bun.ServerWebSocket<undefined>;

const SECURITY_HEADERS = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
};

let clientSource: string | undefined;
/** The client with its types stripped, read once from beside this module. */
function clientScript(): string {
    clientSource ??= new Bun.Transpiler({ loader: 'ts' }).transformSync(
        readFileSync(new URL('./client.ts', import.meta.url), 'utf8'),
    );
    return clientSource;
}

const escapeAttribute = (text: string): string =>
    text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Puts the client script first in a page's head: right after `<head>`, else after the doctype
 * (which keeps the page out of quirks mode), else at the very start.
 */
export function injectClient(html: string, src: string): string {
    const tag = `<script type="module" src="${escapeAttribute(src)}"></script>`;
    const match = /<head(?:\s[^>]*)?>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html);
    if (!match) return tag + html;
    const at = match.index + match[0].length;
    return html.slice(0, at) + tag + html.slice(at);
}

/** The page shown while no build has succeeded: only the client, so the overlay can say why. */
const PLACEHOLDER = '<!doctype html>\n<meta charset="utf-8">\n<title>Laminar dev</title>\n';

const encodePath = (path: string): string => path.split('/').map(encodeURIComponent).join('/');

const isAddressInUse = (error: unknown): boolean =>
    (error as NodeJS.ErrnoException | undefined)?.code === 'EADDRINUSE';

/** Binds the port asked for, or the first free one of the default range. */
function bind(
    options: {
        fetch(request: Request, server: Bun.Server<undefined>): Response | undefined;
        websocket: Bun.WebSocketHandler<undefined>;
    },
    port: number | undefined,
): Bun.Server<undefined> {
    const serve = (at: number) => Bun.serve({ ...options, hostname: HOST, port: at });
    if (port !== undefined) {
        try {
            return serve(port);
        } catch (error) {
            if (isAddressInUse(error))
                throw new CompileError('usage', 'dev/port', `Port ${port} is already in use`);
            throw error;
        }
    }
    for (let at = DEFAULT_PORT; at < DEFAULT_PORT + PORTS_TRIED; at++) {
        try {
            return serve(at);
        } catch (error) {
            if (!isAddressInUse(error)) throw error;
        }
    }
    throw new CompileError(
        'usage',
        'dev/port',
        `Ports ${DEFAULT_PORT} to ${DEFAULT_PORT + PORTS_TRIED - 1} are all in use; pass --port`,
    );
}

/** Why the pages of `previous` cannot swap to `next`, or `undefined` if they can. */
function reloadReason(previous: DevBuild | undefined, next: DevBuild): string | undefined {
    if (!previous) return 'this is the first good build';
    if (next.swapKey === undefined) return 'a program of this platform runs from the start';
    if (next.swapKey === previous.swapKey) return undefined;
    const unknown = next.unswappable ?? previous.unswappable;
    if (unknown) return `it is not known what a page may keep: ${unknown}`;
    if (next.scope === 'all') return 'the host, the page or the platform changed';
    return 'the types that the host sees changed';
}

/**
 * Builds the session once, checks that build, binds a port and starts serving. The first build may
 * fail: the server then serves a page with only the client, which recovers when a build succeeds.
 */
export function startDevServer(options: DevServerOptions): DevServer {
    const { session, log = (line: string) => console.log(line) } = options;
    const sockets = new Set<Socket>();
    /** The diagnostics of the last attempt, if it failed. */
    let failure: string | undefined;
    /**
     * The last build that was accepted, and so the one served. The session's `last` can be a build
     * that `verify` refused, so it is not used for serving.
     */
    let accepted: DevBuild | undefined;
    /** The modules of the last accepted generations by their paths, oldest first. */
    const generations = new Map<string, ServedFile>();
    const accept = (build: DevBuild) => {
        accepted = build;
        const path = generationPath(build.generation).replace(/\.ts$/, '.js');
        const module = build.files.get(path);
        if (module) generations.set(path, module);
        if (generations.size > GENERATIONS_KEPT)
            generations.delete(generations.keys().next().value!);
    };

    /** The result of the last host check, which a page that connects is told. */
    let hostTypes: { generation: number; diagnostics: string | null } | undefined;
    let mirrorFailed = false;
    const checker: HostChecker | undefined =
        options.checkHosts === false
            ? undefined
            : createHostChecker({
                  command: options.tscCommand,
                  log,
                  report(result) {
                      const previous = hostTypes?.diagnostics ?? null;
                      hostTypes = result;
                      if (result.diagnostics !== null) {
                          log(`host types of generation ${result.generation} have errors:`);
                          log(result.diagnostics);
                      } else if (previous !== null)
                          log(`host types of generation ${result.generation}: no errors`);
                      broadcast({ kind: 'host-types', ...result });
                  },
              });

    const first = session.rebuild();
    if (first.ok) {
        // Nothing is bound yet, so a refused first build leaves nothing running.
        options.verify?.(first.build);
        accept(first.build);
        log(`built generation ${first.build.generation}`);
    } else {
        failure = first.diagnostics;
        log('the first build failed; the page shows its diagnostics until a build succeeds');
        log(first.diagnostics);
    }

    /** What the pages are told of the build that is served, and what a page is served with. */
    const current = (): BuildId => ({
        server: session.id,
        generation: accepted?.generation ?? 0,
        swapKey: accepted?.swapKey,
    });
    const clientUrl = () => {
        const { server, generation, swapKey } = current();
        const query = new URLSearchParams({ server, generation: String(generation) });
        if (swapKey !== undefined) query.set('swapKey', swapKey);
        query.set('stateKey', session.stateKey);
        if (accepted?.sessionPath) query.set('session', `/${encodePath(accepted.sessionPath)}`);
        return `${CLIENT_PATH}?${query}`;
    };
    const send = (socket: Socket, message: DevMessage) => socket.send(JSON.stringify(message));
    const broadcast = (message: DevMessage) => {
        for (const socket of sockets) send(socket, message);
    };
    const forbidden = () => new Response('Forbidden', { status: 403, headers: SECURITY_HEADERS });

    /**
     * What follows an accepted build, once the pages have been told of it: its declarations are
     * mirrored into the package, then the host is checked. Neither delays a page.
     */
    const settle = (build: DevBuild): void => {
        if (options.mirror !== false) {
            try {
                mirrorBuild(build);
            } catch (error) {
                if (!mirrorFailed) {
                    mirrorFailed = true;
                    const reason = error instanceof Error ? error.message : String(error);
                    log(`the generated sources are not mirrored into the package: ${reason}`);
                }
            }
        }
        checker?.check(build);
    };

    const serveFile = (
        request: Request,
        status: number,
        body: string | Uint8Array,
        type: string,
    ): Response => {
        const headers = { ...SECURITY_HEADERS, 'Content-Type': type };
        if (request.method === 'HEAD') {
            const length = typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength;
            return new Response(null, {
                status,
                headers: { ...headers, 'Content-Length': `${length}` },
            });
        }
        return new Response(body as BodyInit, { status, headers });
    };

    const fetch = (request: Request, server: Bun.Server<undefined>): Response | undefined => {
        const { port } = server;
        if (![`${HOST}:${port}`, `localhost:${port}`].includes(request.headers.get('host') ?? ''))
            return forbidden();
        if (request.method !== 'GET' && request.method !== 'HEAD')
            return new Response('Method Not Allowed', {
                status: 405,
                headers: { ...SECURITY_HEADERS, Allow: 'GET, HEAD' },
            });
        const url = new URL(request.url);
        if (url.pathname === SOCKET_PATH) {
            const origin = request.headers.get('origin') ?? '';
            if (origin !== `http://${HOST}:${port}` && origin !== `http://localhost:${port}`)
                return forbidden();
            if (server.upgrade(request, { data: undefined })) return undefined;
            return new Response('Expected a WebSocket upgrade', {
                status: 400,
                headers: SECURITY_HEADERS,
            });
        }

        const build = accepted;
        const page = (body: string, type: string) => serveFile(request, 200, body, type);
        const notFound = () => serveFile(request, 404, 'Not Found', 'text/plain;charset=utf-8');
        if (url.pathname === '/') {
            if (!build)
                return page(injectClient(PLACEHOLDER, clientUrl()), 'text/html;charset=utf-8');
            if (!build.page) return notFound();
            return new Response(null, {
                status: 302,
                headers: { ...SECURITY_HEADERS, Location: `/${encodePath(build.page)}` },
            });
        }
        if (url.pathname === CLIENT_PATH)
            return page(clientScript(), 'text/javascript;charset=utf-8');

        // Only the files of the last accepted build and a few generations before it, by the decoded
        // path; nothing is read from disk.
        let key: string;
        try {
            key = decodeURIComponent(url.pathname).slice(1);
        } catch {
            return notFound();
        }
        const file = build?.files.get(key) ?? generations.get(key);
        if (!file) return notFound();
        if (key === build!.page) {
            const html =
                typeof file.body === 'string' ? file.body : new TextDecoder().decode(file.body);
            return page(injectClient(html, clientUrl()), file.type);
        }
        return serveFile(request, 200, file.body, file.type);
    };

    const bound = bind(
        {
            fetch,
            websocket: {
                open(socket) {
                    sockets.add(socket);
                    send(socket, { kind: 'hello', ...current() });
                    if (failure !== undefined)
                        send(socket, { kind: 'error', diagnostics: failure });
                    if (hostTypes !== undefined) send(socket, { kind: 'host-types', ...hostTypes });
                },
                message() {},
                close(socket) {
                    sockets.delete(socket);
                },
            },
        },
        options.port,
    );
    // A TCP server always has a port; `port` is undefined only for unix sockets.
    const port = bound.port!;
    const url = `http://${HOST}:${port}/`;
    log(`serving ${url}`);
    if (first.ok) settle(first.build);

    const onResult = (result: DevResult, milliseconds: number): void => {
        const ms = Math.round(milliseconds);
        if (!result.ok) {
            failure = result.diagnostics;
            log(`build failed in ${ms} ms`);
            log(result.diagnostics);
            broadcast({ kind: 'error', diagnostics: result.diagnostics });
            return;
        }
        let refused: string | undefined;
        try {
            options.verify?.(result.build);
        } catch (error) {
            refused = error instanceof Error ? error.message : String(error);
        }
        if (refused !== undefined) {
            failure = refused;
            log(`generation ${result.build.generation} refused in ${ms} ms`);
            log(refused);
            broadcast({ kind: 'error', diagnostics: refused });
            return;
        }
        const reason = reloadReason(accepted, result.build);
        accept(result.build);
        failure = undefined;
        const outcome = reason === undefined ? 'swapping' : `reloading, since ${reason}`;
        log(`generation ${result.build.generation} in ${ms} ms, ${outcome}`);
        if (reason === undefined) broadcast({ kind: 'update', ...current() });
        else broadcast({ kind: 'reload', reason });
        settle(result.build);
    };
    const watcher = watch(session, { onResult });

    let closing: Promise<void> | undefined;
    return {
        url,
        port,
        close() {
            closing ??= (async () => {
                watcher.close();
                for (const socket of sockets) socket.close(1001);
                sockets.clear();
                await checker?.close();
                await bound.stop(true);
            })();
            return closing;
        },
    };
}
