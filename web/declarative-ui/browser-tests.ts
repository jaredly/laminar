/** Browser-only integration checks. Open /test.html with `bun run ui-editor` running. */
import source from '../../examples/declarative-ui/editor.lm?raw';
import { actionEvent, compileEditor, EditorHost, type Frame } from './runtime.ts';
import { KeyedRenderer } from './dom.ts';

const program = compileEditor(source);
const container = document.querySelector<HTMLElement>('#fixture')!;
const results = document.querySelector<HTMLElement>('#checks')!;
let failures = 0;
let passed = 0;
function assert(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(message);
}
async function check(name: string, test: () => void | Promise<void>) {
    const item = document.createElement('li');
    try {
        await test();
        item.textContent = `PASS ${name}`;
        passed++;
    } catch (error) {
        item.textContent = `FAIL ${name}: ${error}`;
        failures++;
    }
    results.append(item);
}
const pending: { resolve: (ids: string[]) => void; signal: AbortSignal }[] = [];
const scheduled: (() => void)[] = [];
let latest!: Frame;
const renderer = new KeyedRenderer(container, (action, value) =>
    host.send(actionEvent(action, value)),
);
const host = new EditorHost(program, {
    frame: (frame) => {
        latest = frame;
        renderer.render(frame.tree);
    },
    error: (error) => {
        throw error;
    },
    schedule: (callback) => scheduled.push(callback),
    search: (_query, _catalog, signal) =>
        new Promise((resolve) => pending.push({ resolve, signal })),
});
const drain = () => {
    while (scheduled.length) scheduled.shift()!();
};
const input = (id: string) =>
    container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`)!;
const row = (id: string) => container.querySelector<HTMLElement>(`[data-note-id="${id}"]`)!;
function button(label: string) {
    const button = [...container.querySelectorAll('button')].find(
        (node) => node.textContent === label,
    );
    assert(button, `Missing button: ${label}`);
    return button;
}
const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

await check('typing preserves the editor node, focus and selection without new nodes', () => {
    const body = input('note-body');
    const untouched = row('garden');
    const created = renderer.metrics.created;
    body.focus();
    body.value = 'A real editable draft.';
    body.setSelectionRange(7, 7);
    body.dispatchEvent(new InputEvent('input', { bubbles: true }));
    drain();
    assert(input('note-body') === body, 'Body node was replaced');
    assert(document.activeElement === body, 'Input focus was lost');
    assert(body.selectionStart === 7 && body.selectionEnd === 7, 'Caret moved');
    assert(row('garden') === untouched, 'Unrelated row was replaced');
    assert(renderer.metrics.created === created, 'Editing created unrelated DOM nodes');
    assert(latest.events === 1, 'Input did not reach Laminar');
});

await check('keyed reorder moves the same row nodes and preserves the selected editor', () => {
    const before = [...container.querySelectorAll('[data-note-id]')];
    const body = input('note-body');
    button('Reverse order').click();
    drain();
    const after = [...container.querySelectorAll('[data-note-id]')];
    assert(
        after.every((node, index) => node === before[before.length - index - 1]),
        'Row identity changed',
    );
    assert(input('note-body') === body, 'Reorder replaced editor');
    assert(body.value === 'A real editable draft.', 'Draft was lost');
    assert(renderer.metrics.moved > 0, 'No keyed move was recorded');
});

await check('switching keyed editors releases old listeners and restores the draft', () => {
    const body = input('note-body');
    const listeners = renderer.metrics.listeners;
    row('garden').click();
    drain();
    assert(!body.isConnected, 'Old editor is still mounted');
    body.dispatchEvent(new InputEvent('input', { bubbles: true }));
    assert(scheduled.length === 0, 'Detached editor retained its input listener');
    row('welcome').click();
    drain();
    assert(input('note-body').value === 'A real editable draft.', 'Returning lost the draft');
    assert(renderer.metrics.listeners === listeners, 'Switching leaked listeners');
});

await check('composition text survives another commit and is published at composition end', () => {
    const body = input('note-body');
    body.focus();
    body.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    body.value = '日本語の下書き';
    body.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
    assert(scheduled.length === 0, 'Intermediate composition was dispatched');
    host.send(['title', 'welcome', 'Changed during composition']);
    drain();
    assert(body.value === '日本語の下書き', 'Commit overwrote active composition');
    body.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    drain();
    assert(input('note-body').value === '日本語の下書き', 'Composition was not published');
    row('garden').click();
    drain();
    row('welcome').click();
    drain();
    assert(input('note-body').value === '日本語の下書き', 'Laminar did not retain composition');
});

await check('title validation disables save and user markup stays literal', () => {
    host.send(['title', 'welcome', '   ']);
    drain();
    assert(button('Save note').disabled, 'Blank title could be saved');
    assert(
        input('note-title').getAttribute('aria-invalid') === 'true',
        'Validation is not accessible',
    );
    host.send(['title', 'welcome', '<img src=x onerror=alert(1)>']);
    drain();
    assert(!container.querySelector('img'), 'User title became markup');
    assert(!button('Save note').disabled, 'Valid title remains disabled');
    button('Save note').click();
    drain();
    assert(
        row('welcome').textContent?.includes('Saved this session'),
        'Save did not checkpoint draft',
    );
});

await check('search preserves previous rows, then retains the surviving keyed row', async () => {
    const garden = row('garden');
    host.send(['query', 'garden']);
    drain();
    await turn();
    assert(
        container.querySelectorAll('[data-note-id]').length === 4,
        'Pending search cleared old rows',
    );
    pending[0].resolve(['garden']);
    await turn();
    drain();
    assert(container.querySelectorAll('[data-note-id]').length === 1, 'Search did not commit');
    assert(row('garden') === garden, 'Surviving keyed row was remounted');
    assert(input('note-title').value.includes('<img'), 'Filtering discarded selected draft');
});

await check('duplicate keys are rejected before touching the existing DOM', () => {
    const before = container.innerHTML;
    let rejected = false;
    try {
        renderer.render({
            tag: 'div',
            key: 'root',
            attrs: {},
            events: {},
            children: [
                { tag: 'span', key: 'same', attrs: {}, events: {}, children: [] },
                { tag: 'span', key: 'same', attrs: {}, events: {}, children: [] },
            ],
        });
    } catch {
        rejected = true;
    }
    assert(rejected, 'Duplicate keys were accepted');
    assert(container.innerHTML === before, 'Invalid view partially changed DOM');
});

await check(
    'unmount cancels pending work, removes all listeners and ignores late results',
    async () => {
        host.send(['query', 'reading']);
        drain();
        await turn();
        const request = pending[1];
        const body = input('note-body');
        const events = latest.events;
        host.dispose();
        renderer.dispose();
        assert(request.signal.aborted, 'Pending request was not aborted');
        assert(renderer.metrics.listeners === 0, 'Listeners survived disposal');
        assert(container.childNodes.length === 0, 'DOM survived disposal');
        body.dispatchEvent(new InputEvent('input', { bubbles: true }));
        request.resolve(['reading']);
        await turn();
        drain();
        assert(
            latest.events === events && container.childNodes.length === 0,
            'Late event revived the component',
        );
    },
);

document.querySelector('#result')!.textContent = `${passed} passed, ${failures} failed`;
document.title = `${failures ? 'FAIL' : 'PASS'}: Laminar editor browser checks`;
