// The checked-item codec (docs/done/aggressive-caching.md, Phase 2): what is written reads back
// exactly, over every example's elaborations, and what cannot be written is refused.
import { describe, expect, it } from 'bun:test';
import { checkedExamples } from '../scripts/checked-examples.ts';
import { ItemCache } from '../src/item-cache.ts';
import {
    decodeDefinition,
    decodeItem,
    decodeValue,
    encodeDefinition,
    encodeItem,
    encodeValue,
    ITEM_CODEC_VERSION,
    ItemCodecError,
    textOfValue,
    type CheckedItem,
} from '../src/cache/item-codec.ts';
import { isElaboration } from '../src/frontend/elaborated.ts';

/** The first example that checks; the generator is lazy, so no other is checked. */
const someChecked = () => {
    for (const { checked } of checkedExamples()) if (checked) return checked;
    throw new Error('no example checks');
};

/** The items the item cache keeps after checking enough examples for three definitions: the biggest has the most to read. */
const someItems = (): CheckedItem[] => {
    const cache = new ItemCache();
    for (const { checked } of checkedExamples(cache)) {
        if (
            checked &&
            [...cache.entries()].filter(([, item]) => item.definitions.length).length >= 3
        )
            break;
    }
    return [...cache.entries()].map(([, item]) => item);
};

/** Strict, as the dependency cache's equivalence tests are: `{a: undefined}` is not `{}`. */
const same = (a: unknown, b: unknown) => Bun.deepEquals(a, b, true);
const roundTrip = (value: unknown) => {
    const decoded = decodeValue(encodeValue(value));
    expect(decoded).toBeDefined();
    return decoded!.value;
};

/** The objects in `value` by identity, and how many places hold one that another holds too. */
const objectsIn = (value: unknown): { objects: number; repeats: number } => {
    const met = new Set<object>();
    let repeats = 0;
    const visit = (node: unknown): void => {
        if (typeof node !== 'object' || node === null) return;
        if (met.has(node)) {
            repeats++;
            return;
        }
        met.add(node);
        if (node instanceof Map) for (const pair of node) pair.forEach(visit);
        else if (node instanceof Set) node.forEach(visit);
        else Object.values(node).forEach(visit);
    };
    visit(value);
    return { objects: met.size, repeats };
};

