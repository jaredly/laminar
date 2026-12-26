import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grammar as self } from './self-lexer.ts';
import { toFile, toHighlightFile } from './toFile.ts';
import {
    ActionFault,
    Grammar,
    MatchLimit,
    b,
    list,
    lit,
    many,
    manyItems,
    mrest,
    option,
    rest,
    wrapper,
    type Pat,
    type File,
} from './grammar-lexer.ts';
import { grammarConfig, readFile, compact, dsl, readSourceLayout, type Node } from './lexer.ts';
import { type LayoutLevel, type PatternKind } from './layout.ts';
import { sourceFromNode } from './legacy-input.ts';
import { sequenceRange } from './layout-cursor.ts';
import { captureSourceSyntax, captureSyntax } from './highlight.ts';
import type { SyntaxDescription } from './highlight-metadata.ts';

const layouts: Record<string, readonly LayoutLevel[]> = {
    strict: ['\n', ' ', ':'],
    value: ['\n', ':', ' '],
    loose: ['\n', ':', [' ', '']],
    reverseAlias: ['\n', ':', ['', ' ']],
};
const nodes = (kind: PatternKind, ...children: Node[]) => dsl.list(kind, children);
const source = (text: string) => readSourceLayout(text).root;
const path = () => list('', b('left', 'id'), lit('.'), b('right', 'id'));
const pathAction = ({ left, right }: any) => left.text + '.' + right.text;
const grammar = (defaultLayout = 'strict') => {
    const g = new Grammar({ defaultLayout }, layouts);
    g.add('Strict', [option(path(), pathAction)]);
    g.add('Loose', [option(path(), pathAction)], { layout: 'loose' });
    return g;
};
function success<T>(
    result: { type: 'failure'; failure: unknown } | { type: 'success'; value: T },
): T {
    expect(result.type).toBe('success');
    if (result.type !== 'success') throw new Error(JSON.stringify(result.failure));
    return result.value;
}
function syntax(g: Grammar, captures: SyntaxDescription['captures'] = []): SyntaxDescription {
    return {
        rules: Object.fromEntries(
            Object.entries(g.rules).map(([name, options]) => [name, options.map((o) => o.pat)]),
        ),
        layouts: g.layoutDefinitions,
        defaultLayout: g.config.defaultLayout,
        ruleLayouts: Object.fromEntries(
            Object.entries(g.ruleOptions).flatMap(([name, options]) =>
                options.layout ? [[name, options.layout]] : [],
            ),
        ),
        reserved: [],
        keywords: [],
        captures,
    };
}

test('loose caller passes original adjacency to an unannotated strict-default callee', () => {
    const g = grammar();
    g.add('TopItem', [option(b('value', 'Strict'), ({ value }: any) => value)], {
        layout: 'loose',
    });
    expect(success(g.parseSource('TopItem', source('a.b')))).toBe('a.b');
    for (const text of ['a . b', 'a. b', 'a .b'])
        expect(g.parseSource('TopItem', source(text)).type).toBe('failure');
    g.add('TopItem', [option(b('value', 'Loose'), ({ value }: any) => value)]);
    for (const text of ['a.b', 'a . b', 'a. b', 'a .b'])
        expect(success(g.parseSource('TopItem', source(text)))).toBe('a.b');
});

test('unannotated rules reset to a loose grammar default after a strict override', () => {
    const g = grammar('loose');
    g.add('TopItem', [option(b('value', 'Strict'), ({ value }: any) => value)], {
        layout: 'strict',
    });
    expect(success(g.parseSource('TopItem', source('a . b')))).toBe('a.b');
});

