// The emit cache (docs/done/aggressive-caching.md, Phase 5): a backend's output for a program
// is the same from the cache as without it, an edit that changes the program is emitted again
// and one that does not is not, and a program's key says what it should. Bun tests set
// LAMINAR_VERIFY_IR, so every program here is verified as well.
import { beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { checkedExamples } from '../scripts/checked-examples.ts';
import { goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';
import { lowerOptimizedTs } from '../src/backends/ts/lower.ts';
import type { TsOptions } from '../src/backends/ts/lower/module.ts';
import { runtimeExportNames } from '../src/backends/ts/runtimeExportNames.ts';
import { emitOptimizedWasm } from '../src/compiler-core.ts';
import { compileSource, compileWasmSource } from './backend/checked-source.ts';
import * as concreteLowering from '../src/concrete-ir/lower-concrete.ts';
import { printConcreteProgram } from '../src/concrete-ir/print-concrete.ts';
import { canonicalText, EmitCache, optimizedProgramKey } from '../src/emit-cache.ts';
import { sessionOf, ItemCache } from '../src/item-cache.ts';
import { analyzeProgram, lowerCheckedProgram, MemoryModuleHost } from './module-check.ts';
import { prepareProgram } from '../src/optimized-ir/optimize.ts';

const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });

/** A checked, lowered and optimized program, as the compiler does, through `cache`. */
function pipeline(text: string, cache: ItemCache, files: Record<string, string> = {}) {
    const checked = analyzeProgram(root(text), {
        host: new MemoryModuleHost(files),
        session: sessionOf(cache),
    });
    const program = lowerCheckedProgram(checked);
    return {
        checked,
        program,
        optimized: prepareProgram(program, undefined, checked.optimization),
    };
}

/** What `run` makes, or the message it fails with: a failure is as much an output as a text. */
function outcome<T>(run: () => T): { value: T } | { error: string } {
    try {
        return { value: run() };
    } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
    }
}

const tsOptions: TsOptions = { runtimeExports: runtimeExportNames() };
/** What a hot session asks of the backend (`compileHotTs`). */
const hotOptions: TsOptions = { javascript: true, suspending: true, hot: true, registerOnly: true };

/** The functions `f0 .. f{n-1}`, a chain on `base`, and an entry. */
function largeFile(base = 'fn base(x: Int) { x + 1 }', count = 40): string {
    const lines = [base, 'fn user(x: Int) { base(x) }'];
    for (let i = 0; i < count; i++) lines.push(`fn f${i}(x: Int) { x + ${i} }`);
    lines.push('user(1)');
    return lines.join('\n') + '\n';
}

let cache: ItemCache;
beforeEach(() => {
    cache = new ItemCache();
});

