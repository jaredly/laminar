import { describe, expect, it } from 'bun:test';
import { Code } from '../src/backend/imperative/code.ts';
import { structuralEqual } from '../src/structural-equal.ts';

describe('structuralEqual', () => {
    it('compares primitives by value', () => {
        expect(structuralEqual(1, 1)).toBe(true);
        expect(structuralEqual('a', 'a')).toBe(true);
        expect(structuralEqual(true, true)).toBe(true);
        expect(structuralEqual(null, null)).toBe(true);
        expect(structuralEqual(undefined, undefined)).toBe(true);
        expect(structuralEqual(1n, 1n)).toBe(true);
        expect(structuralEqual('1', 1)).toBe(false);
        expect(structuralEqual(null, undefined)).toBe(false);
        expect(structuralEqual(1n, 1)).toBe(false);
    });

    it('compares NaN equal to itself and 0 equal to -0', () => {
        expect(structuralEqual(NaN, NaN)).toBe(true);
        expect(structuralEqual(Infinity, Infinity)).toBe(true);
        expect(structuralEqual(0, -0)).toBe(true);
        expect(structuralEqual(NaN, 0)).toBe(false);
        expect(structuralEqual(Infinity, -Infinity)).toBe(false);
    });

    it('compares functions and symbols by identity', () => {
        const f = () => 1;
        const g = () => 1;
        const s = Symbol('s');
        expect(structuralEqual(f, f)).toBe(true);
        expect(structuralEqual(f, g)).toBe(false);
        expect(structuralEqual(s, s)).toBe(true);
        expect(structuralEqual(s, Symbol('s'))).toBe(false);
    });

    it('compares arrays element by element in order', () => {
        expect(structuralEqual([1, [2, 3]], [1, [2, 3]])).toBe(true);
        expect(structuralEqual([1, 2], [2, 1])).toBe(false);
        expect(structuralEqual([1], [1, 2])).toBe(false);
        expect(structuralEqual([undefined], [undefined])).toBe(true);
        expect(structuralEqual([undefined], [])).toBe(false);
        expect(structuralEqual([undefined], [null])).toBe(false);
        expect(structuralEqual([], {})).toBe(false);
    });

    it('ignores record key order and treats undefined properties as absent', () => {
        expect(structuralEqual({ a: 1, b: { c: 2 } }, { b: { c: 2 }, a: 1 })).toBe(true);
        expect(structuralEqual({ a: undefined }, {})).toBe(true);
        expect(structuralEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
        expect(structuralEqual({ a: undefined }, { a: null })).toBe(false);
        expect(structuralEqual({ a: undefined }, { a: 0 })).toBe(false);
        expect(structuralEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
        expect(structuralEqual({ a: { b: [1, 2] } }, { a: { b: [1, 2] } })).toBe(true);
        expect(structuralEqual({ a: { b: [1, 2] } }, { a: { b: [2, 1] } })).toBe(false);
    });

    it('omits function and symbol properties, as JSON.stringify does', () => {
        expect(
            structuralEqual({ key: 'x', expression: () => 1 }, { key: 'x', expression: () => 2 }),
        ).toBe(true);
        expect(structuralEqual({ key: 'x', expression: () => 1 }, { key: 'y' })).toBe(false);
        expect(structuralEqual({ a: Symbol('x') }, {})).toBe(true);
    });

    it('compares objects with toJSON by that result', () => {
        const first = new Code({ kind: 'ref', name: 'x' }, 'x');
        const sameText = new Code({ kind: 'text', text: 'x' }, 'x');
        const otherText = new Code({ kind: 'ref', name: 'y' }, 'y');
        expect(structuralEqual(first, sameText)).toBe(true);
        expect(structuralEqual(first, otherText)).toBe(false);
        expect(structuralEqual({ expression: first }, { expression: sameText })).toBe(true);
        expect(structuralEqual({ expression: first }, { expression: otherText })).toBe(false);
        expect(
            structuralEqual(
                { value: { toJSON: () => ({ a: 1, b: 2 }) } },
                { value: { b: 2, a: 1 } },
            ),
        ).toBe(true);
    });

    it('does not treat other built-in objects as empty records', () => {
        expect(structuralEqual(new Map(), new Map())).toBe(false);
        expect(structuralEqual(new Set([1]), new Set([1]))).toBe(false);
        expect(structuralEqual(new Uint8Array([1]), new Uint8Array([1]))).toBe(false);
        const same = new Map();
        expect(structuralEqual(same, same)).toBe(true);
    });
});
