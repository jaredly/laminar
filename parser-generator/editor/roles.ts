// What each highlight role is called in an editor. This is the only place that knows such names:
// the generators resolve captures to roles and look the names up when they print. The table depends
// on no generator, so another kind of editor grammar (TextMate scopes, say) adds a column.

import type { HighlightRole } from '../highlight-metadata.ts';

export type EditorNames = {
    /**
     * The capture name in a tree-sitter `highlights.scm`, without the `@`. Each is one of the names
     * that Zed lists for themes (https://zed.dev/docs/extensions/languages#syntax-highlighting,
     * read 2026-12-23). A theme that lacks a dotted name uses the part before the dot.
     */
    capture: string;
};

export const editorNames: Readonly<Record<HighlightRole, EditorNames>> = {
    keyword: { capture: 'keyword' },
    operator: { capture: 'operator' },
    punctuation: { capture: 'punctuation' },
    number: { capture: 'number' },
    string: { capture: 'string' },
    escape: { capture: 'string.escape' },
    comment: { capture: 'comment' },
    'doc-comment': { capture: 'comment.doc' },
    identifier: { capture: 'variable' },
    'function-declaration': { capture: 'function' },
    'parameter-declaration': { capture: 'variable.parameter' },
    type: { capture: 'type' },
    field: { capture: 'property' },
};