describe('value codec', () => {
    it('round-trips Maps, Sets, nesting and primitives', () => {
        const value = {
            map: new Map<unknown, unknown>([
                ['a', 1],
                [{ k: 1 }, new Set([1, 2, new Map([['x', []]])])],
            ]),
            list: [1, 'two', null, true, [[]], {}],
            text: 'a "quoted"\n\u2028 string',
        };
        expect(same(roundTrip(value), value)).toBe(true);
    });

    it('keeps undefined properties and elements, which a strict comparison tells from absence', () => {
        const value = { a: undefined, b: [undefined, 1], c: new Map([['k', undefined]]) };
        const back = roundTrip(value) as typeof value;
        expect(same(back, value)).toBe(true);
        expect('a' in back).toBe(true);
        expect(same(back, { b: [undefined, 1], c: new Map([['k', undefined]]) })).toBe(false);
    });

    it('keeps -0, NaN, infinities, bigints and keys that name the prototype', () => {
        const odd = JSON.parse('{"__proto__": 1, "constructor": 2}') as object;
        const value = [-0, NaN, Infinity, -Infinity, 10n ** 30n, odd];
        const back = roundTrip(value) as typeof value;
        expect(Object.is(back[0], -0)).toBe(true);
        expect(same(back, value)).toBe(true);
        expect(Object.getPrototypeOf(back[5])).toBe(Object.prototype);
    });

    it('refuses what it cannot reproduce', () => {
        class Point {
            x = 1;
        }
        const cycle: Record<string, unknown> = {};
        cycle.self = cycle;
        expect(() => encodeValue({ f: () => 1 })).toThrow(ItemCodecError);
        expect(() => encodeValue({ s: Symbol('x') })).toThrow(ItemCodecError);
        expect(() => encodeValue(new Point())).toThrow(ItemCodecError);
        expect(() => encodeValue(new Date())).toThrow(ItemCodecError);
        expect(() => encodeValue(cycle)).toThrow('cycle');
    });

    it('says where what it refuses is', () => {
        const at = (value: unknown) => () => encodeValue(value);
        const bad = () => 1;
        expect(at({ a: [1, { f: bad }] })).toThrow('Cannot encode a function at $.a[1].f');
        expect(at(new Map([['k', new Set([bad])]]))).toThrow('function at $.get(k).item');
        expect(at([new Map([[new Date(), 1]])])).toThrow('Cannot encode Date at $[0].key');
        expect(at(bad)).toThrow('Cannot encode a function at $');
        const cycle: unknown[] = [1];
        cycle.push({ back: cycle });
        expect(at({ cycle })).toThrow('Cannot encode a cycle at $.cycle[1].back');
    });

    it('gives back one object for one object, wherever it is', () => {
        const inner = { name: 'inner' };
        const outer = { first: inner, second: inner };
        const list = [outer, inner];
        const value = {
            direct: [inner, outer, outer],
            lists: [list, list],
            map: new Map<unknown, unknown>([
                ['a', outer],
                [inner, list],
            ]),
            set: new Set<unknown>([outer, inner, list]),
            equal: { name: 'inner' },
        };
        const back = roundTrip(value) as typeof value;
        expect(same(back, value)).toBe(true);
        expect(objectsIn(back)).toEqual(objectsIn(value));
        const [one, two, three] = back.direct as [typeof inner, typeof outer, typeof outer];
        expect(three).toBe(two);
        expect(two.first).toBe(one);
        expect(two.second).toBe(one);
        expect(back.lists[0]).toBe(back.lists[1]!);
        expect(back.lists[0]![0]).toBe(two);
        expect(back.map.get('a')).toBe(two);
        expect(back.map.get(one)).toBe(back.lists[0]);
        expect(back.set.has(two) && back.set.has(one) && back.set.has(back.lists[0])).toBe(true);
        // Equal, but it was another object, and still is.
        expect(back.equal).not.toBe(one);
    });

    it('refuses a cycle through shared objects', () => {
        const shared: { back?: unknown } = {};
        const value = [shared, shared, new Map([['k', shared]])];
        shared.back = new Set([value]);
        expect(() => encodeValue(value)).toThrow('cycle');
    });

    it('refuses a table entry that refers to itself or to a later one', () => {
        const entry = (table: unknown[]) =>
            JSON.stringify([ITEM_CODEC_VERSION, 'value', [], table, '\u007f0']);
        expect(decodeValue(entry([[0, 1]]))).toEqual({ value: [1] });
        expect(() => decodeValue(entry([[0, '\u007f0']]))).toThrow(ItemCodecError);
        expect(() => decodeValue(entry([[0, '\u007f1'], [0]]))).toThrow(ItemCodecError);
    });

    it('gives equal values one text to hash, however they share', () => {
        const part = { name: 'x', items: [1] };
        const copy = { name: 'x', items: [1] };
        expect(encodeValue([part, part])).not.toBe(encodeValue([part, copy]));
        expect(textOfValue([part, part])).toBe(textOfValue([part, copy]));
        expect(textOfValue([part, part])).not.toBe(textOfValue([part]));
        const cycle: unknown[] = [];
        cycle.push(cycle);
        expect(() => textOfValue(cycle)).toThrow(ItemCodecError);
        expect(() => textOfValue([() => 1])).toThrow(ItemCodecError);
    });

    it('reads another version or kind as a miss and garbage as an error', () => {
        const text = encodeValue({ a: 1 }, 'thing');
        expect(decodeValue(text, 'thing')).toEqual({ value: { a: 1 } });
        expect(decodeValue(text, 'other')).toBeUndefined();
        const future = JSON.stringify([ITEM_CODEC_VERSION + 1, 'thing', [], [], 1]);
        expect(decodeValue(future, 'thing')).toBeUndefined();
        expect(() => decodeValue('{not json', 'thing')).toThrow(ItemCodecError);
        expect(() => decodeValue('[1]', 'thing')).toThrow(ItemCodecError);
        const broken = JSON.stringify([ITEM_CODEC_VERSION, 'thing', [], [], [1, 7]]);
        expect(() => decodeValue(broken, 'thing')).toThrow(ItemCodecError);
        const dangling = JSON.stringify([ITEM_CODEC_VERSION, 'thing', [], [], '\u007f0']);
        expect(() => decodeValue(dangling, 'thing')).toThrow(ItemCodecError);
    });

    it('writes a repeated long string once and keeps one that looks like a reference', () => {
        const long = 'a/long/source/path.lm';
        const value = {
            paths: [long, long, long],
            byName: new Map([[long, new Set([long])]]),
            lookalikes: ['\u007f', '\u007f0', '\u007f0', 'short'],
        };
        expect(same(roundTrip(value), value)).toBe(true);
        expect(encodeValue(value).split(long)).toHaveLength(2);
    });
});

