// The unit cache (docs/done/aggressive-caching.md, Phase 4): lowering and optimizing against a
// cache give the programs they give without one, and an edit lowers and optimizes only the units
// it can have changed. Bun tests set LAMINAR_VERIFY_IR, so every assembled program here is also
// verified, lowered and optimized alike.
import { beforeEach, describe, expect, it } from 'bun:test';
import { checkedExamples } from '../scripts/checked-examples.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { isElaboration, type Elaboration } from '../src/frontend/elaborated.ts';
import { sessionOf, ItemCache } from '../src/item-cache.ts';
import { analyzeProgram, lowerCheckedProgram, MemoryModuleHost } from './module-check.ts';
import { canonicalizeUnitCopyReads } from '../src/optimized-ir/copy-read.ts';
import { canonicalizeUnitNativeCalls } from '../src/optimized-ir/native.ts';
import { prepareProgram } from '../src/optimized-ir/optimize.ts';
import { simplifyUnit } from '../src/optimized-ir/simplify.ts';
import { canonical, difference, same, settled } from './cache-equivalence.ts';

const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });

type Checked = ReturnType<typeof analyzeProgram>;

/** What the program does: its value, or what stops it, as text. */
function outcome(program: Parameters<typeof executeTypedProgram>[0]): string {
    try {
        // A bound, as some examples run until they are told to stop.
        return JSON.stringify(
            executeTypedProgram(program, { maxSteps: 20_000, seed: 1 }),
            (_key, value) =>
                typeof value === 'bigint'
                    ? `${value}n`
                    : typeof value === 'function'
                      ? 'function'
                      : value,
        );
    } catch (error) {
        return `error: ${error instanceof Error ? error.message : String(error)}`;
    }
}

/** A checked program lowered and optimized, as the compiler does. */
function pipeline(checked: Checked) {
    const program = lowerCheckedProgram(checked);
    return { program, optimized: prepareProgram(program, undefined, checked.optimization) };
}

function expectSame(
    label: string,
    actual: ReturnType<typeof pipeline>,
    expected: ReturnType<typeof pipeline>,
) {
    const lowered = difference(canonical(actual.program), canonical(expected.program));
    if (lowered) throw new Error(`${label}: the lowered programs differ at ${lowered}`);
    const optimized = difference(
        canonical(actual.optimized.body),
        canonical(expected.optimized.body),
    );
    if (optimized) throw new Error(`${label}: the optimized programs differ at ${optimized}`);
    expect(actual.optimized.passesEnabled).toBe(expected.optimized.passesEnabled);
}

/** Check, lower and optimize `text` with no cache anywhere, as the cache is meant to be told apart. */
function reference(text: string, files: Record<string, string> = {}) {
    const checked = analyzeProgram(root(text), { host: new MemoryModuleHost(files) });
    return pipeline(settled(checked));
}

function cachedRun(text: string, cache: ItemCache, files: Record<string, string> = {}) {
    const checked = analyzeProgram(root(text), {
        host: new MemoryModuleHost(files),
        session: sessionOf(cache),
    });
    return { checked, ...pipeline(checked) };
}

/** What a run of `text` lowered and optimized, and whether that is what no cache would give. */
function change(cache: ItemCache, text: string, files: Record<string, string> = {}) {
    const before = { ...cache.units.stats };
    const run = cachedRun(text, cache, files);
    expectSame('cached', run, reference(text, files));
    const after = cache.units.stats;
    return {
        lowered: after.lowered - before.lowered,
        loweredHits: after.loweredHits - before.loweredHits,
        optimized: after.optimized - before.optimized,
        optimizedHits: after.optimizedHits - before.optimizedHits,
        run,
    };
}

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

let cache: ItemCache;
beforeEach(() => {
    cache = new ItemCache();
});

