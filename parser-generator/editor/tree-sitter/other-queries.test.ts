// The queries of the grammar other than highlights (queries.ts): brackets.scm, indents.scm,
// locals.scm, outline.scm, tags.scm and runnables.scm, run through the built parser on small
// fixtures, and every query over the accepted corpus. highlight-parity.test.ts covers highlights.
//
// Nodes are read while their tree is alive: a tree is freed by `tree.delete()`, and a node from it
// reads garbage after that. So each helper copies what it needs before it returns.
import { beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Query, type Language, type Node, type Parser, type Tree } from 'web-tree-sitter';
import laminarEditor from '../../../src/frontend/laminar-editor.ts';
import { parseSource } from '../../../src/parse.ts';
import { corpus } from './laminar-parity.ts';
import { laminarCstPath, loadGenerated } from './laminar-build.ts';
import { generatedQueries } from './make.ts';

let parser: Parser;
let language: Language;
let text: Record<string, string>;
let compiled: Record<string, Query>;

beforeAll(async () => {
    ({ parser, language } = await loadGenerated());
    text = generatedQueries(readFileSync(laminarCstPath, 'utf8'), laminarEditor);
    compiled = Object.fromEntries(
        Object.entries(text).map(([name, source]) => [name, new Query(language, source)]),
    );
}, 60_000);

/** A captured node, copied out of its tree. */
type Cap = { name: string; type: string; start: number; end: number; text: string };

/** Parse a text and run `use` on its tree, then free the tree. */
function withTree<T>(source: string, use: (tree: Tree) => T): T {
    const tree = parser.parse(source)!;
    try {
        return use(tree);
    } finally {
        tree.delete();
    }
}

const copy = (name: string, node: Node, source: string): Cap => ({
    name,
    type: node.type,
    start: node.startIndex,
    end: node.endIndex,
    text: source.slice(node.startIndex, node.endIndex),
});

/** The captures of a query on a text, in the order the query gives them, and its matches. */
function run(file: string, source: string) {
    return withTree(source, (tree) => {
        const captures = compiled[file]
            .captures(tree.rootNode)
            .map((c) => copy(c.name, c.node, source));
        const matches = compiled[file]
            .matches(tree.rootNode)
            .map((m) => m.captures.map((c) => copy(c.name, c.node, source)));
        return { captures, matches };
    });
}

/** The first capture with a name in a match. */
const named = (match: Cap[], name: string) => {
    const found = match.find((c) => c.name === name);
    if (!found) throw new Error(`no capture @${name} in the match`);
    return found;
};

describe('every query compiles', () => {
    test('each file is a query against the built parser, and injections says nothing', () => {
        expect(Object.keys(text).sort()).toEqual(
            [
                'brackets.scm',
                'highlights.scm',
                'indents.scm',
                'injections.scm',
                'locals.scm',
                'outline.scm',
                'runnables.scm',
                'tags.scm',
            ].sort(),
        );
        for (const name of Object.keys(compiled)) expect(compiled[name]).toBeDefined();
        expect(run('injections.scm', 'fn f(a) { "x" }').captures).toEqual([]);
    });
});

describe('brackets.scm', () => {
    /** Each pair of an opening and a closing token, as the text from one to the other, in order. */
    const pairs = (source: string) =>
        run('brackets.scm', source)
            .matches.map((m) => ({
                start: named(m, 'open').start,
                text: source.slice(named(m, 'open').start, named(m, 'close').end),
            }))
            .sort((a, b) => a.start - b.start)
            .map((p) => p.text);

    test('nested angle brackets pair the outer and the inner pair', () => {
        expect(pairs('f :: Box<Box<a>> => Int')).toEqual(['<Box<a>>', '<a>']);
    });

    test('a string and its interpolation, with a string inside it', () => {
        expect(pairs('fn f(a) { "p ${g("q")} r" }')).toEqual([
            '(a)',
            '{ "p ${g("q")} r" }',
            '"p ${g("q")} r"',
            '${g("q")}',
            '("q")',
            '"q"',
        ]);
    });
});

describe('indents.scm', () => {
    const regions = (source: string) =>
        run('indents.scm', source)
            .captures.filter((c) => c.name === 'indent')
            .map((c) => `${c.type}: ${c.text.split('\n')[0]}`)
            .sort();

    test('nested blocks and calls are indented regions', () => {
        const source = 'fn f(a) {\n  let x = g(\n    a\n  )\n  {x: 1}\n}\n';
        // The function's parentheses and body, the call's arguments, and the record.
        expect(regions(source)).toEqual(
            [
                'arguments: (',
                'block: {',
                'function_declaration: fn f(a) {',
                'record_expression: {x: 1}',
            ].sort(),
        );
    });

    test('an unclosed block is still a region, closed by the brace that the parser inserts at the end', () => {
        // The parser inserts a missing `}` (zero width) where the file ends, and the region ends there.
        const source = 'fn f(a) {\n  let x = g(a)\n  x';
        const block = run('indents.scm', source).matches.find(
            (m) => named(m, 'indent').type === 'block',
        );
        expect(block).toBeDefined();
        expect(named(block!, 'end')).toMatchObject({
            type: '}',
            start: source.length,
            end: source.length,
            text: '',
        });
    });
});

