// Editor metadata for the Laminar grammar (src/frontend/laminar.cst), read by
// parser-generator/editor/tree-sitter/make.ts. The generator holds none of these facts itself.
import type { EditorMetadata } from '@/parser-generator/editor/tree-sitter/emit.ts';

export const laminarEditor: EditorMetadata = {
    name: 'laminar',
    entry: 'File',
    // `///` starts a documentation line, and `////` is an ordinary comment (see doc-comments.ts).
    docComment: { prefix: '///', notFollowedBy: '/' },
    // Phase 5 declares the conflicts of the full grammar here.
    conflicts: [],
};

export default laminarEditor;
