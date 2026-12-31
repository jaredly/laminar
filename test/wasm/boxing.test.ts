import { describe, expect, it } from 'bun:test';
import { compileWasmSource } from '../backend/checked-source.ts';
import { runWasmValue, type WasmValue } from '@/src/backends/wasm/run.ts';
import { compileConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import { wasmTarget } from '@/src/backend/target.ts';
import { checkOptions, startModule } from '@/src/backends/wasm/lower/module.ts';
import {
    boxedOf,
    boxedValue,
    dropPointer,
    FunctionState,
    lensOf,
    lensValue,
    materialize,
    pointerWord,
    readScalar,
    saveValue,
    scalarValue,
    unitValue,
} from '@/src/backends/wasm/lower/state.ts';
import { func, get, i64, type Instruction as I } from '@/src/backends/wasm/syntax.ts';
import { typedProgram } from '../backend/typed-program.ts';
import { lowerWasm } from '@/src/backends/wasm/lower.ts';
import { measureSmall } from './measure-costs.ts';

/**
 * Phase 2 of docs/done/wasm-boxing-and-allocation-plan.md: scalar values are distinct from
 * arena addresses. These tests guard the representation boundary: a scalar (including 0, 8,
 * 16 and a heap-looking 24) must never reach a disposer-header write, pointer helper or
 * `drop_value` as an address, and an i64/f64 captured by a closure, restoration callback or
 * error payload must keep all its bits.
 */

const compile = (source: string, optimize = true) =>
    compileWasmSource(source, {
        singleValue: true,
        maxMemoryPages: 4096,
        optimization: { optimize },
    });

/** Run one single-value entry and require the reserved low memory area to stay untouched. */
const runSingle = (source: string, optimize = true): WasmValue => {
    const { value, instance } = runWasmValue(compile(source, optimize).bytes);
    const memory = instance.exports.memory as WebAssembly.Memory;
    const reserved = new Uint8Array(memory.buffer, 0, 16);
    expect(Array.from(reserved)).toEqual(Array(16).fill(0));
    return value;
};

const bothOptimizations = (source: string): WasmValue => {
    const optimized = runSingle(source, true);
    expect(runSingle(source, false)).toEqual(optimized);
    return optimized;
};

/** Builds a fresh lowering state for probing representation conversions. */
const probeState = () => {
    const typed = typedProgram('1');
    const program = compileConcreteProgram(typed, wasmTarget(), [
        { unit: typed.units.at(-1)!.id, arguments: [] },
    ]);
    const low = startModule(program, {}, checkOptions(program, {}));
    const fn = func('probe', 0, []);
    return {
        fn,
        f: new FunctionState(low, fn),
        intLayout: program.layouts.find((l) => l.kind === 'i64')!.id,
    };
};

/** A consuming conversion materializes the scalar instead of using its value as an address. */
const expectPointerConversion = (raw: ReturnType<typeof scalarValue>, operation: string): void => {
    const state = probeState();
    const converted =
        operation === 'pointer word'
            ? pointerWord(state.f, raw, operation)
            : dropPointer(state.f, raw, operation);
    expect(converted.op).toBe('local.get');
    expect(state.fn.locals.find((l) => l.name === converted.immediate)?.type).toBe('i32');
    const header = state.fn.body.at(-1)!;
    expect(header.op).toBe('i32.store');
    expect(header.args[0]).toMatchObject({
        op: 'i32.sub',
        args: [
            { op: 'local.get', immediate: converted.immediate },
            { op: 'i32.const', immediate: 4 },
        ],
    });
};

describe('scalar values stay distinct from arena addresses', () => {
    it('keeps zero, eight and heap-looking offsets as numbers through places, joins and swaps', () => {
        const source = `fn permute(n, a, b, c) {
  if n == 0 { (a, b, c) } else { permute(n - 1, c, a, b) }
}
fn choose(flag, a, b) {
  match flag {
    true -> a
    false -> b
  }
}
{
  let mut x = 0
  x = 8
  x = 16
  let joined = choose(true, 24, 32)
  let cells = (x, joined, permute(5, 0, 8, 16))
  let squeezed = try {
    let mut v = [:0, 8, 16, 24:]
    Vector.swapElements(0, 3, ~v)
    let first = dup(~v[0])
    if first == 0 { 32 } else { first + dup(~v[1]) }
  } catch { mut IndexOutOfBounds(_) -> 40 }
  (cells, squeezed)
}`;
        expect(bothOptimizations(source)).toEqual([[16n, 24n, [8n, 16n, 0n]], 32n]);
    });

    it('keeps scalar lens backings and assignments out of pointer paths', () => {
        const source = `{
  let mut seen = 0
  {
    let f = ~{lens v <- 8
      seen := v}
    f := 24
  }
  let mut other = 0
  {
    let g = ~{lens v <- 0
      other := v + 16}
    g := 8
  }
  (seen, other)
}`;
        expect(bothOptimizations(source)).toEqual([24n, 24n]);
    });

    it('keeps case and try joins boxed at their boundary', () => {
        const source = `fn pick(flag) {
  match flag {
    true -> 0
    false -> 8
  }
}
fn pickTry(flag) {
  try {
    if flag { 16 } else {
      let mut v = [:1:]
      v[2] = 24
      24
    }
  } catch { mut IndexOutOfBounds(_) -> 24 }
}
{ (pick(true), pick(false), pickTry(true), pickTry(false)) }`;
        expect(bothOptimizations(source)).toEqual([0n, 8n, 16n, 24n]);
    });

    it('materializes scalar zero, eight and heap offsets in a fresh box with a real header', () => {
        // 0 is the null-like address, 8 the unit address, 16 the arena start and 24 the first
        // possible box pointer. None may be used as the address of a disposer header write.
        for (const rawValue of [0n, 8n, 16n, 24n]) {
            const { fn, f, intLayout } = probeState();
            const raw = scalarValue(intLayout, 'i64', i64(rawValue));

            // Raw scalars are not pointers and do not satisfy pointer-only helpers.
            expect(() => boxedOf(raw, 'disposer header')).toThrow(/requires a boxed value/);
            expect(() => lensOf(raw, 'lens')).toThrow(/requires a lens/);
            expect(fn.body).toEqual([]);

            // Reading a scalar local emits nothing; reading it from a box emits the typed load.
            expect(readScalar(f, raw, 'scalar read')).toBe(raw.value);
            expect(fn.body).toEqual([]);
            const boxedRead = readScalar(f, boxedValue(intLayout, get('p0')), 'boxed scalar read');
            expect(boxedRead.op).toBe('i64.load');
            expect(fn.body).toEqual([]);

            // Materialization allocates a box, writes the typed value, and records the header
            // through the allocated pointer, never through the raw scalar value.
            const boxed = materialize(f, raw);
            expect(boxed.kind).toBe('boxed');
            expect(boxed.layout).toBe(intLayout);
            expect(boxed.pointer.op).toBe('local.get');
            const allocated = boxed.pointer.immediate;
            expect(fn.locals.find((l) => l.name === allocated)?.type).toBe('i32');
            expect(fn.body[0]).toMatchObject({
                op: 'local.set',
                immediate: allocated,
                args: [{ op: 'call', immediate: 'allocate' }],
            });
            expect(fn.body[1]).toMatchObject({
                op: 'i64.store',
                args: [
                    { op: 'local.get', immediate: allocated },
                    { op: 'i64.const', immediate: rawValue },
                ],
            });
            expect(fn.body[2]).toMatchObject({
                op: 'i32.store',
                args: [
                    {
                        op: 'i32.sub',
                        args: [
                            { op: 'local.get', immediate: allocated },
                            { op: 'i32.const', immediate: 4 },
                        ],
                    },
                    { op: 'i32.const' },
                ],
            });
            expect(fn.body).toHaveLength(3);
            expectPointerConversion(raw, 'pointer word');
            expectPointerConversion(raw, 'drop pointer');
        }
    });

    it('saves scalars in typed locals and references in i32 locals', () => {
        const { fn, f, intLayout } = probeState();
        const savedScalar = saveValue(f, scalarValue(intLayout, 'i64', i64(24n)));
        expect(savedScalar.kind).toBe('scalar');
        expect(savedScalar.kind === 'scalar' && savedScalar.type).toBe('i64');
        expect(fn.locals[0]!.type).toBe('i64');
        expect(fn.body[0]).toMatchObject({ op: 'local.set', immediate: fn.locals[0]!.name });

        for (const value of [boxedValue(intLayout, get('p0')), lensValue(get('p0')), unitValue()]) {
            const { fn: otherFn, f: other } = probeState();
            saveValue(other, value);
            expect(otherFn.locals[0]!.type).toBe('i32');
            expect(otherFn.body[0]).toMatchObject({
                op: 'local.set',
                immediate: otherFn.locals[0]!.name,
            });
        }
    });
});

describe('captured integers and floats keep all their bits', () => {
    it('preserves high bits in closure environments and copied closures', () => {
        const source = `fn apply(f) { f() }
{
  let big = 9223372036854775807
  let low = -9223372036854775808
  let f = fn () { big + 0 }
  let g = fn () { low + 0 }
  let copy = f
  (apply(f), apply(g), apply(copy))
}`;
        expect(bothOptimizations(source)).toEqual([
            9223372036854775807n,
            -9223372036854775808n,
            9223372036854775807n,
        ]);
    });

    it('preserves high bits through nested closures and captured callables', () => {
        const source = `fn apply(f) { f() }
{
  let n = 9007199254740993
  let mut inner = fn () { n + 0 }
  let outer = fn () { apply(inner) + 4294967296 }
  let a = 4294967297
  let b = 9007199254740993
  let mut chosen = match true {
    true -> fn () { a + 0 }
    false -> fn () { b + 0 }
  }
  (apply(outer), apply(chosen))
}`;
        expect(bothOptimizations(source)).toEqual([9007203549708289n, 4294967297n]);
    });

    it('preserves high bits in restoration callbacks and error payloads', () => {
        const source = `{
  let big = 9223372036854775807
  let mut seen = 0
  {
    let f = ~{lens v <- 1
      seen := dup(big)}
    f := 2
  }
  let caught = try {
    let mut v = [:1:]
    v[9223372036854775807] = 5
    0
  } catch { mut IndexOutOfBounds({index, length}) -> index }
  (seen, caught)
}`;
        expect(bothOptimizations(source)).toEqual([9223372036854775807n, 9223372036854775807n]);
    });

    it('preserves a float in a restoration callback', () => {
        const source = `{
  let x = 123456789012345.5
  let mut seen = 0.0
  {
    let f = ~{lens v <- 1.0
      seen := dup(x)}
    f := 2.0
  }
  seen
}`;
        expect(bothOptimizations(source)).toBe(123456789012345.5);
    });
});

describe('phase 3 scalar natives on the typed path', () => {
    it('keeps signed Int arithmetic, division and negation exact and wrapping', () => {
        const source = `{
  let a = -9223372036854775808
  let b = 9223372036854775807
  let c = 7
  let d = -7
  let divs = try { (c / 2, d / 2, d % 3, a / (-1), a % (-1)) } catch { mut DivisionByZero -> (0, 0, 0, 0, 0) }
  (a + (-1), a - 1, b + 1, b * (-1), -a, -c, divs)
}`;
        expect(bothOptimizations(source)).toEqual([
            9223372036854775807n,
            9223372036854775807n,
            -9223372036854775808n,
            -9223372036854775807n,
            -9223372036854775808n,
            -7n,
            [3n, -3n, -1n, -9223372036854775808n, 0n],
        ]);
    });

    it('keeps U8 masking, shifts and rotations within eight bits', () => {
        const source = `fn shl(x, n) { try { bitShiftLeft(x, n) } catch { mut NegativeShift(_) -> x } }
fn shr(x, n) { try { bitShiftRight(x, n) } catch { mut NegativeShift(_) -> x } }
{
  let a = U8.fromInteger(200)
  let b = U8.fromInteger(100)
  let divs = try { (a / b, a % U8.fromInteger(7)) } catch { mut DivisionByZero -> (U8.fromInteger(0), U8.fromInteger(0)) }
  (a + b, a - b, a * b, -a, bitNot(a), bitAnd(a, U8.fromInteger(15)), bitOr(a, U8.fromInteger(1)), bitXor(a, U8.fromInteger(255)), shl(a, 7), shr(a, 3), shl(U8.fromInteger(1), 8), shr(U8.fromInteger(255), 8), bitRotateLeft(a, 3), bitRotateRight(a, 1), divs)
}`;
        expect(bothOptimizations(source)).toEqual([
            44n,
            100n,
            32n,
            56n,
            55n,
            8n,
            201n,
            55n,
            0n,
            25n,
            0n,
            0n,
            70n,
            100n,
            [2n, 4n],
        ]);
    });

    it('keeps U32 and U64 operations unsigned and exact', () => {
        const source = `fn shl(x, n) { try { bitShiftLeft(x, n) } catch { mut NegativeShift(_) -> x } }
fn shr(x, n) { try { bitShiftRight(x, n) } catch { mut NegativeShift(_) -> x } }
{
  let u32 = U32.fromInteger(-1)
  let u64 = U64.fromInteger(-1)
  let w = U64.fromInteger(7)
  let divs = try { (u32 / U32.fromInteger(17), u32 % U32.fromInteger(17), u64 / U64.fromInteger(10), u64 % w) } catch { mut DivisionByZero -> (U32.fromInteger(0), U32.fromInteger(0), U64.fromInteger(0), U64.fromInteger(0)) }
  (u32 + U32.fromInteger(2), bitNot(U32.fromInteger(0)), shr(u32, 31), shl(u32, 30), U64.fromInteger(1), u64 + U64.fromInteger(1), u64 - U64.fromInteger(1), w * U64.fromInteger(3), shr(u64, 60), shl(w, 63), bitRotateLeft(w, 1), bitNot(U64.fromInteger(0)), -w, divs)
}`;
        expect(bothOptimizations(source)).toEqual([
            1n,
            4294967295n,
            1n,
            3221225472n,
            1n,
            0n,
            18446744073709551614n,
            21n,
            15n,
            9223372036854775808n,
            14n,
            18446744073709551615n,
            18446744073709551609n,
            [252645135n, 0n, 1844674407370955161n, 1n],
        ]);
    });

    it('keeps conversions, rounding and checked payloads exact', () => {
        const source = `fn trunc(x) { try { Float.trunc(x) } catch { mut IntConversion(_) -> 0 } }
fn floor(x) { try { Float.floor(x) } catch { mut IntConversion(_) -> 0 } }
fn ceil(x) { try { Float.ceil(x) } catch { mut IntConversion(_) -> 0 } }
fn round(x) { try { Float.round(x) } catch { mut IntConversion(_) -> 0 } }
fn fromCode(n) { try { Char.fromCode(n) } catch { mut InvalidCharCode(_) -> '?' } }
{
  let z = 0.0
  let nan = try { z / z } catch { mut DivisionByZero -> 0.0 }
  let shifted = try { bitShiftLeft(U64.fromInteger(1), -1) } catch { mut NegativeShift(n) -> U64.fromInteger(n) }
  let invalidChar = try { let _ = Char.fromCode(55296)
    0 } catch { mut InvalidCharCode(n) -> n }
  let nanConversion = try { let _ = Float.trunc(nan)
    0.0 } catch { mut IntConversion(n) -> n }
  let bigConversion = try { let _ = Float.round(9223372036854775808.0)
    0.0 } catch { mut IntConversion(n) -> n }
  (
    Float.fromInt(4), Char.code('A'), fromCode(65),
    U8.fromInteger(300), U8.fromInteger(-1), U32.fromInteger(4294967297), U32.fromInteger(-1), Int.fromInteger(4294967297),
    trunc(3.9), trunc(-3.9), floor(3.9), floor(-3.1), ceil(3.1), ceil(-3.9),
    round(2.5), round(-2.5), round(1.5), round(-1.5),
    shifted, invalidChar, nanConversion, bigConversion
  )
}`;
        const [value, unoptimized] = [runSingle(source, true), runSingle(source, false)];
        const list = value as unknown[];
        expect(list.slice(0, 19)).toEqual([
            4,
            65n,
            'A',
            44n,
            255n,
            1n,
            4294967295n,
            4294967297n,
            3n,
            -3n,
            3n,
            -4n,
            4n,
            -3n,
            3n,
            -2n,
            2n,
            -1n,
            18446744073709551615n,
        ]);
        expect(list[19]).toBe(55296n);
        expect(list[20]).toBeNaN();
        expect(list[21]).toBe(9223372036854775808);
        expect(unoptimized).toBeDefined();
    });

    it('keeps Float arithmetic, comparisons and NaN behavior exact', () => {
        const source = `{
  let z = 0.0
  let nan = try { z / z } catch { mut DivisionByZero -> 0.0 }
  let inf = try { 1.0 / z } catch { mut DivisionByZero -> 0.0 }
  let rem = try { 7.0 % 2.0 } catch { mut DivisionByZero -> 0.0 }
  let half = try { 7.0 / 2.0 } catch { mut DivisionByZero -> 0.0 }
  (z + 1.0, 1.5 - 2.25, 1.5 * 2.0, half, rem, -1.5,
   1.0 < 2.0, 2.0 <= 2.0, 3.0 > 4.0, 4.0 >= 4.0, 1.0 == 1.0,
   nan == nan, nan != nan, nan < 1.0, nan >= 1.0, inf, -inf, 0.0 == -0.0)
}`;
        expect(bothOptimizations(source)).toEqual([
            1,
            -0.75,
            3,
            3.5,
            1,
            -1.5,
            true,
            true,
            false,
            true,
            true,
            false,
            true,
            false,
            false,
            Infinity,
            -Infinity,
            true,
        ]);
        const sign = runSingle(`{ let z = 0.0\n -z }`);
        expect(Object.is(sign, -0)).toBe(true);
        const nan = runSingle(
            `{ let z = 0.0\n try { z / z } catch { mut DivisionByZero -> 0.0 } }`,
        );
        expect(nan).toBeNaN();
        const remZero = runSingle(
            `{ let z = 0.0\n try { 1.0 % z } catch { mut DivisionByZero -> 0.0 } }`,
        );
        expect(remZero).toBeNaN();
    });

    it('keeps checked failures branching to the wrapper handler inside functions and loops', () => {
        const source = `fn divide(n, a, b) {
  if n == 0 { a / b } else { divide(n - 1, a, b) }
}
fn shift(x, n) { bitShiftLeft(x, n) }
{
  let bad = try { divide(3, 10, 0) } catch { mut DivisionByZero -> 42 }
  let good = try { divide(2, 10, 2) } catch { mut DivisionByZero -> 42 }
  let shiftPayload = try { shift(U64.fromInteger(1), -7) } catch { mut NegativeShift(n) -> U64.fromInteger(n) }
  (bad, good, shiftPayload)
}`;
        expect(bothOptimizations(source)).toEqual([42n, 5n, 18446744073709551609n]);
    });

    it('agrees across raw calls, boxed callers and dynamic or captured callables', () => {
        const source = `fn bump(x) { x + 1 }
fn callWith(f, x) { f(x) }
{
  let direct = bump(4)
  let nested = bump(bump(5))
  let f = bump
  let indirect = f(6)
  let higher = callWith(fn (y) { y * 2 + 1 }, 7)
  let big = 9223372036854775807
  let small = U8.fromInteger(250)
  let captured = fn () { (big - 1, small + U8.fromInteger(10), Float.fromInt(3)) }
  (direct, nested, indirect, higher, captured(), captured())
}`;
        expect(bothOptimizations(source)).toEqual([
            5n,
            7n,
            7n,
            15n,
            [9223372036854775806n, 4n, 3],
            [9223372036854775806n, 4n, 3],
        ]);
    });
});

describe('phase 2 direct places and shared scalar boxes', () => {
    it('replaces word-slot references instead of mutating shared scalar boxes', () => {
        expect(
            bothOptimizations(`{
  let mut a = {x: 1}
  let mut b = dup(~a)
  a.x = 2
  let before = dup(~b.x)
  let old = dup(~a.x)
  a.x := dup(old)
  let mut c = {x: 0, y: 5}
  c.x := dup(~a.x)
  a.x = 9
  (before, old, dup(~b.x), dup(~c.x), dup(~a.x), c.y)
}`),
        ).toEqual([1n, 2n, 1n, 2n, 9n, 5n]);
    });

    it('keeps shared scalar box swaps in a loop allocation-flat', () => {
        const fixture = {
            name: 'shared scalar box swap loop',
            dataSize: null as number | null,
            source: (n: number) =>
                `{
  let mut a = {x: 1}
  let mut b = dup(~a)
  for i in 0..${n} {
    let old = dup(~a.x)
    a.x = dup(~b.x)
    b.x := dup(old)
  }
  (a.x, b.x)
}`,
        };
        const measured = [0, 8, 64].map((n) => measureSmall(fixture, n));
        for (const one of measured) {
            expect(one.valid).toBe(true);
            expect(one.countedMatchesOrdinary).toBe(true);
            expect(one.counters.overflow).toBe(false);
            expect(one.counters.reconciled).toBe(true);
        }
        const scalarBoxes = measured.map(
            (one) => one.counters.allocations.byCategory.scalarBox.entries,
        );
        const descriptors = measured.map(
            (one) => one.counters.allocations.byCategory.lensDescriptor.entries,
        );
        expect(scalarBoxes[2]! - scalarBoxes[0]!).toBe(0);
        expect(descriptors[2]! - descriptors[0]!).toBe(0);
        expect(measured[2]!.counters.allocations.entries).toBe(
            measured[0]!.counters.allocations.entries,
        );
    });
});

describe('phase 3 scalar places, joins and loops', () => {
    it('lowers plain scalar bindings without place cells or lens descriptors', () => {
        const plain = measureSmall(
            {
                name: 'plain scalar lets',
                dataSize: null,
                source: () => `{ let x = 4\n let y = x + 1\n y }`,
            },
            0,
        );
        expect(plain.counters.allocations.byCategory.placeCell.entries).toBe(0);
        expect(plain.counters.allocations.byCategory.lensDescriptor.entries).toBe(0);

        const mutated = measureSmall(
            {
                name: 'address-taken scalar',
                dataSize: null,
                source: () => `{ let mut x = 0\n x := 4\n x }`,
            },
            0,
        );
        expect(mutated.counters.allocations.byCategory.placeCell.entries).toBeGreaterThan(0);
        expect(mutated.counters.allocations.byCategory.lensDescriptor.entries).toBeGreaterThan(0);
    });

    it('keeps moved-state and captured places on the boxed path', () => {
        const source = `{
  let mut x = 5
  let f = fn () { x }
  let a = f()
  x = 9
  let b = f()
  let y = 12
  let moved = y
  let copy = moved
  (a, b, x, moved, copy)
}`;
        expect(bothOptimizations(source)).toEqual([5n, 5n, 9n, 12n, 12n]);
    });

    it('keeps scalar case and try joins raw and uses the boxed join for aggregates', () => {
        const source = `fn pick(flag, a, b) {
  match flag {
    true -> a
    false -> b
  }
}
fn pickTry(flag) {
  try {
    if flag { 10 } else {
      let mut v = [:1:]
      v[3] = 2
      2
    }
  } catch { mut IndexOutOfBounds(_) -> 30 }
}
fn pickPair(flag) {
  match flag {
    true -> (1, 2)
    false -> (3, 4)
  }
}
{ (pick(true, 1, 2), pick(false, 1, 2), pickTry(true), pickTry(false), pickPair(true), pickPair(false)) }`;
        expect(bothOptimizations(source)).toEqual([1n, 2n, 10n, 30n, [1n, 2n], [3n, 4n]]);
    });

    it('keeps the pure accumulator loop allocation count constant across iterations', () => {
        const fixture = {
            name: 'pure accumulator',
            dataSize: null,
            source: (n: number) =>
                `fn sum(n, acc) { if n == 0 { acc } else { sum(n - 1, acc + n) } }\n{ sum(${n}, 0) }`,
        };
        const counts = [0, 1, 8, 64].map(
            (n) => measureSmall(fixture, n).counters.allocations.entries,
        );
        expect(new Set(counts).size).toBe(1);
        const recurrence = [0, 8, 64].map(
            (n) =>
                measureSmall(
                    {
                        name: 'scalar recurrence',
                        dataSize: null,
                        source: (m: number) =>
                            `fn rec(n, x, y) { if n == 0 { x } else { rec(n - 1, y, (x * 3 + y) % 1000000007) } }\n{ rec(${m}, 1, 2) }`,
                    },
                    n,
                ).counters.allocations.entries,
        );
        expect(new Set(recurrence).size).toBe(1);
    });

    it('emits no allocator calls or allocating wrappers in the pure accumulator loop body', () => {
        const source = `fn sum(n, acc) { if n == 0 { acc } else { sum(n - 1, acc + n) } }
{ sum(8, 0) }`;
        const compiled = compileWasmSource(source, {
            optimization: { optimize: true },
            maxMemoryPages: 4096,
        });
        const module = lowerWasm(compiled.concrete(), { maxMemoryPages: 4096 });
        const calls: string[] = [];
        const collect = (instruction: I, out: string[]): void => {
            if (instruction.op === 'call') out.push(String(instruction.immediate));
            for (const argument of instruction.args) collect(argument, out);
            for (const nested of [...(instruction.then ?? []), ...(instruction.else ?? [])])
                collect(nested, out);
        };
        let found = false;
        const walk = (list: I[]): boolean => {
            for (const instruction of list) {
                if (instruction.op === 'loop') {
                    collect(instruction, calls);
                    return true;
                }
                if (walk(instruction.then ?? []) || walk(instruction.else ?? [])) return true;
            }
            return false;
        };
        for (const fn of module.functions)
            if (fn.name.startsWith('code') && walk(fn.body)) {
                found = true;
                break;
            }
        expect(found).toBe(true);
        const allocating =
            /^(allocate|make_union|string_concat|lens_get|lens_set|lens_finish|reborrow_target|wrapper\d+|copy\d+)$/;
        expect(calls.filter((name) => allocating.test(name))).toEqual([]);
    });
});

describe('phase 5 scalar natives at the hot helper edges', () => {
    it('keeps raw rounding, conversions and negative zero exact', () => {
        const source = `fn floor(x) { try { Float.floor(x) } catch { mut IntConversion(_) -> -1 } }
fn ceil(x) { try { Float.ceil(x) } catch { mut IntConversion(_) -> -1 } }
fn trunc(x) { try { Float.trunc(x) } catch { mut IntConversion(_) -> -1 } }
fn round(x) { try { Float.round(x) } catch { mut IntConversion(_) -> -1 } }
{
  let z = 0.0
  let nz = -z
  (
    floor(3.9), floor(-3.1), floor(nz),
    ceil(3.1), ceil(-3.9), ceil(nz),
    trunc(3.9), trunc(-3.9), trunc(-0.9), trunc(nz),
    round(2.5), round(-2.5), round(-1.5), round(-0.5), round(nz),
    floor(-9223372036854775808.0), ceil(-9223372036854775808.0),
    trunc(-9223372036854775808.0), round(-9223372036854775808.0),
    Float.fromInt(-4), Float.fromInt(7),
    Int.fromInteger(U8.fromInteger(300)),
    Int.fromInteger(U32.fromInteger(-1)),
    Int.fromInteger(U64.fromInteger(-1)),
    Char.code('A'),
    Float.sqrt(nz)
  )
}`;
        for (const optimized of [true, false]) {
            const items = runSingle(source, optimized) as unknown[];
            expect(items.slice(0, -1)).toEqual([
                3n,
                -4n,
                0n,
                4n,
                -3n,
                0n,
                3n,
                -3n,
                0n,
                0n,
                3n,
                -2n,
                -1n,
                0n,
                0n,
                -9223372036854775808n,
                -9223372036854775808n,
                -9223372036854775808n,
                -9223372036854775808n,
                -4,
                7,
                44n,
                4294967295n,
                -1n,
                65n,
            ]);
            expect(Object.is(items.at(-1), -0)).toBe(true);
        }
    });

    it('keeps checked rounding failures, NaN, overflow payloads and catch branches exact', () => {
        const payloadSource = (operation: string) => `{
  let z = 0.0
  let nan = try { z / z } catch { mut DivisionByZero -> 0.0 }
  try {
    let _ = Float.${operation}(nan)
    0.0
  } catch { mut IntConversion(n) -> n }
}`;
        for (const operation of ['floor', 'ceil', 'trunc', 'round']) {
            expect(runSingle(payloadSource(operation))).toBeNaN();
            const big = runSingle(`{
  try {
    let _ = Float.${operation}(9223372036854775808.0)
    0.0
  } catch { mut IntConversion(n) -> n }
}`);
            expect(big).toBe(9223372036854775808);
            const below = runSingle(`{
  try {
    let _ = Float.${operation}(-9223372036854775808.0 - 2048.0)
    0.0
  } catch { mut IntConversion(n) -> n }
}`);
            expect(below).toBe(-(2 ** 63) - 2048);
        }
        const charPayload = runSingle(`{
  try {
    let _ = Char.fromCode(55296)
    0
  } catch { mut InvalidCharCode(n) -> n }
}`);
        expect(charPayload).toBe(55296n);
        const shiftPayload = runSingle(`{
  try {
    let _ = bitShiftLeft(U64.fromInteger(1), -7)
    0
  } catch { mut NegativeShift(n) -> n }
}`);
        expect(shiftPayload).toBe(-7n);
        expect(Object.is(runSingle(`{ let z = 0.0\n Float.sqrt(-z) }`), -0)).toBe(true);
    });

    it('runs catch and restoration after a failed native whose mutable argument evaluated', () => {
        const source = `{
  let mut n = 1
  let mut m = 0
  let mut restores = 0
  let result = try {
    let l = ~{lens final <- dup(~n) + 2
             restores = dup(~restores) + 1
             n := dup(final) - 2}
    let _ = dup(~l)
    let _ = Float.floor({
      m = dup(~m) + 1
      9223372036854775808.0
    })
    (0, 0, 0)
  } catch { mut IntConversion(_) -> (dup(~m), dup(~restores), dup(~n)) }
  (result, m, n, restores)
}`;
        expect(bothOptimizations(source)).toEqual([[1n, 1n, 1n], 1n, 1n, 1n]);
    });

    const helperFixture = {
        name: 'cell and drawing scalar helpers',
        dataSize: null as number | null,
        source: (
            n: number,
        ) => `fn truncInt(x: Float): Int { try { Float.trunc(x) } catch { _ -> 0 } }
fn ceilInt(x: Float): Int { try { Float.ceil(x) } catch { _ -> 0 } }
fn roundInt(x: Float): Int { try { Float.round(x) } catch { _ -> 0 } }
fn cell(v: Float, size: Float, cells: Int): Int {
  let c = try { Float.floor(v / size) } catch { _ -> 0 }
  if c < 0 { 0 } else if c >= cells { cells - 1 } else { c }
}
fn textScale(size: Float): Float {
  if size - size != 0.0 { 0.0 } else if size <= 0.0 { 0.0 } else if size >= 4096.0 { 4096.0 } else if size < 1.0 { 1.0 } else {
    try { Float.fromInt(Float.floor(size)) } catch { _ -> 0.0 }
  }
}
fn textWidth(chars: Int, size: Float): Float {
  Float.fromInt(chars) * (8.0 * textScale(size))
}
fn step(n: Int, acc: Int): Int {
  if n == 0 { acc } else {
    let v = Float.fromInt(n)
    let c = cell(v * 10.0, 50.0, 24)
    let w = truncInt(textWidth(5, v + 2.5)) + ceilInt(v / 3.0) + roundInt(v / 7.0)
    let u = Int.fromInteger(U32.fromInteger(c + w))
    step(n - 1, (acc * 31 + c + u + w) % 1000000007)
  }
}
{ step(${n}, 0) }`,
    };

    it('keeps cell and drawing scalar helpers allocation-flat', () => {
        const measured = [0, 8, 64].map((n) => measureSmall(helperFixture, n));
        for (const one of measured) {
            expect(one.valid).toBe(true);
            expect(one.countedMatchesOrdinary).toBe(true);
            expect(one.counters.overflow).toBe(false);
            expect(one.counters.reconciled).toBe(true);
        }
        const scalarBoxes = measured.map(
            (one) => one.counters.allocations.byCategory.scalarBox.entries,
        );
        expect(scalarBoxes[1]).toBe(scalarBoxes[0]);
        expect(scalarBoxes[2]).toBe(scalarBoxes[0]);
        const allocations = measured.map((one) => one.counters.allocations.entries);
        expect(new Set(allocations).size).toBe(1);
    });

    it('emits no allocator calls or boxed native wrappers in the helper loop body', () => {
        const source = helperFixture.source(8);
        const compiled = compileWasmSource(source, {
            optimization: { optimize: true },
            maxMemoryPages: 4096,
        });
        const module = lowerWasm(compiled.concrete(), { maxMemoryPages: 4096 });
        const calls: string[] = [];
        const collect = (instruction: I, out: string[]): void => {
            if (instruction.op === 'call') out.push(String(instruction.immediate));
            for (const argument of instruction.args) collect(argument, out);
            for (const nested of [...(instruction.then ?? []), ...(instruction.else ?? [])])
                collect(nested, out);
        };
        let found = false;
        const walk = (list: I[]): boolean => {
            for (const instruction of list) {
                if (instruction.op === 'loop') {
                    collect(instruction, calls);
                    return true;
                }
                if (walk(instruction.then ?? []) || walk(instruction.else ?? [])) return true;
            }
            return false;
        };
        for (const fn of module.functions)
            if (fn.name.startsWith('code') && walk(fn.body)) {
                found = true;
                break;
            }
        expect(found).toBe(true);
        const allocating =
            /^(allocate|make_union|string_concat|lens_get|lens_set|lens_finish|reborrow_target|wrapper\d+|copy\d+)$/;
        expect(calls.filter((name) => allocating.test(name))).toEqual([]);
    });
});
