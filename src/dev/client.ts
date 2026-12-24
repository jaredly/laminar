// The script `laminar dev` injects into every served page (docs/plans/browser-dev-server.md). It
// swaps in each new build that the page can run, and reloads the page for any other. It is served
// stripped of types: its static imports are types only, and what it runs it imports by URL.
import type { DevSession } from './hot-runtime.ts';
import type { BuildId, DevMessage } from './protocol.ts';

const query = new URL(import.meta.url).searchParams;
/** The build that the page's HTML came from. The rest of the page may be of a later one. */
const served: BuildId = {
    server: query.get('server') ?? '',
    generation: Number(query.get('generation')),
    swapKey: query.get('swapKey') ?? undefined,
};

/** Where the state of this application is kept across a reload (`DevSession.stateKey`). */
const stateKey = query.get('stateKey') ?? '';

const RELOAD_RECORD = 'laminar-dev-reloads';
const RELOAD_WINDOW_MS = 10_000;
const RELOAD_LIMIT = 4;
const BACKOFF_START_MS = 250;
const BACKOFF_MAX_MS = 2000;

/**
 * Whether this page may reload now. A page that reloads again and again without seeing its own
 * server's generation (a broken server, or a page the server keeps sending) stops after a few
 * reloads, and the overlay says so. A page that matches clears the record (`settled`).
 */
function mayReload(): boolean {
    try {
        const now = Date.now();
        const stored: unknown = JSON.parse(sessionStorage.getItem(RELOAD_RECORD) ?? '[]');
        const recent = (Array.isArray(stored) ? stored : []).filter(
            (time): time is number => typeof time === 'number' && now - time < RELOAD_WINDOW_MS,
        );
        const allowed = recent.length < RELOAD_LIMIT;
        if (allowed) recent.push(now);
        sessionStorage.setItem(RELOAD_RECORD, JSON.stringify(recent));
        return allowed;
    } catch {
        return true;
    }
}

function settled(): void {
    try {
        sessionStorage.removeItem(RELOAD_RECORD);
    } catch {
        // Storage may be unavailable; the record is then never kept.
    }
}

let overlay: HTMLElement | undefined;

function hideOverlay(): void {
    overlay?.remove();
    overlay = undefined;
    window.removeEventListener('keydown', onKey);
}

function onKey(event: KeyboardEvent): void {
    if (event.key === 'Escape') hideOverlay();
}

