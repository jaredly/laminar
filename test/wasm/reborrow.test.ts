import { describe, expect, it } from 'bun:test';
import { compileWasmSource, checkSource } from '../backend/checked-source.ts';
import { runWasm } from '../../src/backends/wasm/run.ts';
import { checkedEntry, successfulValue } from '../../src/entry-boundary.ts';
import { printWasm } from '../../src/backends/wasm/print.ts';
import { lowerWasm } from '../../src/backends/wasm/lower.ts';
import { encodeWasm } from '../../src/backends/wasm/encode.ts';
import { i32, ins } from '../../src/backends/wasm/syntax.ts';
import { typedProgram } from '../backend/typed-program.ts';
import { compileConcreteProgram } from '../../src/concrete-ir/lower-concrete.ts';
import { wasmTarget } from '../../src/backend/target.ts';
import {
    concreteBlocks,
    type ConcreteBlock,
    type ConcreteInstruction,
} from '../../src/concrete-ir/concrete-ir.ts';
import { referenceRun } from '../backend/reference-run.ts';

/**
 * A reborrow passes a borrowed location through another borrow. In a self tail call the same
 * location is forwarded again on every iteration, so the direct Wasm runtime may have to walk a
 * chain of transparent descriptors. These tests lock down what such a chain must observe: the
 * final value, the caller's storage, error payloads, restoration order, and the self-tail loop.
 *
 * The counts at the bottom are exact post-flattening guards; the pre-change numbers remain in
 * a comment there for the historical record. Phase 3 of
 * docs/plans/wasm-reborrow-flattening-plan.md adds a growth bound.
 */
const dual = (source: string) => `// laminar: dual\n${source}`;
const OPTIMIZATIONS = [true, false] as const;
const memory = { maxMemoryPages: 4096 };

const compile = (source: string, optimize = true) =>
    compileWasmSource(checkedEntry(dual(source)), { ...memory, optimization: { optimize } });

type Outcome = { results: unknown[]; output: string };

/** The complete Wasm outcome, including a checked failure and host output. */
const wasmOutcome = (source: string, optimize = true): Outcome => {
    const result = runWasm(compile(source, optimize).bytes);
    return { results: result.results, output: result.output };
};

/** The reference evaluator's complete outcome, including a checked failure and host output. */
const referenceOutcome = (source: string): Outcome => {
    const result = referenceRun(checkSource(checkedEntry(dual(source))));
    return { results: [result.result], output: result.output };
};

/** Both backends must agree on the whole outcome, not only a successful payload. */
const expectAgrees = (source: string, optimize = true): unknown[] => {
    const wasm = wasmOutcome(source, optimize);
    expect(wasm).toEqual(referenceOutcome(source));
    return wasm.results;
};

/** The folded WAT of a program, for asserting on its shape. */
const foldedWat = (source: string) => printWasm(lowerWasm(compile(source).concrete, memory));

/** Whether the folded module constructs a descriptor of this kind. */
const hasDescriptorKind = (text: string, kind: number) =>
    new RegExp(
        `\\(i32\\.store offset=0 \\(local\\.get \\$\\w+\\) \\(i32\\.const ${kind}\\)\\)`,
    ).test(text);

/** Every concrete instruction op in a program, outermost first. */
const concreteOps = (source: string): string[] => {
    const typed = typedProgram(checkedEntry(dual(source)));
    const program = compileConcreteProgram(typed, wasmTarget(), [
        { unit: typed.units.at(-1)!.id, arguments: [] },
    ]);
    const ops: string[] = [];
    const walk = (block: ConcreteBlock) => {
        for (const instruction of block.instructions) {
            ops.push(instruction.op);
            for (const child of concreteBlocks(instruction as ConcreteInstruction)) walk(child);
        }
    };
    for (const code of program.code) walk(code.body);
    return ops;
};

const increment = (n: number) => `fn count(n, ~v) {
    if n == 0 then dup(~v[0]) else {
        v[0] := dup(~v[0]) + 1
        count(n - 1, ~v)
    }
}
{
    let mut v = [:0:]
    let last = count(${n}, ~v)
    (last, dup(~v[0]))
}`;

const readOnly = (n: number) => `fn spin(n, ~v) {
    if n == 0 then dup(~v[0]) else spin(n - 1, ~v)
}
{
    let mut v = [:7:]
    let last = spin(${n}, ~v)
    (last, dup(~v[0]))
}`;

const alternating = (n: number) => `fn bounce(n, ~a, ~b) {
    if n == 0 then dup(~a) + dup(~b) else {
        a := dup(~a) + 1
        b := dup(~b) + 10
        bounce(n - 1, ~b, ~a)
    }
}
{
    let mut x = 1
    let mut y = 100
    let r = bounce(${n}, ~x, ~y)
    (r, x, y)
}`;

