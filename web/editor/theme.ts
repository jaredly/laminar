import { EditorView } from '@codemirror/view';

/** The frame of the editor. Token colors are the `syntax-*` and `semantic-*` classes of editor.css. */
export const theme = EditorView.theme(
    {
        '&': { height: '100%' },
        '&.cm-focused': { outline: 'none' },
        '&.cm-focused .cm-scroller': { boxShadow: 'inset 2px 0 #83cfb1' },
        '.cm-scroller': {
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            fontSize: '13px',
            lineHeight: '1.75',
        },
        '.cm-content': { padding: '6px 0', caretColor: '#a5e5c8' },
        '.cm-line': { padding: '0 8px' },
        '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#a5e5c8' },
        '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground':
            { background: '#2d4a6b' },
        '.cm-gutters': {
            background: '#0e1621',
            color: '#5b6d84',
            borderRight: '1px solid #1f2a3a',
            fontVariantNumeric: 'tabular-nums',
        },
        '.cm-lineNumbers .cm-gutterElement': { padding: '0 6px 0 8px' },
    },
    { dark: true },
);
