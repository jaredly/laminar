import { expect, test } from 'bun:test';
import { editorNames } from './roles.ts';

/** The captures that Zed lists in docs/src/extensions/languages.md, read 2026-12-23. */
const zed = `attribute boolean comment comment.doc constant constant.builtin constructor embedded
    emphasis emphasis.strong enum function hint keyword label link_text link_uri number operator
    predictive preproc primary property punctuation punctuation.bracket punctuation.delimiter
    punctuation.list_marker punctuation.special string string.escape string.regex string.special
    string.special.symbol tag tag.doctype text.literal title type type.builtin variable
    variable.special variable.parameter variant`.split(/\s+/);

test('every role has a capture name that Zed supports', () => {
    const names = Object.values(editorNames).map(({ capture }) => capture);
    expect(names.filter((name) => !zed.includes(name))).toEqual([]);
    // Two roles with one name could not be told apart, and the highlight parity test reads the
    // roles back from the names.
    expect(new Set(names).size).toBe(names.length);
    expect(editorNames.escape.capture).toBe('string.escape');
    expect(editorNames['doc-comment'].capture).toBe('comment.doc');
});