test('named expression receives the original [1,4) fragment and bounded action span', () => {
    const g = grammar();
    g.add('Expr', [
        option(list(' ', b('a', 'id'), lit('+'), b('b', 'id')), ({ node }: any) => node),
    ]);
    g.add(
        'TopItem',
        [option(list(':', b('name', 'id'), b('expr', 'Expr')), ({ expr }: any) => expr)],
        { layout: 'value' },
    );
    const contents = source('x: 2 + 3');
    const node = success<Node>(g.parseSource('TopItem', contents));
    // The action's node is a shallow slice of the original sequence, not a grouped list.
    expect(compact(node)).toEqual(['seq', '2', ' ', '+', ' ', '3']);
    expect(node.type).toBe('sequence');
    expect([node.loc, node.end]).toEqual([3, 8]);
    // The trace is evidence about source ranges under the layout they were matched with.
    const trace = g.traceSource('TopItem', contents);
    const owner = contents as Extract<Node, { type: 'sequence' }>;
    // `Expr` matched `2 + 3` under its own layout, not under `TopItem`'s.
    const value = g.layoutForRule('TopItem');
    const expr = g.layoutForRule('Expr');
    expect(trace.layout).toBe(value);
    expect(value).not.toBe(expr);
    expect(trace.evidence.matched(sequenceRange(owner, 1, 4), expr)).toBe(true);
    expect(trace.evidence.matched(sequenceRange(owner, 0, 1), expr)).toBe(false);
    // Evidence is asked under a layout: the same range under another has none.
    expect(trace.evidence.matched(sequenceRange(owner, 1, 4), value)).toBe(false);
    // Tracing is repeatable: the same ranges are matched the second time.
    const again = g.traceSource('TopItem', contents);
    expect(again.evidence.matched(sequenceRange(owner, 1, 4), expr)).toBe(true);
});

test('rest forwards the original suffix after loose aliasing', () => {
    const g = grammar();
    g.add(
        'TopItem',
        [option(list(' ', lit('go'), rest('path', 'Strict')), ({ path }: any) => path)],
        { layout: 'loose' },
    );
    expect(success(g.parseSource('TopItem', source('go a.b')))).toBe('a.b');
    expect(g.parseSource('TopItem', source('go a . b')).type).toBe('failure');
});

test('many and many-items preserve fixed-list child fragments and callee overrides', () => {
    const g = grammar();
    g.add('TopItem', [
        option(wrapper('(', list(',', many('paths', 'Loose'))), ({ paths }: any) => paths),
    ]);
    expect(success(g.parseSource('TopItem', source('(a.b, c . d)')))).toEqual(['a.b', 'c.d']);
    g.add('TopItem', [
        option(
            wrapper('(', list(',', manyItems('items', [b('path', 'Loose'), lit('!')]))),
            ({ items }: any) => items,
        ),
    ]);
    expect(success(g.parseSource('TopItem', source('(a.b, !, c . d, !)')))).toEqual([
        { path: 'a.b' },
        { path: 'c.d' },
    ]);
});

test('multi-rest selects callee layout, preserves alternative order and runs fresh actions', () => {
    const g = grammar();
    let actions = 0;
    g.add(
        'Pair',
        [
            option(
                list(
                    '',
                    b('a', 'id'),
                    lit('.'),
                    b('b', 'id'),
                    b('c', 'id'),
                    lit('.'),
                    b('d', 'id'),
                ),
                () => {
                    actions++;
                    return 'long';
                },
            ),
            option(path(), () => {
                actions++;
                return 'short';
            }),
        ],
        { layout: 'loose' },
    );
    g.add('TopItem', [option(list(' ', mrest('pairs', 'Pair')), ({ pairs }: any) => pairs)], {
        layout: 'loose',
    });
    expect(success(g.parseSource('TopItem', source('a.b c.d')))).toEqual(['long']);
    expect(actions).toBe(1);
    expect(success(g.parseSource('TopItem', source('a.b c.d')))).toEqual(['long']);
    expect(actions).toBe(2);
    g.add('Pair', [option(path(), pathAction)]);
    expect(success(g.parseSource('TopItem', source('a.b c.d')))).toEqual(['a.b', 'c.d']);
    expect(g.parseSource('TopItem', source('a . b')).type).toBe('failure');
});