/** Shows `text` in a fixed element with a shadow root. Only `textContent` ever receives text. */
function showOverlay(text: string): void {
    hideOverlay();
    const host = document.createElement('div');
    host.setAttribute('data-laminar-dev', 'overlay');
    const root = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
        :host { position: fixed; left: 0; right: 0; bottom: 0; max-height: 50vh; z-index: 2147483647; }
        .scrim { box-sizing: border-box; height: 100%; overflow: auto; padding: 1.25rem 1.5rem;
            background: rgba(20, 20, 24, 0.92); color: #f4f4f5;
            font: 14px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
        h1 { margin: 0 0 1rem; font: 600 18px/1.2 system-ui, sans-serif; color: #fca5a5; }
        pre { margin: 0 0 1.5rem; white-space: pre-wrap; word-break: break-word; }
        button { font: inherit; padding: 0.4rem 0.9rem; border-radius: 4px; border: 1px solid #71717a;
            background: #27272a; color: inherit; cursor: pointer; }
    `;
    const scrim = document.createElement('div');
    scrim.className = 'scrim';
    const heading = document.createElement('h1');
    heading.textContent = 'Laminar dev: the last change did not build';
    const body = document.createElement('pre');
    body.textContent = text;
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.textContent = 'Dismiss (Esc)';
    dismiss.addEventListener('click', hideOverlay);
    scrim.append(heading, body, dismiss);
    root.append(style, scrim);

    (document.body ?? document.documentElement).append(host);
    overlay = host;
    window.addEventListener('keydown', onKey);
}

const report = (what: string, error: unknown) => console.error(`[laminar dev] ${what}`, error);

let session: DevSession | undefined;
/**
 * Resolves when `session` is set, or stays unset: a program without a swap key has none. The host's
 * own import of this URL gives it the same module, whichever of the two is first.
 */
const loaded: Promise<void> = (async () => {
    if (served.swapKey === undefined) return;
    try {
        const url = new URL('/laminar_generated/dev-session.js', location.href).href;
        session = ((await import(url)) as { session: DevSession }).session;
    } catch (error) {
        report('The program did not load.', error);
    }
})();

/**
 * Leaves what the host saved for the page that the reload opens. Only a reload that this client makes
 * does this, so the person's own reload starts fresh. A save that throws is reported, and a text that
 * storage cannot keep is too: either way the reload goes ahead.
 */
function keepState(): void {
    if (!session) return;
    const saved = session.save();
    if ('error' in saved) {
        report('The host failed to save its state.', saved.error);
        return;
    }
    if (saved.text === undefined) return;
    try {
        sessionStorage.setItem(stateKey, saved.text);
    } catch (error) {
        report('The state could not be kept across the reload.', error);
    }
}

function reloadPage(): void {
    hideOverlay();
    if (mayReload()) {
        keepState();
        location.reload();
    } else
        showOverlay(
            'Laminar dev stopped reloading this page: it reloaded several times in a row without ' +
                'reaching the server. Check the terminal, then reload the page by hand.',
        );
}

/** The newest build announced and not yet looked at. */
let wanted: BuildId | undefined;
/** Whether the last attempt of the server failed, so that the overlay is to stay. */
let broken = false;
let advancing = false;

/** Whether the page can run `build` without a reload. */
function canRun(build: BuildId): boolean {
    if (build.server !== served.server) return false;
    if (!session) return build.generation === served.generation;
    // The host's modules may be as old as the HTML, and its values are the session's.
    return [served, session].every(
        ({ server, swapKey }) => server === build.server && swapKey === build.swapKey,
    );
}

/** Makes `build` run, and says whether it does. False too if a newer one overtook it. */
async function run(build: BuildId): Promise<boolean> {
    if (!canRun(build)) return false;
    // The session knows what runs, which may be newer than the HTML.
    if (!session || build.generation <= session.generation) return true;
    let module;
    try {
        module = await import(new URL(`/@laminar/gen/${build.generation}.js`, location.href).href);
    } catch (error) {
        // The server keeps only the last few, so it may be too old by now.
        if (!wanted) report(`Generation ${build.generation} did not load.`, error);
        return false;
    }
    if (wanted) return false;
    const result = session.swap(build.generation, module);
    if (result.kind === 'failed') {
        report(`Generation ${build.generation} did not start.`, result.error);
        return false;
    }
    const errors = result.kind === 'swapped' ? result.listenerErrors : [];
    for (const error of errors) report('A listener of hot.onSwap failed.', error);
    return errors.length === 0;
}

/** Brings the page to the newest build, one at a time. */
async function advance(): Promise<void> {
    if (advancing) return;
    advancing = true;
    await loaded;
    while (wanted) {
        const build = wanted;
        wanted = undefined;
        if (await run(build)) {
            settled();
            if (!broken) hideOverlay();
        } else if (!wanted) reloadPage();
    }
    advancing = false;
}

function receive(message: DevMessage): void {
    switch (message.kind) {
        case 'hello':
        case 'update':
            broken = false;
            wanted = message;
            void advance();
            return;
        case 'reload':
            reloadPage();
            return;
        case 'error':
            broken = true;
            showOverlay(message.diagnostics);
            return;
    }
}

let delay = BACKOFF_START_MS;

function connect(): void {
    const socket = new WebSocket(`ws://${location.host}/@laminar/socket`);
    socket.addEventListener('open', () => {
        delay = BACKOFF_START_MS;
    });
    socket.addEventListener('message', (event: MessageEvent) => {
        receive(JSON.parse(String(event.data)) as DevMessage);
    });
    socket.addEventListener('close', () => {
        // The server may be restarting. Its next `hello` says whether this page is still current.
        setTimeout(connect, delay);
        delay = Math.min(delay * 2, BACKOFF_MAX_MS);
    });
}

connect();
