// The script `laminar dev` injects into every served page (docs/plans/browser-dev-server.md,
// phase 3). It is served stripped of types, so it imports nothing at run time: its only import is
// the message type. The server id and generation of the page come from its own URL.
import type { DevMessage } from './protocol.ts';

const self = new URL(import.meta.url);
const server = self.searchParams.get('server') ?? '';
const generation = Number(self.searchParams.get('generation'));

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

function reloadPage(): void {
    hideOverlay();
    if (mayReload()) location.reload();
    else
        showOverlay(
            'Laminar dev stopped reloading this page: it reloaded several times in a row without ' +
                'reaching the server. Check the terminal, then reload the page by hand.',
        );
}

function receive(message: DevMessage): void {
    switch (message.kind) {
        case 'hello':
        case 'update':
            // A different server (restarted) or generation (an edit made while loading, or while
            // the socket was down) means this page is out of date.
            if (message.server !== server || message.generation !== generation) reloadPage();
            else settled();
            return;
        case 'reload':
            reloadPage();
            return;
        case 'error':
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
