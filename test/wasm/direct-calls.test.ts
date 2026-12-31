/**
 * Phase 4 of docs/plans/reduce-asteroids-wasm-memory.md: known direct calls use a private ABI.
 *
 * Raw scalars cross as Wasm values, records and vectors as pointers, mutable scalar places as
 * their storage address and storage kind, and mutable aggregate placements as storage addresses.
 * Escaping, indirect and closure calls keep the boxed adapter; direct-only boxed variants are
 * pruned. Local cells are allocated once per invocation, including across recursive calls, and
 * direct call loops allocate nothing per iteration.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { compileWasmSource } from '../backend/checked-source.ts';
import { runWasmValue, type WasmValue } from '@/src/backends/wasm/run.ts';
import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import type { Instruction, WasmFunction, WasmModule } from '@/src/backends/wasm/syntax.ts';
import { measureSmall, type SmallFixture } from './measure-costs.ts';

setDefaultTimeout(120_000);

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
    expect(Array.from(new Uint8Array(memory.buffer, 0, 16))).toEqual(Array(16).fill(0));
    return value;
};

const bothOptimizations = (source: string): WasmValue => {
    const optimized = runSingle(source, true);
    expect(runSingle(source, false)).toEqual(optimized);
    return optimized;
};

/** The concrete program and lowered module for the same compile that produces the bytes. */
const inspect = (source: string): { concrete: ConcreteProgram; module: WasmModule } => {
    let concrete: ConcreteProgram | undefined;
    let module: WasmModule | undefined;
    compileWasmSource(source, {
        singleValue: true,
        maxMemoryPages: 4096,
        optimization: { optimize: true },
        onConcrete: (program: ConcreteProgram) => {
            concrete = program;
        },
        onLowered: (lowered: WasmModule) => {
            module = lowered;
        },
    } as Parameters<typeof compileWasmSource>[1] & {
        onConcrete?: (program: ConcreteProgram) => void;
        onLowered?: (lowered: WasmModule) => void;
    });
    if (!concrete || !module) throw Error('Lowering did not report its module');
    return { concrete, module };
};

/** The concrete code index of one source function, which names both lowered variants. */
const codeIndex = (concrete: ConcreteProgram, name: string): number => {
    const index = concrete.code.findIndex((code) =>
        code.function?.includes(`%40source%40${name}/`),
    );
    if (index < 0) throw Error(`No concrete code for function ${name}`);
    return index;
};

const loweredFunction = (module: WasmModule, name: string): WasmFunction => {
    const fn = module.functions.find((one) => one.name === name);
    if (!fn) throw Error(`No lowered function ${name}`);
    return fn;
};

const walkInstructions = (body: readonly Instruction[], visit: (i: Instruction) => void): void => {
    for (const i of body) {
        visit(i);
        walkInstructions(i.args, visit);
        if (i.then) walkInstructions(i.then, visit);
        if (i.else) walkInstructions(i.else, visit);
    }
};

const countCalls = (fn: WasmFunction, name: string): number => {
    let count = 0;
    walkInstructions(fn.body, (i) => {
        if (i.op === 'call' && i.immediate === name) count++;
    });
    return count;
};

/** Allocations emitted at function entry for stable cells, outside the lowered body block. */
const outerAllocateCalls = (fn: WasmFunction): number => {
    const hasAllocate = (i: Instruction): boolean =>
        (i.op === 'call' && i.immediate === 'allocate') || i.args.some(hasAllocate);
    let count = 0;
    for (const i of fn.body) if (hasAllocate(i)) count++;
    return count;
};

const hasCallOp = (fn: WasmFunction, op: Instruction['op']): boolean => {
    let found = false;
    walkInstructions(fn.body, (i) => {
        if (i.op === op) found = true;
    });
    return found;
};

const hasTailLoop = (fn: WasmFunction): boolean => {
    let found = false;
    const visit = (body: readonly Instruction[]): void => {
        for (const i of body) {
            if (
                i.op === 'loop' &&
                typeof i.immediate === 'string' &&
                i.immediate.startsWith('tail')
            ) {
                const label = i.immediate;
                walkInstructions(i.then ?? [], (inner) => {
                    if (inner.op === 'br' && inner.immediate === label) found = true;
                });
            }
            visit(i.args);
            if (i.then) visit(i.then);
            if (i.else) visit(i.else);
        }
    };
    visit(fn.body);
    return found;
};

