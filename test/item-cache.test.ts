// The item cache (docs/done/aggressive-caching.md, Phase 3): a check that restores groups from
// the cache is the check that would have been made without it, and re-does only what an edit
// can have changed.
import { beforeEach, describe, expect, it } from 'bun:test';
import { checkedExamples } from '../scripts/checked-examples.ts';
import { canonical, difference, settled } from './cache-equivalence.ts';
import { countElaborations } from '../scripts/count-elaborations.ts';
import {
    sessionOf,
    DEFAULT_MAX_DEFINITIONS,
    ItemCache,
    optionsFingerprint,
} from '../src/item-cache.ts';
import { splitOptions } from '../src/check-options.ts';
import type { EncodedItem } from '../src/cache/item-codec.ts';
import {
    analyzeProgram,
    lowerCheckedProgram,
    MemoryModuleHost,
    type SourceOptions,
} from './module-check.ts';

const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });

type Checked = ReturnType<typeof analyzeProgram>;

/** Everything a downstream consumer reads of a check, with the checker's thunks run. */
export function observe(checked: Checked) {
    return {
        lowered: lowerCheckedProgram(checked),
        diagnostics: checked.diagnostics,
        imports: checked.imports,
        hosted: checked.hostedDeclarations,
        elaborations: checked.elaborations,
        bindings: [...checked.bindings.values()],
        interfaces: [...checked.interfaces.values()],
        units: [...checked.analyses].map(([unit, analysis]) => ({
            id: unit.source.id,
            executable: analysis.executable,
            interface: analysis.interface,
            imports: analysis.imports,
            hosted: analysis.hostedDeclarations,
            nominalTypes: analysis.nominalTypes,
            names: analysis.names,
            poisoned: analysis.poisoned,
            diagnostics: analysis.diagnostics,
            throwSightings: analysis.throwSightings,
            effectSightings: new Map(
                [...analysis.effectSightings].map(([id, sightings]) => [id, sightings()]),
            ),
            tests: analysis.tests.map((test) =>
                'rejects' in test
                    ? { rejects: test.rejects }
                    : {
                          name: test.name,
                          location: test.location,
                          elaborations: test.elaborations,
                          imports: test.imports,
                          nominalTypes: test.nominalTypes,
                      },
            ),
        })),
    };
}

function check(text: string, files: Record<string, string>, options: Partial<SourceOptions>) {
    return countElaborations(() =>
        analyzeProgram(root(text), { host: new MemoryModuleHost(files), ...options }),
    );
}

/** Check with and without `cache`, and require the two to be the same. */
function both(
    text: string,
    files: Record<string, string>,
    cache: ItemCache,
    options: Partial<SourceOptions> = {},
) {
    const uncached = check(text, files, options);
    const cached = check(text, files, { ...options, session: sessionOf(cache) });
    expect(
        difference(canonical(observe(cached.value)), canonical(observe(settled(uncached.value)))),
    ).toBeUndefined();
    return { cached: cached.elaborations, uncached: uncached.elaborations };
}

const files = (overrides: Record<string, string> = {}): Record<string, string> => ({
    '/app/Base.lm': 'type Base = Int\nimpl Base {\n    fn one() { 1 }\n    fn two() { 2 }\n}\n',
    '/app/Mid.lm':
        'import Base\ntype Mid = Int\nimpl Mid {\n    fn three() { Base.one() + Base.two() }\n}\n',
    '/app/Side.lm': 'type Side = Int\nimpl Side {\n    fn four() { 4 }\n}\n',
    ...overrides,
});
const main = 'import Mid\nimport Side\nMid.three() + Side.four()';

let cache: ItemCache;
beforeEach(() => {
    cache = new ItemCache();
});

