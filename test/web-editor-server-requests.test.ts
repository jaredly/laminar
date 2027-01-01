// What the playground's page does when the language server asks something of it, and how the
// CodeLens rows move with edits until the server answers again.
import type { LSPClient } from '@codemirror/lsp-client';
import { history, undo } from '@codemirror/commands';
import { EditorState, type Transaction, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, test } from 'bun:test';
import type { WorkspaceEdit } from 'vscode-languageserver-protocol';
import { codeLensRows, setLenses } from '../web/editor/code-lens.ts';
import { answerServerRequest, applyServerEdit } from '../web/editor/server-requests.ts';

const uri = 'laminar://files/playground/main.lm';
const source = 'fn one() { 1 }\nfn two() { 2 }\n';

/** A client with `source` open at version 3. `type` is text not sent to the server yet. */
function editor() {
    let state = EditorState.create({ doc: source, extensions: history() });
    const dispatch = (spec: TransactionSpec | Transaction) => {
        state = 'startState' in spec ? spec.state : state.update(spec).state;
    };
    const view = {
        get state() {
            return state;
        },
        dispatch,
        plugin: () => null,
    } as unknown as EditorView;
    const file = { uri, languageId: 'laminar', version: 3, doc: state.doc, getView: () => view };
    let unsent = false;
    const client = {
        sync() {
            if (unsent) file.version++;
            unsent = false;
            file.doc = state.doc;
        },
        workspace: {
            files: [file],
            getFile: (target: string) => (target === uri ? file : null),
            updateFile: (_: string, spec: TransactionSpec) => dispatch(spec),
        },
    } as unknown as Pick<LSPClient, 'sync' | 'workspace'>;
    return {
        client,
        text: () => state.doc.toString(),
        type(text: string) {
            dispatch({ changes: { from: 0, insert: text } });
            unsent = true;
        },
        undo: () => undo({ state, dispatch }),
    };
}

const insert = (target = uri, version = 3): WorkspaceEdit => {
    const start = { line: 1, character: 0 };
    return {
        documentChanges: [
            {
                textDocument: { uri: target, version },
                edits: [{ range: { start, end: start }, newText: 'two :: () => Int\n' }],
            },
        ],
    };
};

describe('server requests', () => {
    test('applies a current edit as one undo step', () => {
        const page = editor();
        expect(
            answerServerRequest(page.client, {
                jsonrpc: '2.0',
                id: 7,
                method: 'workspace/applyEdit',
                params: { edit: insert() },
            }),
        ).toEqual({ jsonrpc: '2.0', id: 7, result: { applied: true } });
        expect(page.text()).toBe('fn one() { 1 }\ntwo :: () => Int\nfn two() { 2 }\n');
        page.undo();
        expect(page.text()).toBe(source);
    });

    test('refuses a stale edit, an unsent change and another file', () => {
        const page = editor();
        for (const edit of [insert(uri, 2), insert('laminar://files/other.lm'), {}])
            expect(applyServerEdit(page.client, edit)).toEqual({ applied: false });
        expect(page.text()).toBe(source);
        page.type('\n');
        expect(applyServerEdit(page.client, insert())).toEqual({ applied: false });
        expect(page.text()).toBe(`\n${source}`);
    });

    test('rejects an edit to the active buffer when the batch also edits a peer', () => {
        const page = editor();
        const peerUri = 'laminar://files/playground/peer.lm';
        const entryChange = insert().documentChanges!;
        const peerChange = insert(peerUri).documentChanges!;
        expect(
            applyServerEdit(page.client, { documentChanges: [...entryChange, ...peerChange] }),
        ).toEqual({ applied: false });
        expect(
            applyServerEdit(page.client, {
                documentChanges: entryChange,
                changes: { [peerUri]: [] },
            }),
        ).toEqual({ applied: false });
        expect(page.text()).toBe(source);
    });

    test('answers a refresh, and leaves the rest to the client', () => {
        const { client } = editor();
        expect(
            answerServerRequest(client, { id: 1, method: 'workspace/codeLens/refresh' }),
        ).toEqual({ jsonrpc: '2.0', id: 1, result: null });
        expect(answerServerRequest(client, { id: 2, method: 'window/other' })).toBeUndefined();
        expect(answerServerRequest(client, { id: 3, result: null })).toBeUndefined();
        expect(
            answerServerRequest(client, { method: 'workspace/codeLens/refresh' }),
        ).toBeUndefined();
    });
});

describe('CodeLens rows', () => {
    const second = source.indexOf('fn two');
    const state = EditorState.create({ doc: source, extensions: codeLensRows }).update({
        effects: setLenses.of([{ pos: second, title: 'two :: () => Int' }]),
    }).state;
    /** Where the declaration is, and the line its row is above. */
    const after = (spec: TransactionSpec) => {
        const next = state.update(spec).state;
        const { lenses, decorations } = next.field(codeLensRows);
        const rows: number[] = [];
        decorations.between(0, next.doc.length, (from) => void rows.push(from));
        return { lenses: lenses.map(({ pos }) => pos), rows };
    };

    test('stay above their declaration while typing', () => {
        expect(after({})).toEqual({ lenses: [second], rows: [second] });
        expect(after({ changes: { from: 0, insert: '\n' } })).toEqual({
            lenses: [second + 1],
            rows: [second + 1],
        });
        // At the declaration itself: a new line before it, then indentation.
        expect(after({ changes: { from: second, insert: '\n' } }).rows).toEqual([second + 1]);
        expect(after({ changes: { from: second, insert: '  ' } })).toEqual({
            lenses: [second + 2],
            rows: [second],
        });
    });

    test('go with a deleted declaration', () => {
        expect(after({ changes: { from: second, to: source.length } })).toEqual({
            lenses: [],
            rows: [],
        });
    });
});
