/**
 * The editor's colors: lexical ones from the text itself, then what the checker knows about each
 * name (both styled in editor.css). The checker's names are mapped through edits until it answers
 * about the new text.
 */
import { StateEffect, StateField, type ChangeDesc, type Text } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import { highlightSource } from '../../src/highlight.ts';
import type { Highlight } from '../../src/language-service/highlights.ts';

/** Highlights, and the text their spans are offsets into. */
export type SourceHighlights = { source: string; highlights: readonly Highlight[] };

/** What the checker last found. Ignored unless it is about the current text. */
export const setHighlights = StateEffect.define<SourceHighlights | undefined>();

type Name = { from: number; to: number; highlight: Highlight };
type Painted = { names: readonly Name[]; decorations: DecorationSet };

export const highlighting = StateField.define<Painted>({
    create: (state) => paint(state.doc, []),
    update(value, transaction) {
        let { names } = value;
        if (transaction.docChanged) names = mapNames(names, transaction.changes);
        for (const effect of transaction.effects) {
            if (!effect.is(setHighlights)) continue;
            if (!effect.value) names = [];
            else if (effect.value.source === transaction.newDoc.toString())
                names = effect.value.highlights.map((highlight) => ({
                    from: highlight.span.start,
                    to: highlight.span.end,
                    highlight,
                }));
        }
        return names === value.names && !transaction.docChanged
            ? value
            : paint(transaction.newDoc, names);
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

/** Names an edit reached into are dropped; the others move with the text around them. */
function mapNames(names: readonly Name[], changes: ChangeDesc): Name[] {
    const edits: { from: number; to: number }[] = [];
    changes.iterChangedRanges((from, to) => edits.push({ from, to }));
    return names
        .filter((name) => !edits.some((edit) => edit.from < name.to && edit.to > name.from))
        .map((name) => ({
            ...name,
            from: changes.mapPos(name.from, 1),
            to: changes.mapPos(name.to, -1),
        }));
}

function paint(doc: Text, names: readonly Name[]): Painted {
    const byStart = new Map(names.map((name) => [name.from, name]));
    const marks = highlightSource(doc.toString()).spans.map((span) => {
        let classes = `syntax-${span.role}`;
        const name = byStart.get(span.start);
        // An edit may have joined the name to other text, or turned it into a keyword or a
        // comment, since it was checked.
        if (name?.to === span.end && !/^(keyword|string|.*comment)$/.test(span.role))
            classes += ` ${semanticClasses(name.highlight).join(' ')}`;
        return Decoration.mark({ class: classes }).range(span.start, span.end);
    });
    return { names, decorations: Decoration.set(marks) };
}

function semanticClasses({ kind, modifiers }: Highlight): string[] {
    // A function held in a `mut` or lens variable takes its color from that access.
    const plain = !modifiers.includes('mutable') && !modifiers.includes('lens');
    return [
        kind === 'function' && plain ? 'semantic-function' : 'semantic-variable',
        ...modifiers.map((modifier) => `semantic-${modifier}`),
    ];
}