describe('phase 4 direct calls', () => {
    it('passes raw scalar arguments and results with the direct Wasm types', () => {
        const source = `fn add(a: Int, b: Int): Int { dup(~a) + dup(~b) }
{ add(40, 2) }`;
        expect(bothOptimizations(source)).toBe(42n);
        const { concrete, module } = inspect(source);
        const index = codeIndex(concrete, 'add');
        const direct = loweredFunction(module, `code${index}_direct`);
        expect(direct.params.map((param) => param.type)).toEqual(['i32', 'i64', 'i64']);
        expect(direct.results).toEqual(['i64']);
        // A direct-only function has no remaining boxed caller, so its boxed form is pruned.
        expect(module.functions.some((fn) => fn.name === `code${index}`)).toBe(false);

        const floatSource = `fn scale(x: Float, k: Float): Float { x * k }
{ scale(2.5, 4.0) }`;
        expect(bothOptimizations(floatSource)).toBe(10);
        const floatInfo = inspect(floatSource);
        const floatIndex = codeIndex(floatInfo.concrete, 'scale');
        const floatDirect = loweredFunction(floatInfo.module, `code${floatIndex}_direct`);
        expect(floatDirect.params.map((param) => param.type)).toEqual(['i32', 'f64', 'f64']);
        expect(floatDirect.results).toEqual(['f64']);
    });

    it('passes records and vectors by address and updates mutable storage', () => {
        const source = `type R = {a: Int, s: String}
fn readR(~r: ~R): Int { dup(~r.a) }
fn mutateR(mut ~r: mut ~R) { r.a = dup(~r.a) + 3 }
fn replaceR(mut ~r: mut ~R) { r = R.{a: 50, s: "new"} }
fn replaceV(mut ~v: mut ~Vector(Int)) { v = [:9, 8:] }
{
  let mut r = R.{a: 1, s: "old"}
  let first = readR(~r)
  mutateR(~r)
  let second = readR(~r)
  let mut v = [:1, 2:]
  replaceV(~v)
  replaceR(~r)
  let tail = try {
    (Vector.size(~v), dup(~v[0]), dup(~v[1]))
  } catch { mut IndexOutOfBounds(_) -> (0, 0, 0) }
  (first, second, r.a, r.s, tail)
}`;
        expect(bothOptimizations(source)).toEqual([1n, 4n, 50n, 'new', [2n, 9n, 8n]]);
        const { concrete, module } = inspect(source);
        for (const name of ['mutateR', 'replaceR', 'replaceV']) {
            const index = codeIndex(concrete, name);
            expect(module.functions.some((fn) => fn.name === `code${index}_direct`)).toBe(true);
            expect(module.functions.some((fn) => fn.name === `code${index}`)).toBe(false);
        }
        const mutateDirect = loweredFunction(
            module,
            `code${codeIndex(concrete, 'mutateR')}_direct`,
        );
        expect(mutateDirect.params.map((param) => param.type)).toEqual(['i32', 'i32']);
    });

    it('keeps unaddressed scalar locals in Wasm locals and addressed locals in stable cells', () => {
        const localSource = `fn accumulate(x: Int): Int {
  let mut acc = dup(~x)
  acc := dup(~acc) + 1
  acc := dup(~acc) + 2
  acc
}
{ accumulate(37) }`;
        expect(bothOptimizations(localSource)).toBe(40n);
        const localInfo = inspect(localSource);
        const accumulate = loweredFunction(
            localInfo.module,
            `code${codeIndex(localInfo.concrete, 'accumulate')}_direct`,
        );
        expect(accumulate.results).toEqual(['i64']);
        // The scalar local never has its address taken, so no stable cell is allocated.
        expect(outerAllocateCalls(accumulate)).toBe(0);

        const cellSource = `fn bump(mut ~x: mut ~Int) { x := dup(~x) + 1 }
{ let mut x = 0
  bump(~x)
  x }`;
        expect(bothOptimizations(cellSource)).toBe(1n);
        const cellInfo = inspect(cellSource);
        const bump = loweredFunction(
            cellInfo.module,
            `code${codeIndex(cellInfo.concrete, 'bump')}_direct`,
        );
        // The direct mutable scalar parameter is a storage address plus its storage kind tag.
        expect(bump.params.map((param) => param.type)).toEqual(['i32', 'i32', 'i32']);

        const recursiveSource = `fn bump(mut ~x: mut ~Int) { x := dup(~x) + 1 }
fn walk(n: Int, mut ~x: mut ~Int) {
  if n == 0 { () } else {
    bump(~x)
    walk(n - 1, ~x)
  }
}
{ let mut x = 0
  walk(8, ~x)
  x }`;
        expect(bothOptimizations(recursiveSource)).toBe(8n);
        const recursiveInfo = inspect(recursiveSource);
        const walk = loweredFunction(
            recursiveInfo.module,
            `code${codeIndex(recursiveInfo.concrete, 'walk')}_direct`,
        );
        // The recursive callee receives the caller's cell rather than allocating another one.
        expect(outerAllocateCalls(walk)).toBe(0);
    });

    it('keeps self tail calls as loops on the direct variant and binds mutual recursion', () => {
        const small = `fn sumTail(n: Int, acc: Int): Int {
  if n == 0 { acc } else { sumTail(n - 1, acc + n) }
}
{ sumTail(30, 0) }`;
        expect(bothOptimizations(small)).toBe(465n);
        const info = inspect(small);
        const sumDirect = loweredFunction(
            info.module,
            `code${codeIndex(info.concrete, 'sumTail')}_direct`,
        );
        expect(sumDirect.results).toEqual(['i64']);
        expect(hasTailLoop(sumDirect)).toBe(true);
        expect(
            runSingle(`fn sumTail(n: Int, acc: Int): Int {
  if n == 0 { acc } else { sumTail(n - 1, acc + n) }
}
{ sumTail(200000, 0) }`),
        ).toBe(20000100000n);

        const mutual = `fn even(n: Int): Bool { if n == 0 { true } else { odd(n - 1) } }
fn odd(n: Int): Bool { if n == 0 { false } else { even(n - 1) } }
{ (even(10), odd(7), even(7)) }`;
        expect(bothOptimizations(mutual)).toEqual([true, true, false]);
        const mutualInfo = inspect(mutual);
        const evenIndex = codeIndex(mutualInfo.concrete, 'even');
        const oddIndex = codeIndex(mutualInfo.concrete, 'odd');
        expect(
            mutualInfo.module.functions.some((fn) => fn.name === `code${evenIndex}_direct`),
        ).toBe(true);
        expect(mutualInfo.module.functions.some((fn) => fn.name === `code${oddIndex}_direct`)).toBe(
            true,
        );
        expect(mutualInfo.module.functions.some((fn) => fn.name === `code${evenIndex}`)).toBe(
            false,
        );
        expect(mutualInfo.module.functions.some((fn) => fn.name === `code${oddIndex}`)).toBe(false);
        const evenDirect = loweredFunction(mutualInfo.module, `code${evenIndex}_direct`);
        const oddDirect = loweredFunction(mutualInfo.module, `code${oddIndex}_direct`);
        expect(countCalls(evenDirect, `code${oddIndex}_direct`)).toBeGreaterThan(0);
        expect(countCalls(oddDirect, `code${evenIndex}_direct`)).toBeGreaterThan(0);
    });

    it('propagates a throwing direct callee through caller restoration cleanup', () => {
        const source = `type E = [Boom]
fn fail(mut ~r: mut ~{n: Int}) {
  r.n = dup(~r.n) + 1
  throw Boom
}
{ let mut n = 0
  let mut r = {n: 0}
  let out = try {
    { let l = ~{lens final <- 10
                 n := dup(~n) + 100}
      fail(~r)
      l := 1 }
  } catch { Boom -> 0 }
  (out, n, r.n) }`;
        expect(bothOptimizations(source)).toEqual([0n, 100n, 1n]);
        const info = inspect(source);
        const failIndex = codeIndex(info.concrete, 'fail');
        expect(info.module.functions.some((fn) => fn.name === `code${failIndex}_direct`)).toBe(
            true,
        );
    });

    it('uses the boxed adapter for indirect and closure calls while direct callers bind variants', () => {
        const named = `fn add1(x: Int): Int { dup(~x) + 1 }
fn apply(f, x): Int { f(x) }
{ (add1(41), apply(add1, 2)) }`;
        expect(bothOptimizations(named)).toEqual([42n, 3n]);
        const namedInfo = inspect(named);
        const addIndex = codeIndex(namedInfo.concrete, 'add1');
        expect(namedInfo.module.functions.some((fn) => fn.name === `code${addIndex}_direct`)).toBe(
            true,
        );
        expect(namedInfo.module.functions.some((fn) => fn.name === `code${addIndex}`)).toBe(true);
        const applyIndex = codeIndex(namedInfo.concrete, 'apply');
        expect(
            namedInfo.module.functions.some((fn) => fn.name === `code${applyIndex}_direct`),
        ).toBe(true);
        expect(
            hasCallOp(
                loweredFunction(namedInfo.module, `code${applyIndex}_direct`),
                'call_indirect',
            ),
        ).toBe(true);

        const closure = `fn apply(f, x) { f(x) }
{ let k = 5
  let f = fn (x) { x + k }
  (apply(f, 1), apply(f, 2)) }`;
        expect(bothOptimizations(closure)).toEqual([6n, 7n]);
        const closureInfo = inspect(closure);
        const closureApply = codeIndex(closureInfo.concrete, 'apply');
        expect(
            hasCallOp(
                loweredFunction(closureInfo.module, `code${closureApply}_direct`),
                'call_indirect',
            ),
        ).toBe(true);

        const mixed = `fn inc(mut ~x) { x := dup(~x) + 1 }
fn apply(f, mut ~x) { f(~x) }
{ let mut a = 1
  let mut b = 1
  inc(~a)
  apply(inc, ~b)
  (a, b) }`;
        expect(bothOptimizations(mixed)).toEqual([2n, 2n]);
        const mixedInfo = inspect(mixed);
        const incIndex = codeIndex(mixedInfo.concrete, 'inc');
        expect(mixedInfo.module.functions.some((fn) => fn.name === `code${incIndex}_direct`)).toBe(
            true,
        );
        expect(mixedInfo.module.functions.some((fn) => fn.name === `code${incIndex}`)).toBe(true);

        const escaping = `fn pass(mut ~x) ~x
fn inc(mut ~x) { x := dup(~x) + 1 }
{ let mut x = 1
  inc(~x)
  { let l = ~pass(~x)
    l := 5 }
  x }`;
        expect(bothOptimizations(escaping)).toBe(5n);
    });

    it('keeps direct call loops flat for scalar, record and vector arguments', () => {
        const fixtures: SmallFixture[] = [
            {
                name: 'mutable scalar field call loop',
                dataSize: null,
                source: (n) =>
                    `fn inc(mut ~x: mut ~Int) { x := dup(~x) + 1 }
{ let mut r = {a: 0, b: 2}
  for i in 0..${n} { inc(~r.a) }
  (r.a, r.b) }`,
            },
            {
                name: 'local scalar stable cell call loop',
                dataSize: null,
                source: (n) =>
                    `fn inc(mut ~x: mut ~Int) { x := dup(~x) + 1 }
{ let mut x = 0
  for i in 0..${n} { inc(~x) }
  x }`,
            },
            {
                name: 'recursive scalar cell call loop',
                dataSize: null,
                source: (n) =>
                    `fn inc(mut ~x: mut ~Int) { x := dup(~x) + 1 }
fn walk(k: Int, mut ~x: mut ~Int) {
  if k == 0 { () } else {
    inc(~x)
    walk(k - 1, ~x)
  }
}
{ let mut x = 0
  walk(${n}, ~x)
  x }`,
            },
            {
                name: 'local record stable cell call loop',
                dataSize: null,
                source: (n) =>
                    `type R = {a: Int, b: Int}
fn inc(mut ~r: mut ~R) { r.a = dup(~r.a) + 1 }
{ let mut r = R.{a: 0, b: 2}
  for i in 0..${n} { inc(~r) }
  (r.a, r.b) }`,
            },
            {
                name: 'vector pointer mutate call loop',
                dataSize: 4,
                source: (n) =>
                    `fn bump(mut ~v: mut ~Vector(Int), i: Int) { v[i] = dup(~v[i]) + 1 }
{ let mut v = [:1, 2, 3, 4:]
  try {
    for i in 0..${n} { bump(~v, i % 4) }
    (dup(~v[0]), dup(~v[1]), dup(~v[2]), dup(~v[3]))
  } catch { mut IndexOutOfBounds(_) -> (0, 0, 0, 0) } }`,
            },
            {
                name: 'recursive vector and aggregate borrows with index unwind',
                dataSize: 4,
                source: (n) =>
                    `type Flock = {count: Int}
fn walk(~items: ~Vector(Int), j: Int, mut ~next: mut ~Vector(Int), mut ~f: mut ~Flock) {
  if j >= 0 {
    f.count = dup(~f.count) + dup(~items[j])
    walk(~items, dup(~next[j]), ~next, ~f)
  } else { () }
}
{ let mut items = [:1, 2, 3, 4:]
  let mut next = Vector.array(4, -1)
  next[0] = 1
  next[1] = 2
  next[2] = 3
  next[3] = -1
  let mut f = Flock.{count: 0}
  for i in 0..${n} { walk(~items, 0, ~next, ~f) }
  dup(~f.count) }`,
            },
        ];
        for (const fixture of fixtures) {
            const measured = [0, 8, 64].map((n) => measureSmall(fixture, n));
            for (const one of measured) {
                expect(one.valid).toBe(true);
                expect(one.countedMatchesOrdinary).toBe(true);
                expect(one.counters.overflow).toBe(false);
                expect(one.counters.reconciled).toBe(true);
                expect(one.counters.lensOps).toEqual({ get: 0, set: 0, finish: 0 });
            }
            const entries = measured.map((one) => one.counters.allocations.entries);
            const descriptors = measured.map(
                (one) => one.counters.allocations.byCategory.lensDescriptor.entries,
            );
            const scalarBoxes = measured.map(
                (one) => one.counters.allocations.byCategory.scalarBox.entries,
            );
            expect(entries[1]).toBe(entries[0]);
            expect(entries[2]).toBe(entries[0]);
            expect(descriptors[1]).toBe(descriptors[0]);
            expect(descriptors[2]).toBe(descriptors[0]);
            expect(scalarBoxes[1]).toBe(scalarBoxes[0]);
            expect(scalarBoxes[2]).toBe(scalarBoxes[0]);
        }
    });
});
