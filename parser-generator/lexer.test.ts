import { it, expect } from 'bun:test';
import { compact, grammarConfig, read, readFile, readLine, stringify } from './lexer.ts';

it('should do a basic', () => {
    expect(read('hello')).toEqual({ type: 'id', text: 'hello', loc: 0, end: 5 });
});

it('shouldnt swallow multiple things', () => {
    expect(compact(readLine('inc : x\n'))).toEqual([':', 'inc', 'x']);
    expect(compact(readLine('inc: x\n'))).toEqual([':', 'inc', 'x']);
    expect(compact(readLine('inc :: x\n'))).toEqual([' ', 'inc', '::', 'x']);
});

it('should do a wrapper', () => {
    expect(read('{hello}')).toMatchInlineSnapshot(`
      {
        "child": {
          "end": 6,
          "loc": 1,
          "text": "hello",
          "type": "id",
        },
        "end": 7,
        "kind": "{",
        "loc": 0,
        "type": "wrapper",
      }
    `);
});

it('should do vectors', () => {
    expect(compact(read('[:1,2,3:]'))).toEqual(['[:,', '1', '2', '3']);
});

it('ordinary structural reading uses fixed tight colons in braces', () => {
    expect(compact(read('{x: a + 1}'))).toEqual(['{ ', [':', 'x', 'a'], '+', '1']);
});

it('ordinary structural reading keeps the same policy after commas', () => {
    expect(compact(read('{x: 2 + 3}'))).toEqual(['{ ', [':', 'x', '2'], '+', '3']);
    expect(compact(read('{x: 2 + 3, y: 4}'))).toEqual([
        '{,',
        [' ', [':', 'x', '2'], '+', '3'],
        [':', 'y', '4'],
    ]);
});

it('ordinary structural reading uses fixed tight colons in brackets', () => {
    expect(compact(read('[a: b c]'))).toEqual(['[ ', [':', 'a', 'b'], 'c']);
});

it('should keep statement colons tight', () => {
    expect(compact(readLine('x: a + 1\n'))).toEqual([' ', [':', 'x', 'a'], '+', '1']);
});

it('should keep a single-line block tight', () => {
    expect(compact(read('{ let g = fn (x: R): R x }'))).toEqual([
        '{ ',
        'let',
        'g',
        '=',
        'fn',
        [':', ['(:', 'x', 'R'], 'R'],
        'x',
    ]);
    expect(compact(read('{"a": 2 + 3}'))).toEqual(['{ ', [':', ['"', 'a'], '2'], '+', '3']);
});

it('should not let trailing spaces change a line join', () => {
    const expected = ['\n', 'x', 'y'];
    expect(compact(readFile('x \ny').node)).toEqual(expected);
    expect(compact(readFile('x\n y').node)).toEqual(expected);
    expect(compact(readFile('x\t\ny').node)).toEqual(expected);
    expect(compact(readFile('x  \r\ny').node)).toEqual(expected);
});

it('should keep the grammar colon tight', () => {
    expect(compact(readFile('["x" name:id type:Type]', grammarConfig).node)).toEqual([
        '\n',
        ['[ ', ['"', 'x'], [':', 'name', 'id'], [':', 'type', 'Type']],
    ]);
});

it('should ignore newlines between elemesn', () => {
    expect(
        compact(
            read(`[0,
            2,
            3,
        ]`),
        ),
    ).toEqual(['[,', '0', '2', '3']);
});

it('should handle comments and newlines', () => {
    expect(compact(read(`[0//hello\n1]`))).toEqual(['[\n', '0', '1']);
});

it('should handle comments and newlines', () => {
    expect(compact(read(`[0\n//hello\n1]`))).toEqual(['[\n', '0', '1']);
});

const cr = (t: string) => compact(readFile(t).node);

it('idk', () => {
    expect(cr(`one\ntwo\nthree: four five six`)).toEqual([
        '\n',
        'one',
        'two',
        [' ', [':', 'three', 'four'], 'five', 'six'],
    ]);
});

it('should lex this right', () => {
    expect(
        cr(`2\n\n(
(("v from passer", 3),
 ("Hello", 10)),
 (4, 20)
)`),
    ).toEqual([
        '\n',
        '2',
        [
            '(,',
            ['(,', ['(,', ['"', 'v from passer'], '3'], ['(,', ['"', 'Hello'], '10']],
            ['(,', '4', '20'],
        ],
    ]);
});

