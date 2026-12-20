import { describe, expect, test } from 'bun:test';
import type {
    ConcreteField,
    ConcreteLayout,
    ConcreteProgram,
} from '../src/concrete-ir/concrete-ir.ts';
import {
    endpoint,
    flush,
    sumParts,
    variantPointers,
    type LensDialect,
} from '../src/backend/lens-storage.ts';
import { homogeneous, sameStorage } from '../src/backend/lens-focus.ts';
import type { Data } from '../src/backend/storage.ts';

const layoutOf = (id: string, fields: ConcreteField[], kind: ConcreteLayout['kind'] = 'record') =>
    ({ id, key: id, kind, fields }) as ConcreteLayout;

// A constructor lens: a tag, then pointers for v0 and for the two fields of v1. The v1 pointers
// are listed out of index order, so sorting is what puts them in order.
const scattered = layoutOf('Lens', [
    { name: 'tag', kind: 'tag', layout: 'Tag' },
    { name: 'v0', kind: 'pointer', layout: 'P0' },
    { name: 'v1_1', kind: 'pointer', layout: 'P1b' },
    { name: 'v1_0', kind: 'pointer', layout: 'P1a' },
]);
const layouts = new Map<string, ConcreteLayout>([
    ['Lens', scattered],
    ['Plain', layoutOf('Plain', [{ name: 'item0', kind: 'value', layout: 'Int' }])],
    ['Ref', layoutOf('Ref', [{ name: 'read', kind: 'pointer', layout: 'Target' }])],
    ['Int', layoutOf('Int', [])],
    [
        'Pair',
        layoutOf('Pair', [
            { name: 'item0', kind: 'value', layout: 'Ref' },
            { name: 'item1', kind: 'value', layout: 'Int' },
        ]),
    ],
]);
const lookup = (id: string): ConcreteLayout => {
    const l = layouts.get(id);
    if (!l) throw new Error(`no layout ${id}`);
    return l;
};
const program = { abis: [], layouts: [] } as unknown as ConcreteProgram;
const fail = (message: string): never => {
    throw new Error(message);
};

describe('shared lens storage', () => {
    test('sumParts reads the tag and the variant pointers', () => {
        expect(sumParts(lookup, 'Lens')).toEqual({
            union: 'Tag',
            pointers: [
                { name: 'v0', variant: 0, index: 0, layout: 'P0' },
                { name: 'v1_1', variant: 1, index: 1, layout: 'P1b' },
                { name: 'v1_0', variant: 1, index: 0, layout: 'P1a' },
            ],
        });
    });

    test('sumParts is undefined without a tag', () => {
        expect(sumParts(lookup, 'Plain')).toBeUndefined();
    });

    test('variantPointers selects one variant, sorted by index', () => {
        const parts = sumParts(lookup, 'Lens')!;
        expect(variantPointers(parts, 0).map((p) => p.name)).toEqual(['v0']);
        expect(variantPointers(parts, 1).map((p) => p.name)).toEqual(['v1_0', 'v1_1']);
        expect(variantPointers(parts, 2)).toEqual([]);
    });

    test('endpoint of a scattered lens is its union, and of a read pointer its target', () => {
        expect(endpoint(lookup, program, fail, 'Lens', 'read')).toBe('Tag');
        expect(endpoint(lookup, program, fail, 'Ref', 'read')).toBe('Target');
    });

    test('flush stores each pointer a lens reaches, and skips one that is its own address', () => {
        type Leaf = { expression: string; layout: string; address?: string };
        const dialect: LensDialect = {
            dot: (base, name) => `${base}.${name}`,
            store: (pointer, value) => `${pointer} = ${value};`,
        };
        const storage = { parts: (d: Data<Leaf>) => d as Data<Leaf>[] };
        const read = (d: Data<Leaf>) => `read(${(d as Leaf).expression})`;
        const pair = (ref: Leaf): Data<Leaf>[] => [ref, { expression: 'n', layout: 'Int' }];

        const body: string[] = [];
        flush(
            dialect,
            lookup,
            storage,
            read,
            'lens',
            'Pair',
            pair({ expression: 'x', layout: 'Target' }),
            body,
        );
        expect(body).toEqual(['lens.item0.read = read(x);']);

        const own: string[] = [];
        flush(
            dialect,
            lookup,
            storage,
            read,
            'lens',
            'Pair',
            pair({ expression: 'x', layout: 'Target', address: 'lens.item0.read' }),
            own,
        );
        expect(own).toEqual([]);
    });

    test('homogeneous: read pointers qualify, a replacement endpoint never does', () => {
        const withReplacement = new Map(layouts);
        withReplacement.set(
            'Writable',
            layoutOf('Writable', [
                { name: 'read', kind: 'pointer', layout: 'Target' },
                { name: 'replacement', kind: 'pointer', layout: 'Target' },
            ]),
        );
        const lookupWritable = (id: string) => withReplacement.get(id)!;
        expect(homogeneous(lookup, 'Ref')).toBe(true);
        expect(homogeneous(lookup, 'Pair')).toBe(true);
        expect(homogeneous(lookupWritable, 'Writable')).toBe(false);
    });

    test('sameStorage: equal addresses of one layout, parts compared pairwise', () => {
        type Leaf = { layout: string; address?: string };
        const storage = {
            parts: (d: Data<Leaf>): Data<Leaf>[] => (Array.isArray(d) ? d : [d, d]),
        };
        const at = (address?: string): Leaf => ({ layout: 'Target', address });
        expect(sameStorage(storage, at('&x'), at('&x'))).toBe(true);
        expect(sameStorage(storage, at('&x'), at('&y'))).toBe(false);
        expect(sameStorage(storage, at(), at())).toBe(false);
        expect(sameStorage(storage, at('&x'), { layout: 'Other', address: '&x' })).toBe(false);
        expect(sameStorage(storage, [at('&x'), at('&y')], [at('&x'), at('&y')])).toBe(true);
        expect(sameStorage(storage, [at('&x'), at('&y')], [at('&x'), at('&z')])).toBe(false);
    });
});
