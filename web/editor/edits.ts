/**
 * Edits the language server makes: rename and formatting. The client's own rename applies only
 * unversioned `changes`, which this server does not send, and its formatting replaces the whole
 * document, which loses the caret.
 */
import { LSPPlugin } from '@codemirror/lsp-client';
import type { ChangeSpec, Text } from '@codemirror/state';
import { getDialog, showDialog, type Command, type KeyBinding } from '@codemirror/view';
import type * as lsp from 'vscode-languageserver-protocol';
import { changedRange } from './sync.ts';

const offsetAt = (doc: Text, { line, character }: lsp.Position) =>
    doc.line(line + 1).from + character;

/**
 * The changes a workspace edit makes to `doc`, which is the text of `uri` at `version`; undefined
 * if the edit is about any other file or version.
 */
export function versionedChanges(
    edit: lsp.WorkspaceEdit,
    uri: string,
    version: number,
    doc: Text,
): ChangeSpec[] | undefined {
    if (!edit.documentChanges || edit.changes) return undefined;
    const changes: ChangeSpec[] = [];
    for (const change of edit.documentChanges) {
        if (!('edits' in change)) return undefined;
        if (change.textDocument.uri !== uri || change.textDocument.version !== version)
            return undefined;
        for (const one of change.edits) {
            if (!('newText' in one)) return undefined;
            changes.push({
                from: offsetAt(doc, one.range.start),
                to: offsetAt(doc, one.range.end),
                insert: one.newText,
            });
        }
    }
    return changes;
}

/** Ask about the text as it is now, and apply the answer only if the text is still that. */
async function request<Result>(
    plugin: LSPPlugin,
    method: string,
    params: object,
    apply: (result: Result, doc: Text, version: number) => void,
    failure: string,
): Promise<void> {
    const { client, uri, view } = plugin;
    client.sync();
    const version = client.workspace.getFile(uri)!.version;
    const doc = view.state.doc;
    try {
        const result = await client.request<object, Result | null>(method, params);
        // The editor may show another document by now.
        if (result === null || LSPPlugin.get(view) !== plugin) return;
        if (view.state.doc !== doc) throw new Error('the document changed in the meantime');
        apply(result, doc, version);
    } catch (error) {
        if (LSPPlugin.get(view) === plugin) plugin.reportError(failure, error);
    }
}

function rename(plugin: LSPPlugin, pos: number, newName: string): Promise<void> {
    const { uri, view } = plugin;
    return request<lsp.WorkspaceEdit>(
        plugin,
        'textDocument/rename',
        { textDocument: { uri }, position: plugin.toPosition(pos), newName },
        (edit, doc, version) => {
            const changes = versionedChanges(edit, uri, version, doc);
            if (!changes)
                throw new Error('the answer does not match the open document and version');
            view.dispatch({ changes, userEvent: 'rename' });
        },
        'Rename failed',
    );
}

export const renameSymbol: Command = (view) => {
    const plugin = LSPPlugin.get(view);
    const word = view.state.wordAt(view.state.selection.main.head);
    if (!plugin || !word || !plugin.client.serverCapabilities?.renameProvider) return false;
    const value = view.state.sliceDoc(word.from, word.to);
    const panel = getDialog(view, 'cm-lsp-rename-panel');
    if (panel) {
        const input = panel.dom.querySelector<HTMLInputElement>('[name=name]')!;
        input.value = value;
        input.select();
        return true;
    }
    const doc = view.state.doc;
    const { close, result } = showDialog(view, {
        label: 'New name',
        input: { name: 'name', value },
        focus: true,
        submitLabel: 'Rename',
        class: 'cm-lsp-rename-panel',
    });
    void result.then((form) => {
        // The document was replaced, and the dialog went with it.
        if (LSPPlugin.get(view) !== plugin) return;
        view.dispatch({ effects: close });
        view.focus();
        if (!form || view.state.doc !== doc) return;
        const newName = (form.elements.namedItem('name') as HTMLInputElement).value;
        if (newName !== value) void rename(plugin, word.from, newName);
    });
    return true;
};

export const formatDocument: Command = (view) => {
    const plugin = LSPPlugin.get(view);
    if (!plugin) return false;
    void request<lsp.TextEdit[]>(
        plugin,
        'textDocument/formatting',
        { textDocument: { uri: plugin.uri }, options: { tabSize: 4, insertSpaces: true } },
        ([whole], doc) => {
            // The server answers with one edit of the whole document.
            if (whole)
                view.dispatch({
                    changes: changedRange(doc.toString(), whole.newText),
                    userEvent: 'format',
                });
        },
        'Formatting failed',
    );
    return true;
};

export const editKeymap: readonly KeyBinding[] = [
    { key: 'F2', run: renameSymbol, preventDefault: true },
    { key: 'Shift-Alt-f', run: formatDocument, preventDefault: true },
];