it('should count newlines within elemesn', () => {
    expect(compact(read(`[0,2,3\n4,5,6]`))).toEqual([
        '[\n',
        [',', '0', '2', '3'],
        [',', '4', '5', '6'],
    ]);
});

it('should correctly nest spacers', () => {
    expect(compact(read(`(1.2,3;4:5)`))).toEqual([
        '(;',
        [',', ['', '1', '.', '2'], '3'],
        [':', '4', '5'],
    ]);
});

it('should allow := ops', () => {
    expect(compact(read(`[x:2, x: -2, x:=2]`))).toEqual([
        '[,',
        [':', 'x', '2'],
        [':', 'x', ['', '-', '2']],
        ['', 'x', ':=', '2'],
    ]);
});

it('should ignore trailing commas', () => {
    expect(compact(read(`[0, ]`))).toEqual(['[', '0']);
});

it('should ignore trailing commas between semis', () => {
    expect(compact(read(`[0,;1,;2,;3]`))).toEqual(['[;', '0', '1', '2', '3']);
});

it('ordinary structural reading applies the same layout inside function arguments', () => {
    expect(compact(read('[(a: b / m, c: d) => e + f]'))).toEqual([
        '[ ',
        ['(,', [' ', [':', 'a', 'b'], '/', 'm'], [':', 'c', 'd']],
        '=>',
        'e',
        '+',
        'f',
    ]);
});

it('should handle strings', () => {
    expect(compact(read('"Hello"'))).toEqual(['"', 'Hello']);
});

it('should handle strings in context', () => {
    expect(compact(read('{case "Hello": return}'))).toEqual([
        '{ ',
        'case',
        [':', ['"', 'Hello'], 'return'],
    ]);
});

it('should handle js better', () => {
    expect(
        stringify(
            read(`(function handleSuffixes(head, suffixes) {
            return suffixes.reduce((head, suffix): Linear => {
                switch (suffix.type) {
                    case "attr": return {type: "attr", target: head, attr: suffix.attr}
                    case "index": return {type: "index", index: suffix.index, target: head}
                    case "apply": return {type: "apply", fn: head, args: suffix.args}
                }
            }, head)
        })`),
        ),
    ).toMatchInlineSnapshot(`
      "(
          function handleSuffixes(head, suffixes) {
              return suffixes.reduce(
                  (head, suffix): Linear => {
                      switch (suffix.type) {
                          case "attr": return {type: "attr", target: head, attr: suffix.attr}
                          case "index": return {type: "index", index: suffix.index, target: head}
                          case "apply": return {type: "apply", fn: head, args: suffix.args}
                      }
                  }, head
              )
          }
      )"
    `);
});

it('should do a wrapper with single list kind', () => {
    expect(read('{one, two, trhee}')).toMatchInlineSnapshot(`
      {
        "child": {
          "children": [
            {
              "end": 4,
              "loc": 1,
              "text": "one",
              "type": "id",
            },
            {
              "end": 9,
              "loc": 6,
              "text": "two",
              "type": "id",
            },
            {
              "end": 16,
              "loc": 11,
              "text": "trhee",
              "type": "id",
            },
          ],
          "end": 16,
          "kind": ",",
          "loc": 1,
          "type": "list",
        },
        "end": 17,
        "kind": "{",
        "loc": 0,
        "separators": [
          {
            "end": 5,
            "kind": ",",
            "loc": 4,
          },
          {
            "end": 10,
            "kind": ",",
            "loc": 9,
          },
        ],
        "type": "wrapper",
      }
    `);
});