describe('outline.scm and tags.scm', () => {
    // One item of each kind, and a function and a constant inside an impl.
    const items = [
        'const answer = 42',
        'alias Box(a) = {value: a}',
        'type Opt = Option(Int)',
        'effect Log',
        'add :: (Int, Int) => Int',
        'test "adds" { 1 }',
        'impl S {',
        '  fn g() { 1 }',
        '  const c = 2',
        '}',
        'fn add(a, b) {',
        '  let (c, d) = (a, b)',
        '  c',
        '}',
    ].join('\n');

    test('outline lists every item, in source order, with the items of an impl inside it', () => {
        const found = run('outline.scm', items)
            .matches.map((m) => ({
                start: named(m, 'item').start,
                what: `${named(m, 'item').type} ${named(m, 'name').text}`,
            }))
            .sort((a, b) => a.start - b.start)
            .map((x) => x.what);
        expect(found).toEqual([
            'const_declaration answer',
            'type_declaration Box',
            'type_declaration Opt',
            'effect_declaration Log',
            'signature_declaration add',
            'test_declaration adds',
            'impl_declaration S',
            'function_declaration g',
            'const_declaration c',
            'function_declaration add',
        ]);
    });

    test('context is the keyword that starts the item', () => {
        const contexts = run('outline.scm', items)
            .matches.map((m) => m.find((c) => c.name === 'context')?.text ?? '-')
            .sort();
        expect(contexts).toEqual(
            ['-', 'alias', 'const', 'const', 'effect', 'fn', 'fn', 'impl', 'test', 'type'].sort(),
        );
    });

    test('tags name each item with its kind', () => {
        const tagged = run('tags.scm', items)
            .matches.map((m) => {
                const kind = m.find((c) => c.name.startsWith('definition.'))!.name;
                return `${kind} ${named(m, 'name').text}`;
            })
            .sort();
        expect(tagged).toEqual(
            [
                'definition.constant answer',
                'definition.constant c',
                'definition.class S',
                'definition.function add',
                'definition.function g',
                'definition.function adds',
                'definition.interface Log',
                'definition.function add',
                'definition.type Box',
                'definition.type Opt',
            ].sort(),
        );
    });
});

describe('runnables.scm', () => {
    test('each test block captures its name text', () => {
        const source = 'test "adds" {\n  1\n}\ntest "subtracts" True\nfn f() { 2 }\n';
        const { captures } = run('runnables.scm', source);
        // `run` places the button. `name` is exposed to a task as ZED_CUSTOM_name.
        expect(captures.filter((c) => c.name === 'run').map((c) => c.text)).toEqual([
            'adds',
            'subtracts',
        ]);
        expect(captures.filter((c) => c.name === 'name').map((c) => c.text)).toEqual([
            'adds',
            'subtracts',
        ]);
        expect(captures.every((c) => c.name === 'run' || c.name === 'name')).toBe(true);
    });

    test('a test with an empty name has no text to run', () => {
        expect(run('runnables.scm', 'test "" True\n').captures).toEqual([]);
    });

    test('every run is tagged for the tasks that match the tag', () => {
        expect(text['runnables.scm']).toContain('(#set! tag laminar-test)');
    });
});