describe('item cache over modules', () => {
    it('reproduces an uncached check and re-elaborates only the root expression', () => {
        const first = both(main, files(), cache);
        expect(cache.stats.hits).toBe(0);
        expect(cache.stats.stores).toBeGreaterThan(0);
        const second = both(main, files(), cache);
        expect(cache.stats.hits).toBeGreaterThan(0);
        // Nothing is elaborated on a full hit.
        expect(second.cached).toBe(0);
        expect(second.cached).toBeLessThan(first.uncached);
    });

    it('a different root reuses the same dependencies', () => {
        both(main, files(), cache);
        const cached = both('import Mid\nMid.three() + 10', files(), cache);
        expect(cached.cached).toBe(1);
        expect(cached.uncached).toBeGreaterThan(1);
    });

    it('a body edit in a dependency re-checks that function and leaves its users alone', () => {
        both(main, files(), cache);
        const edited = files({ '/app/Base.lm': files()['/app/Base.lm']!.replace('1 }', '100 }') });
        const result = both(main, edited, cache);
        // `one` only: its interface is the same, so `three` and the root are restored.
        expect(result.cached).toBe(1);
        // And the unedited text then comes back from the cache.
        expect(both(main, files(), cache).cached).toBe(0);
    });

    it('an interface edit in a dependency reaches the functions that use it', () => {
        const sources = (one: string) => ({
            '/app/Base.lm': `type Base = Int\nimpl Base {\n    fn one() { ${one} }\n    fn two() { 2 }\n}\n`,
            '/app/Mid.lm':
                'import Base\ntype Mid = Int\nimpl Mid {\n    fn three() { Base.one() }\n    fn four() { three() }\n    fn five() { Base.two() }\n}\n',
        });
        const text = 'import Mid\nMid.four()';
        const before = both(text, sources('1'), cache);
        // `one` now says String: `three` follows, and `four` after it. `two` and `five` do not.
        const after = both(text, sources('"one"'), cache);
        expect(before.cached).toBe(before.uncached);
        expect(after.cached).toBe(4);
        expect(after.uncached).toBe(before.uncached);
    });

    it('shares items between the type-error modes', () => {
        both(main, files(), cache, { typeErrors: 'strict' });
        const { misses } = cache.stats;
        both(main, files(), cache, { typeErrors: 'defer' });
        expect(cache.stats.misses).toBe(misses);
        expect(cache.stats.hits).toBeGreaterThan(0);
    });

    it('does not keep an item that only deferring accepts', () => {
        const text = 'throw Boom("no")';
        both(text, {}, cache, { typeErrors: 'defer' });
        expect(() => both(text, {}, cache, { typeErrors: 'strict' })).toThrow('Boom');
    });

    it('is unchanged when the option is absent', () => {
        const a = check(main, files(), {});
        const b = check(main, files(), {});
        expect(
            difference(canonical(observe(a.value)), canonical(observe(b.value))),
        ).toBeUndefined();
    });
});

/** The functions `f0 .. f{n-1}`, each used by one more that calls it, and a chain on `base`. */
function largeFile(base = 'fn base(x: Int) { x + 1 }', count = 60): string {
    const lines = [
        base,
        'fn user1(x: Int) { base(x) }',
        'fn user2(x: Int) { user1(x) }',
        'fn pinned(x: Int): Int { base(x) }',
        'fn afterPinned(x: Int) { pinned(x) }',
    ];
    for (let i = 0; i < count; i++) {
        lines.push(`fn f${i}(x: Int) { x + ${i} }`);
        lines.push(`fn g${i}(x: Int) { f${i}(x) * 2 }`);
    }
    lines.push('afterPinned(1)');
    return lines.join('\n') + '\n';
}

describe('editing one item of a large file', () => {
    const total = 5 + 2 * 60 + 1;

    it('elaborates exactly the edited function when its interface is unchanged', () => {
        const before = both(largeFile(), {}, cache);
        expect(before.cached).toBe(total);
        const after = both(largeFile('fn base(x: Int) { x + 2 }'), {}, cache);
        expect(after.cached).toBe(1);
        expect(after.uncached).toBe(total);
    });

    it('elaborates the function and what its changed interface reaches', () => {
        both(largeFile(), {}, cache);
        // `base` now returns a string: `user1` and `user2` follow it, `pinned` says Int.
        const text = largeFile('fn base(x: Int) { "s" }').replace(
            'fn pinned(x: Int): Int { base(x) }',
            'fn pinned(x: Int): String { base(x) }',
        );
        const after = both(text, {}, cache);
        // base, user1, user2, pinned (its text changed), afterPinned (its callee's interface did),
        // and the top-level expression, which uses afterPinned.
        expect(after.cached).toBe(6);
    });

    it('stops at a callee whose interface is the same after its own edit', () => {
        both(largeFile(), {}, cache);
        const text = largeFile().replace(
            'fn user1(x: Int) { base(x) }',
            'fn user1(x: Int) {\n    let mut y = base(x)\n    y\n}',
        );
        const after = both(text, {}, cache);
        // user1 alone: user2 uses it as before, so it is restored.
        expect(after.cached).toBe(1);
    });

    it('ignores whitespace and comments, which move the items without changing them', () => {
        both(largeFile(), {}, cache);
        const stored = cache.stats.rebased;
        const text = largeFile()
            .replace(
                'fn user1(x: Int) { base(x) }',
                '// a comment\n\nfn user1(x: Int)   { base(x) }',
            )
            .replace(/\n/g, '\n\n');
        const after = both(text, {}, cache);
        expect(after.cached).toBe(0);
        expect(cache.stats.rebased).toBeGreaterThan(stored);
        // The text again, laid out as it was first: restored, with the positions moved back.
        expect(both(largeFile(), {}, cache).cached).toBe(0);
    });

    it('moves the positions inside an item that was reflowed', () => {
        const wide = 'fn base(x: Int) {\n    let a = x + 1\n    let b = a * 2\n    b\n}';
        both(largeFile(wide), {}, cache);
        const reflowed =
            'fn base(x: Int) {\n\n        let a   = x + 1\n  // note\n    let b = a * 2\n\n      b\n}';
        expect(both(largeFile(reflowed), {}, cache).cached).toBe(0);
    });
});

