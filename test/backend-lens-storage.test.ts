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
import { focusWriter, homeTracker, homogeneous, sameStorage } from '../src/backend/lens-focus.ts';
import { Storage, type Data } from '../src/backend/storage.ts';
import { forgetGone, irrefutable, lensMapPair } from '../src/backend/lens-joins.ts';
import type { IRPattern } from '../src/typed-ir/typed-ir.ts';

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

    test('writeBack stores each field whose after-value no longer reads its own storage', () => {
        type Leaf = { expression: string; layout: string; address?: string };
        const split = (d: Leaf): Data<Leaf>[] => [
            { expression: `${d.expression}.item0`, layout: 'Ref', address: `${d.address}.item0` },
            { expression: `${d.expression}.item1`, layout: 'Int', address: `${d.address}.item1` },
        ];
        const storage = {
            parts: (d: Data<Leaf>): Data<Leaf>[] => (Array.isArray(d) ? d : split(d as Leaf)),
        };
        const { writeBack, settle } = focusWriter<Leaf>({
            layout: lookup,
            storage,
            read: (d) => (d as Leaf).expression,
            through: (leaf) => (leaf.address as string).replace(/^&/, ''),
            assign: (lvalue, value) => `${lvalue} = ${value}`,
        });
        const before: Leaf = { expression: 'p', layout: 'Pair', address: '&p' };
        const after: Data<Leaf>[] = [
            { expression: 'x', layout: 'Ref' },
            { expression: 'p.item1', layout: 'Int', address: '&p.item1' },
        ];
        const body: string[] = [];
        writeBack(before, after, 'Pair', body);
        expect(body).toEqual(['p.item0 = x']);

        const settled: string[] = [];
        expect(settle(before, before, settled)).toBe(before);
        // Written through its address, the answer is still the address.
        expect(settle(before, after, settled)).toBe(before);
        expect(settled).toEqual(['p.item0 = x']);
        // A value with no address of its own is simply the new value.
        const plain = { expression: 'v', layout: 'Int' };
        const next = { expression: 'w', layout: 'Int' };
        expect(settle(plain, next, settled)).toBe(next);
    });

    test('homeTracker remembers the live leaf of an in-place cell by path', () => {
        type Leaf = { layout: string; address?: string };
        const cell = { data: { layout: 'Int', address: '&x' } as Leaf };
        const inPlaceCells = new Set([cell]);
        const homes = new Map<typeof cell, Map<string, Data<Leaf>>>();
        const storage = {
            get: (view: { cell: typeof cell; path: number[] } | unknown[]) =>
                (view as { cell: typeof cell }).cell.data,
        };
        const { rememberHome, home } = homeTracker<Leaf>({
            storage: storage as never,
            inPlaceCells,
            homes,
        });
        const view = { cell, path: [] as number[] };
        expect(home(view)).toBeUndefined();
        rememberHome(view);
        expect(home(view)).toEqual({ layout: 'Int', address: '&x' });
        expect(home({ cell: { data: { layout: 'Int' } }, path: [] })).toBeUndefined();
    });

    test('forgetGone empties a lens that some path lost on every path, and keeps one all hold', () => {
        type Leaf = { layout: string };
        const storage = new Storage<Leaf>(() => []);
        const kept = storage.own({ layout: 'Int' }),
            lost = storage.own({ layout: 'Int' });
        const nothing = (): Data<Leaf> => ({ layout: 'Unit' });
        const keptLens = { view: kept },
            lostLens = { view: lost };
        const start = storage.snapshot();
        // Entering: both lenses. The second path lost `lost` on the way; the first holds both.
        const entering = [
            new Map([
                ['k', keptLens],
                ['l', lostLens],
            ]),
        ];
        const first = { state: start, lenses: [new Map(entering[0]!)] };
        const second = { state: start, lenses: [new Map([['k', keptLens]])] };
        forgetGone(storage, nothing, [first, second], entering);
        expect([...first.lenses[0]!.keys()]).toEqual(['k']);
        expect([...second.lenses[0]!.keys()]).toEqual(['k']);
        storage.reset(first.state);
        expect(storage.get(lost)).toEqual({ layout: 'Unit' });
        expect(storage.get(kept)).toEqual({ layout: 'Int' });
        storage.reset(second.state);
        expect(storage.get(lost)).toEqual({ layout: 'Unit' });
        expect(storage.get(kept)).toEqual({ layout: 'Int' });
    });

    test('lensMapPair snapshots both maps and restores them in order', () => {
        const loans = new Map([['a', 1]]),
            held = new Map([['b', 2]]);
        const pair = lensMapPair(loans, held);
        const saved = pair.snapshot();
        loans.set('c', 3);
        held.clear();
        pair.restore(saved);
        expect([...loans]).toEqual([['a', 1]]);
        expect([...held]).toEqual([['b', 2]]);
        saved[0]!.set('z', 9);
        expect(loans.has('z')).toBe(false);
    });

    test('irrefutable: binds, drops and tuples of them match every value; constructors do not', () => {
        const bind = { kind: 'bind' } as IRPattern,
            drop = { kind: 'drop' } as IRPattern;
        expect(irrefutable(bind)).toBe(true);
        expect(irrefutable(drop)).toBe(true);
        expect(irrefutable({ kind: 'tuple', items: [bind, drop] } as IRPattern)).toBe(true);
        expect(
            irrefutable({ kind: 'constructor', name: 'Some', items: [] } as unknown as IRPattern),
        ).toBe(false);
        expect(
            irrefutable({ kind: 'tuple', items: [bind, { kind: 'literal' }] } as IRPattern),
        ).toBe(false);
    });
});