describe('locals.scm', () => {
    const scopeTypes = new Set([
        'block',
        'function_declaration',
        'function_expression',
        'match_arm',
    ]);

    type Definition = {
        name: string;
        /** The nearest scope node, as `type@start`. */
        scope: string;
        /** The position from which the name is in effect. */
        from: number;
        at: number;
    };

    /**
     * What the query gives for a text: each definition with its scope and the position where it
     * takes effect, and each reference that is not a definition. A let takes effect once its
     * statement is read, so in `let x = x` the value still sees the old x. A parameter or an arm
     * takes effect at its own start.
     */
    function analyse(tree: Tree, source: string) {
        const captures = compiled['locals.scm'].captures(tree.rootNode);
        const definitionAt = new Set(
            captures.filter((c) => c.name === 'local.definition').map((c) => c.node.startIndex),
        );
        const definitions: Definition[] = [];
        const references: { name: string; at: number }[] = [];
        for (const c of captures) {
            const name = source.slice(c.node.startIndex, c.node.endIndex);
            if (c.name === 'local.reference' && !definitionAt.has(c.node.startIndex)) {
                references.push({ name, at: c.node.startIndex });
                continue;
            }
            if (c.name !== 'local.definition') continue;
            let scope: Node | null = c.node.parent;
            while (scope && !scopeTypes.has(scope.type)) scope = scope.parent;
            let statement: Node | null = c.node.parent;
            while (
                statement &&
                statement.type !== 'let_statement' &&
                !scopeTypes.has(statement.type)
            )
                statement = statement.parent;
            const from =
                statement?.type === 'let_statement' ? statement.endIndex : c.node.startIndex;
            definitions.push({
                name,
                scope: `${scope!.type}@${scope!.startIndex}`,
                from,
                at: c.node.startIndex,
            });
        }
        return { definitions, references };
    }

    /** The scopes around a position, innermost first. */
    const scopesAt = (tree: Tree, position: number) => {
        const found: string[] = [];
        for (
            let node: Node | null = tree.rootNode.descendantForIndex(position);
            node;
            node = node.parent
        )
            if (scopeTypes.has(node.type)) found.push(`${node.type}@${node.startIndex}`);
        return found;
    };

    /**
     * The definition that a reference at `at` resolves to: among the definitions in effect there,
     * the one in the innermost scope, and the latest of those. Undefined if none is.
     */
    function resolve(source: string, name: string, at: number): number | undefined {
        return withTree(source, (tree) => {
            const { definitions } = analyse(tree, source);
            const scopes = scopesAt(tree, at);
            const candidates = definitions
                .filter((d) => d.name === name && d.from <= at && scopes.includes(d.scope))
                .sort(
                    (a, b) => scopes.indexOf(a.scope) - scopes.indexOf(b.scope) || b.from - a.from,
                );
            return candidates[0]?.at;
        });
    }

    const source = [
        'fn f(a, (b, c)) {',
        '  let x = a',
        '  let x = x',
        '  match x {Some(z) -> z; _ -> 0}',
        '  x',
        '}',
    ].join('\n');

    test('parameters, let and match-arm patterns define names in their scopes', () => {
        const scopes = withTree(source, (tree) => analyse(tree, source).definitions).map((d) => [
            d.name,
            d.scope.split('@')[0],
        ]);
        expect(scopes).toEqual([
            ['a', 'function_declaration'],
            ['b', 'function_declaration'],
            ['c', 'function_declaration'],
            ['x', 'block'],
            ['x', 'block'],
            ['z', 'match_arm'],
        ]);
    });

    test('each alternative of an arm defines its names in the scope of the arm', () => {
        for (const text of [
            'fn f(~x) { match x { A(y) | B(_, y) | y -> y; _ -> 0 } }',
            'fn f(~x) { try g(x) catch { A(y) | B(_, y) | y -> y } }',
            'fn f(~x) ~{ match ~x { A(y) | B(_, y) | y -> y } }',
        ]) {
            const found = withTree(text, (tree) => analyse(tree, text).definitions)
                .filter((d) => d.name === 'y')
                .map((d) => [d.scope.split('@')[0], d.at]);
            const at = [...text.matchAll(/\by\b/g)].map((m) => m.index);
            // The last one is the body's use.
            expect({ text, found }).toEqual({
                text,
                found: at.slice(0, 3).map((start) => ['match_arm', start]),
            });
        }
    });

    test('a reference resolves to the nearest definition that has taken effect', () => {
        const at = (needle: string, nth = 0) => {
            let index = -1;
            for (let i = 0; i <= nth; i++) index = source.indexOf(needle, index + 1);
            return index;
        };
        // Occurrences of x: 0 the first let's pattern, 1 the second let's pattern, 2 the second let's
        // value, 3 the match, 4 the last line.
        // `let x = a`: the value's a is the parameter.
        expect(resolve(source, 'a', at('a', 1))).toBe(at('a', 0));
        // `let x = x`: the value's x is the first let's, since the second has not taken effect.
        expect(resolve(source, 'x', at('x', 2))).toBe(at('x', 0));
        // `match x` sees the second let.
        expect(resolve(source, 'x', at('x', 3))).toBe(at('x', 1));
        // The last x also sees the second let.
        expect(resolve(source, 'x', at('x', 4))).toBe(at('x', 1));
        // The arm's body z is the pattern's z.
        expect(resolve(source, 'z', at('z', 1))).toBe(at('z', 0));
    });

    test('a use before the let of its name is not that let, since a let takes effect after it', () => {
        const early = 'fn g() {\n  x\n  let x = 1\n  x\n}\n';
        expect(resolve(early, 'x', early.indexOf('x'))).toBeUndefined();
        expect(resolve(early, 'x', early.lastIndexOf('x'))).toBe(early.indexOf('let x') + 4);
    });
});

