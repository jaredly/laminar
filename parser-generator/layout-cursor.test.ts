// Differential tests for the direct cursor operations (plan stage 2). The oracle is the archived
// projection implementation at 5589c38, loaded from git in its own tree: grouping decisions made
// by `LayoutSession` over unified source sequences must equal the logical grouping the projected
// design produced, without comparing the intentionally different node unions.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { extractBaseline, type ArchivedBaseline } from './archived-baseline.ts';
import { dsl, readSourceLayout, readSourceLayoutTolerant, type Node } from './lexer.ts';
import {
    compileLayout,
    defaultLayout,
    sourceFromNode,
    type CompiledLayout,
    type LayoutLevel,
} from './layout.ts';
import {
    LayoutSession,
    atomAt,
    atomCount,
    bounded,
    isRange,
    rangeSpan,
    sequenceRange,
    sliceRange,
    type LayoutInput,
    type SequenceRange,
} from './layout-cursor.ts';

const ORACLE = '5589c38';
let baseline: ArchivedBaseline;
let oracleLexer: any;
let oracleLayout: any;

beforeAll(async () => {
    baseline = extractBaseline(ORACLE);
    oracleLexer = await baseline.load('parser-generator/lexer.ts');
    oracleLayout = await baseline.load('parser-generator/layout.ts');
});
afterAll(() => baseline?.dispose());

// A deterministic generator keeps failures reproducible by seed.
const mulberry = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
type Rng = () => number;
const pick = <T>(rng: Rng, items: readonly T[]): T => items[Math.floor(rng() * items.length)];

const candidates: LayoutLevel[][] = [
    ['\n', ' ', ':'],
    ['\n', ':', ' '],
    [':', '\n', ' '],
    [' ', ':', '\n'],
    ['\n', ' ', ':', ''],
    ['\n', ':', ' ', ''],
    ['\n', ':', ['', ' ']],
    ['\n', ':', [' ', '']],
    [['\n', ' '], ':'],
    ['\n', [' ', ':']],
    ['\n', '', ' ', ':'],
    ['', '\n', ' ', ':'],
    [['\n', ':'], ' ', ''],
];
const layouts = candidates.filter((levels) => {
    try {
        compileLayout(levels);
        return true;
    } catch {
        return false;
    }
});

const words = ['a', 'b', 'c', 'x1', 'foo', '42', 'Z'];
const ops = ['+', '.', '->', '*', '|', '&&'];
const gaps = [
    ' ',
    '  ',
    '\n',
    ' \n  ',
    '/*c*/',
    ' // line\n',
    ': ',
    ' : ',
    ' :',
    ':\n',
    ' /*x*/ : ',
];

function genSequence(rng: Rng, depth: number): string {
    const count = 1 + Math.floor(rng() * 4);
    let out = '';
    let previous: 'word' | 'op' | 'close' | undefined;
    for (let i = 0; i < count; i++) {
        const kind =
            rng() < 0.15 && depth < 3
                ? pick(rng, ['wrapper', 'string'] as const)
                : rng() < 0.3
                  ? 'op'
                  : 'word';
        let atom: string;
        if (kind === 'wrapper') {
            const open = pick(rng, ['(', '[', '{', '[:', '(:', '{:'] as const);
            const close =
                open.length === 2
                    ? ':' + { '[': ']', '(': ')', '{': '}' }[open[0] as '[']
                    : { '[': ']', '(': ')', '{': '}' }[open as '['];
            // A paired closer after an operator would join it (`&&:`), so keep a space before it.
            atom = open + genFixed(rng, depth + 1) + (open.length === 2 ? ' ' : '') + close;
        } else if (kind === 'string') {
            atom = `"s${rng() < 0.6 ? '${' + genSequence(rng, depth + 1) + '}' : ''}t"`;
        } else if (kind === 'op') atom = pick(rng, ops);
        else atom = pick(rng, words);
        const current = kind === 'op' ? 'op' : kind === 'word' ? 'word' : 'close';
        if (i) {
            const needGap =
                (previous === 'word' && current === 'word') ||
                (previous === 'op' && current === 'op');
            let gap = rng() < 0.3 && !needGap ? '' : pick(rng, gaps);
            // `.:` is one operator; keep an explicit colon away from an operator it would join.
            if (previous === 'op' && gap.startsWith(':')) gap = ' ' + gap;
            out += gap;
        }
        out += atom;
        previous = current;
    }
    return out;
}
function genFixed(rng: Rng, depth: number): string {
    const parts = Array.from({ length: Math.floor(rng() * 4) }, () => genSequence(rng, depth));
    let out = rng() < 0.15 ? pick(rng, [',', ';', ', ', ' ,,']) : '';
    parts.forEach((part, i) => {
        if (i) out += pick(rng, [',', ', ', ';', ' ; ', ',,', ',\n', ', /*c*/ ']);
        out += part;
    });
    if (parts.length && rng() < 0.2) out += pick(rng, [',', ';', ',,']);
    if (!parts.length && rng() < 0.4) out += pick(rng, [',', ';', ' ']);
    return out;
}
const genFile = (rng: Rng) =>
    Array.from({ length: 1 + Math.floor(rng() * 3) }, () => genSequence(rng, 0)).join(
        pick(rng, ['\n', '\n\n', ',', ';', ' ; ']),
    );