test('aliases normalize wrapper singleton coercion in either canonical order', () => {
    for (const active of ['loose', 'reverseAlias']) {
        const g = grammar(active);
        g.add('TopItem', [
            option(wrapper('(', list('', many('items', 'id'))), ({ items }: any) =>
                items.map((n: Node) => compact(n)),
            ),
        ]);
        for (const [text, expected] of [
            ['(a)', ['a']],
            ['(a b)', ['a', 'b']],
            ['()', []],
        ] as const)
            expect(success(g.parseSource('TopItem', source(text)))).toEqual(expected);
    }
});

test('strings enter interpolation originals, preserve literal IDs, and keep fixed boundaries', () => {
    const g = grammar();
    g.add('TopItem', [
        option(
            list('"', b('before', 'chars'), b('path', 'Loose'), b('after', 'chars')),
            ({ before, path, after }: any) => [before.text, path, after.text],
        ),
    ]);
    expect(success(g.parseSource('TopItem', source('"hi ${a . b} end"')))).toEqual([
        'hi ',
        'a.b',
        ' end',
    ]);
    g.add('TopItem', [
        option(wrapper('(', list(',', many('paths', 'Loose'))), ({ paths }: any) => paths),
    ]);
    expect(g.parseSource('TopItem', source('(a., b)')).type).toBe('failure');
    expect(g.parseSource('TopItem', source('(a.;b)')).type).toBe('failure');
    expect(g.parseSource('TopItem', source('(a.b,c.d\ne.f,g.h)')).type).toBe('failure');
    expect(success(g.parseSource('TopItem', source('(a.b,\nc.d)')))).toEqual(['a.b', 'c.d']);
    // A singleton fixed list can collapse to a projected layout list without losing its children.
    expect(success(g.parseSource('TopItem', source('(a.b,)')))).toEqual(['a.b']);
});

test('ordinary synthetic trees adapt logical boundaries through the legacy-input adapter', () => {
    const tree = nodes('', dsl.i('a'), dsl.o('.'), dsl.i('b'));
    const g = grammar();
    expect(success(g.parse('Loose', tree))).toBe('a.b');
    expect(success(g.parse('Strict', tree))).toBe('a.b');
    expect(g.parse('Strict', nodes(' ', dsl.i('a'), dsl.o('.'), dsl.i('b'))).type).toBe('failure');
    // Grammars without declarations use the fixed default layout: grouped input is adapted to
    // sequence boundaries once and matched like source, so the action sees a source node.
    const legacy = new Grammar();
    const pattern = list(':', b('name', 'id'), b('value', 'any'));
    legacy.add('TopItem', [option(pattern, ({ node }: any) => node)]);
    const colon = nodes(':', dsl.i('x'), dsl.i('a'));
    expect(compact(success<Node>(legacy.parse('TopItem', colon)))).toEqual(['seq', 'x', ':', 'a']);
    expect(legacy.parsePat(pattern, colon).type).toBe('success');
    // A grouping that disagrees with the layout is reinterpreted, exactly as the source is.
    const grouped = nodes(':', dsl.i('x'), nodes(' ', dsl.i('a'), dsl.i('b')));
    expect(legacy.parse('TopItem', grouped).type).toBe('failure');
    expect(legacy.parseSource('TopItem', source('x: a b')).type).toBe('failure');
    // An explicit single-entry or empty grouping keeps its boundary.
    legacy.add('Lines', [
        option(list('\n', many('items', 'any')), ({ items }: any) => items.length),
    ]);
    expect(success(legacy.parse('Lines', nodes('\n', nodes(' ', dsl.i('a'), dsl.i('b')))))).toBe(1);
    expect(success(legacy.parse('Lines', nodes('\n')))).toBe(0);
    expect(g.parsePatSource(path(), source('a.b')).type).toBe('success');
    const looseView = nodes(' ', dsl.i('a'), dsl.o('.'), dsl.i('b'));
    expect(g.parse('Strict', looseView).type).toBe('failure');
});

