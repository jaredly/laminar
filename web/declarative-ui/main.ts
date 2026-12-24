import source from '../../examples/declarative-ui/editor.lm?raw';
import { actionEvent, compileEditor, EditorHost, localSearch, type Frame } from './runtime.ts';
import { KeyedRenderer } from './dom.ts';
import './style.css';

const app = document.querySelector<HTMLElement>('#app')!;
const toggle = document.querySelector<HTMLButtonElement>('#toggle-mount')!;
const errorBox = document.querySelector<HTMLElement>('#host-error')!;
const metrics = document.querySelector<HTMLElement>('#metrics')!;
const failure = document.querySelector<HTMLInputElement>('#fail-search')!;
document.querySelector<HTMLElement>('#source')!.textContent = source;

let host: EditorHost | undefined;
let renderer: KeyedRenderer | undefined;
let latest: Frame | undefined;
let mounts = 0;
let disposals = 0;
let lastDuration = 0;
const program = compileEditor(source);

function showMetrics() {
    metrics.textContent = [
        `Mounts: ${mounts}    Disposals: ${disposals}`,
        `Laminar events: ${latest?.events ?? 0}    View computations: ${latest?.renders ?? 0}`,
        `DOM nodes created: ${renderer?.metrics.created ?? 0}    Removed: ${renderer?.metrics.removed ?? 0}`,
        `DOM changes: ${renderer?.metrics.changed ?? 0}    Moves: ${renderer?.metrics.moved ?? 0}`,
        `Live DOM listeners: ${renderer?.metrics.listeners ?? 0}`,
        `Searches: ${host?.metrics.requests ?? 0}    Cancellations: ${host?.metrics.cancellations ?? 0}`,
        `Pending search: ${host?.metrics.pending ?? false}`,
        `Last event batch: ${(host?.metrics.batchMs ?? 0).toFixed(2)} ms    DOM commit: ${lastDuration.toFixed(2)} ms`,
    ].join('\n');
}

function showError(error: unknown) {
    errorBox.textContent = error instanceof Error ? error.message : String(error);
    errorBox.hidden = false;
    unmount();
}

function mount() {
    errorBox.hidden = true;
    app.replaceChildren();
    latest = undefined;
    mounts++;
    renderer = new KeyedRenderer(app, (action, value) => {
        try {
            host?.send(actionEvent(action, value));
        } catch (error) {
            showError(error);
        }
    });
    try {
        host = new EditorHost(program, {
            frame: (frame) => {
                const start = performance.now();
                renderer!.render(frame.tree);
                lastDuration = performance.now() - start;
                latest = frame;
                showMetrics();
            },
            error: showError,
            metrics: showMetrics,
            schedule: (callback) => {
                requestAnimationFrame(callback);
            },
            search: (query, catalog, signal) => {
                if (failure.checked) {
                    failure.checked = false;
                    return Promise.reject(
                        new Error('Search is unavailable. Your drafts are still here.'),
                    );
                }
                return localSearch(query, catalog, signal);
            },
        });
        toggle.textContent = 'Close notebook';
        showMetrics();
    } catch (error) {
        showError(error);
    }
}

function unmount() {
    const current = host;
    host = undefined;
    try {
        current?.dispose();
    } finally {
        renderer?.dispose();
        disposals++;
        app.replaceChildren();
        const section = document.createElement('section');
        section.className = 'closed';
        const title = document.createElement('h1');
        title.textContent = 'A fresh page, whenever you’re ready.';
        const hint = document.createElement('p');
        hint.textContent = 'Reopen the notebook to start a new session.';
        const open = document.createElement('button');
        open.className = 'button primary';
        open.textContent = 'Open notebook';
        open.onclick = mount;
        section.append(title, hint, open);
        app.append(section);
        toggle.textContent = 'Open notebook';
        showMetrics();
    }
}

toggle.addEventListener('click', () => (host ? unmount() : mount()));
window.addEventListener('pagehide', () => {
    host?.dispose();
    renderer?.dispose();
});
mount();
