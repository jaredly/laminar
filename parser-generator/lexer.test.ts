import { it, expect } from 'bun:test';
import { compact, grammarConfig, read, readFile, readLine, stringify, type Node } from './lexer.ts';

/**
 * The reader's nodes as written: atoms with their spans, sequences as atoms with the class of
 * each gap between them, wrappers and fixed lists with their contents. Sequence spans include
 * boundary trivia, so only the atoms and wrappers carry offsets here.
 */
const shape = (node: Node): unknown => {
    switch (node.type) {
        case 'id':
        case 'op':
            return `${node.text}@${node.loc}-${node.end}`;
        case 'empty':
            return 'empty';
        case 'sequence':
            return [
                shape(node.head),
                ...node.tail.flatMap(({ gap, atom }) => [JSON.stringify(gap.kind), shape(atom)]),
            ];
        case 'wrapper':
            return {
                wrapper: node.kind,
                span: `${node.loc}-${node.end}`,
                contents: node.child && shape(node.child),
            };
        case 'list':
            return { list: node.kind, children: node.children.map(shape) };
    }
};

it('should do a basic', () => {
    expect(read('hello')).toEqual({ type: 'id', text: 'hello', loc: 0, end: 5 });
});

it('shouldnt swallow multiple things', () => {
    // Gaps keep their layout class: an explicit colon is a colon gap, whatever surrounds it.
    expect(compact(readLine('inc : x\n'))).toEqual(['seq', 'inc', ':', 'x']);
    expect(compact(readLine('inc: x\n'))).toEqual(['seq', 'inc', ':', 'x']);
    expect(compact(readLine('inc :: x\n'))).toEqual(['seq', 'inc', ' ', '::', ' ', 'x']);
});

it('should do a wrapper', () => {
    expect(shape(read('{hello}'))).toMatchInlineSnapshot(`
      {
        "contents": [
          "hello@1-6",
        ],
        "span": "0-7",
        "wrapper": "{",
      }
    `);
});

it('should do vectors', () => {
    expect(compact(read('[:1,2,3:]'))).toEqual(['[:,', '1', '2', '3']);
});

it('ordinary structural reading uses fixed tight colons in braces', () => {
    expect(compact(read('{x: a + 1}'))).toEqual(['{', ['seq', 'x', ':', 'a', ' ', '+', ' ', '1']]);
});

it('ordinary structural reading keeps the same policy after commas', () => {
    expect(compact(read('{x: 2 + 3}'))).toEqual(['{', ['seq', 'x', ':', '2', ' ', '+', ' ', '3']]);
    expect(compact(read('{x: 2 + 3, y: 4}'))).toEqual([
        '{,',
        ['seq', 'x', ':', '2', ' ', '+', ' ', '3'],
        ['seq', 'y', ':', '4'],
    ]);
});

it('ordinary structural reading uses fixed tight colons in brackets', () => {
    expect(compact(read('[a: b c]'))).toEqual(['[', ['seq', 'a', ':', 'b', ' ', 'c']]);
});

it('should keep statement colons tight', () => {
    expect(compact(readLine('x: a + 1\n'))).toEqual(['seq', 'x', ':', 'a', ' ', '+', ' ', '1']);
});

it('should keep a single-line block tight', () => {
    expect(compact(read('{ let g = fn (x: R): R x }'))).toEqual([
        '{',
        [
            'seq',
            'let',
            ' ',
            'g',
            ' ',
            '=',
            ' ',
            'fn',
            ' ',
            ['(', ['seq', 'x', ':', 'R']],
            ':',
            'R',
            ' ',
            'x',
        ],
    ]);
    expect(compact(read('{"a": 2 + 3}'))).toEqual([
        '{',
        ['seq', ['"', 'a'], ':', '2', ' ', '+', ' ', '3'],
    ]);
});

it('should not let trailing spaces change a line join', () => {
    const expected = ['seq', 'x', '\n', 'y'];
    expect(compact(readFile('x \ny').node)).toEqual(expected);
    expect(compact(readFile('x\n y').node)).toEqual(expected);
    expect(compact(readFile('x\t\ny').node)).toEqual(expected);
    expect(compact(readFile('x  \r\ny').node)).toEqual(expected);
});