describe('the query metadata is checked when generating', () => {
    const cst = readFileSync(laminarCstPath, 'utf8');
    const withQueries = (queries: Partial<typeof laminarEditor.queries>) =>
        generatedQueries(cst, {
            ...laminarEditor,
            queries: { ...laminarEditor.queries, ...queries },
        });

    test('a definition path that is not a field names the path', () => {
        const bad = { rule: 'Linear', when: 'let', path: 'pat.nothing' };
        expect(() => withQueries({ definitions: [bad] })).toThrow('Linear[let].pat.nothing');
    });

    test('a scope that is not a labelled node names the label', () => {
        expect(() => withQueries({ scopes: ['no_such_node'] })).toThrow('no_such_node');
    });

    test('an item whose name is nested is refused', () => {
        const nested = [
            { rule: 'FileItem', when: 'const', path: 'name.nothing', kind: 'constant' as const },
        ];
        expect(() => withQueries({ items: nested })).toThrow(/FileItem\[const\]\.name\.nothing/);
    });

    test('a context that is not a token of the item is refused', () => {
        const items = [{ rule: 'TypeDecl', path: 'name', kind: 'type' as const, context: 'fn' }];
        expect(() => withQueries({ items })).toThrow('the context fn of TypeDecl.name');
    });
});

describe('corpus', () => {
    const files = corpus();
    const accepted = files.filter((file) => file.accepted);

    /**
     * The outline items of a text: their start, their type, and whether they are inside a block or
     * a `rejects` body. The strict parser's top level has neither, so those are the difference.
     */
    const outlineItems = (source: string) =>
        withTree(source, (tree) =>
            compiled['outline.scm'].matches(tree.rootNode).map((m) => {
                const item = m.captures.find((c) => c.name === 'item')!.node;
                let nested = false;
                for (let p = item.parent; p; p = p.parent)
                    if (p.type === 'block' || p.type === 'rejected_items') nested = true;
                return { start: item.startIndex, type: item.type, nested };
            }),
        );

    test('every query runs over every accepted file without throwing', () => {
        for (const file of accepted)
            for (const name of Object.keys(compiled)) {
                if (name === 'highlights.scm') continue;
                expect(() => run(name, file.text)).not.toThrow();
            }
    });

    test('outline items match the top-level declarations of the strict parser', () => {
        // The strict parser's AST type of each declaration, as the outline names it. An effect is a
        // type alias with a flag, and an impl holds items of its own. Other items (imports, headers,
        // derives) are not outline items and are not counted on either side.
        // A Map, since a plain object has keys such as `constructor`, which a strict type also has.
        const kinds = new Map([
            ['fn', 'function_declaration'],
            ['const', 'const_declaration'],
            ['type-alias', 'type_declaration'],
            ['nominal', 'type_declaration'],
            ['decl', 'signature_declaration'],
            ['test', 'test_declaration'],
            ['impl', 'impl_declaration'],
        ]);
        // A top-level `fn` without a name is an expression, not a declaration.
        const strict = (source: string) => {
            const counts = new Map<string, number>();
            const count = (kind: string) => counts.set(kind, (counts.get(kind) ?? 0) + 1);
            const visit = (item: any) => {
                if (item.type === 'type-alias' && item.effectDeclaration)
                    count('effect_declaration');
                else if (item.type === 'fn' && !item.name) return;
                else if (kinds.has(item.type)) count(kinds.get(item.type)!);
                if (item.type === 'impl') item.items.forEach(visit);
            };
            for (const it of parseSource(source).items) if (it.kind === 'valid') visit(it.value);
            return counts;
        };
        const problems: string[] = [];
        let outlineTotal = 0;
        let nestedTotal = 0;
        let strictTotal = 0;
        for (const file of accepted) {
            const items = outlineItems(file.text);
            outlineTotal += items.length;
            nestedTotal += items.filter((i) => i.nested).length;
            const counted = new Map<string, number>();
            for (const item of items.filter((i) => !i.nested))
                counted.set(item.type, (counted.get(item.type) ?? 0) + 1);
            const expected = strict(file.text);
            strictTotal += [...expected.values()].reduce((sum, n) => sum + n, 0);
            const keys = new Set([...expected.keys(), ...counted.keys()]);
            const same = [...keys].every((k) => (expected.get(k) ?? 0) === (counted.get(k) ?? 0));
            if (!same)
                problems.push(
                    `${file.path}: strict ${JSON.stringify([...expected])} outline ${JSON.stringify([...counted])}`,
                );
        }
        console.log(
            `outline items ${outlineTotal}, of which in a block or rejects body ${nestedTotal}; ` +
                `strict top-level and impl declarations ${strictTotal}`,
        );
        expect(outlineTotal).toBeGreaterThan(0);
        expect(problems).toEqual([]);
    });
});