const garbageAlphabet = [
    '(',
    ')',
    '[',
    ']',
    '{',
    '}',
    '"',
    '${',
    ',',
    ';',
    ':',
    ' ',
    '\n',
    'a',
    'b',
    '+',
    '.',
    "'",
    '/*',
    '//',
    '<',
    '>',
];
const genGarbage = (rng: Rng) =>
    Array.from({ length: 2 + Math.floor(rng() * 14) }, () => pick(rng, garbageAlphabet)).join('');

/** Every sequence of a tree, depth first, identically for both node models. */
function* sequencesOf(node: any): Generator<any> {
    if (!node) return;
    if (node.type === 'sequence') {
        yield node;
        for (const atom of [node.head, ...node.tail.map((t: any) => t.atom)])
            yield* sequencesOf(atom);
    } else if (node.type === 'wrapper') yield* sequencesOf(node.child);
    else if (node.type === 'list') for (const child of node.children) yield* sequencesOf(child);
}

type Shape = string | { list: string; items: Shape[] } | { wrapper: string; child?: Shape };

/** The logical grouping an oracle projection produced, as a neutral shape. */
function oracleShape(node: any): Shape | undefined {
    if (!node) return undefined;
    if (node.type === 'id' || node.type === 'op') return node.text;
    if (node.type === 'wrapper') return { wrapper: node.kind, child: oracleShape(node.child) };
    return {
        list: node.kind,
        items: node.children.map((child: any) => oracleShape(child) as Shape),
    };
}

/** The same logical grouping, derived only from the direct cursor operations. */
function directShape(
    session: LayoutSession,
    layout: CompiledLayout,
    input: LayoutInput,
): Shape | undefined {
    if (isRange(input)) {
        if (input.start === input.end) return undefined;
        if (input.end - input.start === 1 && input.boundary === undefined)
            return directShape(session, layout, atomAt(input.owner, input.start));
        const kind = session.outerKind(input, layout)!;
        return {
            list: kind,
            items: session
                .children(input, layout)
                .map((child) => directShape(session, layout, child) as Shape),
        };
    }
    switch (input.type) {
        case 'id':
        case 'op':
            return input.text;
        case 'empty':
            return undefined;
        case 'sequence':
            return directShape(session, layout, sequenceRange(input));
        case 'wrapper':
            return {
                wrapper: input.kind,
                child: input.child ? directShape(session, layout, input.child) : undefined,
            };
        case 'list': {
            if (input.kind === '"')
                return {
                    list: '"',
                    items: input.children.map(
                        (child) => directShape(session, layout, child) as Shape,
                    ),
                };
            const items = input.children.flatMap((child) => {
                const shape = directShape(session, layout, child);
                return shape === undefined ? [] : [shape];
            });
            return items.length > 1 ? { list: input.kind, items } : items[0];
        }
    }
}

const rangesOf = (rng: Rng, length: number): [number, number][] => {
    const picked: [number, number][] = [[0, length]];
    for (let i = 0; i < 6; i++) {
        const start = Math.floor(rng() * (length + 1));
        picked.push([start, start + Math.floor(rng() * (length - start + 1))]);
    }
    return picked;
};