test('failed layouts and action faults cannot poison later alternatives or projection frames', () => {
    const g = grammar();
    g.add(
        'TopItem',
        [
            option(b('bad', 'Strict'), () => 'bad'),
            option(b('good', 'Loose'), ({ good }: any) => good),
        ],
        { layout: 'loose' },
    );
    const contents = source('a . b');
    const before = JSON.stringify(contents);
    expect(success(g.parseSource('TopItem', contents))).toBe('a.b');
    expect(JSON.stringify(contents)).toBe(before);
    g.add('TopItem', [
        option(b('path', 'Loose'), () => {
            throw new ActionFault('try again');
        }),
        option(b('path', 'Loose'), ({ path }: any) => path),
    ]);
    expect(success(g.parseSource('TopItem', contents))).toBe('a.b');
    const trace = g.traceSource('TopItem', contents);
    expect(trace.faults.map((f) => [f.loc, f.end])).toEqual([[0, 5]]);
});

test('source matching budgets include projection, malformed input, empty repetition and recursion', () => {
    const g = grammar();
    g.add('TopItem', [option(b('value', 'Loose'), ({ value }: any) => value)]);
    const large = source(Array.from({ length: 4000 }, () => 'x').join(' '));
    expect(() => g.parseSource('TopItem', large, { maxSteps: 10 })).toThrow(MatchLimit);
    // Depth is the matcher's own recursion: a rule that descends through wrappers counts it.
    const nest = new Grammar();
    nest.add('Deep', [
        option(wrapper('(', b('inner', 'Deep')), ({ inner }: any) => inner + 1),
        option(b('leaf', 'id'), () => 0),
    ]);
    const deep = source('('.repeat(80) + 'x' + ')'.repeat(80));
    expect(success(nest.parseSource('Deep', deep))).toBe(80);
    expect(() => nest.parseSource('Deep', deep, { maxDepth: 20 })).toThrow(MatchLimit);
    expect(() => nest.parseSource('Deep', deep, { maxDepth: 20 })).toThrow(/nesting limit/);
    const syntheticDeep = Array.from({ length: 100 }).reduce<Node>(
        (node) => dsl.w('(', node),
        dsl.i('x'),
    );
    expect(() => g.parse('TopItem', syntheticDeep, { maxDepth: 20 })).toThrow(MatchLimit);
    const beyondFixedDepth = Array.from({ length: 1_100 }).reduce<Node>(
        (node) => dsl.w('(', node),
        dsl.i('x'),
    );
    expect(() => nest.parseSource('Deep', beyondFixedDepth, { maxDepth: 2_000 })).toThrow(
        /nesting limit/,
    );
    expect(g.parseSource('TopItem', source('a.')).type).toBe('failure');
    g.add('TopItem', [option(b('same', 'TopItem'))]);
    expect(g.parseSource('TopItem', source('a.b')).type).toBe('failure');
    g.add('TopItem', [option(list(' ', manyItems('empty', [])))], { layout: 'loose' });
    expect(g.parseSource('TopItem', source('a b')).type).toBe('failure');
});

test('action-free matching shares rule layouts, originals, aliases and fresh action independence', () => {
    const g = grammar();
    g.add(
        'TopItem',
        [
            option(b('path', 'Strict'), () => {
                throw new Error('must not execute');
            }),
        ],
        { layout: 'loose' },
    );
    const spec = syntax(g, [{ rule: 'Strict', bindings: { right: 'field' } }]);
    expect(captureSourceSyntax(spec, source('a.b')).captures).toEqual([
        { start: 2, end: 3, role: 'field' },
    ]);
    expect(captureSourceSyntax(spec, source('a . b')).captures).toEqual([]);
    expect(
        captureSyntax(spec, [
            nodes(
                '',
                { type: 'id', text: 'a', loc: 0, end: 1 },
                { type: 'op', text: '.', loc: 1, end: 2 },
                { type: 'id', text: 'b', loc: 2, end: 3 },
            ),
        ]).captures,
    ).toEqual([{ start: 2, end: 3, role: 'field' }]);
    g.add('TopItem', [option(wrapper('(', list(',', many('paths', 'Loose'))))]);
    const repeated = syntax(g, [{ rule: 'Loose', bindings: { right: 'field' } }]);
    expect(
        captureSourceSyntax(repeated, source('(a.b, c . d)')).captures.filter(
            (c) => c.role === 'field',
        ),
    ).toEqual([
        { start: 3, end: 4, role: 'field' },
        { start: 10, end: 11, role: 'field' },
    ]);
    expect(captureSourceSyntax(repeated, source('(a.b, c . d)'), 1)).toEqual({
        captures: [],
        complete: false,
    });
});

