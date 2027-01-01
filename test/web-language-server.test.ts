// The playground's language server (`src/lsp/browser.ts`), driven over a real `MessagePort`: the
// built checker worker, connected to by the checker client as the page connects.
import { LSPPlugin } from '@codemirror/lsp-client';
import { ChangeSet, EditorState, Text, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
    BrowserMessageReader,
    BrowserMessageWriter,
    createProtocolConnection,
    type CompletionItem,
    type Hover,
    type InitializeResult,
    type Location,
    type ProtocolConnection,
    type PublishDiagnosticsParams,
    type WorkspaceEdit,
} from 'vscode-languageserver/browser.js';
import type { CodeLens } from 'vscode-languageserver-protocol';
import {
    documentContentMethod,
    exampleMethod,
    type DocumentContentResult,
} from '../src/lsp/browser-protocol.ts';
import { virtualUri } from '../src/language-service/virtual-project.ts';
import { LineIndex } from '../src/language-service/documents.ts';
import { CheckerClient, type CheckerWorkerLike } from '../web/checker-client.ts';
import type { CheckerMessage, CheckerReply } from '../web/checker-protocol.ts';
import { codeLensPlugin } from '../web/editor/code-lens.ts';
import { versionedChanges } from '../web/editor/edits.ts';
import { createEditorLanguage } from '../web/editor/language.ts';

const uri = virtualUri('/playground/main.lm');
const source = [
    '/// Adds two numbers',
    'fn add(first: Int, second: Int) { first + second }',
    'fn main() {',
    '    let total = add(1, 2)',
    '    Console.print("${total}")',
    '}',
    '',
].join('\n');