const vectorField = `fn poke(~r) {
    {
        let a = ~r.a
        r.b := dup(~r.b) + 1
        a := dup(~a) + 5
    }
    dup(~r.a)
}
{
    let mut v = [:({a: 1, b: 2}), ({a: 10, b: 20}):]
    let last = poke(~v[0])
    let e0 = dup(~v[0])
    let e1 = dup(~v[1])
    (last, e0.a, e0.b, e1.a, e1.b)
}`;

const typeChangingSwap = `type R := {a: Int}
{
    let mut x = {p: 0, q: true}
    x.p := R.{a: 11}
    (x.p.a, x.q)
}`;

const focusAndAcquire = (n: number) => `fn add1(~x) { x := dup(~x) + 1 }
fn both(n, ~pair) {
    if n == 0 then () else {
        match ~pair {
            (a, b) -> {
                add1(~a)
                b := dup(~b) + 10
                ()
            }
        }
        both(n - 1, ~pair)
    }
}
{
    let mut p = (1, 2)
    both(${n}, ~p)
    p
}`;

const deferredSuccess = `{
    let mut n = 1
    {
        let l = ~{lens final <- dup(~n) + 2
                 n := final - 2}
        l := 10
    }
    n
}`;

const deferredError = `type E := [Boom(Int)]
{
    let mut n = 1
    let result = try {
        {
            let l = ~{lens final <- dup(~n) + 2
                     n := final - 2}
            throw Boom(dup(~l))
        }
    } catch { Boom(v) -> (v, dup(~n)) }
    (result, n)
}`;

describe('reborrows on Wasm', () => {
    const cases: { name: string; source: string; expected: unknown }[] = [
        { name: 'increments zero times', source: increment(0), expected: [0, 0] },
        { name: 'increments once', source: increment(1), expected: [1, 1] },
        { name: 'increments several times', source: increment(7), expected: [7, 7] },
        { name: 'reads through zero forwards', source: readOnly(0), expected: [7, 7] },
        { name: 'reads after many forwards', source: readOnly(200), expected: [7, 7] },
        { name: 'swaps two locations zero times', source: alternating(0), expected: [101, 1, 100] },
        { name: 'swaps two locations once', source: alternating(1), expected: [112, 2, 110] },
        {
            name: 'swaps two locations three times',
            source: alternating(3),
            expected: [134, 13, 121],
        },
        {
            name: 'writes a sibling field of a projected vector element',
            source: vectorField,
            expected: [6, 6, 3, 10, 20],
        },
        {
            name: 'projects a nominal wrapper after a type-changing swap',
            source: typeChangingSwap,
            expected: [11, true],
        },
        { name: 'focuses and acquires zero times', source: focusAndAcquire(0), expected: [1, 2] },
        { name: 'focuses and acquires in a loop', source: focusAndAcquire(3), expected: [4, 32] },
        { name: 'restores a deferred lens on success', source: deferredSuccess, expected: 8 },
        {
            name: 'restores a deferred lens while unwinding a checked error',
            source: deferredError,
            expected: [[3, 1], 1],
        },
    ];

    for (const { name, source, expected } of cases)
        for (const optimize of OPTIMIZATIONS)
            it(`${name} (${optimize ? 'optimized' : 'unoptimized'})`, () => {
                expect(successfulValue(expectAgrees(source, optimize)[0])).toEqual(expected);
            });

    it('reports an uncaught error payload after a borrow', () => {
        // The payload is read before the alias is finished, so the complete outcome, not just a
        // successful value, is the oracle.
        const source = `type E := [Boom(Int)]
fn f(~x) {
    let y = ~x
    throw Boom(dup(~y) + 1)
}
{
    let mut n = 4
    f(~n)
}`;
        const failure = {
            kind: 'variant',
            name: 'CorpusFailed',
            items: [{ kind: 'variant', name: 'Boom', items: [5] }],
        };
        for (const optimize of OPTIMIZATIONS)
            expect(expectAgrees(source, optimize)).toEqual([failure]);
    });
});

describe('reborrow lowering on Wasm', () => {
    it('folds the increment tail call into a loop with a back edge', () => {
        const text = foldedWat(increment(7));
        expect(text).toContain('(loop $tail');
        expect(text).toContain('(br $tail');
    });

    it('folds the forwarding read tail call into a loop with a back edge', () => {
        const text = foldedWat(readOnly(200));
        expect(text).toContain('(loop $tail');
        expect(text).toContain('(br $tail');
    });

    it('folds the alternating-borrow tail call into a loop with a back edge', () => {
        const text = foldedWat(alternating(3));
        expect(text).toContain('(loop $tail');
        expect(text).toContain('(br $tail');
    });

    it('lowers both the borrowed-match leaves and the plain acquire path', () => {
        // `match ~pair` focuses a tuple, whose leaves reach `focus`; the `add1(~a)` argument is
        // a plain `acquire`. Both construct transparent descriptors in the folded module.
        const ops = concreteOps(focusAndAcquire(3));
        expect(ops).toContain('case-focus');
        expect(ops).toContain('acquire');
        expect(hasDescriptorKind(foldedWat(focusAndAcquire(3)), 5)).toBe(true);
    });

    it('keeps a deferred restoration descriptor for a computed lens', () => {
        // Kind 4 carries the restoration callback and environment; unwinding must run it.
        expect(hasDescriptorKind(foldedWat(deferredError), 4)).toBe(true);
    });
});