test('default source policy is fixed, with an explicit fragment entry and synthetic empty lists', () => {
    const g = new Grammar();
    g.add('TopItem', [
        option(list(' ', b('ann', 'Ann'), b('last', 'id')), ({ node }: any) => node),
    ]);
    g.add('Ann', [option(list(':', b('name', 'id'), b('value', 'id')), ({ node }: any) => node)]);
    expect(compact(success<Node>(g.parseSource('TopItem', source('x: a b'))))).toEqual([
        'seq',
        'x',
        ':',
        'a',
        ' ',
        'b',
    ]);
    const contents = source('x: a b');
    if (contents.type !== 'sequence') throw new Error('expected sequence');
    expect(compact(success<Node>(g.parseInput('Ann', sequenceRange(contents, 0, 2))))).toEqual([
        'seq',
        'x',
        ':',
        'a',
    ]);
    const declared = grammar('loose');
    declared.add('Empty', [option(list(' ', many('items', 'id')), ({ items }: any) => items)]);
    expect(success(declared.parse('Empty', nodes(' ')))).toEqual([]);
    expect(declared.parsePat(list(' ', many('items', 'id')), nodes(' ')).type).toBe('success');
    expect(declared.parseSource('Empty', source(''))).toMatchObject({
        type: 'failure',
        failure: { loc: 0, end: 0, reason: 'source fragment is empty' },
    });
});

test('source wrappers and comment adjacency retain lexical facts through rule matching', () => {
    const g = grammar();
    g.add('TopItem', [
        option(wrapper('[:', list(',', many('paths', 'Loose'))), ({ paths }: any) => paths),
    ]);
    expect(success(g.parseSource('TopItem', source('[:a.b, c . d:]')))).toEqual(['a.b', 'c.d']);
    expect(success(g.parseSource('Loose', source('a/* gap */.b')))).toBe('a.b');
    expect(g.parseSource('Strict', source('a/* gap */.b')).type).toBe('failure');
    expect(() => source('(a.b]')).toThrow();
    g.add('TopItem', [
        option(wrapper('(', list(',', many('values', 'id'))), ({ values, node }: any) => ({
            // Redundant punctuation is normalized: no ledger, no empty entries.
            separators: node.separators,
            values: values.map((value: any) => value.text),
        })),
    ]);
    expect(success(g.parseSource('TopItem', source('(,a,,b,)')))).toEqual({
        separators: undefined,
        values: ['a', 'b'],
    });
    expect(success(g.parseSource('TopItem', source('(a,b)')))).toEqual({
        separators: undefined,
        values: ['a', 'b'],
    });
});

test('successful named actions run again when an enclosing alternative is refused', () => {
    const g = grammar();
    let calls = 0;
    g.add('Loose', [option(path(), () => ++calls)], { layout: 'loose' });
    g.add('TopItem', [
        option(b('value', 'Loose'), () => {
            throw new ActionFault('retry');
        }),
        option(b('value', 'Loose'), ({ value }: any) => value),
    ]);
    expect(success(g.parseSource('TopItem', source('a.b')))).toBe(2);
    expect(calls).toBe(2);
});

