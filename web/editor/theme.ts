import { EditorView } from '@codemirror/view';

/** The frame of the editor and of what the language client draws. Token colors are the `syntax-*` and `semantic-*` classes of editor.css. */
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
        // Out of the content's width, so that a long type is cut off rather than scrolled to.
        '.cm-code-lens': {
            contain: 'inline-size',
            display: 'flex',
            gap: '14px',
            height: '18px',
            overflow: 'hidden',
            padding: '0 8px',
            whiteSpace: 'nowrap',
        },
        '.cm-code-lens-indent': { whiteSpace: 'pre', marginRight: '-14px' },
        '.cm-code-lens .cm-code-lens-action, .cm-code-lens .cm-code-lens-label': {
            background: 'none',
            border: 'none',
            borderRadius: '0',
            padding: '0',
            minWidth: '0',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            color: '#7b8ea8',
            font: 'inherit',
            fontSize: '11px',
            lineHeight: '18px',
        },
        '.cm-code-lens button.cm-code-lens-action:hover': {
            background: 'none',
            color: '#a5e5c8',
            textDecoration: 'underline',
        },
        '.cm-tooltip': {
            background: '#162130',
            border: '1px solid #344154',
            borderRadius: '5px',
        },
        '.cm-lsp-hover-tooltip, .cm-lsp-completion-documentation': {
            maxWidth: 'min(34em, 90vw)',
            maxHeight: '16em',
            overflow: 'auto',
            padding: '4px 8px',
            fontSize: '12px',
        },
        '.cm-lsp-documentation pre': { whiteSpace: 'pre-wrap', fontFamily: 'inherit' },
        '.cm-lsp-documentation code': {
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        },
        '.cm-lsp-signature-tooltip': { fontSize: '12px', overflowY: 'auto' },
        '.cm-lsp-active-parameter': { color: '#a5e5c8' },
        '.cm-diagnostic': { fontSize: '12px', whiteSpace: 'pre-wrap' },
        '.cm-panels': { background: '#162130', color: '#dce5ef' },
        '.cm-panels-top': { borderBottom: '1px solid #344154' },
        '.cm-panels-bottom': { borderTop: '1px solid #344154' },
        '.cm-dialog': { fontSize: '12px' },
        '.cm-dialog input': {
            background: '#0e1621',
            color: '#dce5ef',
            border: '1px solid #344154',
            borderRadius: '4px',
            padding: '2px 6px',
        },
        '.cm-dialog button[type=submit]': { padding: '2px 9px', marginLeft: '6px' },
    },
    { dark: true },
);