it('should keep the grammar colon tight', () => {
    expect(compact(readFile('["x" name:id type:Type]', grammarConfig).node)).toEqual([
        '[',
        ['seq', ['"', 'x'], ' ', 'name', ':', 'id', ' ', 'type', ':', 'Type'],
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
    expect(compact(read(`[0//hello\n1]`))).toEqual(['[', ['seq', '0', '\n', '1']]);
});

it('should handle comments and newlines', () => {
    expect(compact(read(`[0\n//hello\n1]`))).toEqual(['[', ['seq', '0', '\n', '1']]);
});

const cr = (t: string) => compact(readFile(t).node);

it('idk', () => {
    expect(cr(`one\ntwo\nthree: four five six`)).toEqual([
        'seq',
        'one',
        '\n',
        'two',
        '\n',
        'three',
        ':',
        'four',
        ' ',
        'five',
        ' ',
        'six',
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
        'seq',
        '2',
        '\n',
        [
            '(,',
            ['(,', ['(,', ['"', 'v from passer'], '3'], ['(,', ['"', 'Hello'], '10']],
            ['(,', '4', '20'],
        ],
    ]);
});

it('should count newlines within elemesn', () => {
    expect(compact(read(`[0,2,3\n4,5,6]`))).toEqual([
        '[',
        ['seq', [',', '0', '2', '3'], '\n', [',', '4', '5', '6']],
    ]);
});

it('should correctly nest spacers', () => {
    expect(compact(read(`(1.2,3;4:5)`))).toEqual([
        '(;',
        [',', ['seq', '1', '', '.', '', '2'], '3'],
        ['seq', '4', ':', '5'],
    ]);
});

it('should allow := ops', () => {
    expect(compact(read(`[x:2, x: -2, x:=2]`))).toEqual([
        '[,',
        ['seq', 'x', ':', '2'],
        ['seq', 'x', ':', '-', '', '2'],
        ['seq', 'x', '', ':=', '', '2'],
    ]);
});

it('should ignore trailing commas', () => {
    expect(compact(read(`[0, ]`))).toEqual(['[,', '0']);
});

it('should ignore trailing commas between semis', () => {
    expect(compact(read(`[0,;1,;2,;3]`))).toEqual(['[;', '0', '1', '2', '3']);
});

it('ordinary structural reading applies the same layout inside function arguments', () => {
    expect(compact(read('[(a: b / m, c: d) => e + f]'))).toEqual([
        '[',
        [
            'seq',
            ['(,', ['seq', 'a', ':', 'b', ' ', '/', ' ', 'm'], ['seq', 'c', ':', 'd']],
            ' ',
            '=>',
            ' ',
            'e',
            ' ',
            '+',
            ' ',
            'f',
        ],
    ]);
});

it('should handle strings', () => {
    expect(compact(read('"Hello"'))).toEqual(['"', 'Hello']);
});

it('should handle strings in context', () => {
    expect(compact(read('{case "Hello": return}'))).toEqual([
        '{',
        ['seq', 'case', ' ', ['"', 'Hello'], ':', 'return'],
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
    expect(shape(read('{one, two, trhee}'))).toMatchInlineSnapshot(`
      {
        "contents": {
          "children": [
            [
              "one@1-4",
            ],
            [
              "two@6-9",
            ],
            [
              "trhee@11-16",
            ],
          ],
          "list": ",",
        },
        "span": "0-17",
        "wrapper": "{",
      }
    `);
});

it('should do a wrapper with multi list kind', () => {
    expect(shape(read('{1,2,3;4,5,6}'))).toMatchInlineSnapshot(`
      {
        "contents": {
          "children": [
            {
              "children": [
                [
                  "1@1-2",
                ],
                [
                  "2@3-4",
                ],
                [
                  "3@5-6",
                ],
              ],
              "list": ",",
            },
            {
              "children": [
                [
                  "4@7-8",
                ],
                [
                  "5@9-10",
                ],
                [
                  "6@11-12",
                ],
              ],
              "list": ",",
            },
          ],
          "list": ";",
        },
        "span": "0-13",
        "wrapper": "{",
      }
    `);
});

it('three levels deep', () => {
    expect(shape(read('{(1 + 2, 3; a.b - c, d; e)}'))).toMatchInlineSnapshot(`
      {
        "contents": [
          {
            "contents": {
              "children": [
                {
                  "children": [
                    [
                      "1@2-3",
                      "" "",
                      "+@4-5",
                      "" "",
                      "2@6-7",
                    ],
                    [
                      "3@9-10",
                    ],
                  ],
                  "list": ",",
                },
                {
                  "children": [
                    [
                      "a@12-13",
                      """",
                      ".@13-14",
                      """",
                      "b@14-15",
                      "" "",
                      "-@16-17",
                      "" "",
                      "c@18-19",
                    ],
                    [
                      "d@21-22",
                    ],
                  ],
                  "list": ",",
                },
                [
                  "e@24-25",
                ],
              ],
              "list": ";",
            },
            "span": "1-26",
            "wrapper": "(",
          },
        ],
        "span": "0-27",
        "wrapper": "{",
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