/** Types, an impl, a constant, a signature, a test and an expression: every kind of item. */
const richFile = `type Pt = { x: Int, y: Int }
impl Pt {
    fn make(x: Int, y: Int) { Pt.{x: x, y: y} }
    fn sum(Pt.{x: x, y: y}) { x + y }
}
const limit = 10
add :: (Int, Int) => Int
fn add(a, b) { a + b }
fn scaled(x: Int) { add(x, limit) }
fn build(x: Int) { Pt.make(x, x) }
fn viaBuild(x: Int) { build(x).sum() }
test "build" {
    assertEqual(viaBuild(2), 4)
}
test "scaled" {
    assertEqual(scaled(1), 11)
}
viaBuild(3)
`;

describe('items of every kind', () => {
    it('are restored where they moved to', () => {
        both(richFile, {}, cache);
        const moved = richFile
            .replace(/\n/g, '\n\n// between the items\n')
            .replace('fn add(a, b) { a + b }', 'fn add(a,   b) {\n    a + b\n}')
            .replace('type Pt = { x: Int, y: Int }', 'type Pt = {\n    x: Int,\n    y: Int,\n}');
        const after = both(moved, {}, cache);
        expect(after.cached).toBe(0);
        expect(cache.stats.rebased).toBeGreaterThan(5);
        expect(both(richFile, {}, cache).cached).toBe(0);
    });

    it('re-check what an edit reaches, tests and expressions among it', () => {
        both(richFile, {}, cache);
        // `add` is the same to its users, so its tests and expression are restored.
        const body = richFile.replace('fn add(a, b) { a + b }', 'fn add(a, b) { b + a }');
        expect(both(body, {}, cache).cached).toBe(1);
        // A new field changes `Pt`, and what is built from it, and the tests that run them.
        const field = richFile.replace('{ x: Int, y: Int }', '{ x: Int, y: Int, z: Int = 0 }');
        const after = both(field, {}, cache, { typeErrors: 'defer' });
        expect(after.cached).toBeGreaterThan(3);
    });

    it('number an expression by its place among the expressions that are checked', () => {
        both('fn id(x: Int) { x }\nid(1)\nid(2)\n', {}, cache);
        // The second expression is now the first; its elaboration is renamed, not rechecked.
        expect(both('fn id(x: Int) { x }\nid(2)\n', {}, cache).cached).toBe(0);
        expect(both('fn id(x: Int) { x }\nid(1)\nid(2)\nid(2)\n', {}, cache).cached).toBe(0);
    });
});

