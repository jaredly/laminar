/** The playground editor's extensions, listed rather than taken from `basicSetup`. */
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import {
    defaultKeymap,
    history,
    historyField,
    historyKeymap,
    indentWithTab,
    redo,
} from '@codemirror/commands';
import { javascript } from '@codemirror/lang-javascript';
import {
    HighlightStyle,
    indentService,
    indentUnit,
    syntaxHighlighting,
} from '@codemirror/language';
import { EditorState, Prec, type Extension } from '@codemirror/state';
import {
    drawSelection,
    dropCursor,
    EditorView,
    highlightSpecialChars,
    keymap,
    lineNumbers,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { highlighting } from './highlighting.ts';
import { theme } from './theme.ts';

// Use the Laminar editor's colors for the TypeScript buffer as well.
const typescriptHighlighting = syntaxHighlighting(
    HighlightStyle.define([
        { tag: tags.keyword, class: 'syntax-keyword' },
        { tag: tags.operator, class: 'syntax-operator' },
        { tag: tags.punctuation, class: 'syntax-punctuation' },
        { tag: tags.number, class: 'syntax-number' },
        { tag: tags.string, class: 'syntax-string' },
        { tag: tags.comment, class: 'syntax-comment' },
        { tag: tags.typeName, class: 'syntax-type' },
    ]),
);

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
    theme,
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

const savedFields = { history: historyField };

export function saveEditorState(state: EditorState): object {
    return state.toJSON(savedFields);
}

export function createEditorState(
    doc: string,
    {
        onRun,
        extra = [],
        readOnly = false,
        saved,
        typescript = false,
    }: {
        onRun: (source: string) => void;
        extra?: Extension;
        readOnly?: boolean;
        saved?: object;
        typescript?: boolean;
    },
): EditorState {
    const config = {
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
            typescript ? [javascript({ typescript: true }), typescriptHighlighting] : highlighting,
            EditorView.contentAttributes.of({
                'aria-label': typescript ? 'TypeScript source code' : 'Laminar source code',
                spellcheck: 'false',
            }),
            EditorState.readOnly.of(readOnly),
            extra,
        ],
    };
    return saved ? EditorState.fromJSON(saved, config, savedFields) : EditorState.create(config);
}