/** Compare one text under every layout; returns how many ranges were checked. */
function compareText(text: string, rng: Rng, tolerant = false): number {
    const read = tolerant ? readSourceLayoutTolerant(text).root : readSourceLayout(text).root;
    let oracleRoot: any;
    try {
        oracleRoot = tolerant
            ? oracleLexer.readSourceLayoutTolerant(text).root
            : oracleLexer.readSourceLayout(text).root;
    } catch {
        expect(() => readSourceLayout(text)).toThrow();
        return 0;
    }
    let checked = 0;
    const ours = [...sequencesOf(read)];
    const theirs = [...sequencesOf(oracleRoot)];
    expect(ours.length).toBe(theirs.length);
    // Gap classes were decided once by the reader; they must equal the oracle's classification.
    ours.forEach((sequence, index) => {
        const oracle = theirs[index];
        expect(sequence.tail.length).toBe(oracle.tail.length);
        sequence.tail.forEach((pair: any, i: number) =>
            expect(pair.gap.kind).toBe(
                // the oracle's classifier, applied to its own gap
                (oracleLexer.classifySourceGap as (gap: unknown) => string)(oracle.tail[i].gap),
            ),
        );
    });
    for (const levels of layouts) {
        const layout = compileLayout(levels);
        const oracleCompiled = oracleLayout.compileLayout(levels);
        expect(layout.classes).toEqual(oracleCompiled.classes);
        const session = new LayoutSession();
        // Whole root, through the file-level entry as production would call it.
        const rootFrame = oracleLayout.projectFragment(
            oracleLayout.sourceFragment(oracleRoot),
            oracleCompiled,
        );
        expect(directShape(session, layout, read)).toEqual(oracleShape(rootFrame.node));
        checked++;
        ours.forEach((sequence, index) => {
            const oracle = theirs[index];
            for (const [start, end] of rangesOf(rng, atomCount(sequence))) {
                const range = sequenceRange(sequence, start, end);
                const frame = oracleLayout.projectFragment(
                    oracleLayout.sequenceFragment(oracle, start, end),
                    oracleCompiled,
                );
                const expected = oracleShape(frame.node);
                expect(directShape(session, layout, range)).toEqual(expected);
                // Repeated lookups under the same and a different layout agree (cache isolation).
                expect(directShape(session, layout, range)).toEqual(expected);
                expect(directShape(new LayoutSession(), layout, range)).toEqual(expected);
                const kind = session.outerKind(range, layout);
                expect(kind).toBe(frame.node?.type === 'list' ? frame.node.kind : undefined);
                if (end - start > 1) {
                    const part = session.partition(range, layout);
                    expect(part.kind).toBe(frame.node.kind);
                    expect(part.count).toBe(frame.children.length);
                    frame.children.forEach((child: any, i: number) => {
                        expect([part.bounds[i], part.bounds[i + 1]]).toEqual([
                            child.fragment.start,
                            child.fragment.end,
                        ]);
                        expect(part.child(i)).toMatchObject({
                            start: child.fragment.start,
                            end: child.fragment.end,
                        });
                    });
                    // A shallow slice keeps exact membership and the oracle's span.
                    const slice = sliceRange(range);
                    expect([slice.head, ...slice.tail.map((t) => t.atom)]).toEqual(
                        Array.from({ length: end - start }, (_, i) => atomAt(sequence, start + i)),
                    );
                    expect(slice.head).toBe(atomAt(sequence, start));
                    expect(slice.tail.length).toBe(end - start - 1);
                    expect(rangeSpan(range)).toEqual({
                        loc: frame.node.loc,
                        end: frame.node.end ?? frame.node.loc,
                    });
                    expect({ loc: slice.loc, end: slice.end }).toEqual(rangeSpan(range));
                } else if (end - start === 1) {
                    const slice = sliceRange(range);
                    expect(slice.head).toBe(atomAt(sequence, start));
                    expect(slice.tail).toEqual([]);
                    // Sliced lone fixed lists report the span of what they contain.
                    if (frame.node && frame.node.type !== 'wrapper')
                        expect(rangeSpan(range).loc).toBe(frame.node.loc);
                }
                checked++;
            }
        });
    }
    return checked;
}

