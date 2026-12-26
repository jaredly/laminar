import { describe, expect, it } from 'bun:test';
import { child, key, pathKey, structureKey } from '../src/keys.ts';
import type { SemanticType } from '../src/frontend/elaborated.ts';
import { typeKey } from '../src/typed-ir/typed-ir.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { checkSource, compileTs, compileWasmSource } from './backend/checked-source.ts';

describe('key encoder', () => {
    it('keeps atom, child and tag boundaries distinct', () => {
        const keys = [
            key('x', 'a', 'b'),
            key('x', 'ab'),
            key('x', 'a', 'b', 'c'),
            key('x', 'b', 'a'),
            key('x', child(key('a', 'b'))),
            key('x', child(key('a', 'b', 'c'))),
            key('x', child(key('a', 'b')), 'c'),
            key('x', child(key('a')), 'b'),
            key('y', 'a', 'b'),
        ];
        expect(new Set(keys).size).toBe(keys.length);
    });

    it('distinguishes atom types and absence', () => {
        const keys = [
            key('x'),
            key('x', null),
            key('x', false),
            key('x', true),
            key('x', 0),
            key('x', 1),
            key('x', '0'),
            key('x', '1'),
            key('x', 'true'),
            key('x', ''),
        ];
        expect(new Set(keys).size).toBe(keys.length);
    });

    it('takes atoms containing delimiters verbatim', () => {
        const keys = [
            key('x', 'a:b'),
            key('x', 'k5:s1:x'),
            key('x', ':'),
            key('x', '1:'),
            key('x', '"'),
            key('x', '\\'),
            key('x', '\u0000'),
            key('x', 's1:a'),
        ];
        expect(new Set(keys).size).toBe(keys.length);
    });

    it('embeds child keys without re-escaping them', () => {
        const inner = key('a', 'x'.repeat(1000), '"');
        const outer = key('b', child(inner), 'tail');
        expect(outer.length).toBeLessThan(inner.length * 2);
        expect(outer).toContain(inner);
    });

    it('has length linear in nesting depth', () => {
        const nested = (depth: number): string => {
            let current = key('leaf');
            for (let level = 0; level < depth; level++) current = key('node', child(current));
            return current;
        };
        for (const depth of [1, 2, 4, 8, 16, 24, 48])
            expect(nested(depth).length).toBeLessThan(24 * depth + 40);
        expect(nested(24).length).toBeLessThan(nested(12).length * 2.2);
    });

    it('encodes paths without delimiter collisions', () => {
        const paths = [
            pathKey([]),
            pathKey(['']),
            pathKey(['a', 'b']),
            pathKey(['ab']),
            pathKey(['a', 1]),
            pathKey(['a', '1']),
            pathKey([1]),
            pathKey(['1']),
        ];
        expect(new Set(paths).size).toBe(paths.length);
        expect(pathKey(['a:b'])).not.toBe(pathKey(['a', 'b']));
        expect(pathKey(['\u0000'])).not.toBe(pathKey(['']));
        expect(pathKey(['s1:a'])).not.toBe(pathKey(['a']));
    });

    it('encodes structures canonically and linearly', () => {
        expect(structureKey({ a: 1, b: [true, null] })).toBe(
            structureKey({ b: [true, null], a: 1 }),
        );
        expect(structureKey({ a: undefined, b: 1 })).toBe(structureKey({ b: 1 }));
        const values = [
            null,
            'null',
            0,
            1,
            true,
            false,
            [],
            {},
            [1, 2],
            [12],
            { a: 1 },
            { a: '1' },
            { a: [1] },
            { 'a:b': 1 },
            ['a:b'],
        ];
        expect(new Set(values.map((value) => structureKey(value))).size).toBe(values.length);
        let nested: unknown = { leaf: 'x'.repeat(100) };
        for (let depth = 1; depth <= 24; depth++) nested = { a: [nested] };
        const deep = structureKey(nested);
        expect(deep.length).toBeLessThan(24 * 120 + 400);
        const without = (value: unknown, name: string) =>
            structureKey(value, (key) => key === name);
        expect(without({ a: 1, effects: 2, b: 3 }, 'effects')).toBe(
            without({ b: 3, a: 1 }, 'effects'),
        );
    });
});

describe('type keys', () => {
    const record = (depth: number): SemanticType => {
        let type: SemanticType = { tag: 'con', name: 'Int', args: [] };
        for (let level = 0; level < depth; level++)
            type = { tag: 'record', fields: [{ name: 'a', type }] };
        return type;
    };

    it('has length linear in type nesting depth', () => {
        for (const depth of [4, 8, 12, 16, 24])
            expect(typeKey(record(depth)).length).toBeLessThan(24 * depth + 40);
        expect(typeKey(record(24)).length).toBeLessThan(typeKey(record(12)).length * 2.2);
    });

    it('distinguishes nested records by field and depth', () => {
        const second: SemanticType = { tag: 'record', fields: [{ name: 'b', type: record(0) }] };
        expect(typeKey(record(0))).not.toBe(typeKey(second));
        expect(typeKey(record(1))).not.toBe(typeKey(record(2)));
    });
});

describe('deep record compilation', () => {
    const nestedRecord = (depth: number): string =>
        depth === 0 ? '1' : `{a: ${nestedRecord(depth - 1)}}`;

    it('emits a depth-24 record program on TypeScript', () => {
        const depth = 24;
        const source = `{let mut r = ${nestedRecord(depth)}
 try { print("\${dup(~r${'.a'.repeat(depth)})}") } catch { _ -> () }}`;
        const compiled = compileTs(checkSource(source));
        expect(compiled.code.length).toBeGreaterThan(0);
    });

    it('emits and runs a depth-24 record program on Wasm', () => {
        const depth = 24;
        const source = `{let r = ${nestedRecord(depth)}
 let c = dup(~r)
 try { print("\${c${'.a'.repeat(depth)}}") } catch { _ -> () }}`;
        const compiled = compileWasmSource(source);
        expect(compiled.bytes.length).toBeGreaterThan(0);
        const result = runWasm(compiled.bytes);
        expect(result.output).toBe('1\n');
    });
});
