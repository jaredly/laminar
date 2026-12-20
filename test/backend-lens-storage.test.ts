import { describe, expect, test } from 'bun:test';
import type {
    ConcreteField,
    ConcreteLayout,
    ConcreteProgram,
} from '../src/concrete-ir/concrete-ir.ts';
import { endpoint, sumParts, variantPointers } from '../src/backend/lens-storage.ts';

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
});