describe('direct cursors against the archived projection oracle', () => {
    test('fixed seeds: generated sources under every layout permutation and alias', () => {
        let checked = 0;
        for (let seed = 1; seed <= 90; seed++) {
            const rng = mulberry(seed);
            const text = genFile(rng);
            try {
                checked += compareText(text, rng);
            } catch (error) {
                throw new Error(
                    `seed ${seed}: ${JSON.stringify(text)}: ${(error as Error).message}`,
                );
            }
        }
        expect(checked).toBeGreaterThan(3000);
    });

    test('malformed and recovered input groups like the oracle', () => {
        let checked = 0;
        for (let seed = 1000; seed < 1160; seed++) {
            const rng = mulberry(seed);
            const text = genGarbage(rng);
            try {
                checked += compareText(text, rng, true);
            } catch (error) {
                throw new Error(
                    `seed ${seed}: ${JSON.stringify(text)}: ${(error as Error).message}`,
                );
            }
        }
        expect(checked).toBeGreaterThan(500);
    });

    test('hand-written boundaries: empty, singleton, strings, wrappers, comments', () => {
        for (const text of [
            '',
            '   ',
            '/* only a comment */',
            'a',
            '(a)',
            '()',
            '(,)',
            '[a,]',
            '[a b,]',
            '"x${a: b c}y"',
            'f(x: 1, y: 2 + 3)\nlet z = a.b: c d',
            'a:\nb',
            'a /* c */ b',
            'a/*\n*/b',
            'x:y z\nw',
            '{a,:,, b;:, c}',
            'a.b : c',
            'a;b,c d',
        ])
            compareText(text, mulberry(text.length + 7));
    });

    test('synthetic nodes without offsets group by index, strict then loose then strict', () => {
        const build = (lexer: any) => {
            const { list, w, i, o } = lexer.dsl;
            return list(':', [
                'x',
                list(' ', ['2', o('+'), '3', w('(', list(' ', ['p', 'q']))]),
                list('\n', ['m', 'n']),
                i('tail'),
            ]);
        };
        const input = build({ dsl });
        const oracleSource = oracleLayout.sourceFromNode(build(oracleLexer));
        const source = sourceFromNode(input);
        if (source.type !== 'sequence') throw new Error('expected a sequence');
        expect(
            [source.head, ...source.tail.map((t) => t.atom)].every((atom) => atom.loc === -1),
        ).toBe(true);
        const session = new LayoutSession();
        const strict = compileLayout(['\n', ' ', ':']);
        const loose = compileLayout(['\n', ':', [' ', '']]);
        for (const levels of [
            ['\n', ' ', ':'],
            ['\n', ':', [' ', '']],
            ['\n', ' ', ':'],
        ] as LayoutLevel[][]) {
            const layout = levels === layouts[0] ? strict : compileLayout(levels);
            const oracleCompiled = oracleLayout.compileLayout(levels);
            const frame = oracleLayout.projectFragment(
                oracleLayout.sourceFragment(oracleSource),
                oracleCompiled,
            );
            expect(directShape(session, layout, source)).toEqual(oracleShape(frame.node));
            const range = sequenceRange(source, 1, 4);
            const sub = oracleLayout.projectFragment(
                oracleLayout.sequenceFragment(oracleSource, 1, 4),
                oracleCompiled,
            );
            expect(directShape(session, layout, range)).toEqual(oracleShape(sub.node));
        }
        expect(strict.ranks).not.toEqual(loose.ranks);
    });
});

