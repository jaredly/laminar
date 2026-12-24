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
import { func, get, i64 } from '@/src/backends/wasm/syntax.ts';
import { typedProgram } from '../backend/typed-program.ts';

/**
 * Phase 2 of docs/plans/wasm-boxing-and-allocation-plan.md: scalar values are distinct from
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
  if n == 0 then (a, b, c) else permute(n - 1, c, a, b)
}
fn choose(flag, a, b) {
  match flag {
    true -> a
    false -> b
  }
}
{
  let mut x = 0
  x := 8
  x := 16
  let joined = choose(true, 24, 32)
  let cells = (x, joined, permute(5, 0, 8, 16))
  let squeezed = try {
    let mut v = [:0, 8, 16, 24:]
    Vector.swapElements(0, 3, ~v)
    let first = dup(~v[0])
    if first == 0 then 32 else first + dup(~v[1])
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
    if flag then 16 else {
      let mut v = [:1:]
      v[2] := 24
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
    v[9223372036854775807] := 5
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
