/** The playground editor's extensions, listed rather than taken from `basicSetup`. */
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab, redo } from '@codemirror/commands';
import { indentService, indentUnit } from '@codemirror/language';
import { EditorState, Prec, type Extension } from '@codemirror/state';
import {
    drawSelection,
    dropCursor,
    EditorView,
    highlightSpecialChars,
    keymap,
    lineNumbers,
} from '@codemirror/view';
import { highlighting } from './highlighting.ts';
import { theme } from './theme.ts';

/** There is no syntax tree: a new line keeps its indentation, one deeper after an open bracket. */
const indentation = indentService.of((context, pos) => {
    // Only for a new line: existing lines are left as they are.
    if (context.simulatedBreak === null) return undefined;
    const line = context.state.doc.lineAt(pos);
    const before = line.text.slice(0, pos - line.from);
    const indent = context.countColumn(/^\s*/.exec(before)![0], before.length);
    return /[([{]\s*$/.test(before) ? indent + context.unit : indent;
});

const extensions: Extension = [
    lineNumbers(),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    dropCursor(),
    closeBrackets(),
    EditorState.tabSize.of(4),
    indentUnit.of('    '),
    indentation,
    keymap.of([
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...historyKeymap,
        // `historyKeymap` leaves this one unbound on Windows.
        { key: 'Mod-Shift-z', run: redo, preventDefault: true },
        indentWithTab,
    ]),
    highlighting,
    theme,
    EditorView.contentAttributes.of({ 'aria-label': 'Laminar source code', spellcheck: 'false' }),
];

/** A file shown beside the document: colored, with a caret, and no language features. */
export function createReadOnlyState(doc: string, { onBack }: { onBack: () => void }): EditorState {
    return EditorState.create({
        doc,
        extensions: [
            lineNumbers(),
            highlightSpecialChars(),
            drawSelection(),
            EditorState.readOnly.of(true),
            EditorState.tabSize.of(4),
            keymap.of([
                {
                    key: 'Escape',
                    run: () => {
                        onBack();
                        return true;
                    },
                },
                ...defaultKeymap,
            ]),
            highlighting,
            theme,
            EditorView.contentAttributes.of({
                'aria-label': 'Definition source, read only',
                spellcheck: 'false',
            }),
        ],
    });
}

export function createEditorState(
    doc: string,
    { onRun, extra = [] }: { onRun: (source: string) => void; extra?: Extension },
): EditorState {
    return EditorState.create({
        doc,
        extensions: [
            // Above `defaultKeymap`, where Mod-Enter inserts a line.
            Prec.highest(
                keymap.of([
                    {
                        key: 'Mod-Enter',
                        run: (view) => {
                            onRun(view.state.doc.toString());
                            return true;
                        },
                    },
                ]),
            ),
            extensions,
            extra,
        ],
    });
}
