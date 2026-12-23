import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grammar as self } from './self-lexer.ts';
import { Grammar, LabelError, resolveLayoutMetadata, type File } from './grammar-lexer.ts';
import { grammarConfig, readFile, readLines } from './lexer.ts';
import { toFile, toHighlightFile, toSyntax } from './toFile.ts';
import { syntaxFromCst } from './editor/tree-sitter/make.ts';

const parseFile = (text: string): File => {
    const result = self.parse<File>('File', readFile(text, grammarConfig).node);
    if (result.type === 'failure') throw new Error(JSON.stringify(result.failure));
    return result.value;
};

const grammarOf = (file: File): Grammar => {
    const grammar = new Grammar();
    for (const item of file)
        if (item.type === 'rule')
            grammar.addRaw(
                item.rule.name.name.text,
                item.rule.options,
                item.rule.layout ? { layout: item.rule.layout.text } : {},
            );
    return grammar;
};

const labelsOf = (file: File) =>
    Object.fromEntries(
        file.flatMap((item) =>
            item.type === 'rule'
                ? [[item.rule.name.name.text, item.rule.options.map((o) => o.label?.text ?? null)]]
                : [],
        ),
    );

// Labelled alternatives, with and without actions, a shared label across rules, and literal
// and regexp alternatives without actions.
const labelled = `Expr {
    @nil "nil"
    @sign re"[+-]"
    @paren ["(" inner:Expr] -> ({type: "paren", inner})
    @name name:id -> ({type: "name", text: name.text})
}
Other {
    @name name:id -> ({type: "other", text: name.text})
}`;
// The same grammar with the labels removed.
const unlabelled = labelled.replace(/^(\s+)@\w+ /gm, '$1');

// A source line can hold several nodes, so inputs are read as lines.
const read = (text: string) => readLines(text, grammarConfig).nodes[0]!;

const inputs = ['nil', '+', '(abc)', '((x))', 'abc', 'a b', 'nil nil'];

// A failure carries the grammar's own source positions, which labels move, so only the outcome
// and a success's value are compared.
const outcome = (result: { type: string; value?: unknown }) =>
    result.type === 'success' ? result : { type: result.type };

it('parses labels on alternatives, with and without actions, and shares them across rules', () => {
    expect(labelsOf(parseFile(labelled))).toEqual({
        Expr: ['nil', 'sign', 'paren', 'name'],
        Other: ['name'],
    });
    expect(labelsOf(parseFile(unlabelled))).toEqual({
        Expr: [null, null, null, null],
        Other: [null],
    });
});

it('keeps labels beside a rule layout annotation', () => {
    const text = `@layout loose = "\\n" < ":" < (" " | "")
Field:Id @layout(loose) {
    @name name:id -> name
}`;
    const file = parseFile(text);
    expect(resolveLayoutMetadata(file).ruleLayouts).toEqual({ Field: 'loose' });
    expect(labelsOf(file)).toEqual({ Field: ['name'] });
});

