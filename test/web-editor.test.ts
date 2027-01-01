import { describe, expect, it } from 'bun:test';
import { history, insertNewlineAndIndent, redo, undo } from '@codemirror/commands';
import { EditorState, Text, type StateCommand, type TransactionSpec } from '@codemirror/state';
import { highlightSource } from '../src/highlight.ts';
import { highlighting, setHighlights } from '../web/editor/highlighting.ts';
import { highlightedHTML } from '../web/editor/markdown.ts';
import { createEditorState, saveEditorState } from '../web/editor/setup.ts';
import { normalizeLineEndings, replaceDocument, ValueSync } from '../web/editor/sync.ts';

const create = (doc: string) => EditorState.create({ doc, extensions: [history(), highlighting] });

/** Each decorated range as its text and classes. */
function painted(state: EditorState) {
    const out: [string, string][] = [];
    const { decorations } = state.field(highlighting);
    for (const cursor = decorations.iter(); cursor.value; cursor.next())
        out.push([state.sliceDoc(cursor.from, cursor.to), cursor.value.spec.class as string]);
    return out;
}

/** The texts of the ranges that carry the checker's colors. */
const named = (state: EditorState) =>
    painted(state)
        .filter(([, classes]) => classes.includes('semantic-'))
        .map(([text]) => text);

/** A document with the checker's answer about the names written between brackets. */
function marked(text: string) {
    let source = '';
    const highlights = [];
    for (const [index, part] of text.split(/[[\]]/).entries()) {
        if (index % 2)
            highlights.push({
                span: { start: source.length, end: source.length + part.length },
                kind: 'variable' as const,
                modifiers: ['mutable' as const],
                description: part,
            });
        source += part;
    }
    return create(source).update({ effects: setHighlights.of({ source, highlights }) }).state;
}

const apply = (state: EditorState, spec: TransactionSpec) => state.update(spec).state;

function run(state: EditorState, command: StateCommand) {
    let next = state;
    command({ state, dispatch: (transaction) => (next = transaction.state) });
    return next;
}

describe('editor decorations', () => {
    it('colors tokens from the text', () => {
        const source = 'fn f(x: Int) => x // one';
        const spans = highlightSource(source).spans;
        expect(painted(create(source))).toEqual(
            spans.map((span) => [source.slice(span.start, span.end), `syntax-${span.role}`]),
        );
        expect(painted(create(source))[0]).toEqual(['fn', 'syntax-keyword']);
    });

    it("adds the checker's classes to the names it found", () => {
        const state = marked('let [x] = 1');
        expect(painted(state)[1]![1]).toEndWith(' semantic-variable semantic-mutable');
        expect(named(state)).toEqual(['x']);
        expect(named(apply(state, { effects: setHighlights.of(undefined) }))).toEqual([]);
    });

    it('ignores an answer about other text', () => {
        const state = marked('[a] + [b]');
        const stale = { source: 'zz', highlights: [] };
        expect(named(apply(state, { effects: setHighlights.of(stale) }))).toEqual(['a', 'b']);
    });

    const edits: [string, { from: number; to?: number; insert?: string }, string[]][] = [
        ['moves names after inserted text', { from: 0, insert: '// note\n' }, ['foo', 'bar']],
        ['moves names after removed text', { from: 3, to: 6, insert: ' ' }, ['foo', 'bar']],
        ['keeps a name followed by punctuation', { from: 3, insert: '(' }, ['foo', 'bar']],
        ['drops a name extended', { from: 3, insert: 'x' }, ['bar']],
        ['drops a name prefixed', { from: 6, insert: 'x' }, ['foo']],
        ['drops a name changed inside', { from: 1, to: 2, insert: 'a' }, ['bar']],
        ['drops a name in a comment', { from: 0, insert: '// ' }, []],
    ];
    for (const [name, changes, expected] of edits)
        it(name, () => {
            expect(named(apply(marked('[foo] + [bar]'), { changes }))).toEqual(expected);
        });
});

describe("the page's text", () => {
    it('ends lines with a newline only', () => {
        expect(normalizeLineEndings('a\r\nb\rc\n')).toBe('a\nb\nc\n');
    });

    it('is applied as one change to what differs, undoable by itself', () => {
        let state = apply(create('let a = 1\nlet b = 2\n'), {
            changes: { from: 0, insert: '// typed\n' },
            userEvent: 'input.type',
        });
        const typed = state.doc.toString();
        const next = typed.replace('a = 1', 'a  =  1');
        const transaction = state.update(replaceDocument(state.doc, next));
        const changed: number[] = [];
        transaction.changes.iterChangedRanges((from, to) => changed.push(from, to));
        expect(changed[0]).toBeGreaterThan(typed.indexOf('a ='));
        expect(changed[1]).toBeLessThan(typed.indexOf('b ='));
        state = transaction.state;
        expect(state.doc.toString()).toBe(next);
        state = run(state, undo);
        expect(state.doc.toString()).toBe(typed);
        expect(run(state, redo).doc.toString()).toBe(next);
    });

    const doc = (text: string) => Text.of(text.split('\n'));

    it('is not applied when it is what the editor holds', () => {
        expect(new ValueSync('a').receive(doc('a'), 'a')).toBeUndefined();
    });

    it('is applied when the page changed it', () => {
        const sync = new ValueSync('a');
        expect(sync.receive(doc('a'), 'b')).toBeDefined();
    });

    it('does not overwrite an edit made while an earlier report was on its way', () => {
        const sync = new ValueSync('a');
        sync.report('ab');
        sync.report('abc');
        // A render for something else, then the late one with the first report.
        expect(sync.receive(doc('abc'), 'a')).toBeUndefined();
        expect(sync.receive(doc('abc'), 'ab')).toBeUndefined();
        expect(sync.receive(doc('abc'), 'ab')).toBeUndefined();
        expect(sync.receive(doc('abc'), 'abc')).toBeUndefined();
        // The page going back to that text afterwards is a change of its own.
        expect(sync.receive(doc('abc'), 'ab')).toBeDefined();
    });
});

it('restores a file selection and undo history after changing documents', () => {
    const onRun = () => {};
    const edited = createEditorState('first', { onRun }).update({
        changes: { from: 5, insert: ' edit' },
        selection: { anchor: 10, head: 6 },
    }).state;
    const saved = saveEditorState(edited);
    const peer = createEditorState('peer', { onRun });
    expect(run(peer, undo).doc.toString()).toBe('peer');

    const restored = createEditorState(edited.doc.toString(), { onRun, saved });
    expect(restored.selection.eq(edited.selection)).toBe(true);
    expect(run(restored, undo).doc.toString()).toBe('first');
});

describe('a new line', () => {
    const enter = (before: string, after = '') => {
        const state = createEditorState(before + after, { onRun: () => {} }).update({
            selection: { anchor: before.length },
        }).state;
        return run(state, insertNewlineAndIndent).doc.toString();
    };

    it('keeps the indentation', () => {
        expect(enter('    a')).toBe('    a\n    ');
    });

    it('goes one deeper after an open bracket, and splits a pair', () => {
        expect(enter('fn f() {')).toBe('fn f() {\n    ');
        expect(enter('    f(', ')')).toBe('    f(\n        \n    )');
    });
});

describe('code in documentation', () => {
    it('keeps the text, escaped, and colors its tokens', () => {
        const html = highlightedHTML('add :: fn(Int) <a> & Int');
        expect(html).toContain('<span class="syntax-type">Int</span>');
        expect(html).toContain('&lt;');
        expect(html).toContain('&amp;');
        expect(html).not.toContain('<a>');
    });
});
