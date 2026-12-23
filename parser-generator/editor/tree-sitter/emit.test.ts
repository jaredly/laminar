// End-to-end tests of the emitter: the generated grammar is built by the real tree-sitter CLI and
// loaded as wasm (harness.ts), and its trees are compared with the strict matcher.
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Parser } from 'web-tree-sitter';
import { grammar as json } from '../../json-parser.ts';
import { defaultConfig, read } from '../../lexer.ts';
import { buildTokenTable } from '../tokens.ts';
import { emitTreeSitter, type EditorMetadata } from './emit.ts';
import { fixture, layouts, strictAccepts } from './lower-fixtures.ts';
import { loadParser } from './harness.ts';
import { generatedFiles, syntaxFromCst, treeSitterGenerate } from './make.ts';
import { lowerGrammar } from './lower.ts';

const here = import.meta.dir;
const repo = join(here, '..', '..', '..');
const scanner = join(here, 'scanner.c');
const jsonCst = join(repo, 'parser-generator', 'json.cst');
const laminarCst = join(repo, 'src', 'frontend', 'laminar.cst');

let scratch: string;
beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), 'laminar-tree-sitter-emit-'));
});
afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
});

const writeTree = (name: string, files: Record<string, string>) => {
    const dir = join(scratch, name);
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(dir, path, '..'), { recursive: true });
        writeFileSync(join(dir, path), text);
    }
    return dir;
};

/** Build a generated grammar with the real CLI and load it as wasm. */
async function load(name: string, files: Record<string, string>): Promise<Parser> {
    const dir = writeTree(name, files);
    const { parser } = await loadParser({
        name: `emit-test-${name}`,
        grammar: join(dir, 'grammar.js'),
        sources: [scanner, { from: join(dir, 'src', 'ops.h'), as: 'ops.h' }],
    });
    return parser;
}

/** Whether tree-sitter parses the text without an ERROR or MISSING node. */
const parsesClean = (parser: Parser, text: string) => {
    const tree = parser.parse(text)!;
    const clean = !tree.rootNode.hasError;
    tree.delete();
    return clean;
};

const jsonMeta: EditorMetadata = {
    name: 'json',
    entry: 'JSONValue',
    docComment: null,
    conflicts: [],
};

// The strict matcher: json-parser.ts is json.cst with its actions written out, and its number
// regex is anchored like the one in json.cst.
const jsonStrict = (text: string) => {
    try {
        return json.parse('JSONValue', read(text)).type === 'success';
    } catch {
        return false;
    }
};

describe('emitted grammar for json.cst', () => {
    let parser: Parser;
    beforeAll(async () => {
        parser = await load('json', generatedFiles(readFileSync(jsonCst, 'utf8'), jsonMeta));
    });

    // Each of these is accepted by the strict matcher, which the test checks first.
    const valid = [
        '[1, 2]',
        '[]',
        '{}',
        '{"a": [1,2]}',
        '{"a":1,"b":{"c":[]}}',
        '"abc"',
        '12',
        '[[1],[2]]',
        '["abc", "def"]',
        '[0\n]',
    ];
    // Each of these is rejected by the strict matcher.
    const invalid = ['[', '[1 2]', '{"a" 1}', '[a1]', '[x, 1]', '{"a":}', '[1,,2'];

    test('the strict matcher agrees with the lists', () => {
        for (const text of valid)
            expect({ text, strict: jsonStrict(text) }).toEqual({ text, strict: true });
        for (const text of invalid)
            expect({ text, strict: jsonStrict(text) }).toEqual({ text, strict: false });
    });

    test('valid inputs parse with no ERROR or MISSING node', () => {
        for (const text of valid)
            expect({ text, clean: parsesClean(parser, text) }).toEqual({ text, clean: true });
    });

    test('invalid inputs do not parse cleanly', () => {
        for (const text of invalid)
            expect({ text, clean: parsesClean(parser, text) }).toEqual({ text, clean: false });
    });

    test('everything the strict matcher accepts, tree-sitter accepts', () => {
        // Probes from the rest of the corpus: JSON-shaped texts in both directions.
        const probes = [
            '{"a": "b"}',
            '[{"a":[]}]',
            '"x y"',
            '[12, "k"]',
            '{"a": 1, "b": 2, "c": 3}',
            '["a\\"b"]',
        ];
        for (const text of probes)
            if (jsonStrict(text))
                expect({ text, clean: parsesClean(parser, text) }).toEqual({ text, clean: true });
    });
});

// Two-layout fixtures. The layout decides how `a: b c` nests. Under `statement`, space is looser
// than colon, so the text is `(a: b) c`. Under `value`, colon is looser, so it is `a: (b c)`.
// Each fixture is checked against the strict matcher probe by probe, in both directions.
const fixtures: {
    name: string;
    cst: string;
    accepts: string[];
    rejects: string[];
}[] = [
    {
        name: 'statement-pair',
        cst: `${layouts}\nTop {\n    [" " pair:Pair last:id] -> 0\n}\nPair {\n    [":" name:id body:id] -> 0\n}\n`,
        accepts: ['a: b c', 'x: y z'],
        rejects: ['a: b', 'a: b c d', 'a b c', 'a:b:c d'],
    },
    {
        name: 'statement-colon-first',
        cst: `${layouts}\nTop {\n    [":" name:id body:Spaced] -> 0\n    [":" name:id body:id] -> 0\n}\nSpaced {\n    [" " first:id second:id] -> 0\n}\n`,
        // Under statement layout the space splits first, so the colon list with a spaced body can
        // never match and the plain colon list is the only one that does.
        accepts: ['a: b'],
        rejects: ['a: b c', 'a b c', 'a: b c d'],
    },
    {
        name: 'value-colon-first',
        cst: `${layouts}\nTop @layout(value) {\n    [":" name:id body:Spaced] -> 0\n}\nSpaced {\n    [" " first:id second:id] -> 0\n}\n`,
        // Under value layout the colon splits first, so the body is `b c`.
        accepts: ['a: b c', 'x: y z'],
        rejects: ['a: b', 'a: b c d', 'a b c'],
    },
];

