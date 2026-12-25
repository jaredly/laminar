import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Glob } from 'bun';
import { formatSource } from '../web/format-source.ts';
import { declaredInts } from '../src/frontend/mode.ts';
import { defaultConfig, readFile } from '../parser-generator/lexer.ts';
import { parseSource } from '../src/parse.ts';
import { indexDocComments } from '../src/frontend/doc-comments.ts';

const commentsOf = (source: string) => {
    const comments: string[] = [];
    readFile(source, { ...defaultConfig, onComment: (text) => comments.push(text.trimEnd()) });
    return comments;
};

it('normalizes source using the lexer stringifier', () => {
    expect(formatSource('fn  id(x)   {x}\n id(  2 )')).toBe('fn id(x) {x}\nid(2)\n');
});

it('preserves integer pragmas, inline and trailing comments, and literal escapes', () => {
    const source =
        '// laminar: ints exact\nfn f(x /* value */) {\n// inside\n"hello ${x}\\e" // end\n}\nf(1)\n// tail';
    const formatted = formatSource(source);
    expect(declaredInts(formatted)).toBe('exact');
    for (const text of ['/* value */', '// inside', '// end', '// tail', '"hello ${x}\\e"']) {
        expect(formatted).toContain(text);
    }
    expect(formatSource(formatted)).toBe(formatted);
});

it('retains statement boundaries after multiline block comments', () => {
    const source = '1\n/* retained\ncomment */\n2';
    const formatted = formatSource(source);
    expect(formatted).toContain('comment */\n2');
    expect(formatSource(formatted)).toBe(formatted);
});

it('does not repair invalid source or change empty input', () => {
    expect(() => formatSource('fn f(x) {')).toThrow();
    expect(formatSource('')).toBe('');
    expect(formatSource('  \n')).toBe('  \n');
    expect(formatSource('// only a comment')).toBe('// only a comment\n');
});

it('preserves a complete or unfinished enum match prefix', () => {
    const source = 'match  value   Schema.Descriptor.{BoolKind(_) -> 1;_ -> 0}';
    const formatted = formatSource(source);
    expect(formatted).toBe(
        'match value Schema.Descriptor.{\n    BoolKind(_) -> 1;\n    _ -> 0\n}\n',
    );
    expect(parseSource(formatted).diagnostics).toEqual([]);
    expect(formatSource(formatted)).toBe(formatted);
    expect(formatSource('match  value   Schema.Descriptor.')).toBe(
        'match value Schema.Descriptor.\n',
    );
    expect(() => formatSource('match value Schema.Descriptor.{')).toThrow();
});

it('preserves doc-comment blocks before, between and after declarations', () => {
    const source = [
        '/// The dependency.',
        'import Foo',
        '',
        '/// Decorative, attached to nothing.',
        '',
        '/// The function.',
        'fn f(x: Int): Int { x }',
        '/// Trailing.',
    ].join('\n');
    const formatted = formatSource(source);
    for (const text of [
        '/// The dependency.',
        '/// Decorative, attached to nothing.',
        '/// The function.',
        '/// Trailing.',
    ]) {
        expect(formatted).toContain(text);
    }
    // The blank line that keeps the decorative block ordinary survives formatting.
    expect(formatted).toContain('/// Decorative, attached to nothing.\n\n');
    expect(formatSource(formatted)).toBe(formatted);
});

it('formatting does not change which declarations doc comments attach to', () => {
    const source = [
        '/// Attached to f.',
        'fn f(x: Int): Int { x }',
        '',
        '/// Decorative.',
        '',
        '/// Attached to g.',
        'fn g(y: Int): Int { y }',
    ].join('\n');
    const attach = (text: string) => {
        const doc = indexDocComments(text, parseSource(text));
        return [...doc.byStart.values()].map((block) => block.text).sort();
    };
    const formatted = formatSource(source);
    expect(attach(formatted)).toEqual(attach(source));
    expect(attach(formatted)).toEqual(['Attached to f.', 'Attached to g.']);
});

// The check does not rewrite any file: hand-written layout, such as blank lines between members,
// stays as it is. It only shows that formatting is stable and keeps comments and pragmas.
it('formats every repository example and library module without losing its lexer structure or comments', () => {
    for (const root of ['examples', 'lib']) {
        for (const path of new Glob('**/*.lm').scanSync(root)) {
            const source = readFileSync(`${root}/${path}`, 'utf8');
            const formatted = formatSource(source);
            expect(formatSource(formatted), `${root}/${path}`).toBe(formatted);
            expect(declaredInts(formatted), `${root}/${path}`).toEqual(declaredInts(source));
            expect(commentsOf(formatted), `${root}/${path}`).toEqual(commentsOf(source));
        }
    }
});
