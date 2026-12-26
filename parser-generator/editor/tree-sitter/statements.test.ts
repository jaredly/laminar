// The pass that makes statement lists flat (statements.ts), on small grammars: which alternatives it
// takes, what their labels name, that it keeps the language, and the trees that come out.
import { beforeAll, describe, expect, test } from 'bun:test';
import type { Parser } from 'web-tree-sitter';
import type { EditorMetadata } from './emit.ts';
import { Interpreter, flatten, render, sample, seeded } from './form-interpreter.ts';
import { loadGenerated } from './laminar-build.ts';
import { cst, fixture, layouts, read } from './lower-fixtures.ts';
import { showForm, type LoweredGrammar } from './lower.ts';
import { flattenStatements } from './statements.ts';
import { dropSubsumed } from './subsume.ts';
import { treeText } from './tree-text.ts';

const prepare = (rules: Record<string, string[]>, entry = 'Top') => {
    const before = dropSubsumed(fixture(cst(rules)).lower(entry), ['upper', 'lower']).grammar;
    return { before, ...flattenStatements(before) };
};

/** The alternatives of the rules made from `rule`, as text. */
const forms = (grammar: LoweredGrammar, rule: string) =>
    Object.fromEntries(
        grammar.rules
            .filter((r) => r.rule === rule)
            .map((r) => [
                r.id,
                r.alternatives.map((a) => `${a.label ? `@${a.label} ` : ''}${showForm(a.form)}`),
            ]),
    );

/** Texts on which the grammar before and after the pass disagree, and how many were accepted. */
function disagreements(before: LoweredGrammar, after: LoweredGrammar, seed = 3) {
    const [x, y] = [new Interpreter(before), new Interpreter(after)];
    const random = seeded(seed);
    const different: string[] = [];
    let accepted = 0;
    for (const source of [before, after])
        for (let i = 0; i < 300; i++) {
            const events = sample(source, random, { depth: 5 });
            if (events.length > 60) continue;
            const at = Math.floor(random() * events.length);
            for (const variant of [events, events.filter((_, j) => j !== at)]) {
                const root = read(render(variant));
                if (!root) continue;
                const input = flatten(root);
                const expected = x.accepts(input);
                if (expected) accepted++;
                if (y.accepts(input) !== expected) different.push(render(variant));
            }
        }
    return { different, accepted };
}

// A block whose head is in one rule and whose rest is in another, as in the Laminar grammar.
const blocks = {
    Top: ['e:E'],
    Block: [
        '@let_statement ["{\\n" [" " "let" name:id "=" value:id] ...body:*E]',
        '@block ["{" one:E]',
    ],
    E: [
        'block:Block',
        'x:id',
        '@call [" " "do" x:id]',
        '@let_statement ["\\n" [" " "let" name:id "=" value:id] ...body:*E]',
        '["\\n" value:E ...body:*E]',
    ],
};