describe.each(fixtures)('two-layout fixture $name', ({ name, cst, accepts, rejects }) => {
    let parser: Parser;
    beforeAll(async () => {
        const meta: EditorMetadata = {
            name: 'fixture',
            entry: 'Top',
            docComment: null,
            conflicts: [],
        };
        parser = await load(name, generatedFiles(cst, meta));
    });

    test('the strict matcher gives the expected verdicts', () => {
        const strict = fixture(cst);
        for (const text of accepts)
            expect({ text, s: strictAccepts(strict, 'Top', text) }).toEqual({ text, s: true });
        for (const text of rejects)
            expect({ text, s: strictAccepts(strict, 'Top', text) }).toEqual({ text, s: false });
    });

    test('tree-sitter parses the accepted texts cleanly and rejects the others', () => {
        for (const text of accepts)
            expect({ text, clean: parsesClean(parser, text) }).toEqual({ text, clean: true });
        for (const text of rejects)
            expect({ text, clean: parsesClean(parser, text) }).toEqual({ text, clean: false });
    });
});

describe('the emitter is a pure function of its inputs', () => {
    test('the same grammar prints the same bytes twice', () => {
        const cst = readFileSync(jsonCst, 'utf8');
        const a = generatedFiles(cst, jsonMeta);
        const b = generatedFiles(cst, jsonMeta);
        expect(b).toEqual(a);
    });

    test('the output has the do-not-edit header and no paths or dates', () => {
        const files = generatedFiles(readFileSync(jsonCst, 'utf8'), jsonMeta);
        for (const path of ['grammar.js', 'src/ops.h'])
            expect(
                files[path].startsWith(
                    '// Generated by parser-generator/editor/tree-sitter/make.ts. Do not edit.\n',
                ),
            ).toBe(true);
        expect(files['grammar.js']).not.toContain(repo);
        expect(files['src/ops.h']).not.toContain(repo);
    });

    test('a lowered grammar and its token table print the same text as the first emit', () => {
        const syntax = syntaxFromCst(readFileSync(jsonCst, 'utf8'));
        const table = buildTokenTable(defaultConfig, syntax, { docComment: null });
        const lowered = lowerGrammar(syntax, table, { entry: 'JSONValue' });
        const once = emitTreeSitter(lowered, table, jsonMeta);
        const again = emitTreeSitter(JSON.parse(JSON.stringify(lowered)), table, jsonMeta);
        expect(again).toEqual(once);
    });

    test('a conflict that names no rule is refused', () => {
        const cst = readFileSync(jsonCst, 'utf8');
        const bad = { ...jsonMeta, conflicts: [['NoSuchRule']] };
        expect(() => generatedFiles(cst, bad)).toThrow(/names no rule of this grammar/);
    });

    test('an entry that is not a rule is refused', () => {
        const cst = readFileSync(jsonCst, 'utf8');
        expect(() => generatedFiles(cst, { ...jsonMeta, entry: 'Missing' })).toThrow();
    });
});

describe('names, operators and priorities', () => {
    const words = `${layouts}\nTop {\n    ["" "-" arg:re"^[A-Z]"] -> 0\n    [" " left:id op:op right:id] -> 0\n    [" " "let" any:id] -> 0\n    big:re"^[A-Z]" -> 0\n}\n`;
    const meta: EditorMetadata = { name: 'names', entry: 'Top', docComment: null, conflicts: [] };

    test('a first-character class takes only its names, and an operator literal is still an operator', async () => {
        const parser = await load('names', generatedFiles(words, meta));
        const strict = fixture(words);
        for (const text of [
            '-Ab',
            '-ab',
            'Ab',
            'ab',
            '9ab',
            'a - b',
            'a -b',
            'A + 9b',
            'let 9b',
            'let let',
        ])
            expect({ text, clean: parsesClean(parser, text) }).toEqual({
                text,
                clean: strictAccepts(strict, 'Top', text),
            });
    });

    test('a priority is added to the precedence of its alternative, and must name one', () => {
        const plain = generatedFiles(words, meta)['grammar.js'];
        const ranked = generatedFiles(words, { ...meta, priorities: { 'Top#1': 500 } })[
            'grammar.js'
        ];
        expect(plain).toContain('prec.dynamic(-10, ');
        expect(ranked).toContain('prec.dynamic(490, ');
        for (const key of ['Top#9', 'None#0', 'Top'])
            expect(() => generatedFiles(words, { ...meta, priorities: { [key]: 1 } })).toThrow(
                /names no alternative/,
            );
    });
});

describe('Laminar through the emitter', () => {
    test('the full grammar emits, and tree-sitter stops at its first undeclared conflict', () => {
        const laminarMeta: EditorMetadata = {
            name: 'laminar',
            entry: 'File',
            docComment: { prefix: '///', notFollowedBy: '/' },
            conflicts: [],
        };
        const dir = writeTree(
            'laminar',
            generatedFiles(readFileSync(laminarCst, 'utf8'), laminarMeta),
        );
        const result = treeSitterGenerate(dir, join(repo, 'src', 'frontend', 'laminar-editor.ts'));
        expect(result.ok).toBe(false);
        if (result.ok) throw new Error('expected a conflict');
        expect(result.kind).toBe('conflict');
        expect(result.message).toContain('Undeclared conflict between');
        expect(result.message).toContain('Nothing was declared for you');
    }, 120000);
});
