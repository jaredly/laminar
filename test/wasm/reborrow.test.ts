import { describe, expect, it } from 'bun:test';
import { compileWasmSource, checkSource } from '../backend/checked-source.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { checkedEntry, successfulValue } from '@/src/entry-boundary.ts';
import { printWasm } from '@/src/backends/wasm/print.ts';
import { lowerWasm } from '@/src/backends/wasm/lower.ts';
import { encodeWasm } from '@/src/backends/wasm/encode.ts';
import {
    func,
    get,
    i32,
    ins,
    type Instruction as I,
    type WasmFunction,
    type WasmModule,
} from '@/src/backends/wasm/syntax.ts';
import {
    ensureRuntimeFunctions,
    reborrowTarget,
    reborrowTargetName,
    transparentLensKind,
} from '@/src/backends/wasm/runtime.ts';
import { typedProgram } from '../backend/typed-program.ts';
import { compileConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import { wasmTarget } from '@/src/backend/target.ts';
import {
    concreteBlocks,
    type ConcreteBlock,
    type ConcreteInstruction,
} from '@/src/concrete-ir/concrete-ir.ts';
import { referenceRun } from '../backend/reference-run.ts';
import { addCounterGlobal, instrumentFunctionEntry } from './wasm-counters.ts';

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
const dual = (source: string) => `${source}`;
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
const foldedWat = (source: string) => printWasm(lowerWasm(compile(source).concrete(), memory));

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

const increment = (n: number) => `fn count(n, mut ~v) {
    if n == 0 { dup(~v[0]) } else {
        v[0] := dup(~v[0]) + 1
        count(n - 1, ~v)
    }
}
{
    let mut v = [:0:]
    let last = count(${n}, ~v)
    (last, dup(~v[0]))
}`;

const readOnly = (n: number) => `fn spin(n, mut ~v) {
    if n == 0 { dup(~v[0]) } else { spin(n - 1, ~v) }
}
{
    let mut v = [:7:]
    let last = spin(${n}, ~v)
    (last, dup(~v[0]))
}`;

const alternating = (n: number) => `fn bounce(n, mut ~a, mut ~b) {
    if n == 0 { dup(~a) + dup(~b) } else {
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

const vectorField = `fn poke(mut ~r) {
    {
        let a = ~r.a
        r.b = dup(~r.b) + 1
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

const typeChangingSwap = `type R = {a: Int}
{
    let mut x = {p: 0, q: true}
    x.p = R.{a: 11}
    (x.p.a, x.q)
}`;

const focusAndAcquire = (n: number) => `fn add1(mut ~x) { x := dup(~x) + 1 }
fn both(n, mut ~pair) {
    if n == 0 { () } else {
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

const deferredError = `type E = [Boom(Int)]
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
        const source = `type E = [Boom(Int)]
fn f(mut ~x) {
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
    const module = lowerWasm(compile(source, optimize).concrete(), memory);
    // Pruning drops runtime helpers the program does not call; restore them so their counters stay 0.
    ensureRuntimeFunctions(module, COUNTER_NAMES);
    for (const name of COUNTER_NAMES) {
        const counter = `count_${name}`;
        addCounterGlobal(module, counter);
        // Count every entry, including recursive calls through transparent descriptors.
        instrumentFunctionEntry(module, name, counter);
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
 * reborrows at construction. `lens_get` stays linear: consecutive 64-iteration steps add 128
 * (optimized) or 576 (unoptimized), so the 256/128 ratio is 2. Reading a number copies it, so
 * the index and element reads are all `scalar-read`, and the optimized loop stores into the
 * element directly: it has no `lens_set` and allocates nothing per pass. Phase 3 lowered the scalar `n`
 * parameter, scalar reads and scalar arithmetic to raw locals, and deferred restoration
 * environments snapshot only the raw scalars their cleanup names. Phase 4 resolves the
 * short-lived element accesses directly: the optimized loop builds no element or projection
 * descriptor and no reborrow descriptor per pass, and its `lens_finish` count is zero. These
 * literals stay exact regression guards, and the growth ratio bound below guards linearity.
 * Phase 5 stores Vector(Int) inline: an optimized pass still allocates the same boxes, but the
 * escaped result read materializes one fresh scalar box instead of sharing the vector slot's
 * box (+1 total). Unoptimized native calls still cross a boxed callable, so each pass
 * materializes one box for the inline scalar read that the old slot box could share.
 * Phase 3 stores fixed scalar record fields inline, so returning the result tuple no longer
 * materializes scalar boxes for its two scalar fields (-2 optimized allocations, -1
 * unoptimized allocation per execution).
 * Direct-call ABI lowering makes `count` a direct recursive call with the Int loop index and
 * vector passed directly: the optimized run makes no lens calls and its allocations are flat
 * across N. The unoptimized run still keeps the unoptimized concrete body's element reads, but
 * avoids the boxed callable and call-boundary descriptors and finishes no lenses.
 *
 * Pre-Phase-4 baselines (same fixture) for the historical record:
 *   optimized    N=64 {lens_get: 649, lens_set: 257, lens_finish: 391, allocate: 924}
 *                N=128 {lens_get: 1289, lens_set: 513, lens_finish: 775, allocate: 1820}
 *                N=256 {lens_get: 2569, lens_set: 1025, lens_finish: 1543, allocate: 3612}
 *   unoptimized  N=64 {lens_get: 1103, lens_set: 323, lens_finish: 585, allocate: 2865}
 *                N=128 {lens_get: 2191, lens_set: 643, lens_finish: 1161, allocate: 5681}
 *                N=256 {lens_get: 4367, lens_set: 1283, lens_finish: 2313, allocate: 11313}
 * Pre-Phase-3 baselines for the historical record:
 *   optimized    N=64 {lens_get: 909, lens_set: 323, lens_finish: 391, allocate: 1761}
 *                N=128 {lens_get: 1805, lens_set: 643, lens_finish: 775, allocate: 3489}
 *                N=256 {lens_get: 3597, lens_set: 1283, lens_finish: 1543, allocate: 6945}
 *   unoptimized  N=64 {lens_get: 1103, lens_set: 323, lens_finish: 585, allocate: 3121}
 *                N=128 {lens_get: 2191, lens_set: 643, lens_finish: 1161, allocate: 6193}
 *                N=256 {lens_get: 4367, lens_set: 1283, lens_finish: 2313, allocate: 12337}
 * The pre-reborrow-flattening record (revision 67ff554) had a quadratic lens_get ratio near 3.8.
 */
const INCREMENT_COUNTS: Record<'64' | '128' | '256', Counters> = {
    '64': { lens_get: 0, lens_set: 0, lens_finish: 0, allocate: 10 },
    '128': { lens_get: 0, lens_set: 0, lens_finish: 0, allocate: 10 },
    '256': { lens_get: 0, lens_set: 0, lens_finish: 0, allocate: 10 },
};

/** The same fixture with optimization disabled, for a mode-independent record. */
const INCREMENT_COUNTS_UNOPTIMIZED: Record<'64' | '128' | '256', Counters> = {
    '64': { lens_get: 131, lens_set: 1, lens_finish: 0, allocate: 1756 },
    '128': { lens_get: 259, lens_set: 1, lens_finish: 0, allocate: 3484 },
    '256': { lens_get: 515, lens_set: 1, lens_finish: 0, allocate: 6940 },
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

/**
 * A test-only view of a lowered module. `allocate` and the lens operations already exist; the
 * test copies export them and may append the internal canonicalizing helper.
 */
type ProbeExports = {
    allocate: (bytes: number) => number;
    memory: WebAssembly.Memory;
    lens_get: (lens: number) => number;
    lens_set: (lens: number, value: number) => number;
    lens_finish: (lens: number) => number;
    reborrow_target: (lens: number) => number;
    [name: string]: unknown;
};

const globalValue = (exports: ProbeExports, name: string) =>
    (exports[name] as WebAssembly.Global).value as number;

type DescriptorFields = {
    target?: number;
    n?: number;
    callback?: number;
    env?: number;
    finished?: number;
};

/** Build a six-word lens descriptor in the test-only module's arena. */
const makeDescriptor = (
    exports: ProbeExports,
    kind: number,
    fields: DescriptorFields = {},
): number => {
    const pointer = exports.allocate(24);
    // Allocation can grow memory, so a fresh view is required after every call.
    const view = new DataView(exports.memory.buffer);
    view.setUint32(pointer, kind, true);
    view.setUint32(pointer + 4, fields.target ?? 8, true);
    view.setUint32(pointer + 8, fields.n ?? 0, true);
    view.setUint32(pointer + 12, fields.callback ?? 0, true);
    view.setUint32(pointer + 16, fields.env ?? 0, true);
    view.setUint32(pointer + 20, fields.finished ?? 0, true);
    return pointer;
};

/** A module with the private canonicalizing helper and lens operations exported. */
const internalModule = (source: string): WasmModule => {
    const module = lowerWasm(compile(source).concrete(), memory);
    if (!module.functions.some((fn) => fn.name === reborrowTargetName))
        module.functions.push(reborrowTarget());
    ensureRuntimeFunctions(module, ['lens_get', 'lens_set', 'lens_place']);
    for (const name of [reborrowTargetName, 'lens_get', 'lens_set'] as const)
        module.exports.push({ name, kind: 'function', value: name });
    return module;
};

describe('reborrow target boundary', () => {
    it('keeps every barrier kind and follows only plain transparent descriptors', () => {
        const result = runWasm(encodeWasm(internalModule('{ 1 }')));
        const exports = result.instance.exports as unknown as ProbeExports;
        const target = exports.reborrow_target;

        // A barrier's interpretation belongs to the descriptor, so the helper must not follow it.
        for (const kind of [0, 1, 2, 3, 4, 6, 7]) {
            const descriptor = makeDescriptor(exports, kind);
            expect(target(descriptor)).toBe(descriptor);
        }

        // Only an ordinary kind-5 descriptor (no restoration callback) is flattened one hop.
        for (const kind of [0, 1, 2, 3, 4, 6, 7]) {
            const underlying = makeDescriptor(exports, kind);
            const child = makeDescriptor(exports, transparentLensKind, { target: underlying });
            expect(target(child)).toBe(underlying);
        }

        // The callback guard conservatively leaves a kind-5 descriptor with a callback alone.
        const guarded = makeDescriptor(exports, transparentLensKind, {
            target: makeDescriptor(exports, 0),
            callback: 7,
        });
        expect(target(guarded)).toBe(guarded);
    });
});

const PROBE = 'probe_reborrow';
const PROBE_BUFFER_BYTES = 4096;
const PROBE_GLOBALS = ['probe_count', 'probe_last', 'probe_bad', 'record_base'] as const;
const RESTORE_CALLBACK = 'reborrow_test_restore';
const RESTORE_COUNT = 'reborrow_test_restore_count';

const isLocalGet = (instruction: I) => instruction.op === 'local.get' && !instruction.args.length;
const isStore = (instruction: I, offset: number) =>
    instruction.op === 'i32.store' && instruction.immediate === offset;
const isConstant = (instruction: I, value: number) =>
    instruction.op === 'i32.const' && instruction.immediate === value;

/** If a six-word kind-5 descriptor starts at `index`, return the local that holds it. */
const descriptorStart = (body: I[], index: number): string | undefined => {
    const first = body[index];
    if (!first || !isStore(first, 0) || first.args.length !== 2) return undefined;
    const [address, value] = first.args;
    if (!isLocalGet(address) || !isConstant(value, transparentLensKind)) return undefined;
    const local = address.immediate as string;
    for (const [step, offset] of [4, 8, 12, 16, 20].entries()) {
        const store = body[index + 1 + step];
        if (!store || !isStore(store, offset) || store.args.length !== 2) return undefined;
        const stored = store.args[0];
        if (!isLocalGet(stored) || stored.immediate !== local) return undefined;
    }
    return local;
};

/**
 * A probe called after every kind-5 descriptor is initialized. It validates the construction
 * invariant inside Wasm and records the pointer in an arena buffer for the host-side checks.
 */
const probeFunction = (): WasmFunction => {
    const fn = func(PROBE, 1);
    fn.locals = [{ name: 'target', type: 'i32' }];
    const markBad = () =>
        ins(
            'global.set',
            [ins('i32.add', [ins('global.get', [], 'probe_bad'), i32(1)])],
            'probe_bad',
        );
    fn.body = [
        // Reserve the record buffer lazily; 4096 bytes hold far more pointers than any fixture.
        {
            op: 'if',
            args: [ins('i32.eqz', [ins('global.get', [], 'record_base')])],
            then: [
                ins(
                    'global.set',
                    [ins('call', [i32(PROBE_BUFFER_BYTES)], 'allocate')],
                    'record_base',
                ),
            ],
            else: [],
        },
        ins('local.set', [ins('i32.load', [get('p0')], 4)], 'target'),
        // A fresh transparent borrow never targets another transparent borrow.
        {
            op: 'if',
            args: [
                ins('i32.eq', [
                    ins('i32.load', [ins('local.get', [], 'target')]),
                    i32(transparentLensKind),
                ]),
            ],
            then: [markBad()],
            else: [],
        },
        // A new descriptor starts unfinished.
        {
            op: 'if',
            args: [ins('i32.ne', [ins('i32.load', [get('p0')], 20), i32(0)])],
            then: [markBad()],
            else: [],
        },
        // Successive constructions must have distinct addresses.
        {
            op: 'if',
            args: [
                ins('i32.and', [
                    ins('i32.ne', [ins('global.get', [], 'probe_count'), i32(0)]),
                    ins('i32.eq', [get('p0'), ins('global.get', [], 'probe_last')]),
                ]),
            ],
            then: [markBad()],
            else: [],
        },
        ins(
            'i32.store',
            [
                ins('i32.add', [
                    ins('global.get', [], 'record_base'),
                    ins('i32.mul', [ins('global.get', [], 'probe_count'), i32(4)]),
                ]),
                get('p0'),
            ],
            0,
        ),
        ins('global.set', [get('p0')], 'probe_last'),
        ins(
            'global.set',
            [ins('i32.add', [ins('global.get', [], 'probe_count'), i32(1)])],
            'probe_count',
        ),
        i32(0),
    ];
    return fn;
};

/** Insert the probe after every six-word kind-5 descriptor construction, recursively. */
const insertProbes = (body: I[]): I[] => {
    const result: I[] = [];
    for (let index = 0; index < body.length; index++) {
        const local = descriptorStart(body, index);
        if (local !== undefined) {
            result.push(...body.slice(index, index + 6));
            result.push(ins('drop', [ins('call', [ins('local.get', [], local)], PROBE)]));
            index += 5;
            continue;
        }
        const instruction = body[index];
        result.push({
            ...instruction,
            args: insertProbes(instruction.args),
            then: instruction.then ? insertProbes(instruction.then) : instruction.then,
            else: instruction.else ? insertProbes(instruction.else) : instruction.else,
        });
    }
    return result;
};

/**
 * Test-only instrumentation of a real lowered module. `main` normally rewinds the arena on
 * return; the probe runs inside `main`, so keeping the heap past its high-water mark leaves the
 * recorded descriptors intact for post-run completion checks.
 */
const probeModule = (source: string): { module: WasmModule; callbackSlot: number } => {
    const module = lowerWasm(compile(source).concrete(), memory);
    ensureRuntimeFunctions(module, ['lens_get', 'lens_set', 'lens_finish']);
    for (const name of PROBE_GLOBALS) module.globals.push({ name, value: 0, mutable: true });
    module.globals.push({ name: RESTORE_COUNT, value: 0, mutable: true });
    const main = module.functions.find((fn) => fn.name === 'main');
    if (!main) throw Error('Missing main');
    const trailing = main.body.at(-1);
    if (trailing?.op === 'global.set' && trailing.immediate === 'heap') main.body.pop();

    module.functions.push(probeFunction());
    const callback = func(RESTORE_CALLBACK, 1);
    callback.body = [
        ins(
            'global.set',
            [ins('i32.add', [ins('global.get', [], RESTORE_COUNT), i32(1)])],
            RESTORE_COUNT,
        ),
        i32(0),
    ];
    module.functions.push(callback);
    module.table.push(RESTORE_CALLBACK);
    // Table slot zero is null, so a callback slot is its index in `module.table` plus one.
    const callbackSlot = module.table.length;

    for (const fn of module.functions) if (fn.name !== PROBE) fn.body = insertProbes(fn.body);

    for (const name of PROBE_GLOBALS) module.exports.push({ name, kind: 'global', value: name });
    module.exports.push(
        { name: RESTORE_COUNT, kind: 'global', value: RESTORE_COUNT },
        { name: PROBE, kind: 'function', value: PROBE },
        { name: 'lens_get', kind: 'function', value: 'lens_get' },
        { name: 'lens_set', kind: 'function', value: 'lens_set' },
        { name: 'lens_finish', kind: 'function', value: 'lens_finish' },
    );
    return { module, callbackSlot };
};

const runProbe = (source: string) => {
    const { module, callbackSlot } = probeModule(source);
    const result = runWasm(encodeWasm(module));
    const exports = result.instance.exports as unknown as ProbeExports;
    const count = globalValue(exports, 'probe_count');
    const base = globalValue(exports, 'record_base');
    const view = new DataView(exports.memory.buffer);
    const pointers = Array.from({ length: count }, (_, n) => view.getUint32(base + n * 4, true));
    return { result, exports, pointers, bad: globalValue(exports, 'probe_bad'), callbackSlot };
};

describe('reborrow construction on Wasm', () => {
    it('records no transparent descriptor in the directly resolved increment loop', () => {
        const { pointers } = runProbe(increment(3));
        expect(pointers).toEqual([]);
    });

    for (const [label, source] of [['focus', focusAndAcquire(3)]] as const)
        it(`records canonical transparent descriptors in the ${label} loop`, () => {
            const { pointers, bad, exports } = runProbe(source);
            expect(pointers.length).toBeGreaterThan(0);
            expect(bad).toBe(0);
            const view = new DataView(exports.memory.buffer);
            for (const pointer of pointers) {
                expect(view.getUint32(pointer, true)).toBe(transparentLensKind);
                // The target may be a cell or a projection, but never another transparent lens.
                expect(view.getUint32(view.getUint32(pointer + 4, true), true)).not.toBe(
                    transparentLensKind,
                );
            }
            for (let n = 1; n < pointers.length; n++) expect(pointers[n]).not.toBe(pointers[n - 1]);
        });

    it('finishes a recorded child twice without touching its target', () => {
        const { exports, pointers } = runProbe(focusAndAcquire(3));
        let view = new DataView(exports.memory.buffer);
        const index = pointers.findIndex((pointer) => {
            const target = view.getUint32(pointer + 4, true);
            return view.getUint32(pointer + 20, true) === 0 && view.getUint32(target, true) === 0;
        });
        expect(index).toBeGreaterThanOrEqual(0);
        const child = pointers[index];
        const target = view.getUint32(child + 4, true);

        expect(exports.lens_finish(child)).toBe(0);
        expect(exports.lens_finish(child)).toBe(0);

        view = new DataView(exports.memory.buffer);
        expect(view.getUint32(child + 20, true)).toBe(1);
        expect(view.getUint32(target + 20, true)).toBe(0);
        expect(exports.lens_set(target, 4242)).toBe(0);
        expect(exports.lens_get(target)).toBe(4242);
    });

    it('runs a deferred restoration exactly once and a transparent child never runs it', () => {
        const { exports, callbackSlot } = runProbe(focusAndAcquire(3));
        const inner = makeDescriptor(exports, 0);
        const owner = makeDescriptor(exports, 4, { target: inner, callback: callbackSlot });
        const child = makeDescriptor(exports, transparentLensKind, { target: owner });

        exports.lens_finish(child);
        exports.lens_finish(child);
        expect(globalValue(exports, RESTORE_COUNT)).toBe(0);
        expect(new DataView(exports.memory.buffer).getUint32(owner + 20, true)).toBe(0);

        exports.lens_finish(owner);
        expect(globalValue(exports, RESTORE_COUNT)).toBe(1);
        expect(new DataView(exports.memory.buffer).getUint32(owner + 20, true)).toBe(1);

        exports.lens_finish(owner);
        expect(globalValue(exports, RESTORE_COUNT)).toBe(1);
    });
});

describe('reborrow work growth on Wasm', () => {
    const steps = (optimize: boolean) => {
        const reads: number[] = [];
        const writes: number[] = [];
        for (const n of [64, 128, 256] as const) {
            const { counters } = countRun(increment(n), optimize);
            reads.push(counters.lens_get);
            writes.push(counters.lens_set);
        }
        const deltas = (values: number[]) => ({
            small: values[1] - values[0],
            large: values[2] - values[1],
        });
        return { reads: deltas(reads), writes: deltas(writes) };
    };

    for (const optimize of OPTIMIZATIONS)
        it(`grows linearly, not quadratically (${optimize ? 'optimized' : 'unoptimized'})`, () => {
            const { reads, writes } = steps(optimize);
            // The direct call ABI keeps the vector and index out of descriptors. The optimized loop
            // makes no lens ops; the unoptimized concrete body still reads its element through the
            // generic path, with linear growth (a forwarding chain approaches a ratio of 4).
            expect(writes).toEqual({ small: 0, large: 0 });
            if (optimize) {
                expect(reads).toEqual({ small: 0, large: 0 });
            } else {
                expect(reads.small).toBeGreaterThan(0);
                expect(reads.large).toBeGreaterThan(0);
                expect(reads.large / reads.small).toBeLessThan(3);
            }
        });
});

// Phase 4 resolves the element read directly, so the final-read loop no longer allocates per
// iteration: `readOnly(20000)` uses one arena page, far past recursive stack depth.
const STACK_ITERATIONS = 20_000;

describe('reborrow stack bound on Wasm', () => {
    const compileRead = (maxMemoryPages: number) =>
        compileWasmSource(checkedEntry(dual(readOnly(STACK_ITERATIONS))), {
            maxMemoryPages,
            optimization: { optimize: true },
        });

    it('survives a final-read loop far past recursive stack depth with one arena page', () => {
        const measured = runWasm(compileRead(1).bytes);
        const pages =
            (measured.instance.exports as unknown as ProbeExports).memory.buffer.byteLength / 65536;
        expect(pages).toBeLessThanOrEqual(1);

        const result = runWasm(compileRead(1).bytes);
        expect(successfulValue(result.results[0])).toEqual([7, 7]);
    });

    it('traps as arena exhaustion when a loop still retains per-iteration storage', () => {
        // Unoptimized, the increment loop allocates per pass; 8 pages is far below its total.
        const source = checkedEntry(
            dual(`fn count(n, mut ~v) {
    if n == 0 { dup(~v[0]) } else {
        v[0] := dup(~v[0]) + 1
        count(n - 1, ~v)
    }
}
{
    let mut v = [:0:]
    let last = count(${STACK_ITERATIONS}, ~v)
    (last, dup(~v[0]))
}`),
        );
        const compiled = compileWasmSource(source, {
            maxMemoryPages: 8,
            optimization: { optimize: false },
        });
        expect(() => runWasm(compiled.bytes)).toThrow(/Laminar trap 1/);
    });
});
