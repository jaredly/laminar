import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { grammarConfig, readFile } from './lexer.ts';
import { grammar } from './self-lexer.ts';
import { toFile } from './toFile.ts';
import type { File } from './grammar-lexer.ts';

test('generates the Laminar parser from its grammar with vector wrappers and quoted actions', () => {
    const source = readFileSync(new URL('../src/frontend/laminar.cst', import.meta.url), 'utf8');
    const parsed = grammar.parse<File>('File', readFile(source, grammarConfig).node);
    expect(parsed.type).toBe('success');
    if (parsed.type !== 'success') throw new Error('Failed to parse the Laminar grammar');
    const generated = toFile(parsed.value, {
        types: './ast.ts',
        lib: '../../parser-generator/grammar-lexer.ts',
    });
    expect(generated).toContain("../../parser-generator/grammar-lexer.ts");
    expect(generated).toContain('[:');
});
