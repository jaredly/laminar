import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Glob } from 'bun';
import { formatSource } from '../web/format-source.ts';
import { declaredMode } from '../src/frontend/mode.ts';
import { defaultConfig, readFile } from '../parser-generator/lexer.ts';

const commentsOf = (source: string) => {
    const comments: string[] = [];
    readFile(source, { ...defaultConfig, onComment: (text) => comments.push(text.trimEnd()) });
    return comments;
};

it('normalizes source using the lexer stringifier', () => {
    expect(formatSource('fn  id(x)   {x}\n id(  2 )')).toBe('fn id(x) {x}\nid(2)\n');
});

it('preserves mode pragmas, inline and trailing comments, and literal escapes', () => {
    const source =
        '// laminar: dual\nfn f(x /* value */) {\n// inside\n"hello ${x}\\e" // end\n}\nf(1)\n// tail';
    const formatted = formatSource(source);
    expect(declaredMode(formatted)).toBe('dual');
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

it('formats every repository example without losing its lexer structure or comments', () => {
    for (const path of new Glob('**/*.lm').scanSync('examples')) {
        const source = readFileSync(`examples/${path}`, 'utf8');
        const formatted = formatSource(source);
        expect(formatSource(formatted)).toBe(formatted);
        expect(declaredMode(formatted)).toEqual(declaredMode(source));
        expect(commentsOf(formatted)).toEqual(commentsOf(source));
    }
});
