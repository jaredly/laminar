import { syntax } from '../src/frontend/laminar-syntax.ts';
import { grammar as strictGrammar } from '../src/frontend/laminar-parser.ts';
import { validateCaptures, laminarCaptures, laminarKeywords } from './highlight-metadata.ts';
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { grammarConfig, readFile } from './lexer.ts';
import { grammar } from './self-lexer.ts';
import { toFile, toHighlightFile } from './toFile.ts';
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
    expect(generated).toContain('../../parser-generator/grammar-lexer.ts');
    expect(generated).toContain('[:');
});

test('generated action-free syntax is reconciled with every strict pattern', () => {
    const source = readFileSync(new URL('../src/frontend/laminar.cst', import.meta.url), 'utf8');
    const parsed = grammar.parse<File>('File', readFile(source, grammarConfig).node);
    if (parsed.type !== 'success') throw new Error('invalid grammar');
    const generated = toHighlightFile(
        parsed.value,
        {
            lib: '../../parser-generator/grammar-lexer.ts',
            metadata: '../../parser-generator/highlight-metadata.ts',
        },
        laminarCaptures,
        laminarKeywords,
    );
    expect(generated).not.toContain('laminar-helpers');
    expect(generated).not.toContain('ast.ts');
    expect(generated).not.toContain('new Grammar');
});

test('every checked-in syntax pattern matches the strict parser table and role metadata is validated', () => {
    expect(syntax.rules).toEqual(
        Object.fromEntries(
            Object.entries(strictGrammar.rules).map(([name, options]) => [
                name,
                options.map((o) => o.pat),
            ]),
        ),
    );
    expect(() => validateCaptures(syntax.rules, syntax.captures)).not.toThrow();
    expect(() =>
        validateCaptures(syntax.rules, [{ rule: 'Missing', bindings: { name: 'type' } }]),
    ).toThrow();
    expect(() =>
        validateCaptures(syntax.rules, [{ rule: 'Linear', bindings: { 'args.missing': 'type' } }]),
    ).toThrow();
    expect(() =>
        validateCaptures(syntax.rules, [{ rule: 'Linear', when: 'missingKeyword', bindings: {} }]),
    ).toThrow();
});
