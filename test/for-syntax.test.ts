import { describe, expect, test } from 'bun:test';
import { formatSource } from '../src/format-source.ts';
import { parseSource } from '../src/parse.ts';

function expression(source: string) {
    const parsed = parseSource(source);
    expect(parsed.diagnostics).toEqual([]);
    const item = parsed.items[0];
    if (item?.kind !== 'valid') throw new Error('expected a valid item');
    return item.value;
}

function withoutLocations(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(withoutLocations);
    if (value && typeof value === 'object')
        return Object.fromEntries(
            Object.entries(value)
                .filter(([key]) => !['loc', 'end', 'sourceName'].includes(key))
                .map(([key, child]) => [key, withoutLocations(child)]),
        );
    return value;
}

describe('for syntax', () => {
    test('parses range bounds with calls, fields and arithmetic', () => {
        const loop = expression('for i in start()..state.count { visit(i) }');
        expect(loop.type).toBe('for');
        if (loop.type !== 'for' || loop.source.type !== 'range') throw new Error('expected range');
        expect(loop.source.start.type).toBe('apply');
        expect(loop.source.end.type).toBe('field');
        for (const source of [
            'for i in 0.. -1 { i }',
            'for i in a + b..c + d { i }',
            'for i in a + b .. c + d { i }',
        ])
            expect(expression(source).type).toBe('for');
    });

    test('parses an element lens and rejects a copied element binding', () => {
        const loop = expression('for ~x in ~Vector.slice(0, count, ~values) { x := 1 }');
        expect(loop.type).toBe('for');
        if (loop.type !== 'for') throw new Error('expected loop');
        expect(loop.pat.type).toBe('lens');
        expect(loop.source.type).toBe('elements');
        expect(parseSource('for x in values { () }').diagnostics.length).toBeGreaterThan(0);
    });

    test('reserves for while leaving in available as a name', () => {
        expect(parseSource('fn for(x) { x }').diagnostics.length).toBeGreaterThan(0);
        expect(expression('fn in(x) { x }').type).toBe('fn');
    });

    test('formatting preserves both forms and is idempotent', () => {
        const source =
            'fn visit() {\nfor i in start()..state.count { visit(i) }\nfor ~x in ~values { x := 1 }\n}';
        const formatted = formatSource(source);
        expect(withoutLocations(expression(formatted))).toEqual(
            withoutLocations(expression(source)),
        );
        expect(formatSource(formatted)).toBe(formatted);
    });
});
