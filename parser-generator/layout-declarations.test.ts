import { expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grammar as self } from './self-lexer.ts';
import {
    Grammar,
    type File,
    LayoutDeclarationError,
    resolveLayoutMetadata,
    option,
    b,
} from './grammar-lexer.ts';
import { grammarConfig, readFile } from './lexer.ts';
import { toFile, toHighlightFile, toSyntax } from './toFile.ts';
import { defaultLayout } from './layout.ts';

const parse = (text: string): File => {
    const result = self.parse<File>('File', readFile(text, grammarConfig).node);
    if (result.type === 'failure') throw new Error(JSON.stringify(result.failure));
    return result.value;
};
const declarations = `@layout statement = "\\n" < " " < ":"
@layout loose = "\\n" < ":" < (" " | "")`;
const source = `@config {defaultLayout: statement}
Field:Id @layout(loose) {
    value:id -> value
}
Plain:Id { value:id -> value }
${declarations}`;

it('resolves forward declarations, the default, an override and canonical aliases', () => {
    const file = parse(source);
    const metadata = resolveLayoutMetadata(file);
    expect(metadata.defaultLayout).toBe('statement');
    expect(metadata.ruleLayouts).toEqual({ Field: 'loose' });
    expect(metadata.layouts?.loose).toEqual(['\n', ':', [' ', '']]);
    const rule = file.find((item) => item.type === 'rule');
    expect(rule).toMatchObject({
        rule: { name: { ann: { text: 'Id' } }, layout: { text: 'loose' } },
    });
});

it('round-trips executable, action-free and DSL layout metadata', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'layout-declarations-'));
    const lib = join(import.meta.dir, 'grammar-lexer.ts');
    try {
        const file = parse(source);
        writeFileSync(join(directory, 'grammar.ts'), toFile(file, { lib, types: lib }));
        writeFileSync(
            join(directory, 'syntax.ts'),
            toHighlightFile(
                file,
                { lib, metadata: join(import.meta.dir, 'highlight-metadata.ts') },
                [],
                [],
            ),
        );
        const { grammar } = (await import(join(directory, 'grammar.ts'))) as { grammar: Grammar };
        const { syntax } = await import(join(directory, 'syntax.ts'));
        expect(grammar.defaultLayout).toEqual(grammar.layouts.statement);
        expect(grammar.layouts.statement.classes).toEqual([['\n'], [' '], [':'], ['']]);
        expect(grammar.layoutForRule('Field').canonical['']).toBe(' ');
        expect(grammar.layoutForRule('Plain')).toBe(grammar.defaultLayout);
        expect(syntax).toMatchObject(resolveLayoutMetadata(file));
        expect(
            Object.values(syntax.rules)
                .flat()
                .every((pat: any) => !('res' in pat)),
        ).toBe(true);
        expect(resolveLayoutMetadata(parse(toSyntax(grammar)))).toEqual(
            resolveLayoutMetadata(file),
        );
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

it('keeps existing programmatic callers and validates optional rule options', () => {
    const grammar = new Grammar();
    grammar.add('Old', [option(b('value', 'id'))]);
    expect(grammar.layoutForRule('Old')).toBe(defaultLayout);
    expect(() => grammar.add('Bad', [], { layout: 'missing' })).toThrow('unknown layout');
    expect(() => new Grammar({ defaultLayout: 'missing' })).toThrow('unknown default');
    const configured = new Grammar({}, { loose: ['\n', ':', [' ', '']] });
    configured.addRaw('Raw', [], { layout: 'loose' });
    expect(configured.layoutForRule('Raw')).toBe(configured.layouts.loose);
});

for (const [label, text, error] of [
    [
        'duplicate names',
        `${declarations}\n@layout loose = "\\n" < " " < ":"`,
        'duplicate layout name',
    ],
    ['duplicate separators', '@layout bad = "\\n" < " " < ":" < " "', 'duplicate layout separator'],
    [
        'unsupported punctuation',
        '@layout bad = "\\n" < " " < ":" < ","',
        'unsupported layout separator',
    ],
    [
        'unsupported wrapper',
        '@layout bad = "\\n" < " " < ":" < "{"',
        'unsupported layout separator',
    ],
    ['missing separator', '@layout bad = "\\n" < " "', 'missing layout separator'],
    ['singleton alias', '@layout bad = "\\n" < ":" < (" ")', 'at least two'],
    ['empty alias', '@layout bad = "\\n" < ":" < ()', 'malformed layout'],
    ['trailing alias', '@layout bad = "\\n" < ":" < (" " |)', 'malformed layout'],
    ['missing order operand', '@layout bad = "\\n" <', 'malformed layout'],
    ['unknown default', '@config {defaultLayout: absent}', 'unknown default'],
    ['invalid default', '@config {defaultLayout: [one two]}', 'must name'],
    ['unknown override', 'Rule @layout(absent) { value:id -> value }', 'unknown layout'],
] as const)
    it(`rejects ${label} while loading with declaration locations`, () => {
        let caught: unknown;
        try {
            parse(text);
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(LayoutDeclarationError);
        expect((caught as Error).message).toContain(error);
        expect((caught as LayoutDeclarationError).loc).toBeGreaterThanOrEqual(0);
        expect((caught as LayoutDeclarationError).end).toBeGreaterThan(
            (caught as LayoutDeclarationError).loc,
        );
    });

it('preserves explicit adjacency placement and alias canonical order', () => {
    const file = parse(`@layout reverse = "" < "\\n" < (":" | " ")
Value @layout(reverse) { value:id -> value }`);
    const metadata = resolveLayoutMetadata(file);
    const grammar = new Grammar({}, metadata.layouts);
    grammar.add('Value', [], { layout: 'reverse' });
    expect(grammar.layoutForRule('Value').classes).toEqual([[''], ['\n'], [':', ' ']]);
    expect(grammar.layoutForRule('Value').canonical[' ']).toBe(':');
    expect(grammar.defaultLayout).toBe(defaultLayout);
    expect(file.find((item) => item.type === 'rule')).toMatchObject({
        rule: { layout: { text: 'reverse' } },
    });
});

it('generation rejects invalid raw files even outside the self File entry point', () => {
    const file: File = [{ type: 'config', values: { defaultLayout: 'absent' }, loc: 12, end: 18 }];
    expect(() => toFile(file, { lib: './grammar-lexer.ts', types: './grammar-lexer.ts' })).toThrow(
        'unknown default',
    );
    expect(() =>
        toHighlightFile(
            file,
            { lib: './grammar-lexer.ts', metadata: './highlight-metadata.ts' },
            [],
            [],
        ),
    ).toThrow('unknown default');
});