let bundle: string;
beforeAll(async () => {
    const build = await Bun.build({
        entrypoints: [fileURLToPath(new URL('../web/checker.worker.ts', import.meta.url))],
        target: 'browser',
        format: 'iife',
    });
    if (!build.success) throw new Error('the checker worker bundle failed to build');
    bundle = await build.outputs[0]!.text();
    // The server must run where there is no Node.
    expect(bundle).not.toMatch(/require\(["'](node|bun):/);
}, 60_000);

/** The built worker run in this process. `crash` makes the next request fail it. */
function workers() {
    const state = { spawned: 0, crash: false };
    const client = new CheckerClient(() => {
        state.spawned++;
        let stopped = false;
        const self = {
            onmessage: null as ((event: { data: CheckerMessage }) => void) | null,
            postMessage(reply: CheckerReply) {
                queueMicrotask(() => {
                    if (!stopped) worker.onmessage?.({ data: structuredClone(reply) });
                });
            },
        };
        const worker: CheckerWorkerLike = {
            onmessage: null,
            onerror: null,
            onmessageerror: null,
            postMessage(message) {
                if (message.kind !== 'lsp-connect' && state.crash) {
                    state.crash = false;
                    queueMicrotask(() => worker.onerror?.({ message: 'crashed' }));
                    return;
                }
                self.onmessage?.({ data: message });
            },
            terminate() {
                stopped = true;
            },
        };
        new Function('self', bundle)(self);
        return worker;
    });
    return { client, state };
}

/** A language client on a port, initialized as the playground's is. */
async function connect(port: MessagePort, initializationOptions: unknown = {}) {
    const connection: ProtocolConnection = createProtocolConnection(
        new BrowserMessageReader(port),
        new BrowserMessageWriter(port),
    );
    const reports: PublishDiagnosticsParams[] = [];
    let wake = () => {};
    connection.onNotification('textDocument/publishDiagnostics', (report) => {
        reports.push(report as PublishDiagnosticsParams);
        wake();
    });
    connection.listen();
    const initialized: InitializeResult = await connection.sendRequest('initialize', {
        processId: null,
        rootUri: null,
        initializationOptions,
        capabilities: {
            textDocument: { hover: { contentFormat: ['markdown'] } },
            workspace: { workspaceEdit: { documentChanges: true } },
        },
    });
    await connection.sendNotification('initialized', {});
    return {
        connection,
        initialized,
        async open(target: string, text: string, version = 1) {
            await connection.sendNotification('textDocument/didOpen', {
                textDocument: { uri: target, version, text, languageId: 'laminar' },
            });
        },
        async diagnostics(target: string, version = 1) {
            for (;;) {
                const found = reports.find((r) => r.uri === target && r.version === version);
                if (found) return found.diagnostics;
                await new Promise<void>((resolve) => (wake = resolve));
            }
        },
    };
}

const at = (text: string, offset: number) => ({
    textDocument: { uri },
    position: new LineIndex(text).positionAt(offset),
});

describe('the browser language server', () => {
    const live: CheckerClient[] = [];
    afterAll(() => live.forEach((client) => client.dispose()));

    const start = () => {
        const { client, state } = workers();
        live.push(client);
        const ports: MessagePort[] = [];
        client.onWorker((port) => ports.push(port));
        return { client, state, ports };
    };

    test('serves diagnostics, queries and bundled definitions', async () => {
        const { ports } = start();
        const page = await connect(ports[0]!);
        expect(page.initialized.capabilities.hoverProvider).toBe(true);
        await page.connection.sendNotification(exampleMethod, { uri, example: 'hello' });
        await page.open(uri, source);
        expect(await page.diagnostics(uri)).toEqual([]);

        const hover: Hover = await page.connection.sendRequest(
            'textDocument/hover',
            at(source, source.indexOf('add(1') + 1),
        );
        expect(JSON.stringify(hover.contents)).toContain('Adds two numbers');

        const items: CompletionItem[] = await page.connection.sendRequest(
            'textDocument/completion',
            at(source, source.indexOf('total}') + 2),
        );
        expect(items.map(({ label }) => label)).toContain('total');

        const definition: Location = await page.connection.sendRequest(
            'textDocument/definition',
            at(source, source.indexOf('print(') + 1),
        );
        expect(definition.uri).toBe(virtualUri('/@laminar/default/Console.lm'));
        const content: DocumentContentResult = await page.connection.sendRequest(
            documentContentMethod,
            { uri: definition.uri },
        );
        const line = content!.text.split('\n')[definition.range.start.line]!;
        expect(line.slice(definition.range.start.character)).toStartWith('print');
        for (const other of [uri, virtualUri('/playground/nothing.lm')])
            expect(
                await page.connection.sendRequest(documentContentMethod, { uri: other }),
            ).toBeNull();
        // A document that does not parse has no answer, rather than no lenses.
        await page.connection.sendNotification('textDocument/didChange', {
            textDocument: { uri, version: 2 },
            contentChanges: [{ text: `${source}fn half\n` }],
        });
        expect(
            await page.connection.sendRequest('textDocument/codeLens', { textDocument: { uri } }),
        ).toBeNull();
        page.connection.dispose();
    }, 60_000);

    test('takes the pure setting', async () => {
        const { ports } = start();
        const page = await connect(ports[0]!, { pure: true });
        const cells = readFileSync(
            new URL('../examples/pure/2-little-lens.lm', import.meta.url),
            'utf8',
        );
        await page.open(uri, cells);
        expect(await page.diagnostics(uri)).toEqual([]);
        // The example writes through a lens that only pure syntax leaves writable.
        await page.connection.sendNotification('workspace/didChangeConfiguration', {
            settings: { pure: false },
        });
        await page.connection.sendNotification('textDocument/didChange', {
            textDocument: { uri, version: 2 },
            contentChanges: [{ text: cells }],
        });
        expect((await page.diagnostics(uri, 2)).length).toBeGreaterThan(0);
        page.connection.dispose();
    }, 60_000);

    test('replaces an earlier connection, and reconnects after the worker restarts', async () => {
        const { client, state, ports } = start();
        const first = await connect(ports[0]!);
        await first.open(uri, source);
        await first.diagnostics(uri);

        state.crash = true;
        const failed = await client.inspect({ source, backend: 'reference' });
        expect(failed?.error).toContain('crashed');
        await client.inspect({ source, backend: 'reference' });
        expect(state.spawned).toBe(2);
        expect(ports).toHaveLength(2);
        const second = await connect(ports[1]!);
        await second.open(uri, 'fn main() { missing }\n');
        expect((await second.diagnostics(uri)).length).toBeGreaterThan(0);

        // The same worker, a new client: a fresh server that has no documents yet.
        client.onWorker((port) => ports.push(port));
        const third = await connect(ports[2]!);
        await third.open(uri, source);
        expect(await third.diagnostics(uri)).toEqual([]);
        for (const page of [first, second, third]) page.connection.dispose();
    }, 60_000);

    test("serves the editor's language client, across a restart", async () => {
        const { client: checker, state } = workers();
        live.push(checker);
        const language = createEditorLanguage(checker, { sanitizeHTML: (html) => html });
        const { client } = language;

        // The client needs of a view only its text, its plugin and `dispatch`.
        const dispatched: TransactionSpec[] = [];
        let wake = () => {};
        const plugin = {
            unsyncedChanges: ChangeSet.empty(source.length),
            syncedDoc: Text.of(source.split('\n')),
            fromPosition: (p: { line: number; character: number }) =>
                plugin.syncedDoc.line(p.line + 1).from + p.character,
            clear() {},
        };
        let refreshes = 0;
        const lensRows = { refresh: () => void refreshes++ };
        const view = {
            state: EditorState.create({ doc: source }),
            plugin: (spec: unknown) => (spec === codeLensPlugin ? lensRows : plugin),
            dispatch(spec: TransactionSpec) {
                dispatched.push(spec);
                wake();
            },
        } as unknown as EditorView;
        const report = () => new Promise<void>((resolve) => (wake = resolve));
        expect(LSPPlugin.get(view)).toBe(plugin as unknown as LSPPlugin);

        const shown: [string, string][] = [];
        const viewer = {} as EditorView;
        language.extension({
            path: '/playground/main.lm',
            example: 'hello',
            show: (path, text) => (shown.push([path, text]), viewer),
        });
        // As the editor does: the view is built before the page connects.
        client.workspace.openFile(uri, 'laminar', view);
        const first = report();
        const disconnect = language.connect();
        await first;
        await client.initializing;
        expect(client.serverCapabilities?.renameProvider).toBeTruthy();

        const definition = await client.request<object, Location>(
            'textDocument/definition',
            at(source, source.indexOf('print(') + 1),
        );
        expect(await client.workspace.displayFile(definition.uri)).toBe(viewer);
        expect(shown[0]![0]).toBe('/@laminar/default/Console.lm');
        expect(shown[0]![1]).toContain('print');
        expect(await client.workspace.displayFile(uri)).toBe(view);
        expect(await client.workspace.displayFile(virtualUri('/nothing.lm'))).toBeNull();

        const version = client.workspace.getFile(uri)!.version;
        const edit = await client.request<object, WorkspaceEdit>('textDocument/rename', {
            ...at(source, source.indexOf('total =') + 1),
            newName: 'sum',
        });
        const doc = Text.of(source.split('\n'));
        const changes = versionedChanges(edit, uri, version, doc)!;
        expect(EditorState.create({ doc }).update({ changes }).state.doc.toString()).toBe(
            source.replaceAll('total', 'sum'),
        );
        expect(versionedChanges(edit, uri, version + 1, doc)).toBeUndefined();
        expect(versionedChanges(edit, virtualUri('/other.lm'), version, doc)).toBeUndefined();

        // A lens, its command, and the edit the server asks the page to apply.
        const textDocument = { uri };
        const lenses = await client.request<object, CodeLens[]>('textDocument/codeLens', {
            textDocument,
        });
        const lens = lenses.find(({ command }) => command?.title.startsWith('add ::'))!;
        expect(lens.command!.command).toBe('laminar.insertInferredSignature');
        expect(refreshes).toBeGreaterThan(0);
        dispatched.length = 0;
        expect(
            await client.request<object, boolean>('workspace/executeCommand', {
                command: lens.command!.command,
                arguments: lens.command!.arguments,
            }),
        ).toBe(true);
        const applied = dispatched.find((spec) => spec.changes)!;
        const inserted = EditorState.create({ doc }).update(applied).state.doc.toString();
        expect(inserted).toContain('add :: (Int, Int)');
        expect(inserted.replace(/^add :: .*\n/m, '')).toBe(source);

        state.crash = true;
        await checker.inspect({ source, backend: 'reference' });
        const reopened = report();
        await checker.inspect({ source, backend: 'reference' });
        await reopened;
        expect(state.spawned).toBe(2);
        expect(client.workspace.getFile(uri)!.version).toBeGreaterThan(version);

        client.workspace.closeFile(uri, view);

        const entryPath = '/playground/platforms/tea-ui/apps/counter/main.lm';
        const peerPath = '/playground/platforms/tea-ui/apps/counter/Model.lm';
        const entryUri = virtualUri(entryPath);
        const peerUri = virtualUri(peerPath);
        const entrySource = readFileSync(
            new URL('../examples/platforms/tea-ui/apps/counter/main.lm', import.meta.url),
            'utf8',
        );
        const peerSource = readFileSync(
            new URL('../examples/platforms/tea-ui/apps/counter/Model.lm', import.meta.url),
            'utf8',
        ).replace('count: Int', 'count: String');
        language.setProject({
            example: 'examples/platforms/tea-ui/apps/counter/main.lm',
            entryPath,
            entrySource,
            pure: false,
            overlay: { [peerPath]: peerSource },
        });
        const peerView = { ...view, focus() {} } as EditorView;
        const entryState = EditorState.create({ doc: entrySource });
        const entryPlugin = {
            ...plugin,
            syncedDoc: entryState.doc,
            unsyncedChanges: ChangeSet.empty(entryState.doc.length),
            fromPosition: (p: { line: number; character: number }) =>
                entryState.doc.line(p.line + 1).from + p.character,
        };
        const entryView = {
            ...view,
            state: entryState,
            plugin: (spec: unknown) => (spec === codeLensPlugin ? lensRows : entryPlugin),
        } as EditorView;
        language.extension({
            path: entryPath,
            show: () => viewer,
            openEditable: (path) => (path === peerPath ? peerView : null),
        });
        const opened = report();
        client.workspace.openFile(entryUri, 'laminar', entryView);
        await opened;
        const peerContent = () =>
            client.request<object, DocumentContentResult>(documentContentMethod, { uri: peerUri });
        expect((await peerContent())!.text).toBe(peerSource);
        expect(await client.workspace.displayFile(peerUri)).toBe(peerView);

        state.crash = true;
        await checker.inspect({ source: entrySource, backend: 'reference' });
        const reopenedProject = report();
        await checker.inspect({ source: entrySource, backend: 'reference' });
        await reopenedProject;
        expect(state.spawned).toBe(3);
        expect((await peerContent())!.text).toBe(peerSource);

        client.workspace.closeFile(entryUri, entryView);
        expect(client.workspace.files).toEqual([]);
        disconnect();
    }, 60_000);
});
