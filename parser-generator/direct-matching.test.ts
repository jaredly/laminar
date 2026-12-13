// Stage 3 of docs/plans/direct-layout-matching-plan.md: the grammar matcher reads original
// sequence ranges directly. The oracle for logical behaviour is the archived projected matcher at
// 5589c38 (loaded from git, never run in production): both are given the same grammar and the same
// source and must agree on acceptance, action values and the spans actions are given. Nothing
// here compares the intentionally different node shapes.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { extractBaseline, type ArchivedBaseline } from './archived-baseline.ts';
import * as current from './grammar-lexer.ts';
import { ActionFault, MatchLimit, type Grammar } from './grammar-lexer.ts';
import { dsl, readSourceLayout, readSourceLayoutTolerant, type Node } from './lexer.ts';
import type { LayoutLevel } from './layout.ts';
import { LayoutSession } from './layout-cursor.ts';

const ORACLE = '5589c38';
let baseline: ArchivedBaseline;
let oracle: { grammar: any; lexer: any };
beforeAll(async () => {
    baseline = extractBaseline(ORACLE);
    oracle = {
        grammar: await baseline.load('parser-generator/grammar-lexer.ts'),
        lexer: await baseline.load('parser-generator/lexer.ts'),
    };
});
afterAll(() => baseline?.dispose());

const layouts: Record<string, readonly LayoutLevel[]> = {
    strict: ['\n', ' ', ':'],
    value: ['\n', ':', ' '],
    loose: ['\n', ':', [' ', '']],
    reverseAlias: ['\n', ':', ['', ' ']],
    tight: [':', '\n', ' '],
};
const defaults = Object.keys(layouts);

const text = (node: any): any =>
    node && typeof node === 'object' && 'text' in node ? node.text : node;