describe('item codec', () => {
    it('decodes a definition frozen, as the checker makes it', () => {
        const [first] = someChecked().elaborations;
        const back = decodeDefinition(encodeDefinition(first!))!;
        expect(same(back, first)).toBe(true);
        expect(Object.isFrozen(back)).toBe(true);
        expect(Object.isFrozen(back.source)).toBe(true);
    });

    it('keeps the sharing of a checked definition', () => {
        const definition = someChecked().elaborations.find((d) => objectsIn(d).repeats > 100)!;
        const back = decodeDefinition(encodeDefinition(definition))!;
        expect(same(back, definition)).toBe(true);
        expect(objectsIn(back)).toEqual(objectsIn(definition));
    });

    it('decodes the definitions of an item one at a time, and only on request', () => {
        // Groups are small, so make one of the definitions of several.
        const some = someItems().filter((i) => i.definitions.length);
        const item: CheckedItem = {
            ...some[0]!,
            definitions: some.slice(0, 3).flatMap((i) => i.definitions),
        };
        expect(item.definitions.length).toBeGreaterThan(2);
        const encoded = encodeItem(item);
        // A definition nobody asks for is never read, so it need not be valid.
        const damaged = { ...encoded, definitions: [...encoded.definitions] };
        damaged.definitions[1] = 'not an entry';
        const restored = decodeItem(damaged)!;
        expect(restored.count).toBe(item.definitions.length);
        expect(same(restored.definition(0), item.definitions[0])).toBe(true);
        expect(restored.definition(0)).toBe(restored.definition(0));
        expect(() => restored.definition(1)).toThrow(ItemCodecError);
        expect(same(restored.definition(2), item.definitions[2])).toBe(true);
    });

    it('refuses a whole analysis, whose effect sightings are thunks over checker state', () => {
        const checked = someChecked();
        expect(() => encodeValue(checked.root)).toThrow(ItemCodecError);
    });
});

describe('round trip over the examples', () => {
    it('reproduces every definition, every item and every module interface', () => {
        let examples = 0;
        let definitions = 0;
        let items = 0;
        let schemas = 0;
        const seen = new Set<string>();
        const cache = new ItemCache();
        for (const { id, checked, error } of checkedExamples(cache)) {
            // A few platforms have no entry the playground can name; the rest all check.
            if (!checked) {
                expect(error).toBeDefined();
                continue;
            }
            examples++;
            for (const definition of checked.elaborations) {
                const back = decodeDefinition(encodeDefinition(definition));
                if (!same(back, definition)) throw new Error(`${id}: ${definition.id} differs`);
                definitions++;
            }
            for (const [unit] of checked.analyses) {
                // A dependency is the same text in many examples; one check of it is enough.
                const once = `${unit.source.id}\0${unit.source.text.length}`;
                if (seen.has(once)) continue;
                seen.add(once);
                if (unit.source.id === 'laminar:schema') schemas++;
                const published = checked.interfaces.get(unit)!;
                if (!same(roundTrip(published), published))
                    throw new Error(`${id}: ${unit.source.id} module interface`);
            }
        }
        // Every item the cache kept: what the checker changed, and what it elaborated.
        for (const [key, item] of cache.entries()) {
            const back = decodeItem(encodeItem(item))!;
            const { definition: _one, definitions: all, count: _count, ...rest } = back;
            const { definitions: _expected, ...expected } = item;
            if (!same(rest, expected)) throw new Error(`${key}: ${item.delta.kind} item metadata`);
            if (!same(all(), item.definitions)) throw new Error(`${key}: item definitions`);
            for (const definition of all())
                expect(isElaboration(definition) || 'kind' in definition).toBe(true);
            items++;
        }
        expect(examples).toBeGreaterThan(40);
        expect(definitions).toBeGreaterThan(1000);
        expect(items).toBeGreaterThan(500);
        // `laminar:schema` is the largest dependency; it must be among those covered.
        expect(schemas).toBe(1);
    }, 300_000);
});
