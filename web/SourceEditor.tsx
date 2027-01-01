import React from 'react';
import { flushSync } from 'react-dom';
import { EditorView } from '@codemirror/view';
import { setHighlights, type SourceHighlights } from './editor/highlighting.ts';
import type { EditorLanguage } from './editor/language.ts';
import { createEditorState, createReadOnlyState } from './editor/setup.ts';
import { external, ValueSync } from './editor/sync.ts';

export type SourceEditorHandle = {
    /** Focus the editor and put the caret at a source offset, scrolling it into view. */
    focusAt: (offset: number) => void;
};

type Props = {
    /** The text, with `\n` line endings. */
    value: string;
    onChange: (source: string) => void;
    /** Mod-Enter, with the text in the editor, which can be newer than `value`. */
    onRun: (source: string) => void;
    /** Which document this is. Another one starts with its own undo history. */
    documentKey: string;
    /** The language client, and where and as what it opens this document. */
    language: EditorLanguage;
    path: string;
    example?: string;
    pure: boolean;
    /** What the checker last found, with the text it found it in, which may be older. */
    highlights?: SourceHighlights;
};

export const SourceEditor = React.forwardRef<SourceEditorHandle, Props>(
    function SourceEditor(props, ref) {
        const element = React.useRef<HTMLDivElement>(null);
        const view = React.useRef<EditorView>(null);
        const latest = React.useRef(props);
        latest.current = props;
        const sync = React.useRef(new ValueSync(props.value));
        const shownKey = React.useRef(props.documentKey);
        /** The read-only view over the document, for a definition in another file. */
        const viewer = React.useRef<EditorView>(null);
        const viewerElement = React.useRef<HTMLDivElement>(null);
        const [viewedPath, setViewedPath] = React.useState<string>();

        const closeViewer = () => {
            if (!viewer.current) return;
            viewer.current.destroy();
            viewer.current = null;
            setViewedPath(undefined);
        };
        const back = () => {
            // The document is inert until the view over it is gone.
            flushSync(closeViewer);
            view.current?.focus();
        };
        const show = (path: string, text: string) => {
            viewer.current?.destroy();
            // On screen before the caller scrolls to the definition.
            flushSync(() => setViewedPath(path));
            const shown = new EditorView({
                state: createReadOnlyState(text, { onBack: back }),
                parent: viewerElement.current!,
            });
            viewer.current = shown;
            shown.focus();
            return shown;
        };

        const createState = (doc: string) =>
            createEditorState(doc, {
                onRun: (source) => latest.current.onRun(source),
                extra: [
                    EditorView.updateListener.of((update) => {
                        if (
                            !update.docChanged ||
                            update.transactions.every((one) => one.annotation(external))
                        )
                            return;
                        const source = update.state.doc.toString();
                        sync.current.report(source);
                        latest.current.onChange(source);
                    }),
                    latest.current.language.extension({
                        path: latest.current.path,
                        example: latest.current.example,
                        show,
                    }),
                ],
            });

        React.useImperativeHandle(ref, () => ({
            focusAt(offset) {
                const editor = view.current;
                if (!editor) return;
                flushSync(closeViewer);
                const anchor = Math.max(0, Math.min(offset, editor.state.doc.length));
                // The selection first: focusing puts the state's selection in the page.
                editor.dispatch({
                    selection: { anchor },
                    effects: EditorView.scrollIntoView(anchor, { y: 'nearest', yMargin: 22 }),
                });
                editor.focus();
            },
        }));

        // One view stays mounted; its state is replaced for another document.
        React.useLayoutEffect(() => {
            const { value, documentKey, language, pure } = latest.current;
            language.setPure(pure);
            sync.current = new ValueSync(value);
            shownKey.current = documentKey;
            const editor = new EditorView({
                state: createState(value),
                parent: element.current!,
            });
            view.current = editor;
            return () => {
                viewer.current?.destroy();
                viewer.current = null;
                editor.destroy();
                view.current = null;
            };
        }, []);

        // Before the document changes, so that another one is opened under its own syntax.
        React.useLayoutEffect(() => props.language.setPure(props.pure), [props.pure]);

        React.useLayoutEffect(() => {
            const editor = view.current!;
            if (shownKey.current !== props.documentKey) {
                shownKey.current = props.documentKey;
                sync.current = new ValueSync(props.value);
                closeViewer();
                editor.setState(createState(props.value));
                return;
            }
            const change = sync.current.receive(editor.state.doc, props.value);
            if (change) editor.dispatch(change);
        });

        React.useLayoutEffect(() => {
            view.current!.dispatch({ effects: setHighlights.of(props.highlights) });
        }, [props.highlights]);

        return (
            <div className="source-editor">
                <div
                    ref={element}
                    className="source-editor-document"
                    inert={viewedPath !== undefined}
                />
                <div className="source-viewer" hidden={viewedPath === undefined}>
                    <div className="source-viewer-bar">
                        <button type="button" onClick={back}>
                            Back
                        </button>
                        <span>
                            {viewedPath?.replace(/^\/(@laminar\/|playground\/)?/, '')} (read only)
                        </span>
                    </div>
                    <div ref={viewerElement} className="source-viewer-body" />
                </div>
            </div>
        );
    },
);