describe('what is never cached', () => {
    const broken = 'fn bad(x: Int): Int { "no" }\nfn good(x: Int) { x }\ngood(1)\n';

    it('stores no item with a diagnostic, and still reports it', () => {
        const options = { typeErrors: 'defer' } as const;
        const first = both(broken, {}, cache, options);
        const stores = cache.stats.stores;
        const second = both(broken, {}, cache, options);
        // `good` and the expression are restored; `bad` is checked again.
        expect(cache.stats.stores).toBe(stores);
        expect(second.cached).toBeLessThan(first.cached);
        expect(second.cached).toBeGreaterThan(0);
        const diagnostics = check(broken, {}, { ...options, session: sessionOf(cache) }).value
            .diagnostics;
        expect(diagnostics.length).toBeGreaterThan(0);
    });

    it('rejects an invalid program strictly with a populated cache', () => {
        both('fn good(x: Int) { x }\ngood(1)\n', {}, cache);
        expect(() => check(broken, {}, { session: sessionOf(cache) })).toThrow();
        expect(() => check(broken, {}, {})).toThrow();
    });

    it('does not let a repeated definition pass because its twin was cached', () => {
        both('fn twin(x: Int) { x }\ntwin(1)\n', {}, cache);
        const text = 'fn twin(x: Int) { x }\nfn twin(x: Int) { x }\ntwin(1)\n';
        expect(() => check(text, {}, { session: sessionOf(cache) })).toThrow(/already exists/);
        both(text, {}, cache, { typeErrors: 'defer' });
    });

    it('does not let a type that clashes with a cached one pass', () => {
        both('type Pair = { a: Int }\n1\n', {}, cache);
        const text = 'type Pair = { a: Int }\ntype Pair = { b: Int }\n1\n';
        expect(() => check(text, {}, { session: sessionOf(cache) })).toThrow();
        both(text, {}, cache, { typeErrors: 'defer' });
    });
});

describe('the cache itself', () => {
    it('drops the least recently used items past its limit', () => {
        const small = new ItemCache({ maxDefinitions: 30 });
        both(largeFile(), {}, small);
        expect(small.stats.evictions).toBeGreaterThan(0);
        expect(small.size).toBeLessThan(largeFile().split('\n').length);
        // Still equivalent, whatever it kept.
        both(largeFile('fn base(x: Int) { x + 3 }'), {}, small);
    });

    it('has a default limit', () => {
        expect(DEFAULT_MAX_DEFINITIONS).toBeGreaterThan(0);
    });

    it('is backed by a second tier of encoded entries', () => {
        const stored = new Map<string, EncodedItem>();
        const backing = {
            get: (key: string) => stored.get(key),
            set: (key: string, item: EncodedItem) => void stored.set(key, item),
        };
        const first = new ItemCache({ backing });
        both(largeFile(), {}, first);
        expect(stored.size).toBe(first.stats.stores);
        // A new cache, with nothing in memory, finds everything in the second tier.
        const second = new ItemCache({ backing });
        const result = both(largeFile(), {}, second);
        expect(result.cached).toBe(0);
        expect(second.stats.misses).toBe(0);
        expect(second.stats.hits).toBeGreaterThan(100);
    });

    it('misses an entry of another version', () => {
        both(largeFile(), {}, cache);
        const other = new ItemCache({ version: 'next' });
        expect(both(largeFile(), {}, other).cached).toBe(both(largeFile(), {}, other).uncached);
    });
});

describe('options fingerprint', () => {
    const graph = { ints: 'default' };
    const binding = (definition: string) => ({ scheme: { vars: [], type: 'Int' }, definition });
    const fingerprint = (options: SourceOptions, g = graph) => {
        const split = splitOptions(options);
        return optionsFingerprint(split.check, split.authority, g as never);
    };

    it('is stable for equal options and sensitive to each input', () => {
        const base = fingerprint({});
        expect(fingerprint({})).toBe(base);
        // The type-error mode is not one of them: both modes read the same items.
        expect(fingerprint({ typeErrors: 'defer' })).toBe(base);
        const variants: SourceOptions[] = [
            { platformSelected: true },
            { published: true },
            { effectAliases: new Map([['io', 'io.print']]) },
            { serviceBindings: new Map([['spawn', binding('a')]]) as never },
        ];
        const seen = new Set([base]);
        for (const variant of variants) seen.add(fingerprint(variant));
        expect(seen.size).toBe(variants.length + 1);
        expect(
            fingerprint({ serviceBindings: new Map([['spawn', binding('a')]]) as never }),
        ).not.toBe(fingerprint({ serviceBindings: new Map([['spawn', binding('b')]]) as never }));
        expect(fingerprint({}, { ...graph, ints: 'exact' })).not.toBe(base);
    });

    it('does not depend on the numbers the process-global counters gave effect sets', () => {
        // The same bindings built after other work carry other effect and variable numbers: a
        // cache made by one process must be found by another (the precompiled playground items).
        const flow = (effects: number, id: number) => ({
            scheme: {
                quantified: [id],
                body: {
                    tag: 'flow',
                    effects,
                    args: [
                        { tag: 'meta', id },
                        { tag: 'meta', id: id + 1 },
                    ],
                },
            },
            definition: 'd',
        });
        const bindings = (effects: number, id: number) => ({
            serviceBindings: new Map([
                ['a', flow(effects, id)],
                ['b', flow(effects, id)],
            ]) as never,
        });
        expect(fingerprint(bindings(536, 90))).toBe(fingerprint(bindings(4106, 7000)));
        // What the numbers say still counts: two bindings sharing an effect set are not two sets.
        const shared = {
            serviceBindings: new Map([
                ['a', flow(1, 1)],
                ['b', flow(1, 1)],
            ]) as never,
        };
        const apart = {
            serviceBindings: new Map([
                ['a', flow(1, 1)],
                ['b', flow(2, 1)],
            ]) as never,
        };
        expect(fingerprint(shared)).not.toBe(fingerprint(apart));
    });

    it('is sensitive to the platform selection', () => {
        const selection = (owner: string, definition: string) =>
            ({
                ownerId: owner,
                authority: { ownerId: owner, bindings: [], operations: [], slots: {} },
                bindings: new Map([['spawn', binding(definition)]]),
            }) as never;
        const a = fingerprint({ platformSelection: selection('p', 'x') });
        expect(fingerprint({ platformSelection: selection('p', 'x') })).toBe(a);
        expect(fingerprint({ platformSelection: selection('q', 'x') })).not.toBe(a);
        expect(fingerprint({ platformSelection: selection('p', 'y') })).not.toBe(a);
    });
});