describe('cursor semantics', () => {
    const sequence = (text: string) => {
        const root = readSourceLayout(text).root;
        if (root.type !== 'sequence') throw new Error('expected a sequence');
        return root;
    };

    test('validation, empty ranges and shallow slices', () => {
        const source = sequence('a b: c\nd');
        expect(() => sequenceRange(source, -1, 2)).toThrow(RangeError);
        expect(() => sequenceRange(source, 2, 1)).toThrow(RangeError);
        expect(() => sequenceRange(source, 0, 5)).toThrow(RangeError);
        expect(() => sliceRange(sequenceRange(source, 2, 2))).toThrow(RangeError);
        const session = new LayoutSession();
        const empty = session.partition(sequenceRange(source, 2, 2), defaultLayout);
        expect([empty.kind, empty.count]).toEqual([undefined, 0]);
        const middle = sliceRange(sequenceRange(source, 1, 3));
        expect(middle).not.toBe(source);
        // The slice shares atoms and gap/atom pairs; no descendant is copied.
        expect(middle.head).toBe(source.tail[0].atom);
        expect(middle.tail[0]).toBe(source.tail[1]);
        expect(middle.leading).toBe(source.tail[0].gap);
        expect(middle.trailing).toBe(source.tail[2].gap);
        const whole = sliceRange(sequenceRange(source));
        expect(whole.tail).toBe(source.tail);
        expect(whole).not.toBe(source);
    });

    test('chunks of consecutive children and explicit one-item boundaries', () => {
        const source = sequence('a b c d');
        const session = new LayoutSession();
        const part = session.partition(sequenceRange(source), defaultLayout);
        expect(part.kind).toBe(' ');
        const chunk = session.chunk(part, 1, 3);
        expect([chunk.start, chunk.end]).toEqual([1, 3]);
        expect(() => session.chunk(part, 2, 2)).toThrow(RangeError);
        const one = bounded(part.child(2), ',');
        expect(session.outerKind(one, defaultLayout)).toBe(',');
        expect(session.partition(one, defaultLayout).count).toBe(1);
        expect(session.outerKind(part.child(2), defaultLayout)).toBeUndefined();
    });

    test('a weakest-class split leaves stronger gaps inside the children', () => {
        const source = sequence('a: b c d');
        const session = new LayoutSession();
        const strict = compileLayout(['\n', ' ', ':']);
        const value = compileLayout(['\n', ':', ' ']);
        const byStrict = session.partition(sequenceRange(source), strict);
        expect([byStrict.kind, byStrict.bounds]).toEqual([' ', [0, 2, 3, 4]]);
        const byValue = session.partition(sequenceRange(source), value);
        expect([byValue.kind, byValue.bounds]).toEqual([':', [0, 1, 4]]);
        // Reinterpretation under another layout is cached independently.
        expect(session.partition(sequenceRange(source), strict)).toBe(byStrict);
        expect(session.partition(sequenceRange(source), value)).toBe(byValue);
    });

    test('counters follow the benchmark protocol and charge the budget', () => {
        const counters: Record<string, number> = {};
        (globalThis as { __laminarLayoutCounters?: unknown }).__laminarLayoutCounters = counters;
        try {
            let charged = 0;
            const session = new LayoutSession((units) => (charged += units));
            const source = sequence('a b c d e');
            const range = sequenceRange(source);
            session.partition(range, defaultLayout);
            session.partition(range, defaultLayout);
            session.slice(sequenceRange(source, 1, 3));
            expect(counters.cacheMisses).toBe(1);
            expect(counters.cacheHits).toBe(1);
            expect(counters.boundaryScans).toBe(1);
            expect(counters.boundaryClassifications).toBe(4);
            expect(counters.sequenceSlices).toBe(1);
            expect(charged).toBeGreaterThan(0);
            // The direct path allocates no grouping nodes or projection frames.
            expect(counters.groupingNodes).toBe(0);
            expect(counters.projectionFrames).toBe(0);
        } finally {
            delete (globalThis as { __laminarLayoutCounters?: unknown }).__laminarLayoutCounters;
        }
        expect(new LayoutSession().weakestRank(sequenceRange(sequence('a b')), defaultLayout)).toBe(
            1,
        );
    });

    test('deep and wide sequences partition without recursion', () => {
        const wide = sequence(Array.from({ length: 20000 }, (_, i) => `t${i}`).join(' + '));
        const session = new LayoutSession();
        const part = session.partition(sequenceRange(wide), defaultLayout);
        expect(part.kind).toBe(' ');
        expect(part.count).toBe(20000 * 2 - 1);
        const nested = readSourceLayout('('.repeat(100) + 'x' + ')'.repeat(100)).root as Node;
        expect(session.outerKind(nested, defaultLayout)).toBeUndefined();
    });
});