/** One grammar exercising every pattern and repetition form, built against either module. */
function build(m: any, defaultLayout: string): any {
    const { Grammar, option, list, b, lit, rest, mrest, many, manyItems, wrapper } = m;
    const g = new Grammar({ defaultLayout }, layouts);
    const span = (node: any) => [node.loc, node.end];
    const word = b('w', 'id');
    g.add('Strict', [
        option(list('', b('left', 'id'), lit('.'), b('right', 'id')), (v: any) => [
            'path',
            v.left.text,
            v.right.text,
            span(v.node),
        ]),
    ]);
    g.add(
        'Loose',
        [
            option(list('', b('left', 'id'), lit('.'), b('right', 'id')), (v: any) => [
                'path',
                v.left.text,
                v.right.text,
                span(v.node),
            ]),
        ],
        { layout: 'loose' },
    );
    // Right recursion through a named callee and `rest`; singleton operands are calls, strings
    // and wrappers.
    g.add('Term', [
        option(b('id', 'id'), (v: any) => v.id.text),
        option(wrapper('(', b('inner', 'Sum')), (v: any) => ['paren', v.inner]),
        option(wrapper('[', list(',', many('items', 'Term'))), (v: any) => ['list', v.items]),
        option(list('"', b('a', 'chars'), b('p', 'Loose'), b('z', 'chars')), (v: any) => [
            'str',
            v.a.text,
            v.p,
            v.z.text,
        ]),
        option(b('call', 'Loose'), (v: any) => v.call),
    ]);
    g.add('Sum', [
        option(list(' ', b('l', 'Term'), lit('+'), rest('r', 'Sum')), (v: any) => [
            'sum',
            v.l,
            v.r,
            span(v.node),
        ]),
        option(b('t', 'Term'), (v: any) => v.t),
    ]);
    g.add(
        'Field',
        [
            option(list(':', word, rest('v', 'Sum')), (v: any) => [
                'field',
                v.w.text,
                v.v,
                span(v.node),
            ]),
        ],
        {
            layout: 'value',
        },
    );
    g.add('Seq', [option(list(' ', many('xs', 'Term')), (v: any) => ['seq', v.xs])]);
    g.add('Seq1', [option(list(' ', word, rest('r', 'Seq')), (v: any) => ['seq1', v.w.text, v.r])]);
    g.add('Pair', [
        option(
            list('', b('a', 'id'), lit('.'), b('b', 'id'), b('c', 'id'), lit('.'), b('d', 'id')),
            (v: any) => ['long', v.a.text, v.d.text, span(v.node)],
        ),
        option(list('', b('a', 'id'), lit('.'), b('b', 'id')), (v: any) => [
            'short',
            v.a.text,
            v.b.text,
            span(v.node),
        ]),
        option(list(' ', b('a', 'id'), b('b', 'id')), (v: any) => ['pair', v.a.text, v.b.text]),
        option(list(':', b('a', 'id'), b('b', 'id')), (v: any) => ['colon', v.a.text, v.b.text]),
        option(list('"', b('a', 'chars')), (v: any) => ['string', v.a.text]),
        option(list(',', many('items', 'id')), (v: any) => ['fixed', v.items.length]),
    ]);
    g.add('Pairs', [option(list(' ', mrest('ps', 'Pair')), (v: any) => ['pairs', v.ps])], {
        layout: 'loose',
    });
    g.add('PairsStrict', [option(list(' ', mrest('ps', 'Pair')), (v: any) => ['pairs', v.ps])]);
    g.add('Items', [
        option(
            wrapper('(', list(',', manyItems('items', [b('p', 'Loose'), lit('!')]))),
            (v: any) => ['items', v.items.map((i: any) => i.p)],
        ),
    ]);
    g.add('Tail', [
        option(wrapper('(', list(',', word, rest('more', 'Seq'))), (v: any) => [
            'tail',
            v.w.text,
            v.more,
        ]),
        option(wrapper('(', list('', many('items', 'id'))), (v: any) => [
            'spread',
            v.items.map(text),
        ]),
        option(wrapper('{', list('\n', many('stmts', 'Seq'))), (v: any) => ['block', v.stmts]),
    ]);
    g.add('Mixed', [
        option(list(' ', lit('go'), mrest('ps', 'Pair'), lit('end')), (v: any) => ['go', v.ps]),
        option(
            list(' ', lit('go'), manyItems('xs', [b('k', 'id'), lit('=')]), rest('tail', 'Sum')),
            (v: any) => ['kv', v.xs.map((x: any) => x.k.text), v.tail],
        ),
    ]);
    return g;
}
const rules = [
    'Strict',
    'Loose',
    'Term',
    'Sum',
    'Field',
    'Seq',
    'Seq1',
    'Pairs',
    'PairsStrict',
    'Items',
    'Tail',
    'Mixed',
];

const mulberry = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(rng: () => number, items: readonly T[]): T =>
    items[Math.floor(rng() * items.length)];

const handwritten = [
    'a.b',
    'a . b',
    'a. b',
    'a .b',
    'x: 2 + 3',
    'x:2+3',
    'x: a . b + c.d',
    'a + b + c',
    '(a + b) + c',
    '(a)',
    '()',
    '(a b)',
    '(a, b)',
    '(a,)',
    '(,a,,b,)',
    '(a.b, !, c . d, !)',
    '(a.b, !)',
    '[a, b + c]',
    '[a, [b, c]]',
    '"hi ${a . b} end"',
    '"hi ${a.b} end" + x',
    'a.b c.d',
    'a.b c.d e.f',
    'a . b c . d',
    'a.b c d',
    'a b c d',
    'a:b c:d',
    'a:b c',
    'go a.b c.d end',
    'go a.b "s" end',
    'go a=  b= tail',
    'go k= v + w',
    '{a b\nc d}',
    '{\n}',
    '{a}',
    'f(x)',
    'f(x) + "s" + [a]',
    'a.b\nc.d',
    'a/* gap */.b',
    'a +',
    '+ a',
    'a + + b',
    '(a.b, c.d\ne.f, g.h)',
];
function generated(seed: number, count: number): string[] {
    const rng = mulberry(seed);
    const atoms = [
        'a',
        'b',
        'c',
        '.',
        '+',
        '!',
        '=',
        'go',
        'end',
        '(x)',
        '(a, b)',
        '"s"',
        '[a]',
        '{a}',
        '"p ${a.b}"',
    ];
    const seps = [' ', ' ', ':', '', '', '\n', ': ', ' : ', ', '];
    return Array.from({ length: count }, () => {
        const n = 1 + Math.floor(rng() * 7);
        let out = '';
        for (let i = 0; i < n; i++) {
            if (i) out += pick(rng, seps);
            out += pick(rng, atoms);
        }
        return pick(rng, ['', '', '(', '{']) === '(' ? `(${out})` : out;
    });
}