describe('what emitting costs', () => {
    /** Emit `text` as TypeScript through the cache, and say whether it was emitted. */
    function emit(text: string, options: TsOptions = tsOptions) {
        const before = cache.emitted.stats.misses;
        const { optimized } = pipeline(text, cache);
        const lowered = lowerOptimizedTs(optimized, {
            ...options,
            emitCache: cache.emitted,
            optimizationMemo: cache.units,
        });
        return { code: lowered.code, emitted: cache.emitted.stats.misses - before, optimized };
    }

    it('emits a program once, and again only if the program changed', () => {
        const first = emit(largeFile());
        expect(first.emitted).toBe(1);
        const again = emit(largeFile());
        expect(again.emitted).toBe(0);
        expect(again.code).toBe(first.code);
        // A body edit makes a different program, emitted whole: one emission, one unit changed.
        const units = { ...cache.units.stats };
        const edited = emit(largeFile('fn base(x: Int) { x + 2 }'));
        expect(edited.emitted).toBe(1);
        expect(edited.code).not.toBe(first.code);
        expect(cache.units.stats.optimized - units.optimized).toBe(1);
        // The text as it was first comes back without emitting.
        const back = emit(largeFile());
        expect(back.emitted).toBe(0);
        expect(back.code).toBe(first.code);
    });

    it('is not emitted again for what moves the definitions and changes nothing', () => {
        const first = emit(largeFile());
        const text = '// a comment\n\n' + largeFile().replace(/\n/g, '\n\n');
        const moved = emit(text);
        expect(moved.emitted).toBe(0);
        expect(moved.code).toBe(first.code);
    });

    it('keeps what a hot session emits, apart from what a plain program emits', () => {
        const plain = emit(largeFile());
        const hot = emit(largeFile(), hotOptions);
        expect(hot.emitted).toBe(1);
        expect(hot.code).not.toBe(plain.code);
        expect(emit(largeFile(), hotOptions).emitted).toBe(0);
        expect(emit(largeFile(), { ...hotOptions, debug: true }).emitted).toBe(1);
        expect(emit(largeFile()).emitted).toBe(0);
        expect(cache.emitted.size).toBe(3);
    });

    it('does not hold what could not be emitted', () => {
        // No top-level expression: a plain program has nothing to run.
        const { optimized } = pipeline('fn f(x: Int) { x }\n', cache);
        const options = {
            ...tsOptions,
            emitCache: cache.emitted,
            optimizationMemo: cache.units,
        };
        expect(() => lowerOptimizedTs(optimized, options)).toThrow('No top-level expression');
        expect(cache.emitted.size).toBe(0);
        expect(() => lowerOptimizedTs(optimized, options)).toThrow('No top-level expression');
        // But the same program, emitted as a hot session registers it, is.
        lowerOptimizedTs(optimized, {
            ...hotOptions,
            emitCache: cache.emitted,
            optimizationMemo: cache.units,
        });
        expect(cache.emitted.size).toBe(1);
    });

    it('is bounded', () => {
        const small = new EmitCache(3);
        const { optimized } = pipeline(largeFile(), cache);
        const other = pipeline(largeFile('fn base(x: Int) { x + 9 }'), cache).optimized;
        const kind = { domain: 'test', size: (text: string) => text.length };
        for (let i = 0; i < 5; i++)
            small.memo(kind, optimized, { i }, () => `artifact ${i}`, cache.units);
        expect(small.size).toBe(3);
        expect(small.stats.evictions).toBe(2);
        // Evicted means built again; held means not.
        let built = 0;
        const build = () => `built ${++built}`;
        small.memo(kind, optimized, { i: 4 }, build, cache.units);
        small.memo(kind, optimized, { i: 0 }, build, cache.units);
        small.memo(kind, other, { i: 4 }, build, cache.units);
        expect(built).toBe(2);
        // Bytes bound it too, but what was just built stays.
        const heavy = new EmitCache(10, 4);
        heavy.memo(kind, optimized, {}, () => 'a long text', cache.units);
        expect(heavy.size).toBe(1);
        heavy.memo(kind, optimized, { again: true }, () => 'another', cache.units);
        expect(heavy.size).toBe(1);
        expect(heavy.bytes).toBe('another'.length);
    });
});