describe('editing one item of a large file', () => {
    // 5 chain functions, 120 more, and the expression that ends the file.
    const total = 5 + 2 * 60 + 1;

    it('lowers and optimizes every unit once, then none', () => {
        const first = change(cache, largeFile());
        expect(first.lowered).toBe(total);
        expect(first.optimized).toBe(total);
        expect(first.loweredHits).toBe(0);
        const again = change(cache, largeFile());
        expect(again.lowered).toBe(0);
        expect(again.optimized).toBe(0);
        expect(again.loweredHits).toBe(total);
        expect(again.optimizedHits).toBe(total);
    });

    it('lowers and optimizes exactly the edited function when its interface is unchanged', () => {
        change(cache, largeFile());
        const edited = change(cache, largeFile('fn base(x: Int) { x + 2 }'));
        expect(edited.lowered).toBe(1);
        expect(edited.optimized).toBe(1);
        expect(edited.loweredHits).toBe(total - 1);
        // And the unedited text then comes back from the cache.
        const back = change(cache, largeFile());
        expect(back.lowered).toBe(0);
        expect(back.optimized).toBe(0);
    });

    it('also does what its changed interface reaches', () => {
        change(cache, largeFile());
        // `base` now returns a string: `user1` and `user2` follow it, `pinned` says Int.
        const text = largeFile('fn base(x: Int) { "s" }').replace(
            'fn pinned(x: Int): Int { base(x) }',
            'fn pinned(x: Int): String { base(x) }',
        );
        const edited = change(cache, text);
        // base, user1, user2, pinned (its text changed), afterPinned (its callee's interface did),
        // and the top-level expression, which uses afterPinned.
        expect(edited.lowered).toBe(6);
        expect(edited.optimized).toBe(6);
    });

    it('stops at a callee whose interface is the same after its own edit', () => {
        change(cache, largeFile());
        const text = largeFile().replace(
            'fn user1(x: Int) { base(x) }',
            'fn user1(x: Int) {\n    let y = base(x)\n    y\n}',
        );
        const edited = change(cache, text);
        expect(edited.lowered).toBe(1);
        expect(edited.optimized).toBe(1);
    });

    it('lowers only the new unit when an unrelated function is added', () => {
        change(cache, largeFile());
        const text = largeFile().replace(
            'afterPinned(1)',
            'fn extra(x: Int) { x }\nafterPinned(1)',
        );
        const edited = change(cache, text);
        // The imports gain one that no unit read.
        expect(edited.lowered).toBe(1);
        expect(edited.optimized).toBe(1);
    });

    it('moves what whitespace and comments move without lowering or optimizing it', () => {
        const first = change(cache, largeFile());
        const text = largeFile()
            .replace(
                'fn user1(x: Int) { base(x) }',
                '// a comment\n\nfn user1(x: Int)   { base(x) }',
            )
            .replace(/\n/g, '\n\n');
        const moved = change(cache, text);
        expect(moved.lowered).toBe(0);
        expect(moved.optimized).toBe(0);
        // The units say where they are now (`change` compared them with an uncached lowering).
        const places = (run: typeof first) => run.run.program.units.map((u) => u.origins);
        expect(same(places(moved), places(first))).toBe(false);
        const optimizedPlaces = (run: typeof first) =>
            run.run.optimized.body.units.map((u) => u.origins);
        expect(same(optimizedPlaces(moved), optimizedPlaces(first))).toBe(false);
        const memo = cache.units.constants;
        const keys = first.run.program.units.map(memo.contentKey);
        expect(keys).not.toContain(undefined);
        expect(moved.run.program.units.map(memo.contentKey)).toEqual(keys);
        expect(memo.contentKey(reference('1').program.units[0]!)).toBeUndefined();
        expect(
            new ItemCache().units.constants.contentKey(first.run.program.units[0]!),
        ).toBeUndefined();
        // The text as it was first: the same units, back where they were.
        const back = change(cache, largeFile());
        expect(back.lowered).toBe(0);
        expect(same(places(back), places(first))).toBe(true);
    });

    it('keeps frozen constant results per session and evicts the least recently used', () => {
        const small = new ItemCache({ maxUnits: 2 });
        const memo = sessionOf(small).lowering.constants!;
        const checked = analyzeProgram(root('const x = 42'), { mode: 'dual' });
        const entry = lowerCheckedProgram(checked).constants![0]!;
        const result = { entry, reads: [] };
        memo.put('a', result);
        memo.put('b', result);
        expect(sessionOf(new ItemCache()).lowering.constants!.get('a')).toBeUndefined();
        expect(memo.get('a')).toBe(result);
        expect(Object.isFrozen(result.reads)).toBe(true);
        expect(Object.isFrozen(entry.value)).toBe(true);
        memo.put('c', result);
        expect(memo.get('b')).toBeUndefined();
        expect(memo.get('a')).toBe(result);
        expect(memo.get('c')).toBe(result);
        expect(small.units.stats.evictions).toBe(1);
        small.units.clear();
        expect(memo.get('a')).toBeUndefined();
    });

    it('holds no more units than it is allowed', () => {
        const small = new ItemCache({ maxUnits: 10 });
        const run = change(small, largeFile());
        expect(run.lowered).toBe(total);
        expect(small.units.size).toBeLessThanOrEqual(20);
        expect(small.units.stats.evictions).toBeGreaterThan(0);
    });
});

