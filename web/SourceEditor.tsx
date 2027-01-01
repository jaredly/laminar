import React from 'react';
import { EditorView } from '@codemirror/view';
import { setHighlights, type SourceHighlights } from './editor/highlighting.ts';
import { createEditorState } from './editor/setup.ts';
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

        const createState = (doc: string) =>
            createEditorState(doc, {
                onRun: (source) => latest.current.onRun(source),
                extra: EditorView.updateListener.of((update) => {
                    if (
                        !update.docChanged ||
                        update.transactions.every((one) => one.annotation(external))
                    )
                        return;
                    const source = update.state.doc.toString();
                    sync.current.report(source);
                    latest.current.onChange(source);
                }),
            });

        React.useImperativeHandle(ref, () => ({
            focusAt(offset) {
                const editor = view.current;
                if (!editor) return;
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
            const { value, documentKey } = latest.current;
            sync.current = new ValueSync(value);
            shownKey.current = documentKey;
            const editor = new EditorView({
                state: createState(value),
                parent: element.current!,
            });
            view.current = editor;
            return () => {
                editor.destroy();
                view.current = null;
            };
        }, []);

        React.useLayoutEffect(() => {
            const editor = view.current!;
            if (shownKey.current !== props.documentKey) {
                shownKey.current = props.documentKey;
                sync.current = new ValueSync(props.value);
                editor.setState(createState(props.value));
                return;
            }
            const change = sync.current.receive(editor.state.doc, props.value);
            if (change) editor.dispatch(change);
        });

        React.useLayoutEffect(() => {
            view.current!.dispatch({ effects: setHighlights.of(props.highlights) });
        }, [props.highlights]);

        return <div ref={element} className="source-editor" />;
    },
);