describe('the key of a program', () => {
    it('is the same for the same program, and for what only moves it', () => {
        const key = optimizedProgramKey(pipeline(largeFile(), cache).optimized, false, cache.units);
        expect(key).toMatch(/^[0-9a-f]{64}$/);
        expect(
            optimizedProgramKey(pipeline(largeFile(), cache).optimized, false, cache.units),
        ).toBe(key);
        expect(
            optimizedProgramKey(
                pipeline('// moved\n\n' + largeFile(), cache).optimized,
                false,
                cache.units,
            ),
        ).toBe(key);
        // A cache of its own made the same units.
        const otherCache = new ItemCache();
        expect(
            optimizedProgramKey(
                pipeline(largeFile(), otherCache).optimized,
                false,
                otherCache.units,
            ),
        ).toBe(key);
    });

    it('differs for a program that differs', () => {
        const key = optimizedProgramKey(pipeline(largeFile(), cache).optimized, false, cache.units);
        const edits = [
            largeFile('fn base(x: Int) { x + 2 }'),
            largeFile().replace('user(1)', 'user(2)'),
            largeFile().replace('user(1)', 'fn extra(x: Int) { x }\nuser(1)'),
            largeFile(undefined, 39),
        ];
        const keys = edits.map((text) =>
            optimizedProgramKey(pipeline(text, cache).optimized, false, cache.units),
        );
        expect(new Set([key, ...keys]).size).toBe(edits.length + 1);
        // The passes' setting is part of the program.
        const { program } = pipeline(largeFile(), cache);
        expect(
            optimizedProgramKey(
                prepareProgram(program, { optimize: false }, cache.units),
                false,
                cache.units,
            ),
        ).not.toBe(key);
    });

    it('is made of a program with no cache behind it by its content, only if it is small', () => {
        const { program } = pipeline(largeFile(), cache);
        const fresh = () =>
            prepareProgram({ ...program, units: program.units.map((u) => structuredClone(u)) });
        // 42 units that no cache made: no cheap key, unless the backend says it is worth hashing.
        expect(optimizedProgramKey(fresh())).toBeUndefined();
        const hashed = optimizedProgramKey(fresh(), true);
        expect(hashed).toMatch(/^[0-9a-f]{64}$/);
        expect(optimizedProgramKey(fresh(), true)).toBe(hashed);
        const edited = pipeline(largeFile('fn base(x: Int) { x + 2 }'), cache).program;
        const other = prepareProgram({
            ...edited,
            units: edited.units.map((u) => structuredClone(u)),
        });
        expect(optimizedProgramKey(other, true)).not.toBe(hashed);
        // A hit on a cloned program, as a worker that was sent one has.
        const kind = { domain: 'test', contentKeys: true as const, size: () => 1 };
        const worker = new EmitCache();
        let built = 0;
        worker.memo(kind, fresh(), {}, () => ++built);
        worker.memo(kind, fresh(), {}, () => ++built);
        expect(built).toBe(1);
        expect(worker.stats.hits).toBe(1);
        // Without `contentKeys` it is not held, nor looked up.
        const plain = { domain: 'test', size: () => 1 };
        worker.memo(plain, fresh(), {}, () => ++built);
        worker.memo(plain, fresh(), {}, () => ++built);
        expect(built).toBe(3);
        expect(worker.stats.bypassed).toBe(2);
    });

    it('tells what JSON would not', () => {
        const text = (value: unknown) => canonicalText(value);
        expect(text({ a: undefined })).not.toBe(text({}));
        expect(text([0])).not.toBe(text([-0]));
        expect(text([NaN])).not.toBe(text([null]));
        expect(text(new Map([['a', 1]]))).not.toBe(text([['a', 1]]));
        expect(text(new Set(['a']))).not.toBe(text(['a']));
        expect(text({ f() {} })).toBeUndefined();
        expect(text({ n: 1n })).toBeUndefined();
    });
});

