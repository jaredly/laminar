import React from 'react';
import { flushSync } from 'react-dom';
import { EditorView } from '@codemirror/view';
import { setHighlights, type SourceHighlights } from './editor/highlighting.ts';
import type { VirtualProject } from '../src/language-service/virtual-project.ts';
import type { EditorLanguage } from './editor/language.ts';
import { createEditorState, createReadOnlyState, saveEditorState } from './editor/setup.ts';
import { external, ValueSync } from './editor/sync.ts';

export type SourceEditorHandle = {
    /** Focus the editor and put the caret at a source offset, scrolling it into view. */
    focusAt: (offset: number) => void;
    focus: () => void;
    buffer: () => { path: string; source: string } | undefined;
    view: () => EditorView | null;
};

type Props = {
    /** The text, with `\n` line endings. */
    value: string;
    onChange: (path: string, source: string) => void;
    /** Mod-Enter, with the text in the editor, which can be newer than `value`. */
    onRun: (source: string) => void;
    /** A new project session starts with fresh undo history. */
    projectSession: number;
    readOnly?: boolean;
    openEditable?: (path: string) => EditorView | null;
    /** The language client, and where and as what it opens this document. */
    language: EditorLanguage;
    path: string;
    project: VirtualProject;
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
        const shownPath = React.useRef(props.path);
        const shownSession = React.useRef(props.projectSession);
        const states = React.useRef(new Map<string, { text: string; state: object }>());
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

        const createState = (doc: string) => {
            const { path, readOnly } = latest.current;
            const saved = states.current.get(path);
            return createEditorState(doc, {
                saved: saved?.text === doc ? saved.state : undefined,
                readOnly,
                typescript: path.endsWith('.ts'),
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
                        latest.current.onChange(path, source);
                    }),
                    readOnly || path.endsWith('.ts')
                        ? []
                        : latest.current.language.extension({
                              path,
                              example: latest.current.project.example,
                              show,
                              openEditable: (target) =>
                                  latest.current.openEditable?.(target) ?? null,
                          }),
                ],
            });
        };

        React.useImperativeHandle(ref, () => ({
            buffer: () => {
                const source = view.current?.state.doc.toString();
                return source === undefined ? undefined : { path: shownPath.current, source };
            },
            focus() {
                if (viewer.current) flushSync(closeViewer);
                view.current?.focus();
            },
            view: () => view.current,
            focusAt(offset) {
                const editor = view.current;
                if (!editor) return;
                if (viewer.current) flushSync(closeViewer);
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
            const { value, language, project } = latest.current;
            language.setProject(project);
            sync.current = new ValueSync(value);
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

        // Before opening the new file, send the snapshot that includes the previous buffer.
        React.useLayoutEffect(
            () => props.language.setProject(props.project),
            [props.language, props.project],
        );

        React.useLayoutEffect(() => {
            const editor = view.current!;
            if (shownSession.current !== props.projectSession || shownPath.current !== props.path) {
                if (shownSession.current !== props.projectSession) states.current.clear();
                else
                    states.current.set(shownPath.current, {
                        text: editor.state.doc.toString(),
                        state: saveEditorState(editor.state),
                    });
                shownSession.current = props.projectSession;
                shownPath.current = props.path;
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
        }, [props.highlights, props.path, props.projectSession]);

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