test('action-free rest, multi-rest, many-items, strings and wrapper aliases share source provenance', () => {
    const g = grammar();
    const captures: SyntaxDescription['captures'] = [
        { rule: 'Loose', bindings: { right: 'field' } },
        { rule: 'Strict', bindings: { right: 'type' } },
    ];
    const cases: [
        Pat,
        string,
        SyntaxDescription['ruleLayouts'],
        { start: number; end: number; role: 'field' | 'type' }[],
    ][] = [
        [
            list(' ', lit('go'), rest('path', 'Strict')),
            'go a.b',
            { TopItem: 'loose' },
            [{ start: 5, end: 6, role: 'type' }],
        ],
        [
            list(' ', mrest('paths', 'Strict')),
            'a.b c.d',
            { TopItem: 'loose' },
            [
                { start: 2, end: 3, role: 'type' },
                { start: 6, end: 7, role: 'type' },
            ],
        ],
        [
            wrapper('(', list(',', manyItems('items', [b('path', 'Loose'), lit('!')]))),
            '(a.b, !, c . d, !)',
            {},
            [
                { start: 3, end: 4, role: 'field' },
                { start: 13, end: 14, role: 'field' },
            ],
        ],
        [
            list('"', b('before', 'chars'), b('path', 'Strict'), b('after', 'chars')),
            '"hi ${a.b} end"',
            { TopItem: 'loose' },
            [{ start: 8, end: 9, role: 'type' }],
        ],
    ];
    for (const [pat, text, overrides, expected] of cases) {
        g.add('TopItem', [option(pat)]);
        const spec = { ...syntax(g, captures), ruleLayouts: { Loose: 'loose', ...overrides } };
        expect(captureSourceSyntax(spec, source(text)).captures).toEqual(expected);
    }
    g.add('TopItem', [option(wrapper('(', list('', many('values', 'id'))))], {
        layout: 'reverseAlias',
    });
    expect(captureSourceSyntax(syntax(g), source('(a b)')).complete).toBe(true);
    // Nesting is entered only as far as a pattern asks for it: recursion depth is the grammar's own.
    const deep = grammar();
    deep.add('Nested', [option(wrapper('(', b('inner', 'Nested'))), option(b('leaf', 'id'))]);
    deep.add('TopItem', [option(b('nested', 'Nested'))]);
    const nested = (levels: number) =>
        sourceFromNode(
            Array.from({ length: levels }).reduce<Node>((node) => dsl.w('(', node), dsl.i('x')),
        );
    expect(captureSourceSyntax(syntax(deep), nested(3)).complete).toBe(true);
    expect(captureSourceSyntax(syntax(deep), nested(200)).complete).toBe(false);
    // A wrapper pattern that never asks for its contents does not walk them.
    expect(captureSourceSyntax(syntax(g), nested(200)).complete).toBe(true);
});

test('generated executable and action-free metadata apply rule-local declarations end to end', async () => {
    const text = `@layout strict = "\\n" < " " < ":"
@layout loose = "\\n" < ":" < (" " | "")
@config {defaultLayout: strict}
Strict:Id { ["" left:id "." right:id] -> right }
Loose:Id @layout(loose) { ["" left:id "." right:id] -> right }
TopItem:Id @layout(loose) { path:Strict -> path }`;
    const file = success<File>(self.parse('File', readFile(text, grammarConfig).node));
    const directory = mkdtempSync(join(tmpdir(), 'layout-matching-'));
    const lib = join(import.meta.dir, 'grammar-lexer.ts');
    try {
        writeFileSync(join(directory, 'grammar.ts'), toFile(file, { lib, types: lib }));
        writeFileSync(
            join(directory, 'syntax.ts'),
            toHighlightFile(
                file,
                { lib, metadata: join(import.meta.dir, 'highlight-metadata.ts') },
                [{ rule: 'Strict', bindings: { right: 'field' } }],
                [],
            ),
        );
        const { grammar } = await import(join(directory, 'grammar.ts'));
        const { syntax: emitted } = await import(join(directory, 'syntax.ts'));
        expect(success<Node>(grammar.parseSource('TopItem', source('a.b')))).toMatchObject({
            type: 'id',
            text: 'b',
        });
        expect(grammar.parseSource('TopItem', source('a . b')).type).toBe('failure');
        expect(success<Node>(grammar.parseSource('Loose', source('a . b')))).toMatchObject({
            type: 'id',
            text: 'b',
        });
        expect(captureSourceSyntax(emitted, source('a.b')).captures).toEqual([
            { start: 2, end: 3, role: 'field' },
        ]);
        expect(captureSourceSyntax(emitted, source('a . b')).captures).toEqual([]);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
