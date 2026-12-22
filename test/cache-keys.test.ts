// The cache keys of docs/done/phase-owned-caches.md, phase 1: the options fingerprint, the
// salt of each unit, the key of each item group, the lowering keys, and the hit/miss counts, of
// three representative programs: a module with imports, a platform project, and a test file.
// They are checked in as snapshots, so that phases 2–5, which move the keying out of
// `analyzeProgram`, the checker and the lowerer, fail visibly on any key that drifts instead of
// quietly invalidating on-disk stores and prebuilt bundles.
//
// Run: `bun test ./test/cache-keys.test.ts ./test/item-cache.test.ts ./test/unit-cache.test.ts`.
// After a deliberate key change, re-record with
//   `bun test ./test/cache-keys.test.ts --update-snapshots`.
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { analyzeProgram, lowerCheckedProgram, MemoryModuleHost } from './module-check.ts';
import { splitOptions, type SourceOptions } from '../src/check-options.ts';
import type { EncodedItem } from '../src/cache/item-codec.ts';
import { defaultPlatformId } from '../src/platform/manifest.ts';
import { sessionOf, ItemCache, optionsFingerprint, unitSalt } from '../src/item-cache.ts';
import { buildItemGraph, keyItemGraph } from '../src/frontend/item-graph.ts';
import { prepareFile } from '../src/frontend/dependencies.ts';
import { type ModuleUnit } from '../src/module-graph.ts';
import { prepareProgram } from '../src/optimized-ir/optimize.ts';
import { prepareDefaultPlatform } from '../src/default-platform.ts';
import { testPlatformSelection } from './platforms/test-platform.ts';

const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });

// A module with imports: the root and its three dependencies of `test/item-cache.test.ts`.
const FILES: Record<string, string> = {
    '/app/Base.lm': 'type Base := Int\nimpl Base {\n    fn one() { 1 }\n    fn two() { 2 }\n}\n',
    '/app/Mid.lm':
        'import Base\ntype Mid := Int\nimpl Mid {\n    fn three() { Base.one() + Base.two() }\n}\n',
    '/app/Side.lm': 'type Side := Int\nimpl Side {\n    fn four() { 4 }\n}\n',
};
const MODULES = 'import Mid\nimport Side\nMid.three() + Side.four()';

// A test file: the `test` and `rejects` blocks and the Stack module of
// `test/compiled-single-build.test.ts`. Its Stack module has a constant, so the program is dual.
const TESTS =
    '// laminar: dual\nimport Stack as S\nfn size(n) { S.of([n]) }\ntest "same" { assertEqual(size(1), S.push(S.empty, 1)) }\ntest "again" { assertEqual(S.of([2]), size(2)) }';
const TEST_FILES = {
    '/app/Stack.lm': `type Stack(a) := List(a)
impl Stack {
 const empty = Stack.([])
 fn push(stack, item) { let Stack.(items) = stack
 Stack.([item, ...items]) }
 fn of(items) { fill(empty, items) }
}
fn fill(stack, items) { match items { [] -> stack
 [item, ...rest] -> fill(Stack.push(stack, item), rest) } }
test "same" { assertEqual(fill(Stack.empty, []), Stack.empty) }
rejects "type-mismatch" { 1 + true }`,
};

/**
 * A backing that names each key it is asked for, so that the keys a check looks up and stores
 * are recorded in order.
 */
class RecordingBacking {
    readonly keys: string[] = [];
    readonly #inner = new Map<string, EncodedItem>();
    get(key: string) {
        this.keys.push(key);
        return this.#inner.get(key) as EncodedItem | undefined;
    }
    set(key: string, item: EncodedItem): void {
        this.keys.push(key);
        this.#inner.set(key, item);
    }
}

/**
 * The salt of each unit and the key of each of its item groups, recomputed after the check.
 * The salts depend on what each unit's scope holds after its imports, which only the check
 * knows; the group keys come from the prepared file of `analyzeUnit`, whose expansion depends
 * on the check alone, so they are reproducible without a hook into the check.
 */
