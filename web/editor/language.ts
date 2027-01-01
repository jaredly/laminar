/**
 * The editor's language client: one `LSPClient` per page, on the port to the language server of
 * the checker worker, and the extensions a document's editor gets from it.
 */
import {
    findReferencesKeymap,
    hoverTooltips,
    jumpToDefinition,
    jumpToDefinitionKeymap,
    LSPClient,
    LSPPlugin,
    serverCompletion,
    serverDiagnostics,
    signatureHelp,
    Workspace,
    type Transport,
    type WorkspaceFile,
} from '@codemirror/lsp-client';
import type { Extension, Text } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import {
    virtualPath,
    virtualUri,
    type VirtualProject,
} from '../../src/language-service/virtual-project.ts';
import {
    documentContentMethod,
    exampleMethod,
    highlightsMethod,
    projectMethod,
    type DocumentContentParams,
    type DocumentContentResult,
    type ExampleParams,
    type HighlightsParams,
    type ProjectParams,
} from '../../src/lsp/browser-protocol.ts';
import type { CheckerClient } from '../checker-client.ts';
import { codeLenses } from './code-lens.ts';
import { setHighlights } from './highlighting.ts';
import { editKeymap } from './edits.ts';
import { renderDocumentation } from './markdown.ts';
import { answerServerRequest, serverEdits } from './server-requests.ts';

/**
 * Longest a request waits. The first one of a worker waits behind a cold check, and the client
 * must give up by itself: after the checker restarts, requests go to a closed port until the next
 * inspection starts a new worker.
 */
const requestTimeoutMs = 30_000;

/** Show a file that is not the open one, read-only, and return the view showing it. */
export type ShowFile = (path: string, text: string) => EditorView;

export type EditorDocument = {
    /** The absolute virtual path. */
    path: string;
    /** The picker example the document starts as, so its precompiled items can be fetched. */
    example?: string;
    show: ShowFile;
    openEditable?: (path: string) => EditorView | null;
};

export type EditorLanguage = {
    readonly client: LSPClient;
    /** Follow the checker's workers, reopening the document on each. Returns the disconnect. */
    connect(): () => void;
    setProject(project: VirtualProject): void;
    /** What the editor of one document needs, from opening it to closing it. */
    extension(document: EditorDocument): Extension;
};

/**
 * JSON-RPC objects on the port, strings to the client. The server's requests are answered here.
 */
function portTransport(port: MessagePort, client: LSPClient): Transport {
    const handlers = new Set<(message: string) => void>();
    port.onmessage = ({ data }) => {
        // Nothing listens once disconnected.
        if (!handlers.size) return;
        const response = answerServerRequest(client, data);
        if (response) return port.postMessage(response);
        const message = JSON.stringify(data);
        for (const handler of handlers) handler(message);
    };
    return {
        send: (message) => port.postMessage(JSON.parse(message)),
        subscribe: (handler) => void handlers.add(handler),
        unsubscribe: (handler) => void handlers.delete(handler),
    };
}

type OpenFile = WorkspaceFile & { view: EditorView };

/** At most one editor per file, as in the client's own workspace, which is not exported. */
class PlaygroundWorkspace extends Workspace {
    files: OpenFile[] = [];
    /** Versions outlive a file, so that a late report about an earlier opening is not applied. */
    private versions = new Map<string, number>();

    constructor(
        client: LSPClient,
        private readonly documents: ReadonlyMap<string, EditorDocument>,
        private readonly announceProject: () => void,
    ) {
        super(client);
    }

    private nextVersion(uri: string): number {
        const version = (this.versions.get(uri) ?? 0) + 1;
        this.versions.set(uri, version);
        return version;
    }

    syncFiles() {
        const updates: { file: OpenFile; prevDoc: Text; changes: LSPPlugin['unsyncedChanges'] }[] =
            [];
        for (const file of this.files) {
            const plugin = LSPPlugin.get(file.view);
            if (!plugin || plugin.unsyncedChanges.empty) continue;
            updates.push({ file, prevDoc: file.doc, changes: plugin.unsyncedChanges });
            file.doc = file.view.state.doc;
            file.version = this.nextVersion(file.uri);
            plugin.clear();
        }
        return updates;
    }

    private announce(file: OpenFile): void {
        // Before `didOpen`, or the first analysis runs cold.
        this.client.notification<ExampleParams>(exampleMethod, {
            uri: file.uri,
            example: this.documents.get(file.uri)?.example,
        });
        this.client.didOpen(file);
    }