const parseBoth = (
    sources: string[],
    ruleNames: string[],
    defaultLayout: string,
    compareFailures = true,
) => {
    const now = build(current, defaultLayout);
    const then = build(oracle.grammar, defaultLayout);
    let compared = 0;
    for (const source of sources) {
        let read: Node | undefined, oldRead: any;
        try {
            read = readSourceLayoutTolerant(source).root;
            oldRead = oracle.lexer.readSourceLayoutTolerant(source).root;
        } catch {
            continue;
        }
        for (const rule of ruleNames) {
            const a = now.parseSource(rule, read);
            const b = then.parseSource(rule, oldRead);
            const where = `${defaultLayout} ${rule} ${JSON.stringify(source)}`;
            expect([where, a.type]).toEqual([where, b.type]);
            if (a.type === 'success') expect([where, a.value]).toEqual([where, b.value]);
            else if (compareFailures)
                expect([where, a.failure.loc]).toEqual([where, b.failure.loc]);
            compared++;
        }
    }
    return compared;
};

describe('direct matching agrees with the projected oracle', () => {
    for (const layout of defaults)
        test(`handwritten sources under ${layout}`, () => {
            expect(parseBoth(handwritten, rules, layout, false)).toBeGreaterThan(400);
        });
    for (const layout of ['strict', 'loose', 'reverseAlias'])
        test(`generated sources under ${layout}`, () => {
            expect(
                parseBoth(generated(7 + layout.length, 160), rules, layout, false),
            ).toBeGreaterThan(1500);
        });
    test('a tolerant read of damaged source agrees', () => {
        const damaged = ['(a + b', 'a + b)', '{a b', '"abc', 'a.b ]', '[a, b', 'x: (a +'];
        expect(parseBoth(damaged, rules, 'strict', false)).toBeGreaterThan(50);
    });
    test('action spans on field/Expr subranges are the original atoms', () => {
        const g = build(current, 'strict');
        const read = readSourceLayout('x: 2 + 3').root;
        const result = g.parseSource('Field', read);
        expect(result).toEqual({
            type: 'success',
            value: ['field', 'x', ['sum', '2', '3', [3, 8]], [0, 8]],
        });
    });
});

describe('matching builds no projection', () => {
    test('there is no projection machinery to call, and every entry point matches directly', async () => {
        const layoutModule = await import('./layout.ts');
        for (const name of [
            'ProjectionSession',
            'projectFragment',
            'sourceFragment',
            'sequenceFragment',
            'fragmentFromNode',
            'emptyFragmentFailure',
        ])
            expect(name in layoutModule).toBe(false);
        for (const layout of defaults) {
            const g = build(current, layout);
            for (const source of handwritten) {
                const read = readSourceLayoutTolerant(source).root;
                for (const rule of rules) g.parseSource(rule, read);
            }
        }
        const g = build(current, 'strict');
        g.parse('Strict', dsl.list('', [dsl.i('a'), dsl.o('.'), dsl.i('b')]));
    });
    test('the counters report zero grouping nodes and frames, and count prefix attempts', () => {
        const counters: Record<string, number> = {};
        (globalThis as any).__laminarLayoutCounters = counters;
        try {
            const g = build(current, 'strict');
            const read = readSourceLayout('a.b c.d e.f').root;
            expect(g.parseSource('Pairs', read).type).toBe('success');
        } finally {
            delete (globalThis as any).__laminarLayoutCounters;
        }
        expect(counters.groupingNodes).toBe(0);
        expect(counters.projectionFrames).toBe(0);
        expect(counters.prefixAttempts).toBeGreaterThan(0);
        expect(counters.boundaryScans).toBeGreaterThan(0);
        expect(counters.cacheMisses).toBeGreaterThan(0);
    });
});