function keying(
    checked: {
        graph: { order: readonly ModuleUnit[] };
        bindings: Map<ModuleUnit, unknown>;
    },
    cache: ItemCache,
    options: string,
) {
    return [...checked.graph.order].map((unit) => {
        const bindings = checked.bindings.get(unit)! as {
            values: ReadonlyMap<string, string>;
            types: ReadonlyMap<string, string>;
            constants: ReadonlySet<string>;
        };
        const salt = unitSalt({
            version: cache.version,
            options,
            sourceId: unit.source.id,
            typeName: unit.typeName,
            values: bindings.values,
            types: bindings.types,
            constants: bindings.constants,
            schemaImports: new Map(),
        });
        // The prepared file of `analyzeUnit`, as the check made it.
        const prepared = prepareFile(unit.items, undefined, undefined, (expanded) => expanded);
        const keyed = keyItemGraph(buildItemGraph(prepared as never), { salt });
        return { source: unit.source.id, typeName: unit.typeName ?? null, salt, keys: keyed.keys };
    });
}

/** Lower and optimize, so that the unit cache has lowered and optimized every unit. */
function pipeline(checked: ReturnType<typeof analyzeProgram>) {
    prepareProgram(lowerCheckedProgram(checked), undefined, checked.optimization);
}

/** A cache with a backing that records every key. */
function recording() {
    const cache = new ItemCache();
    const backing = new RecordingBacking();
    cache.setBacking(backing);
    return { cache, backing };
}

/** The options fingerprint, as `analyzeProgram` would make it for these options. */
const fingerprint = (options: Partial<SourceOptions>) => {
    const { check, authority, graph } = splitOptions(options);
    return optionsFingerprint(check, authority, graph as never);
};

describe('cache keys: a module with imports', () => {
    const options = fingerprint({ platform: testPlatformSelection() });

    it('pins the options fingerprint, the salts, the keys and the stats of a first check', () => {
        const { cache, backing } = recording();
        const checked = analyzeProgram(root(MODULES), {
            host: new MemoryModuleHost(FILES),
            platform: testPlatformSelection(),
            session: sessionOf(cache),
        });
        expect({
            options,
            keying: keying(checked, cache, options),
            // What the check looked up and stored, in order: every miss, then every store.
            lookups: backing.keys,
            stats: cache.stats,
        }).toMatchSnapshot();
        pipeline(checked);
        expect({ units: cache.units.stats, size: cache.units.size }).toMatchSnapshot();
    });

    it('the second check of the same text hits everything and changes nothing', () => {
        const { cache, backing } = recording();
        for (let pass = 0; pass < 2; pass++) {
            const checked = analyzeProgram(root(MODULES), {
                host: new MemoryModuleHost(FILES),
                platform: testPlatformSelection(),
                session: sessionOf(cache),
            });
            pipeline(checked);
            expect({
                pass,
                keying: keying(checked, cache, options),
                lookups: backing.keys,
                stats: { ...cache.stats },
                units: { ...cache.units.stats },
            }).toMatchSnapshot();
        }
    });

    it('a different platform selection salts every unit differently', () => {
        const { cache } = recording();
        const other = fingerprint({ host: new MemoryModuleHost(FILES) });
        expect(other).not.toBe(options);
        const checked = analyzeProgram(root(MODULES), {
            host: new MemoryModuleHost(FILES),
            session: sessionOf(cache),
        });
        expect({ options: other, keying: keying(checked, cache, other) }).toMatchSnapshot();
    });
});

describe('cache keys: a platform project', () => {
    // The repository's default-platform example, under a virtual path inside the repository
    // and with the default platform named by id, as the compiler's package resolution wants.
    const application = {
        id: '/app/main.lm',
        path: '/app/main.lm',
        text: readFileSync(
            new URL('../examples/guess-my-number.lm', import.meta.url),
            'utf8',
        ).replace(/pf: platform "[^"]*"/, `pf: platform ${JSON.stringify(defaultPlatformId)}`),
    };

    it('pins the salts, the keys and the stats of checking the example', () => {
        const { cache, backing } = recording();
        const { checked } = prepareDefaultPlatform(application, {
            typeErrors: 'defer',
            session: sessionOf(cache),
        });
        expect({
            keying: keying(checked, cache, ''),
            lookups: backing.keys,
            stats: cache.stats,
        }).toMatchSnapshot();
        pipeline(checked);
        expect({ units: cache.units.stats, size: cache.units.size }).toMatchSnapshot();
    });
});

describe('cache keys: a test file', () => {
    it('pins the keys and the stats of checking the tests', () => {
        const { cache, backing } = recording();
        const checked = analyzeProgram(root(TESTS), {
            host: new MemoryModuleHost(TEST_FILES),
            platform: testPlatformSelection(),
            session: sessionOf(cache),
        });
        expect({
            keying: keying(checked, cache, ''),
            lookups: backing.keys,
            stats: cache.stats,
        }).toMatchSnapshot();
    });
});
