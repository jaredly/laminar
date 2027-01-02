// Moving the positions of a cached item to where its text is now (docs/done/aggressive-caching.md,
// Phase 3).
import { describe, expect, it } from 'bun:test';
import { collectLayout, layoutRebase, rebaseValue } from '../src/cache/item-layout.ts';

describe('collectLayout', () => {
    it('lists the offsets of a tree in an order that does not depend on how it was built', () => {
        const a = { type: 'fn', loc: 4, end: 20, args: [{ loc: 8 }, { loc: 11, end: 12 }] };
        const b = { args: [{ loc: 8 }, { end: 12, loc: 11 }], end: 20, loc: 4, type: 'fn' };
        expect(collectLayout([a])).toEqual(collectLayout([b]));
        expect(collectLayout([a, undefined, null])).toEqual(collectLayout([a]));
        expect(collectLayout([a]).sort((x, y) => x - y)).toEqual([4, 8, 11, 12, 20]);
    });

    it('lists no offset for what is no position', () => {
        expect(collectLayout([{ loc: undefined, name: 'loc', nested: { text: 'end' } }])).toEqual(
            [],
        );
    });
});

describe('layoutRebase', () => {
    it('is the same for the same layout and refuses layouts of different lengths', () => {
        expect(layoutRebase([1, 5], [1, 5])).toBe('same');
        expect(layoutRebase([1, 5], [1, 5, 9])).toBeUndefined();
    });

    it('moves every offset when the whole item moved', () => {
        const rebase = layoutRebase([10, 14, 20], [110, 114, 120]);
        expect(rebase).toBeInstanceOf(Function);
        const move = rebase as (n: number) => number;
        expect([10, 12, 20, 25].map(move)).toEqual([110, 112, 120, 125]);
        // No position is left as it was.
        expect(move(-1)).toBe(-1);
    });

    it('moves a token by how much its own start moved, where the text inside was reflowed', () => {
        // The second token moved 2 further than the first: whitespace went between them.
        const move = layoutRebase([10, 14, 30], [10, 16, 32]) as (n: number) => number;
        expect(move(10)).toBe(10);
        // The end of the first token is in the first token.
        expect(move(13)).toBe(13);
        expect(move(14)).toBe(16);
        expect(move(17)).toBe(19);
        expect(move(30)).toBe(32);
    });

    it('refuses layouts that do not pair up', () => {
        // One stored offset in two places now.
        expect(layoutRebase([5, 5], [5, 9])).toBeUndefined();
        // Tokens that changed their order.
        expect(layoutRebase([5, 9], [9, 5])).toBeUndefined();
    });
});

describe('rebaseValue', () => {
    const move = (n: number) => n + 100;

    it('moves every loc and end, wherever they are, and nothing else', () => {
        const value = {
            loc: 1,
            count: 7,
            nested: [{ end: 3, name: 'end', loc: undefined }, new Map([['k', { loc: 2 }]])],
            set: new Set([{ loc: 5 }]),
        };
        expect(rebaseValue(value, move)).toEqual({
            loc: 101,
            count: 7,
            nested: [{ end: 103, name: 'end', loc: undefined }, new Map([['k', { loc: 102 }]])],
            set: new Set([{ loc: 105 }]),
        });
    });

    it('shares what it did not change, and leaves its argument alone', () => {
        const still = { name: 'x', items: [1, 2] };
        const value = { still, moved: { loc: 4 } };
        const result = rebaseValue(value, move);
        expect(result.still).toBe(still);
        expect(result.moved).not.toBe(value.moved);
        expect(value.moved.loc).toBe(4);
        expect(rebaseValue(still, move)).toBe(still);
    });

    it('renames the strings it is asked to', () => {
        const value = { id: 'a/b', list: ['a', 'c'], loc: 1 };
        const result = rebaseValue(value, move, (text) =>
            text.startsWith('a') ? `z${text}` : text,
        );
        expect(result).toEqual({ id: 'za/b', list: ['za', 'c'], loc: 101 });
    });

    it('moves an object held in several places once, and keeps it one object', () => {
        const spot = { loc: 4 };
        const still = { name: 'x' };
        const pair = { spot, still };
        const value = {
            list: [spot, pair, pair],
            map: new Map([['k', spot]]),
            set: new Set<unknown>([pair, still]),
        };
        let moves = 0;
        const result = rebaseValue(value, (n) => (moves++, n + 100));
        const [first, second, third] = result.list as [typeof spot, typeof pair, typeof pair];
        expect(first).toEqual({ loc: 104 });
        expect(second).toBe(third);
        expect(second.spot).toBe(first);
        expect(second.still).toBe(still);
        expect(result.map.get('k')).toBe(first);
        expect(result.set.has(second) && result.set.has(still)).toBe(true);
        expect(result.set.size).toBe(2);
        expect(moves).toBe(1);
        expect(spot.loc).toBe(4);
    });
});