describe('over every example', () => {
    it('emits TypeScript, Wasm, C and Go as it would without the cache', () => {
        // One cache for all of them, as a worker has, and each emitted three times: nothing
        // held, then held, then held and looked up again.
        const shared = new ItemCache();
        let examples = 0;
        let wasm = 0;
        const uncacheable: string[] = [];
        for (const example of checkedExamples(shared)) {
            if (!example.checked) continue;
            examples++;
            const program = lowerCheckedProgram(example.checked);
            const optimized = prepareProgram(program, undefined, shared.units);
            const { emitted } = shared;
            const cacheable = optimizedProgramKey(optimized, false, shared.units) !== undefined;
            if (!cacheable) uncacheable.push(example.id);
            const bypassed = emitted.stats.bypassed;
            for (const options of [tsOptions, hotOptions]) {
                const wanted = outcome(() => lowerOptimizedTs(optimized, options).code);
                const run = () =>
                    outcome(
                        () =>
                            lowerOptimizedTs(optimized, {
                                ...options,
                                emitCache: emitted,
                                optimizationMemo: shared.units,
                            }).code,
                    );
                expect(run()).toEqual(wanted);
                expect(run()).toEqual(wanted);
                expect(outcome(() => lowerOptimizedTs(optimized, options).code)).toEqual(wanted);
            }
            if (cacheable) expect(emitted.stats.bypassed).toBe(bypassed);
            const wanted = outcome(() => emitOptimizedWasm(program, optimized));
            const cached = () =>
                outcome(() =>
                    emitOptimizedWasm(program, optimized, {
                        emitCache: emitted,
                        optimizationMemo: shared.units,
                    }),
                );
            const first = cached();
            const second = cached();
            if ('error' in wanted) {
                expect(first).toEqual(wanted);
                expect(second).toEqual(wanted);
                continue;
            }
            wasm++;
            if (!('value' in first) || !('value' in second))
                throw new Error(`${example.id} emitted without the cache and not with it`);
            for (const run of [first, second]) {
                expect(Buffer.compare(run.value.bytes, wanted.value.bytes)).toBe(0);
                // A binary that is handed out is a copy the caller owns.
                expect(run.value.bytes).not.toBe(wanted.value.bytes);
                // The concrete program, made only when asked, is the program it was lowered to.
                expect(printConcreteProgram(run.value.concrete())).toBe(
                    printConcreteProgram(wanted.value.concrete()),
                );
            }
            expect(first.value.bytes).not.toBe(second.value.bytes);
        }
        expect(examples).toBeGreaterThan(40);
        expect(wasm).toBeGreaterThan(20);
        const { stats } = shared.emitted;
        expect(stats.hits).toBeGreaterThan(examples);
        // Top-level expressions are not keyed, and this one has more of them than
        // `MAX_UNKEYED_UNITS`.
        expect(uncacheable).toEqual(['examples/language/number-text.lm']);
    }, 900_000);

    it('keeps C and Go source, and gives the same concrete program', () => {
        const source = largeFile();
        for (const target of [cTestTarget('test'), goTarget('test')]) {
            const wanted = compileSource(source, { target });
            const options = { target, emitCache: cache.emitted };
            const misses = cache.emitted.stats.misses;
            const first = compileSource(source, options);
            const second = compileSource(source, options);
            expect(cache.emitted.stats.misses).toBe(misses + 1);
            expect(first.code).toBe(wanted.code);
            expect(second.code).toBe(wanted.code);
            expect(first.language).toBe(wanted.language);
            expect(printConcreteProgram(second.concrete())).toBe(
                printConcreteProgram(wanted.concrete()),
            );
        }
        // A target is part of the key.
        expect(cache.emitted.size).toBe(2);
    });

    it('lowers a hit only when its concrete program is first read', () => {
        const source = largeFile();
        const target = cTestTarget('test');
        // What each compile should make, from no cache, before any lowering is counted.
        const wanted = {
            c: printConcreteProgram(compileSource(source, { target }).concrete()),
            wasm: printConcreteProgram(compileWasmSource(source).concrete()),
        };
        const lowerings = spyOn(concreteLowering, 'compileOptimizedConcreteProgram');
        try {
            const compiles = {
                c: () => compileSource(source, { target, emitCache: cache.emitted }),
                wasm: () => compileWasmSource(source, { emitCache: cache.emitted }),
            };
            for (const kind of ['c', 'wasm'] as const) {
                const miss = compiles[kind]();
                // A miss lowers the program to print or encode it, and `concrete()` returns that.
                const missed = lowerings.mock.calls.length;
                expect(missed).toBeGreaterThan(0);
                expect(printConcreteProgram(miss.concrete())).toBe(wanted[kind]);
                expect(lowerings.mock.calls.length).toBe(missed);

                const hits = cache.emitted.stats.hits;
                const hit = compiles[kind]();
                expect(cache.emitted.stats.hits).toBe(hits + 1);
                // A hit lowers nothing until its concrete program is read, and then only once.
                expect(lowerings.mock.calls.length).toBe(missed);
                expect(printConcreteProgram(hit.concrete())).toBe(wanted[kind]);
                expect(lowerings.mock.calls.length).toBe(missed + 1);
                expect(hit.concrete()).toBe(hit.concrete());
                expect(lowerings.mock.calls.length).toBe(missed + 1);
            }
        } finally {
            lowerings.mockRestore();
        }
    });

    it('is not asked for what a caller that looks at the way needs', () => {
        const { program, optimized } = pipeline(largeFile(), cache);
        const options = { emitCache: cache.emitted, optimizationMemo: cache.units };
        emitOptimizedWasm(program, optimized, options);
        const hits = cache.emitted.stats.hits;
        let seen = 0;
        emitOptimizedWasm(program, optimized, { ...options, onConcrete: () => seen++ });
        emitOptimizedWasm(program, optimized, { ...options, onLowered: () => seen++ });
        expect(seen).toBe(2);
        expect(cache.emitted.stats.hits).toBe(hits);
    });
});