it('strict parsing is unchanged by labels: same generated code and same results', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'labels-'));
    const lib = join(import.meta.dir, 'grammar-lexer.ts');
    try {
        const withLabels = parseFile(labelled);
        const without = parseFile(unlabelled);
        // Labels are not emitted into the generated parser, so the text is identical.
        expect(toFile(withLabels, { lib, types: lib })).toEqual(
            toFile(without, { lib, types: lib }),
        );
        // The generated module of each, as production loads it, reads the same way. Both files
        // are written before either is imported.
        const paths = ['labelled', 'plain'].map((name) => join(directory, `${name}.ts`));
        writeFileSync(paths[0]!, toFile(withLabels, { lib, types: lib }));
        writeFileSync(paths[1]!, toFile(without, { lib, types: lib }));
        const labelledParser = (
            (await import(pathToFileURL(paths[0]!).href)) as { grammar: Grammar }
        ).grammar;
        const plainParser = ((await import(pathToFileURL(paths[1]!).href)) as { grammar: Grammar })
            .grammar;
        for (const input of inputs) {
            expect(outcome(labelledParser.parse('Expr', read(input)))).toEqual(
                outcome(plainParser.parse('Expr', read(input))),
            );
            expect(outcome(labelledParser.parse('Other', read(input)))).toEqual(
                outcome(plainParser.parse('Other', read(input))),
            );
        }
        expect(labelledParser.parse('Expr', read('(abc)'))).toMatchObject({
            type: 'success',
            value: { type: 'paren', inner: { type: 'name', text: 'abc' } },
        });
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

it('the in-memory grammar reads the same with and without labels', () => {
    const plain = grammarOf(parseFile(unlabelled));
    const labelledGrammar = grammarOf(parseFile(labelled));
    for (const input of inputs)
        for (const rule of ['Expr', 'Other'])
            expect(outcome(labelledGrammar.parse(rule, read(input)))).toEqual(
                outcome(plain.parse(rule, read(input))),
            );
    // The label survives on the option, which the strict matcher does not read.
    expect(labelledGrammar.rules.Expr.map((option) => option.label)).toEqual([
        'nil',
        'sign',
        'paren',
        'name',
    ]);
});

it('labels round-trip through the printed grammar', () => {
    const text = `Word {
    @nil "nil"
    @sign re"[+-]"
    "other"
}
Plain {
    "plain"
}`;
    const printed = toSyntax(grammarOf(parseFile(text)));
    expect(labelsOf(parseFile(printed))).toEqual({
        Word: ['nil', 'sign', null],
        Plain: [null],
    });
    expect(printed).toContain('@nil "nil"');
});

it('exposes labels to the lowering by rule and alternative index', () => {
    const syntax = syntaxFromCst(labelled);
    expect(syntax.labels).toEqual({
        Expr: ['nil', 'sign', 'paren', 'name'],
        Other: ['name'],
    });
    expect(syntax.labels?.Expr?.[2]).toBe('paren');
    expect(syntax.rules.Expr).toHaveLength(syntax.labels?.Expr?.length ?? -1);
    expect(syntaxFromCst(unlabelled).labels).toEqual({});
});

it('writes labels into the highlight syntax description only when there are some', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'labels-syntax-'));
    const lib = join(import.meta.dir, 'grammar-lexer.ts');
    const metadata = join(import.meta.dir, 'highlight-metadata.ts');
    const write = (file: File, name: string) => {
        const path = join(directory, `${name}.ts`);
        writeFileSync(path, toHighlightFile(file, { lib, metadata }, [], []));
        return path;
    };
    const readSyntax = async (path: string) =>
        ((await import(pathToFileURL(path).href)) as { syntax: { labels?: unknown } }).syntax;
    try {
        const labelledPath = write(parseFile(labelled), 'labelled');
        const plainPath = write(parseFile(unlabelled), 'plain');
        const syntax = await readSyntax(labelledPath);
        expect(syntax.labels).toEqual({
            Expr: ['nil', 'sign', 'paren', 'name'],
            Other: ['name'],
        });
        expect(await readSyntax(plainPath)).not.toHaveProperty('labels');
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

it('accepts labels that are usable as tree-sitter node names', () => {
    expect(labelsOf(parseFile('Rule {\n    @let_expression "let"\n    @a1_b "a"\n}'))).toEqual({
        Rule: ['let_expression', 'a1_b'],
    });
});

for (const [label, text, name] of [
    ['an upper-case letter', 'Let', 'Let'],
    ['a leading digit', '1x', '1x'],
    ['a leading underscore', '_x', '_x'],
    ['a quote', "let'", "let'"],
    ['the reserved name layout', 'layout', 'layout'],
] as const) {
    it(`rejects a label with ${label}, at its location`, () => {
        const source = `Rule {\n    @${text} "x"\n}`;
        let caught: unknown;
        try {
            parseFile(source);
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(LabelError);
        const at = source.indexOf(name);
        expect((caught as LabelError).loc).toBe(at);
        expect((caught as Error).message).toContain(`at ${at}..${at + name.length}`);
    });
}

it('rejects malformed label syntax, such as a label on a rule annotation position', () => {
    for (const source of [
        'Rule {\n    @layout(loose) "x"\n}',
        'Rule {\n    @let-x "x"\n}',
        'Rule {\n    @ "x"\n}',
    ]) {
        expect(self.parse('File', readFile(source, grammarConfig).node).type).toBe('failure');
    }
});