describe('a unit and what it reads of the imports', () => {
    // `...rest` asks which constructors a type has, and the arms' specialization of each.
    const text =
        'type N := [Num(Int), Nothing]\nfn used(n) {\n    match n {\n        N.Num(0) -> Nothing\n        ...rest -> rest\n    }\n}\nfn unrelated(x: Int) { x }\nused(N.Nothing)\n';
    const checked = () => cachedRun(text, cache).checked;

    it('is lowered again only if what it read of them changed', () => {
        const run = checked();
        const target = run.elaborations.find(
            (e): e is Elaboration =>
                isElaboration(e) && e.source.type === 'fn' && e.id.includes('used'),
        )!;
        const { units } = cache;
        const lowered = units.stats.lowered;
        // A new lowerer is a new program: found, as no import it read has changed.
        units.lowerer(run.imports)(target);
        expect(units.stats.lowered).toBe(lowered);
        // An import nothing read is gone.
        const without = run.imports.filter((i) => i.definition !== 'constructor/List/cons');
        expect(without.length).toBe(run.imports.length - 1);
        units.lowerer(without)(target);
        expect(units.stats.lowered).toBe(lowered);
        // The constructors of the type it asked about are not the same.
        const fewer = run.imports.filter((i) => !i.definition.endsWith('/Nothing'));
        expect(fewer.length).toBe(run.imports.length - 1);
        units.lowerer(fewer)(target);
        expect(units.stats.lowered).toBe(lowered + 1);
    });
});

describe('the optimizer', () => {
    it('makes of a unit what its passes make of that unit alone', () => {
        const { checked, program, optimized } = cachedRun(
            largeFile('fn base(x: Int) { x + 1 }', 5),
            cache,
        );
        expect(optimized.body.units.length).toBe(program.units.length);
        program.units.forEach((unit, i) => {
            // Each pass reads one unit: run alone on a copy of it, they make the optimized unit.
            const alone = structuredClone(unit);
            simplifyUnit(alone);
            canonicalizeUnitCopyReads(alone);
            canonicalizeUnitNativeCalls(alone);
            expect(difference(alone, optimized.body.units[i])).toBeUndefined();
        });
        // Nothing of a program is cached but its units: with none of them known, the result is
        // the same program.
        const fresh = prepareProgram({
            ...program,
            units: program.units.map((u) => structuredClone(u)),
        });
        expect(difference(fresh.body, optimized.body)).toBeUndefined();
        // Whole-program facts are rebuilt for the program, from the units it has.
        expect(optimized.facts.units.length).toBe(program.units.length);
        expect(
            prepareProgram(program, { optimize: false }, checked.optimization).passesEnabled,
        ).toBe(false);
    });

    it('shares what it made between programs, and shares nothing with the input', () => {
        const first = cachedRun(largeFile(), cache);
        const second = cachedRun(largeFile(), cache);
        expect(second.optimized.body.units[3]).toBe(first.optimized.body.units[3]);
        expect(second.optimized.body).not.toBe(first.optimized.body);
        expect(second.optimized.body.units[3]).not.toBe(second.program.units[3]);
        // The passes' setting is part of the key.
        const unoptimized = prepareProgram(
            second.program,
            { optimize: false },
            second.checked.optimization,
        );
        expect(unoptimized.body.units[3]).not.toBe(second.optimized.body.units[3]);
        expect(Object.isFrozen(unoptimized.body.units[3])).toBe(true);
    });
});