it('should do a wrapper with multi list kind', () => {
    expect(read('{1,2,3;4,5,6}')).toMatchInlineSnapshot(`
      {
        "child": {
          "children": [
            {
              "children": [
                {
                  "end": 2,
                  "loc": 1,
                  "text": "1",
                  "type": "id",
                },
                {
                  "end": 4,
                  "loc": 3,
                  "text": "2",
                  "type": "id",
                },
                {
                  "end": 6,
                  "loc": 5,
                  "text": "3",
                  "type": "id",
                },
              ],
              "end": 6,
              "kind": ",",
              "loc": 1,
              "type": "list",
            },
            {
              "children": [
                {
                  "end": 8,
                  "loc": 7,
                  "text": "4",
                  "type": "id",
                },
                {
                  "end": 10,
                  "loc": 9,
                  "text": "5",
                  "type": "id",
                },
                {
                  "end": 12,
                  "loc": 11,
                  "text": "6",
                  "type": "id",
                },
              ],
              "end": 12,
              "kind": ",",
              "loc": 7,
              "type": "list",
            },
          ],
          "end": 12,
          "kind": ";",
          "loc": 1,
          "type": "list",
        },
        "end": 13,
        "kind": "{",
        "loc": 0,
        "separators": [
          {
            "end": 3,
            "kind": ",",
            "loc": 2,
          },
          {
            "end": 5,
            "kind": ",",
            "loc": 4,
          },
          {
            "end": 7,
            "kind": ";",
            "loc": 6,
          },
          {
            "end": 9,
            "kind": ",",
            "loc": 8,
          },
          {
            "end": 11,
            "kind": ",",
            "loc": 10,
          },
        ],
        "type": "wrapper",
      }
    `);
});

it('three levels deep', () => {
    expect(read('{(1 + 2, 3; a.b - c, d; e)}')).toMatchInlineSnapshot(`
      {
        "child": {
          "child": {
            "children": [
              {
                "children": [
                  {
                    "children": [
                      {
                        "end": 3,
                        "loc": 2,
                        "text": "1",
                        "type": "id",
                      },
                      {
                        "end": 5,
                        "loc": 4,
                        "text": "+",
                        "type": "op",
                      },
                      {
                        "end": 7,
                        "loc": 6,
                        "text": "2",
                        "type": "id",
                      },
                    ],
                    "end": 7,
                    "kind": " ",
                    "loc": 2,
                    "type": "list",
                  },
                  {
                    "end": 10,
                    "loc": 9,
                    "text": "3",
                    "type": "id",
                  },
                ],
                "end": 10,
                "kind": ",",
                "loc": 2,
                "type": "list",
              },
              {
                "children": [
                  {
                    "children": [
                      {
                        "children": [
                          {
                            "end": 13,
                            "loc": 12,
                            "text": "a",
                            "type": "id",
                          },
                          {
                            "end": 14,
                            "loc": 13,
                            "text": ".",
                            "type": "op",
                          },
                          {
                            "end": 15,
                            "loc": 14,
                            "text": "b",
                            "type": "id",
                          },
                        ],
                        "end": 15,
                        "kind": "",
                        "loc": 12,
                        "type": "list",
                      },
                      {
                        "end": 17,
                        "loc": 16,
                        "text": "-",
                        "type": "op",
                      },
                      {
                        "end": 19,
                        "loc": 18,
                        "text": "c",
                        "type": "id",
                      },
                    ],
                    "end": 19,
                    "kind": " ",
                    "loc": 12,
                    "type": "list",
                  },
                  {
                    "end": 22,
                    "loc": 21,
                    "text": "d",
                    "type": "id",
                  },
                ],
                "end": 22,
                "kind": ",",
                "loc": 12,
                "type": "list",
              },
              {
                "end": 25,
                "loc": 24,
                "text": "e",
                "type": "id",
              },
            ],
            "end": 25,
            "kind": ";",
            "loc": 2,
            "type": "list",
          },
          "end": 26,
          "kind": "(",
          "loc": 1,
          "separators": [
            {
              "end": 8,
              "kind": ",",
              "loc": 7,
            },
            {
              "end": 11,
              "kind": ";",
              "loc": 10,
            },
            {
              "end": 20,
              "kind": ",",
              "loc": 19,
            },
            {
              "end": 23,
              "kind": ";",
              "loc": 22,
            },
          ],
          "type": "wrapper",
        },
        "end": 27,
        "kind": "{",
        "loc": 0,
        "type": "wrapper",
      }
    `);
});

it('distinguishes Laminar character literals from apostrophes in grammar actions', () => {
    expect(compact(read("'a'"))).toBe("'a'");
    expect(compact(read("'\\n'"))).toBe("'\\n'");
    expect(() => read("'ab'")).toThrow('exactly one character');
    expect(compact(read("'hello'", grammarConfig))).toBe("'hello'");
    expect(compact(read("name'", grammarConfig))).toBe("name'");
});