describe('repetition forms', () => {
    const run = (rule: string, source: string, layout = 'strict') =>
        build(current, layout).parseSource(rule, readSourceLayout(source).root);

    test('rest hands the remaining original range to a strict callee after a loose caller', () => {
        const g = new current.Grammar({ defaultLayout: 'strict' }, layouts);
        const path = current.list('', current.b('l', 'id'), current.lit('.'), current.b('r', 'id'));
        g.add('Strict', [current.option(path, (v: any) => v.l.text + '.' + v.r.text)]);
        g.add(
            'Top',
            [
                current.option(
                    current.list(' ', current.lit('go'), current.rest('p', 'Strict')),
                    (v: any) => v.p,
                ),
            ],
            { layout: 'loose' },
        );
        const ok = g.parseSource('Top', readSourceLayout('go a.b').root);
        expect(ok).toEqual({ type: 'success', value: 'a.b' });
        expect(g.parseSource('Top', readSourceLayout('go a . b').root).type).toBe('failure');
    });
    test('multi-rest keeps alternative order, shortest prefix first, and the callee layout', () => {
        expect(run('Pairs', 'a.b c.d', 'loose')).toMatchObject({
            type: 'success',
            value: ['pairs', [['long', 'a', 'd', [0, 7]]]],
        });
        // Under the strict default the callee sees two separate operands: neither is a `long`.
        expect(run('PairsStrict', 'a.b c.d').type).toBe('failure');
        expect(run('PairsStrict', 'a b c d')).toMatchObject({
            value: [
                'pairs',
                [
                    ['pair', 'a', 'b'],
                    ['pair', 'c', 'd'],
                ],
            ],
        });
    });
    test('multi-rest operands that are single calls or whole prefixes keep their boundary', () => {
        expect(run('Pairs', 'a.b', 'loose')).toMatchObject({
            value: ['pairs', [['short', 'a', 'b', [0, 3]]]],
        });
        expect(run('Pairs', 'a.b c d', 'loose')).toMatchObject({
            value: [
                'pairs',
                [
                    ['short', 'a', 'b', [0, 3]],
                    ['pair', 'c', 'd'],
                ],
            ],
        });
        // A string or colon operand is not a list the callee's options accept, as before.
        expect(run('Pairs', '"s" "t"', 'loose').type).toBe('failure');
        expect(run('Pairs', 'a:b c.d', 'loose').type).toBe('failure');
    });
    test('many stops at the first refusal and leaves the tail to the next pattern', () => {
        expect(run('Seq', 'a b c')).toMatchObject({ value: ['seq', ['a', 'b', 'c']] });
        expect(run('Seq1', 'a b c')).toMatchObject({ value: ['seq1', 'a', ['seq', ['b', 'c']]] });
        // The tail is a single operand: it is not coerced into a list.
        expect(run('Seq1', 'a b').type).toBe('failure');
    });
    test('many-items consumes whole groups and refuses a partial one', () => {
        expect(run('Items', '(a.b, !, c.d, !)')).toMatchObject({
            value: [
                'items',
                [
                    ['path', 'a', 'b', [1, 4]],
                    ['path', 'c', 'd', [9, 12]],
                ],
            ],
        });
        expect(run('Items', '(a.b, !, c.d)').type).toBe('failure');
        expect(run('Items', '()').type).toBe('success');
    });
    test('aliases normalize singleton wrapper coercion in either canonical order', () => {
        for (const layout of ['loose', 'reverseAlias'])
            for (const [source, expected] of [
                ['(a)', ['a']],
                ['(a b)', ['a', 'b']],
                ['()', []],
            ] as const)
                expect(run('Tail', source, layout)).toMatchObject({
                    value: ['spread', expected],
                });
    });
    test('recursion through rest terminates and refuses a trailing operator', () => {
        const long = Array.from({ length: 400 }, (_, i) => 'a' + (i % 7)).join(' + ');
        expect(run('Sum', long).type).toBe('success');
        expect(run('Sum', long + ' +').type).toBe('failure');
        expect(run('Sum', '(((a)))').type).toBe('success');
    });
    test('synthetic singleton boundaries are kept explicit', () => {
        const g = build(current, 'strict');
        g.add('Lines', [
            current.option(
                current.list('\n', current.many('items', 'Seq')),
                (v: any) => v.items.length,
            ),
        ]);
        const one = dsl.list('\n', [dsl.list(' ', [dsl.i('a'), dsl.i('b')])]);
        expect(g.parse('Lines', one)).toEqual({ type: 'success', value: 1 });
        expect(g.parse('Lines', dsl.list('\n', []))).toEqual({ type: 'success', value: 0 });
        const two = dsl.list('\n', [
            dsl.list(' ', [dsl.i('a'), dsl.i('b')]),
            dsl.list(' ', [dsl.i('c'), dsl.i('d')]),
        ]);
        expect(g.parse('Lines', two)).toEqual({ type: 'success', value: 2 });
        // Singleton lists collapse onto their entry when read as a node, not as a boundary.
        expect(g.parse('Seq', dsl.list(' ', [dsl.i('a')]))).toMatchObject({ type: 'success' });
    });
});