    openFile(uri: string, languageId: string, view: EditorView): void {
        if (this.getFile(uri)) throw new Error(`${uri} is already open`);
        const file: OpenFile = {
            uri,
            languageId,
            version: this.nextVersion(uri),
            doc: view.state.doc,
            view,
            getView: () => view,
        };
        this.files.push(file);
        this.announce(file);
    }

    closeFile(uri: string, view: EditorView): void {
        const file = this.files.find((one) => one.uri === uri && one.view === view);
        if (!file) return;
        this.files = this.files.filter((one) => one !== file);
        this.client.didClose(uri);
    }

    /** A new server has nothing open: send it the text as it is now. */
    override connected(): void {
        this.announceProject();
        for (const file of this.files) {
            LSPPlugin.get(file.view)?.clear();
            file.doc = file.view.state.doc;
            file.version = this.nextVersion(file.uri);
            this.announce(file);
        }
    }

    /** Where a definition outside the open document goes: a read-only view, if it has text. */
    override async displayFile(uri: string): Promise<EditorView | null> {
        const open = this.getFile(uri);
        if (open) return open.getView();
        const path = virtualPath(uri);
        const from = this.files[0];
        if (path === undefined || !from) return null;
        const document = this.documents.get(from.uri)!;
        const editor = document.openEditable?.(path);
        if (editor) {
            editor.focus();
            return editor;
        }
        const content = await this.client.request<DocumentContentParams, DocumentContentResult>(
            documentContentMethod,
            { uri },
        );
        // The document may have been switched while the text was on its way.
        if (!content || !this.files.includes(from)) return null;
        return document.show(path, content.text);
    }
}

/** Mod-click goes to the definition, as F12 does. */
const modClick = EditorView.domEventHandlers({
    click(event, view) {
        const mac = /Mac|iP(hone|ad|od)/.test(navigator.platform);
        const [mod, other] = mac ? [event.metaKey, event.ctrlKey] : [event.ctrlKey, event.metaKey];
        if (event.button !== 0 || !mod || other || event.altKey || event.shiftKey) return false;
        // A drag made a selection; that is not a click.
        if (!view.state.selection.main.empty) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos === null) return false;
        view.dispatch({ selection: { anchor: pos } });
        return jumpToDefinition(view);
    },
});

export function createEditorLanguage(
    checker: Pick<CheckerClient, 'onWorker'>,
    {
        pure = false,
        sanitizeHTML = renderDocumentation,
    }: { pure?: boolean; sanitizeHTML?: (html: string) => string } = {},
): EditorLanguage {
    const documents = new Map<string, EditorDocument>();
    let project: VirtualProject | undefined;
    const announceProject = () => {
        if (project) client.notification<ProjectParams>(projectMethod, { project });
    };
    const client = new LSPClient({
        initializationOptions: { pure },
        timeout: requestTimeoutMs,
        sanitizeHTML,
        workspace: (client) => new PlaygroundWorkspace(client, documents, announceProject),
        notificationHandlers: {
            [highlightsMethod](client, { uri, version, source, highlights }: HighlightsParams) {
                const file = client.workspace.getFile(uri);
                if (file?.version === version) {
                    const view = file.getView();
                    if (view?.state.doc.toString() === source)
                        view.dispatch({ effects: setHighlights.of({ source, highlights }) });
                }
                return true;
            },
        },
        extensions: [
            serverEdits,
            codeLenses(),
            serverDiagnostics(),
            serverCompletion({ override: true }),
            hoverTooltips(),
            signatureHelp(),
            keymap.of([...jumpToDefinitionKeymap, ...findReferencesKeymap, ...editKeymap]),
            modClick,
        ],
    });

    return {
        client,
        connect() {
            const unsubscribe = checker.onWorker((port) => {
                client.disconnect();
                client.connect(portTransport(port, client));
                client.initializing.catch((error) =>
                    console.error('The language server did not start', error),
                );
            });
            return () => {
                unsubscribe();
                client.disconnect();
            };
        },
        setProject(next) {
            if (project === next) return;
            project = next;
            client.sync();
            announceProject();
        },
        extension(document) {
            const uri = virtualUri(document.path);
            documents.set(uri, document);
            return client.plugin(uri, 'laminar');
        },
    };
}