describe('over every example', () => {
    it('checks as it would without the cache, cold and then from the cache', () => {
        // One cache for all of them, as a worker has: what two examples share is restored for
        // the second, and every example is then checked again with all of it in the cache.
        const shared = new ItemCache();
        const uncached = checkedExamples();
        const coldRun = checkedExamples(shared);
        const warmRun = checkedExamples(shared);
        let examples = 0;
        for (const expected of uncached) {
            const cold = coldRun.next().value!;
            const warm = warmRun.next().value!;
            expect(cold.id).toBe(expected.id);
            expect(Boolean(cold.checked)).toBe(Boolean(expected.checked));
            expect(Boolean(warm.checked)).toBe(Boolean(expected.checked));
            if (!expected.checked) continue;
            examples++;
            const reference = canonical(observe(settled(expected.checked)));
            const first = difference(canonical(observe(cold.checked!)), reference);
            if (first)
                throw new Error(`${expected.id}: the first cached check differs at ${first}`);
            const later = difference(canonical(observe(warm.checked!)), reference);
            if (later) throw new Error(`${expected.id}: the cached check differs at ${later}`);
        }
        expect(examples).toBeGreaterThan(40);
        expect(shared.stats.hits).toBeGreaterThan(shared.stats.stores);
    }, 600_000);
});

describe('where clauses', () => {
    const clause = (type: string) => ({
        '/app/Access.lm': `type Access = []
impl Access {
    read :: (c) => ${type} where [c.get : (c) => ${type}]
    fn read(c) { c.get() }
}
`,
        '/app/Box.lm': 'type Box(a) = a\nimpl Box {\n    fn get(Box.(x)) { x }\n}\n',
    });
    const text = 'import Access\nimport Box\nfn use() { Access.read(Box.(3)) }\nuse()';

    it('are restored, and an edit to one reaches its uses', () => {
        both(text, clause('item'), cache);
        expect(both(text, clause('item'), cache).cached).toBeLessThanOrEqual(1);
        // The type of `read` differs only in its clause.
        const wider = clause('item');
        wider['/app/Access.lm'] = wider['/app/Access.lm']!.replace(
            'c.get : (c) => item]',
            'c.get : (c) => item, c.size : (c) => Int]',
        );
        expect(() =>
            analyzeProgram(root(text), {
                host: new MemoryModuleHost(wider),
                session: sessionOf(cache),
                typeErrors: 'strict',
            }),
        ).toThrow('size');
        both(text, clause('Int'), cache);
    });

    it('find the member again after it changes', () => {
        const other = clause('item');
        other['/app/Box.lm'] = other['/app/Box.lm']!.replace('{ x }', '{ [x] }');
        both(text, clause('item'), cache);
        both(text, other, cache);
        both(text, clause('item'), cache);
    });
});