/**
 * Test-only instrumentation: counters live on a copy of the lowered module, never on a
 * production module. A fresh module and instance are used for every data point.
 */
const COUNTER_NAMES = ['lens_get', 'lens_set', 'lens_finish', 'allocate'] as const;
type CounterName = (typeof COUNTER_NAMES)[number];
type Counters = Record<CounterName, number>;

const countedModule = (source: string, optimize = true) => {
    const module = lowerWasm(compile(source, optimize).concrete, memory);
    for (const name of COUNTER_NAMES) {
        const counter = `count_${name}`;
        module.globals.push({ name: counter, value: 0, mutable: true });
        module.exports.push({ name: counter, kind: 'global', value: counter });
        const fn = module.functions.find((candidate) => candidate.name === name);
        if (!fn) throw Error(`Missing runtime function ${name}`);
        // Count every entry, including recursive calls through transparent descriptors.
        fn.body.unshift(
            ins('global.set', [ins('i32.add', [ins('global.get', [], counter), i32(1)])], counter),
        );
    }
    return module;
};

/** Run a counted copy and its uncounted twin, requiring equal results. */
const countRun = (source: string, optimize = true): { results: unknown[]; counters: Counters } => {
    const counted = runWasm(encodeWasm(countedModule(source, optimize)));
    const plain = runWasm(compile(source, optimize).bytes);
    expect(counted.results).toEqual(plain.results);
    const counters = {} as Counters;
    for (const name of COUNTER_NAMES)
        counters[name] = (counted.instance.exports[`count_${name}`] as WebAssembly.Global)
            .value as number;
    return { results: counted.results, counters };
};

/**
 * Exact visit counts for the fixed one-element-vector increment loop after canonicalizing
 * reborrows at construction. `lens_get` is now linear: consecutive 64-iteration steps add 896
 * (optimized) or 1088 (unoptimized), so the 256/128 ratio is 2. `allocate`, `lens_set` and
 * `lens_finish` are unchanged, since flattening removes forwarding hops rather than
 * descriptors or completion. Phase 3 adds a growth-ratio bound; these literals stay exact
 * regression guards.
 *
 * Pre-change baselines (same fixture, revision 67ff554) for the historical record. Their
 * 256/128 `lens_get` ratio was about 3.8, the quadratic chain this change removes:
 *   optimized    N=64 {lens_get: 5134, lens_set: 323, lens_finish: 391, allocate: 1761}
 *                N=128 {lens_get: 18446, lens_set: 643, lens_finish: 775, allocate: 3489}
 *                N=256 {lens_get: 69646, lens_set: 1283, lens_finish: 1543, allocate: 6945}
 *   unoptimized  N=64 {lens_get: 5328, lens_set: 323, lens_finish: 585, allocate: 3121}
 *                N=128 {lens_get: 18832, lens_set: 643, lens_finish: 1161, allocate: 6193}
 *                N=256 {lens_get: 70416, lens_set: 1283, lens_finish: 2313, allocate: 12337}
 */
const INCREMENT_COUNTS: Record<'64' | '128' | '256', Counters> = {
    '64': { lens_get: 909, lens_set: 323, lens_finish: 391, allocate: 1761 },
    '128': { lens_get: 1805, lens_set: 643, lens_finish: 775, allocate: 3489 },
    '256': { lens_get: 3597, lens_set: 1283, lens_finish: 1543, allocate: 6945 },
};

/** The same fixture with optimization disabled, for a mode-independent record. */
const INCREMENT_COUNTS_UNOPTIMIZED: Record<'64' | '128' | '256', Counters> = {
    '64': { lens_get: 1103, lens_set: 323, lens_finish: 585, allocate: 3121 },
    '128': { lens_get: 2191, lens_set: 643, lens_finish: 1161, allocate: 6193 },
    '256': { lens_get: 4367, lens_set: 1283, lens_finish: 2313, allocate: 12337 },
};

describe('increment loop work after reborrow flattening', () => {
    for (const n of ['64', '128', '256'] as const)
        it(`records N=${n} with optimization`, () => {
            const { results, counters } = countRun(increment(Number(n)));
            expect(successfulValue(results[0])).toEqual([Number(n), Number(n)]);
            expect(counters).toEqual(INCREMENT_COUNTS[n]);
        });

    for (const n of ['64', '128', '256'] as const)
        it(`records N=${n} without optimization`, () => {
            const { results, counters } = countRun(increment(Number(n)), false);
            expect(successfulValue(results[0])).toEqual([Number(n), Number(n)]);
            expect(counters).toEqual(INCREMENT_COUNTS_UNOPTIMIZED[n]);
        });
});