describe('sessions, caches and limits', () => {
    test('a shared document session carries structure, never results or budgets', () => {
        const g = build(current, 'loose');
        const read = readSourceLayout('a.b c.d e.f g.h i.j').root;
        const counters: Record<string, number> = {};
        (globalThis as any).__laminarLayoutCounters = counters;
        // Sessions read the benchmark counters once, when they are made.
        const session = new LayoutSession();
        let fresh: any, again: any;
        try {
            fresh = g.parseSource('Pairs', read, { session });
            const misses = counters.cacheMisses;
            again = g.parseSource('Pairs', read, { session });
            // The second operation finds the partitions it needs already made.
            expect(counters.cacheMisses).toBe(misses);
            expect(counters.cacheHits).toBeGreaterThan(0);
        } finally {
            delete (globalThis as any).__laminarLayoutCounters;
        }
        expect(again).toEqual(fresh);
        // An exhausted budget in one operation does not leak into the next one.
        expect(() => g.parseSource('Pairs', read, { session, maxSteps: 5 })).toThrow(MatchLimit);
        expect(g.parseSource('Pairs', read, { session })).toEqual(fresh);
    });
    test('actions run afresh for every successful application', () => {
        let calls = 0;
        const g = new current.Grammar({}, layouts);
        g.add('Item', [current.option(current.b('x', 'id'), () => ++calls)]);
        g.add('Top', [
            current.option(current.list(' ', current.many('xs', 'Item')), () => {
                throw new ActionFault('retry');
            }),
            current.option(current.list(' ', current.many('xs', 'Item')), (v: any) => v.xs),
        ]);
        const read = readSourceLayout('a b').root;
        expect(g.parseSource('Top', read)).toEqual({ type: 'success', value: [3, 4] });
        expect(calls).toBe(4);
        expect(g.parseSource('Top', read)).toEqual({ type: 'success', value: [7, 8] });
    });
    test('failures cached for one layout do not answer another', () => {
        const g = build(current, 'strict');
        // `a . b` fails strictly and matches loosely, in either order of attempts.
        const read = readSourceLayout('a . b').root;
        for (const order of [
            ['Strict', 'Loose'],
            ['Loose', 'Strict'],
        ])
            expect(order.map((rule) => g.parseSource(rule, read).type)).toEqual(
                order.map((rule) => (rule === 'Loose' ? 'success' : 'failure')),
            );
    });
    test('work limits cover scans, prefix attempts and recursion', () => {
        const g = build(current, 'strict');
        const many = readSourceLayout(Array.from({ length: 300 }, () => 'a b').join(' ')).root;
        expect(() => g.parseSource('PairsStrict', many, { maxSteps: 50 })).toThrow(MatchLimit);
        const deep = readSourceLayout('('.repeat(80) + 'x' + ')'.repeat(80)).root;
        expect(g.parseSource('Term', deep).type).toBe('success');
        expect(() => g.parseSource('Term', deep, { maxDepth: 20 })).toThrow(MatchLimit);
        // The same bounded input stays bounded when it is refused.
        const bad = readSourceLayout(Array.from({ length: 60 }, () => 'a +').join(' ') + ' +').root;
        let steps = 0;
        try {
            g.parseSource('Sum', bad, { maxSteps: 1_000_000 });
        } catch {
            steps = -1;
        }
        expect(steps).toBe(0);
    });
    test('prefix attempts stay within a ceiling on ambiguous repetitions', () => {
        const attempts = (rule: string, layout: string, text: string) => {
            const counters: Record<string, number> = {};
            (globalThis as any).__laminarLayoutCounters = counters;
            try {
                build(current, layout).parseSource(rule, readSourceLayout(text).root);
            } finally {
                delete (globalThis as any).__laminarLayoutCounters;
            }
            return counters.prefixAttempts ?? 0;
        };
        const operands = Array.from({ length: 24 }, (_, i) => `a${i}.b${i}`).join(' ');
        const accepted = attempts('Pairs', 'loose', operands);
        const refused = attempts('Pairs', 'loose', operands + ' c');
        expect(accepted).toBeGreaterThan(0);
        expect(accepted).toBeLessThan(prefixCeiling.accepted);
        expect(refused).toBeLessThan(prefixCeiling.refused);
    });
});

