import { describe, expect, it } from 'bun:test';
import { shiftHighlights } from '../web/shift-highlights.ts';

/** Highlights over the names written between brackets. */
function marked(text: string) {
    let source = '';
    const highlights = [];
    for (const [index, part] of text.split(/[[\]]/).entries()) {
        if (index % 2)
            highlights.push({
                span: { start: source.length, end: source.length + part.length },
                kind: 'variable' as const,
                modifiers: [],
                description: part,
            });
        source += part;
    }
    return { source, highlights };
}

/** The highlights of `before`, carried to the text of `after`, written the same way. */
function shifted(before: string, after: string) {
    const to = marked(after).source;
    const { source, highlights } = shiftHighlights(marked(before), to);
    expect(source).toBe(to);
    let out = source;
    for (const { span } of highlights.toReversed())
        out = `${out.slice(0, span.start)}[${out.slice(span.start, span.end)}]${out.slice(span.end)}`;
    return out;
}

describe('highlights carried across an edit', () => {
    const cases: [string, string, string][] = [
        ['nothing changed', '[a] + [b]', '[a] + [b]'],
        ['text inserted before', '[a] + [b]', '// note\n[a] + [b]'],
        ['text inserted between', '[a] + [b]', '[a] + 1 + [b]'],
        ['text removed between', '[a] + 1 + [b]', '[a] + [b]'],
        ['punctuation typed after a name', '[f]', '[f]('],
        ['punctuation typed before a name', '[f] [x]', '[f] ([x]'],
        ['a name extended', '[foo] [bar]', 'foox [bar]'],
        ['a name prefixed', '[foo] [bar]', '[foo] xbar'],
        ['a name changed inside', '[foo] [bar]', 'fo [bar]'],
        ['two names joined', '[foo] [bar]', 'foobar'],
        ['a repeated character typed', '[x] = [y]', 'xx = [y]'],
        ['a line repeated', '[a]\n[b]', '[a]\na\n[b]'],
        ['everything replaced', '[a] + [b]', '12345'],
        ['a name typed after an emoji', '"😀" [a]', '"😀😀" [a]'],
    ];
    for (const [name, before, expected] of cases)
        it(`handles ${name}`, () => {
            expect(shifted(before, expected.replace(/[[\]]/g, ''))).toBe(expected);
        });
});
