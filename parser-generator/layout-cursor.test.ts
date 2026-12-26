// The direct cursor operations: ranges, slices, partitions, chunks and counters of `LayoutSession`.
import { describe, expect, test } from 'bun:test';
import { readSourceLayout, type Node } from './lexer.ts';
import { compileLayout, defaultLayout } from './layout.ts';
import { LayoutSession, bounded, sequenceRange, sliceRange } from './layout-cursor.ts';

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