describe('flattenStatements', () => {
    test('a rule whose tail is itself becomes a repeat of statements and a last entry', () => {
        const { grammar, before } = prepare(blocks);
        const rules = forms(grammar, 'E');
        const [last] = Object.keys(rules).filter(
            (id) => !id.endsWith('__all') && !id.endsWith('_statement'),
        );
        expect(rules['E__all']).toEqual([`@${last}`, `(@E_statement ~"\\n")+ @${last}`]);
        expect(rules['E_statement']).toEqual([
            '@let_statement "let" ~" " name:<name> ~" " "=" ~" " value:<name>',
            `@${last}`,
        ]);
        expect(disagreements(before, grammar).different).toEqual([]);
        expect(disagreements(before, grammar).accepted).toBeGreaterThan(300);
    });

    test('a statement that starts a list in a wrapper goes when `{ R }` reads the same', () => {
        const { grammar, statements } = prepare(blocks);
        expect(forms(grammar, 'Block')).toEqual({
            Block__all: ['@block open({) @E__all close({)'],
        });
        // Each statement alternative says what its label names, and what the list around it is.
        expect(statements).toEqual([
            { rule: 'Block', rank: 0, statement: 'let_statement', list: 'block' },
            { rule: 'E', rank: 3, statement: 'let_statement', list: null },
            { rule: 'E', rank: 4, statement: null, list: null },
        ]);
    });

    test('otherwise the alternatives with the same wrapper become one', () => {
        // The rest of the block is a rule that has no list of its own.
        const { grammar, before, statements } = prepare({
            Top: [
                '@let_statement ["{\\n" [" " "let" name:id] ...body:*Top]',
                '@open_statement ["{\\n" [" " "open" name:id] ...body:*Top]',
                '@block ["{\\n" value:Item ...body:*Top]',
                'x:id',
            ],
            Item: ['[" " "do" x:id]', 'x:id'],
        });
        const { Top__all: top, Top_statement: statement } = forms(grammar, 'Top');
        expect(top).toEqual([
            '@block open({) @Top_statement ~"\\n" @Top__all close({)',
            'x:<name>',
        ]);
        expect(statement.map((form) => form.split(' ')[0])).toEqual([
            '@let_statement',
            '@open_statement',
            '@Item__semi_comma_space_colon_tight',
        ]);
        expect(statements.map((s) => s.list)).toEqual(['block', 'block', 'block']);
        expect(disagreements(before, grammar).different).toEqual([]);
    });

    test('a tail after a keyword or an operator is its operand, and stays nested', () => {
        const { grammar, before } = prepare({
            Top: [
                '@prefix ["" "-" ...arg:*Top]',
                '@modified [" " "mut" ...value:*Top]',
                '@pair [" " left:Atom "to" ...right:*Top]',
                'x:id',
            ],
            Atom: ['x:id'],
        });
        expect(grammar).toEqual(before);
    });

    test('so does a tail after several literals in one tight list, alone or in a wrapper', () => {
        const { grammar, before, statements } = prepare({
            Top: [
                '@task [" " ["" "~" "async"] ...call:*Top]',
                '@block ["{" [" " ["" "~" "async"] ...call:*Top]]',
                '@other ["{" [" " ["" "~" "other"] ...call:*Atom]]',
                'x:id',
            ],
            Atom: ['@plain [" " "do" x:id]', 'x:id'],
        });
        expect(statements).toEqual([]);
        expect(grammar).toEqual(before);
    });

    test('labels that contradict each other are refused', () => {
        expect(() =>
            prepare({
                ...blocks,
                Block: [
                    '@other ["{\\n" [" " "let" name:id "=" value:id] ...body:*E]',
                    '["{" one:E]',
                ],
            }),
        ).toThrow(/Block#0 and E#3 read the same statement and have the labels other and let_st/);
        expect(() =>
            prepare({
                Top: ['@a ["\\n" x:Item ...rest:*Top]', '@b ["\\n" y:Other ...rest:*Top]', 'x:id'],
                Item: ['[" " "do" x:id]'],
                Other: ['[" " "go" x:id]'],
            }),
        ).toThrow(/rule Top: the labels @a and @b name the same statement list/);
    });
});

describe('trees of a flat list', () => {
    let parser: Parser;
    beforeAll(async () => {
        const meta: EditorMetadata = {
            name: 'statements',
            entry: 'Top',
            docComment: null,
            conflicts: [],
        };
        ({ parser } = await loadGenerated({
            name: 'statements-fixture',
            cst: cst(blocks, layouts),
            meta,
        }));
    }, 60_000);

    const tree = (text: string) => {
        const { rootNode } = parser.parse(text)!;
        expect(rootNode.hasError).toBe(false);
        return treeText(rootNode).replace(/\s+/g, ' ');
    };
    const letNode = (name: string, value: string) =>
        `(let_statement name: (other_identifier "${name}") value: (other_identifier "${value}"))`;

    test('statements are siblings, and a let holds only itself', () => {
        expect(tree('{\n let a = b\n do c\n let d = e\n f\n}')).toBe(
            `(source_file (block ${letNode('a', 'b')} (call x: (other_identifier "c")) ` +
                `${letNode('d', 'e')} (other_identifier "f")))`,
        );
    });

    test('a nested block keeps its own statements', () => {
        expect(tree('{\n {\n let a = b\n c\n }\n d\n}')).toBe(
            `(source_file (block (block ${letNode('a', 'b')} (other_identifier "c")) (other_identifier "d")))`,
        );
    });
});
