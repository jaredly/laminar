import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grammarConfig, read, readFile, readLines } from './lexer.ts';
import { grammar as self } from './self-lexer.ts';
import { Grammar, RawRule, File } from './grammar-lexer.ts';
import { readFileSync } from 'fs';
import { asDSL, toFile } from './toFile.ts';

// A source line can contain several lexer nodes; use the complete line reader.
const readLine = (text: string) => readLines(text, grammarConfig).nodes[0]!;

const loadGrammar = (text: string) => {
    const parsed = readLines(text, grammarConfig);
    const grammar = new Grammar();
    parsed.nodes.forEach((node) => {
        const rule = self.parse<RawRule>('RawRule', node);
        if (rule.type === 'failure') {
            expect(rule).toMatchObject({ type: 'success' });
            return;
        }
        if (!rule.value.name.name.text) {
            console.log(rule.value.name);
        }
        grammar.addRaw(rule.value.name.name.text, rule.value.options);
    });
    return grammar;
};

it('should rx rule', () => {
    const grammar = loadGrammar(`
Value {
    name:re"[0-9]" -> +name.text
    other:id -> other.text
}`);
    expect(grammar.parse('Value', read('12'))).toMatchObject({ value: 12 });
    expect(grammar.parse('Value', read('hi'))).toMatchObject({ value: 'hi' });
});

it('should double parse', () => {
    const grammar = loadGrammar(`
Linear {
    text:id -> ({type: "id", text: text.text})
    ["" head:Linear ...suffixes:**LinearOps] -> ({type: "suffixes", head, suffixes})
}
LinearOps {
    ["" "." attr:id] -> ({type: "attr", attr: attr.text})
    ["" ["[" index:Linear]] -> ({type: "index", index})
    ["" ["(" ["," ...args:Linear]]] -> ({type: "apply", args})
}`);
    expect(grammar.parse('Linear', readLine('hello'))).toMatchInlineSnapshot(`
      {
        "type": "success",
        "value": {
          "text": "hello",
          "type": "id",
        },
      }
    `);
    expect(grammar.parse('Linear', readLine('one.two'))).toMatchInlineSnapshot(`
      {
        "type": "success",
        "value": {
          "head": {
            "text": "one",
            "type": "id",
          },
          "suffixes": [
            {
              "attr": "two",
              "type": "attr",
            },
          ],
          "type": "suffixes",
        },
      }
    `);
    const chained = grammar.parse('Linear', readLine('one.two(three, four)[four].five'));
    expect(chained.type).toBe('success');
    expect(chained).toMatchInlineSnapshot(`
      {
        "type": "success",
        "value": {
          "head": {
            "text": "one",
            "type": "id",
          },
          "suffixes": [
            {
              "attr": "two",
              "type": "attr",
            },
            {
              "args": [
                {
                  "text": "three",
                  "type": "id",
                },
                {
                  "text": "four",
                  "type": "id",
                },
              ],
              "type": "apply",
            },
            {
              "index": {
                "text": "four",
                "type": "id",
              },
              "type": "index",
            },
            {
              "attr": "five",
              "type": "attr",
            },
          ],
          "type": "suffixes",
        },
      }
    `);
});

it('should do a little', () => {
    expect(self.parse('Pat', readLine('"a"'))).toMatchInlineSnapshot(`
      {
        "type": "success",
        "value": {
          "text": {
            "end": 2,
            "loc": 1,
            "text": "a",
            "type": "id",
          },
          "type": "literal",
        },
      }
    `);
});

it('should do a named rule', () => {
    expect(self.parse('Pat', readLine('name:id'))).toMatchInlineSnapshot(`
      {
        "type": "success",
        "value": {
          "name": {
            "end": 4,
            "loc": 0,
            "text": "name",
            "type": "id",
          },
          "rule": {
            "end": 7,
            "loc": 5,
            "text": "id",
            "type": "id",
          },
          "type": "rule",
        },
      }
    `);
});

it('should do a named rule', () => {
    expect(self.parse('Pat', readLine(`["(" me:id]`))).toMatchInlineSnapshot(`
      {
        "type": "success",
        "value": {
          "child": {
            "name": {
              "end": 7,
              "loc": 5,
              "text": "me",
              "type": "id",
            },
            "rule": {
              "end": 10,
              "loc": 8,
              "text": "id",
              "type": "id",
            },
            "type": "rule",
          },
          "kind": {
            "end": 3,
            "loc": 2,
            "text": "(",
            "type": "id",
          },
          "type": "wrapper",
        },
      }
    `);
});

it('should parse a full thing', () => {
    const nodes = readLines(
        readFileSync(join(import.meta.dir, 'self.cst'), 'utf8'),
        grammarConfig,
    ).nodes;
    const rule = nodes
        .map((node) => self.parse<RawRule>('RawRule', node))
        .find((result) => result.type === 'success' && result.value.name.name.text === 'Pat');
    expect(rule).toMatchObject({ type: 'success', value: { name: { name: { text: 'Pat' } } } });
});

it('should parse the full shebang', async () => {
    const text = readFileSync(join(import.meta.dir, 'self.cst'), 'utf8');
    const parsed = self.parse<File>('File', readFile(text, grammarConfig).node);
    expect(parsed.type).toBe('success');
    if (parsed.type === 'failure') throw Error('Unable to parse self grammar');
    const directory = mkdtempSync(join(tmpdir(), 'laminar-self-grammar-'));
    const library = join(import.meta.dir, 'grammar-lexer.ts');
    const build = async (file: File, name: string): Promise<Grammar> => {
        const path = join(mkdtempSync(join(directory, `${name}-`)), 'grammar.ts');
        writeFileSync(path, toFile(file, { lib: library, types: library }));
        return (await import(pathToFileURL(path).href)).grammar;
    };
    const rulesText = (grammar: Grammar) =>
        Object.entries(grammar.rules).map(
            ([name, rules]) =>
                name + ': [' + rules.map((item) => asDSL(item.pat)).join(',\n') + ']',
        );
    try {
        // Generate the module as production does, retaining helper functions such as parseList.
        const first = await build(parsed.value, 'first');
        expect(rulesText(first)).toEqual(rulesText(self));
        const second = first.parse<File>('File', readFile(text, grammarConfig).node);
        expect(second.type).toBe('success');
        if (second.type === 'failure') throw Error('Generated grammar cannot parse itself');
        expect(rulesText(await build(second.value, 'second'))).toEqual(rulesText(self));
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