describe('over every example', () => {
    it('lowers, optimizes and runs as it would without the cache, cold and then warm', () => {
        // One cache for all of them, as a worker has.
        const shared = new ItemCache();
        const uncached = checkedExamples();
        const coldRun = checkedExamples(shared);
        const warmRun = checkedExamples(shared);
        let examples = 0;
        for (const expected of uncached) {
            const cold = coldRun.next().value!;
            const warm = warmRun.next().value!;
            expect(Boolean(cold.checked)).toBe(Boolean(expected.checked));
            if (!expected.checked) continue;
            examples++;
            const wanted = pipeline(settled(expected.checked));
            const wantedOutcome = outcome(wanted.program);
            for (const [label, run] of [
                ['cold', cold],
                ['warm', warm],
            ] as const) {
                const got = pipeline(run.checked!);
                expectSame(`${expected.id} (${label})`, got, wanted);
                expect(outcome(got.program)).toBe(wantedOutcome);
            }
        }
        expect(examples).toBeGreaterThan(40);
        const { stats } = shared.units;
        expect(stats.loweredHits).toBeGreaterThan(stats.lowered);
        expect(stats.optimizedHits).toBeGreaterThan(stats.optimized);
    }, 900_000);
});

describe('where clauses', () => {
    const access = (body = 'c.get()') => `type Access := []
impl Access {
    read :: (c) => item where [c.get : (c) => item]
    fn read(c) { ${body} }
}
`;
    const box = (body = 'x') => `type Box(a) := a
impl Box {
    fn get(Box.(x)) { ${body} }
}
`;
    const files = (a = access(), b = box()) => ({ '/app/Access.lm': a, '/app/Box.lm': b });
    const main = `import Access
import Box
fn twice(x: Int) { Access.read(Box.(x)) * 2 }
fn other(x: Int) { x + 1 }
twice(other(2))
`;

    it('give the instances an uncached run makes, cold, warm and after each edit', () => {
        expect(outcome(change(cache, main, files()).run.program)).toBe('6');
        const warm = change(cache, main, files());
        expect([warm.lowered, warm.optimized]).toEqual([0, 0]);
        // The body with the clause, then the member that satisfies it: `change` compares each
        // with what no cache gives.
        const edited = files(access('{ let got = c.get()\n got }'));
        expect(outcome(change(cache, main, edited).run.program)).toBe('6');
        const member = files(access(), box('{ let y = x\n y }'));
        expect(outcome(change(cache, main, member).run.program)).toBe('6');
    });

    it('remake an instance when only what the member throws changes', () => {
        const visit = (body: string) => ({
            '/app/Access.lm': `type Access := []
impl Access {
    read :: (c) ={e}> Int where [c.get : (c) ={e}> Int]
    fn read(c) { c.get() }
}
`,
            '/app/Box.lm': `type Box := Int\nimpl Box {\n    fn get(Box.(x)) { ${body} }\n}\n`,
        });
        const text = 'import Access\nimport Box\ntry Access.read(Box.(3)) catch { _ -> 0 }\n';
        const throwing = 'if !x == 3 then { throw Bad(x) } else x';
        const quiet = 'import Access\nimport Box\nAccess.read(Box.(3))\n';
        expect(outcome(change(cache, quiet, visit('x')).run.program)).toBe('3');
        expect(outcome(change(cache, text, visit(throwing)).run.program)).toBe('0');
        expect(outcome(change(cache, quiet, visit('x')).run.program)).toBe('3');
    });
});