/** From the first measurement (72 and 77; inventory, stage 3 record): a regression guard, not a target. */
const prefixCeiling = { accepted: 150, refused: 160 };

describe('refusals build their words only when read', () => {
    const grammar = () => {
        const g = new current.Grammar({});
        g.add('Pair', [
            current.option(current.list(' ', current.b('a', 'id'), current.lit('x')), () => 1),
            current.option(current.list(':', current.b('a', 'id'), current.b('c', 'id')), () => 2),
        ]);
        return g;
    };
    test('a refused rule gives the same reason, options and node as an eager message would', () => {
        const result = grammar().parseSource('Pair', readSourceLayout('a y').root);
        if (result.type !== 'failure') throw new Error('expected a refusal');
        const failure = result.failure;
        expect(failure.reason).toBe('no option of rule Pair matched.');
        expect(failure.loc).toBe(0);
        const options = failure.children!;
        expect(options.map((child) => child.rule?.option)).toEqual([0, 1]);
        expect(options[0].reason).toBe('list item 1: literal mismatch, found "y", expected "x"');
        expect(options[1].reason).toBe('expected ":" list, found " "');
        // The node each option was about is the source as matched: a shallow sequence of the item.
        for (const option of options) expect(option.rule?.node).toMatchObject({ type: 'sequence' });
        expect(options[0].rule?.node).toBe(options[1].rule?.node);
        // Reading again returns the same things: nothing is rebuilt.
        expect(failure.children).toBe(options);
    });
    test('a refusal is its own result and stays one through rewording', () => {
        const g = grammar();
        const result = g.parseSource('Pair', readSourceLayout('a y').root);
        expect(result.type).toBe('failure');
        if (result.type !== 'failure') return;
        expect(Object.is(result.failure, result)).toBe(true);
        const wrapped = new current.Refusal('plain', 3, 5);
        expect(wrapped).toMatchObject({ type: 'failure', reason: 'plain', loc: 3, end: 5 });
        expect(wrapped.reworded((n: number) => `n=${n}`, 7).reason).toBe('n=7');
        expect(wrapped.withRule({ name: 'R', option: 0, node: dsl.i('x') }).rule?.name).toBe('R');
    });
    test('reading a refusal after its operation ran out of budget does not throw', () => {
        const g = grammar();
        const result = g.parseSource('Pair', readSourceLayout('a y').root, { maxSteps: 40 });
        if (result.type !== 'failure') throw new Error('expected a refusal');
        expect(() => result.failure.children).not.toThrow();
    });
});
