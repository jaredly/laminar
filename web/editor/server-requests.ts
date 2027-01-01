/**
 * The requests the server makes of the page. `LSPClient` answers every one with "method not
 * found", so the transport answers these before it sees them.
 */
import type { LSPClient, LSPClientExtension } from '@codemirror/lsp-client';
import { isolateHistory } from '@codemirror/commands';
import type * as lsp from 'vscode-languageserver-protocol';
import { refreshCodeLenses } from './code-lens.ts';
import { versionedChanges } from './edits.ts';

type Client = Pick<LSPClient, 'sync' | 'workspace'>;

/** Apply an edit of an open document as one undo step, unless it is about other text. */
export function applyServerEdit(
    client: Client,
    edit: lsp.WorkspaceEdit,
): lsp.ApplyWorkspaceEditResult {
    // Text not sent yet gets its new version first.
    client.sync();
    const [first] = edit.documentChanges ?? [];
    const file =
        first && 'textDocument' in first
            ? client.workspace.getFile(first.textDocument.uri)
            : undefined;
    const view = file?.getView();
    const changes = file && view && versionedChanges(edit, file.uri, file.version, view.state.doc);
    if (!file || !changes) return { applied: false };
    client.workspace.updateFile(file.uri, {
        changes,
        annotations: isolateHistory.of('full'),
        userEvent: 'input.complete',
    });
    return { applied: true };
}

/** The response to `message`, if it is a request answered here. */
export function answerServerRequest(client: Client, message: object): object | undefined {
    const { id, method, params } = message as Partial<lsp.RequestMessage>;
    if (id === undefined || id === null) return;
    const respond = (result: unknown) => ({ jsonrpc: '2.0', id, result });
    if (method === 'workspace/applyEdit')
        return respond(applyServerEdit(client, (params as lsp.ApplyWorkspaceEditParams).edit));
    if (method === 'workspace/codeLens/refresh') {
        refreshCodeLenses(client);
        return respond(null);
    }
}

/** With these the server offers rename, and lenses that insert their signature. */
export const serverEdits: LSPClientExtension = {
    clientCapabilities: {
        workspace: { applyEdit: true, workspaceEdit: { documentChanges: true } },
    },
};
