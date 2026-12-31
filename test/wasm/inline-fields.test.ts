/**
 * Phase 3 of docs/done/reduce-asteroids-wasm-memory.md: fixed scalar record fields live inline in
 * record bodies, at natural alignment; reference fields stay four-byte pointers. Records remain
 * pointer-valued and shareable, and generic access, direct access, printing, equality, display,
 * disposal and wire codecs all use the single physical layout from `layout.ts`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { compileWasmSource } from '../backend/checked-source.ts';
import { runWasmValue, type WasmValue } from '@/src/backends/wasm/run.ts';
import { measureSmall, type SmallFixture } from './measure-costs.ts';
import { planWasmBoundary } from '@/src/backends/wasm/boundary.ts';
import { buildBoundaryFixture, type BuildBoundaryFixtureInput } from '@/test/boundary/fixture.ts';
import { wasmTarget } from '@/src/backend/target.ts';
import { emitWasm } from '@/src/backends/wasm/emit.ts';
import {
    BRIDGE_VERSION,
    HEADER_BYTES,
    readOutcomeFrame,
    writeArgumentFrame,
    writeOutcomeFrame,
    type WasmBoundary,
} from '@/src/backends/wasm/bridge.ts';
import type { ValidatedBoundary } from '@/src/boundary/index.ts';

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

describe('phase 3 inline scalar record fields', () => {
    it('does not share copy, equality or display helpers between different field layouts', () => {
        // The records have as many fields each and every field is plain data, but their offsets
        // and widths differ.
        expect(
            bothOptimizations(`type Narrow = {a: Bool, b: Bool, c: Bool}
type Wide = {a: Int, b: Float, c: Float}
fn bytes(): (U8, U8) { (1, 2) }
fn words(): (U32, U32) { (3, 4) }
{
  let narrow = Narrow.{a: true, b: false, c: true}
  let wide = Wide.{a: 2, b: 200.5, c: 300.5}
  let narrowCopy = dup(~narrow)
  let wideCopy = dup(~wide)
  (narrowCopy.a, narrowCopy.b, narrowCopy.c,
   wideCopy.a, wideCopy.b, wideCopy.c,
   narrowCopy == narrow, wideCopy == Wide.{a: 2, b: 200.5, c: 0.5},
   "\${(true, false)} \${bytes()} \${words()}")
}`),
        ).toEqual([
            true,
            false,
            true,
            2n,
            200.5,
            300.5,
            true,
            false,
            '(true, false) (1, 2) (3, 4)',
        ]);
    });

    it('keeps field values independent when records and fields share scalar values', () => {
        expect(
            bothOptimizations(`type Pair = {a: Int, b: Int}
type Nested = {left: Pair, right: Pair, flag: Bool, ratio: Float}
fn bump(mut ~x) { x := dup(~x) + 1 }
fn addTen(mut ~p: mut ~Pair) { p.a = dup(~p.a) + 10 }
{
  let mut base = Pair.{a: 5, b: 5}
  let mut copy = dup(~base)
  copy.a = 8
  let mut sharedFields = Pair.{a: dup(~base.b), b: dup(~base.a)}
  let oldA = dup(~sharedFields.a)
  sharedFields.a = 9
  let mut holder = Nested.{left: dup(~copy), right: dup(~base), flag: true, ratio: 1.5}
  holder.right.a = 11
  let mut lensTarget = Pair.{a: 2, b: 3}
  bump(~lensTarget.a)
  addTen(~lensTarget)
  (base.a, base.b, copy.a, copy.b,
   sharedFields.a, sharedFields.b, oldA,
   holder.left.a, holder.left.b, holder.right.a, holder.right.b,
   holder.flag, holder.ratio, lensTarget.a, lensTarget.b)
}`),
        ).toEqual([5n, 5n, 8n, 5n, 9n, 5n, 5n, 8n, 5n, 11n, 5n, true, 1.5, 13n, 3n]);
    });

    it('handles nested, recursive and non-recursive records through field updates and copies', () => {
        expect(
            bothOptimizations(`type Inner = {x: Int, ratio: Float, tag: String}
type Outer = {id: Int, inner: Inner, items: Vector(Inner), values: List(Int)}
type Tree = {value: Int, label: String, children: Vector(Tree)}
type Forest = {root: Tree, count: Int, name: String}
{
  let mut o = Outer.{id: 1, inner: Inner.{x: 2, ratio: 1.5, tag: "in"},
    items: [:Inner.{x: 3, ratio: 2.5, tag: "a"}:], values: [4, 5]}
  o.inner.x = 7
  o.id = 2
  o.items = [:Inner.{x: dup(~o.inner.x) + 1, ratio: 3.5, tag: "b"}:]
  o.values = [6, ...o.values]
  let mut root = Tree.{value: 1, label: "root", children: [::]}
  let mut child = Tree.{value: 2, label: "child", children: [::]}
  root.children = [:child:]
  let mut forest = Forest.{root: dup(~root), count: 1, name: "f"}
  forest.root.value = 10
  forest.count = 2
  forest.root.children = [:Tree.{value: dup(~forest.root.value) + 5, label: "leaf", children: [::]}:]
  let mut moved = forest.root
  forest.root = Tree.{value: 99, label: "replacement", children: [::]}
  let first = try {
    (dup(~o.items[0].x), dup(~o.items[0].tag))
  } catch { mut IndexOutOfBounds(_) -> (0, "none") }
  (o.id, dup(~o.inner.x), first, o.values,
   forest.count, forest.root.value, forest.root.label,
   moved.value, moved.label, root.value, root.label)
}`),
        ).toEqual([
            2n,
            7n,
            [8n, 'b'],
            [6n, 4n, 5n],
            2n,
            99n,
            'replacement',
            10n,
            'root',
            1n,
            'root',
        ]);
    });

    it('compares records by value and displays inline scalar and reference fields in assertions', () => {
        const result =
            bothOptimizations(`type Inner = {x: Int, ratio: Float, ok: Bool, name: String}
type Rec = {id: Int, text: String, inner: Inner, values: Vector(Int), list: List(Int)}
{
  let a = Rec.{id: 3, text: "abc", inner: Inner.{x: 4, ratio: 1.25, ok: true, name: "n"},
    values: [:1, 2:], list: [3, 4]}
  let b = Rec.{id: 3, text: "abc", inner: Inner.{x: 4, ratio: 1.25, ok: true, name: "n"},
    values: [:1, 2:], list: [3, 4]}
  let c = Rec.{id: 5, text: "abc", inner: Inner.{x: 4, ratio: 1.25, ok: true, name: "n"},
    values: [:1, 2:], list: [3, 4]}
  let mut d = dup(~a)
  d.inner.x = 9
  let mut nested = Inner.{x: 7, ratio: -0.5, ok: false, name: "z"}
  let mut changedNested = dup(~nested)
  changedNested.x = 8
  let message = try {
    assertEqual(dup(~a), dup(~d))
    "no failure"
  } catch {
    mut AssertionFailed(message) -> message
  }
  let sameNested = dup(~nested) == dup(~nested)
  let diffNested = dup(~nested) != changedNested
  (a == b, a == c, a != d, sameNested, diffNested, message)
}`);
        expect(Array.isArray(result)).toBe(true);
        const [equal, different, innerDiff, sameNested, diffNested, message] = result as [
            boolean,
            boolean,
            boolean,
            boolean,
            boolean,
            string,
        ];
        expect([equal, different, innerDiff, sameNested, diffNested]).toEqual([
            true,
            false,
            true,
            true,
            true,
        ]);
        expect(message).toContain('assertEqual failed');
        expect(message).toContain('actual:   Rec(');
        expect(message).toContain('id: 3');
        expect(message).toContain('id: 3');
        expect(message).toContain('text: "abc"');
        expect(message).toContain('inner: Inner({name: "n", ok: true, ratio: 1.25, x: 4})');
        expect(message).toContain('values: [:1, 2:]');
        expect(message).toContain('list: [3, 4]');
        expect(message).toContain('x: 9');
    });

    it('disposes mixed scalar and reference records and partly moved-out records', () => {
        expect(
            bothOptimizations(`type Inner = {n: Int, s: String}
fn build() {
  let mut r = {n: 12345, ratio: 2.5, flag: true, s: "text",
    xs: [:1, 2, 3:], list: ["a", "b"], inner: Inner.{n: 99, s: "in"},
    cb: fn (v) { v + 1 }}
  r.n = 54321
  r.inner.n = 77
  r
}
{
  let dropped = {
    let full = build()
    full.n
  }
  let mut partial = build()
  let movedS = partial.s
  partial.s = "next"
  let movedXs = partial.xs
  partial.xs = [:9:]
  let movedList = partial.list
  partial.list = []
  let movedInner = partial.inner
  partial.inner = Inner.{n: 5, s: "new"}
  let cb = partial.cb
  let called = cb(4)
  partial.cb = fn (v) { v + 2 }
  let left = partial
  (dropped, movedS, movedXs, movedList, movedInner.n, movedInner.s,
   called, left.n, left.s, left.inner.n, left.inner.s)
}`),
        ).toEqual([
            54321n,
            'text',
            [1n, 2n, 3n],
            ['a', 'b'],
            77n,
            'in',
            5n,
            54321n,
            'next',
            5n,
            'new',
        ]);
    });
});

const STATE_TYPE = `type State = {
  seed: U32,
  stress: Bool,
  stressCount: Int,
  score: Int,
  lives: Int,
  wave: Int,
  over: Bool,
  quit: Bool,
  faults: Int,
  time: Float,
  frameMs: Float,
  shipX: Float,
  shipY: Float,
  shipVX: Float,
  shipVY: Float,
  headX: Float,
  headY: Float,
  cooldown: Float,
  safe: Float,
  thrusting: Bool,
  asteroids: Vector(Int),
  asteroidCount: Int,
  boids: Vector(Int),
  boidCount: Int,
  bullets: Vector(Int),
  bulletCount: Int,
  sparks: Vector(Int),
  sparkCount: Int,
  popups: Vector(Int),
  popupCount: Int
}`;

const FLOCK_TYPE = `type Flock = {
  count: Int,
  towardX: Float,
  towardY: Float,
  velX: Float,
  velY: Float,
  awayX: Float,
  awayY: Float,
  dodgeX: Float,
  dodgeY: Float
}`;

const allocationFixtures: readonly SmallFixture[] = [
    {
        name: 'State scalar field updates',
        dataSize: null,
        source: (n) => `${STATE_TYPE}
{ let mut state = State.{seed: 12345, stress: false, stressCount: 2000, score: 0, lives: 3,
    wave: 1, over: false, quit: false, faults: 0, time: 0.0, frameMs: 16.7,
    shipX: 0.0, shipY: 0.0, shipVX: 0.0, shipVY: 0.0, headX: 0.0, headY: -1.0,
    cooldown: 0.0, safe: 0.0, thrusting: false, asteroids: [::], asteroidCount: 0,
    boids: [::], boidCount: 0, bullets: [::], bulletCount: 0, sparks: [::], sparkCount: 0,
    popups: [::], popupCount: 0}
  for i in 0..${n} {
    state.score = dup(~state.score) + i
    state.time = dup(~state.time) + 0.5
    state.stress = dup(~state.stress) == false
    state.seed = dup(~state.seed) + 1
    state.thrusting = dup(~state.thrusting) == false
  }
  (state.score, state.time, state.stress, state.thrusting, state.boidCount) }`,
    },
    {
        name: 'local Flock scalar field updates',
        dataSize: null,
        source: (n) => `${FLOCK_TYPE}
{ let mut flock = Flock.{count: 0, towardX: 0.0, towardY: 0.0, velX: 0.0, velY: 0.0,
    awayX: 0.0, awayY: 0.0, dodgeX: 0.0, dodgeY: 0.0}
  for i in 0..${n} {
    flock.count = dup(~flock.count) + 1
    flock.towardX = dup(~flock.towardX) + 0.25
    flock.towardY = dup(~flock.towardY) - 0.5
    flock.velX = dup(~flock.velX) + 1.5
    flock.velY = dup(~flock.velY) * 2.0
    flock.awayX = dup(~flock.awayX) + 0.75
    flock.awayY = dup(~flock.awayY) + 0.125
    flock.dodgeX = dup(~flock.dodgeX) + 2.0
    flock.dodgeY = dup(~flock.dodgeY) - 1.0
  }
  (flock.count, flock.towardX, flock.dodgeY) }`,
    },
    {
        name: 'vector element scalar field updates',
        dataSize: 4,
        source: (n) => `{ let mut boids = [:
      {x: 0.0, y: 0.0, vx: 0.5, vy: -0.5, tag: "a"},
      {x: 1.0, y: 2.0, vx: 0.25, vy: 0.75, tag: "b"},
      {x: -1.0, y: 0.5, vx: 0.0, vy: 1.0, tag: "c"},
      {x: 2.0, y: -2.0, vx: 0.1, vy: 0.2, tag: "d"}
    :]
  for i in 0..${n} {
    let j = i % 4
    boids[j].x = dup(~boids[j].x) + dup(~boids[j].vx)
    boids[j].y = dup(~boids[j].y) + dup(~boids[j].vy)
  }
  (dup(~boids[0].x), dup(~boids[1].y), dup(~boids[3].x)) }`,
    },
];

describe('phase 3 exit check: inline field updates allocate no scalar boxes', () => {
    for (const fixture of allocationFixtures) {
        it(fixture.name, () => {
            const measured = [0, 1, 8].map((n) => measureSmall(fixture, n));
            for (const one of measured) {
                expect(one.valid).toBe(true);
                expect(one.countedMatchesOrdinary).toBe(true);
                expect(one.counters.overflow).toBe(false);
                expect(one.counters.reconciled).toBe(true);
            }
            const scalarBoxes = measured.map(
                (one) => one.counters.allocations.byCategory.scalarBox.entries,
            );
            const allocations = measured.map((one) => one.counters.allocations.entries);
            expect(scalarBoxes).toEqual([0, 0, 0]);
            expect(new Set(allocations).size).toBe(1);
        });
    }
});

const WIRE_SOURCE = `type Row = {
  seed: U32,
  score: Int,
  ratio: Float,
  ok: Bool,
  name: String,
  tags: Vector(String),
  inner: {label: String, count: Int},
  values: List(Int)
}
type Node = {id: Int, weight: Float, label: String, next: List(Node)}

echoRow :: (Row) => Row
fn echoRow(value) { value }

echoNode :: (Node) => Node
fn echoNode(value) { value }
`;

const WIRE_EXPORTS = ['echoRow', 'echoNode'] as const;

function acceptedBoundary(
    input: Omit<BuildBoundaryFixtureInput, 'profile' | 'target' | 'abiVersion'>,
): ValidatedBoundary {
    const fixture = buildBoundaryFixture({
        ...input,
        profile: 'wasm-direct-node',
        target: wasmTarget(),
        abiVersion: 1,
    });
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation, index) => ({
                operation: operation.id,
                symbol: `host_${index}`,
            })),
            exports: fixture.exports.map((entry, index) => ({
                definition: entry.definition,
                symbol: input.exports[index]?.name ?? `app_${index}`,
            })),
        },
    };
    const result = fixture.validate();
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, undefined, 2));
    return result.value;
}

type BoundaryPlan = {
    readonly concrete: Parameters<typeof emitWasm>[0];
    readonly boundary: WasmBoundary;
};

function wireLoader(plan: BoundaryPlan) {
    const module = new WebAssembly.Module(emitWasm(plan.concrete, { boundary: plan.boundary }));
    let instance!: WebAssembly.Instance;
    let memory!: WebAssembly.Memory;
    const allocate = (size: number): number =>
        (instance.exports.allocate as (size: number) => number)(size);
    const region = (ptr: number, length: number): Uint8Array =>
        new Uint8Array(memory.buffer, ptr, length);
    const text = (ptr: number, length: number): string =>
        new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(region(ptr, length));
    const string = (value: string): number => {
        const encoded = new TextEncoder().encode(value);
        const ptr = allocate(Math.max(encoded.length, 1));
        region(ptr, encoded.length).set(encoded);
        return ptr;
    };
    const hostCall = (): number => 0;
    const imports = {
        laminar: {
            read_line: () => string(''),
            print_number: () => {},
            print_int: () => {},
            print_word: () => {},
            print_char: () => {},
            print_string: () => {},
            write_string: () => {},
            string_equal: (p: number, n: number, q: number, m: number) =>
                Number(text(p, n) === text(q, m)),
            format_number: () => string(''),
            format_int: () => string(''),
            format_word: () => string(''),
            format_char: () => string(''),
            quote_string: (p: number, n: number) => string(JSON.stringify(text(p, n))),
            remainder: (a: number, b: number) => a % b,
            putchar: () => {},
            trap: () => {},
        },
        laminar_host: { host_call: hostCall },
    };
    instance = new WebAssembly.Instance(module, imports);
    memory = instance.exports.memory as WebAssembly.Memory;
    expect((instance.exports.bridge_version as WebAssembly.Global).value).toBe(BRIDGE_VERSION);
    const call = (index: number, values: readonly unknown[]) => {
        const entry = plan.boundary.entries[index]!;
        (instance.exports.reset as () => void)();
        const frame = writeArgumentFrame(entry.parameters, values, plan.boundary);
        const ptr = allocate(Math.max(frame.length, 1));
        region(ptr, frame.length).set(frame);
        const outcomePtr = (instance.exports[`entry_${index}`] as (p: number, n: number) => number)(
            ptr,
            frame.length,
        );
        const view = new DataView(memory.buffer);
        const payloadLength = view.getUint32(outcomePtr, true);
        const raw = region(outcomePtr, HEADER_BYTES + payloadLength).slice();
        const outcome = readOutcomeFrame(
            entry.result,
            entry.errors,
            view,
            outcomePtr,
            undefined,
            plan.boundary,
        );
        (instance.exports.reset as () => void)();
        return { outcome, raw, entry };
    };
    return { call };
}

describe('phase 3 wire round trips and host-visible values', () => {
    const boundary = acceptedBoundary({
        root: '/app/main.lm',
        modules: { '/app/main.lm': WIRE_SOURCE },
        operations: [],
        exports: WIRE_EXPORTS.map((name) => ({ name })),
    });

    for (const optimize of [true, false]) {
        it(`round-trips nested and recursive records unchanged (${optimize ? 'optimized' : 'unoptimized'})`, () => {
            const plan = planWasmBoundary(boundary, { optimization: { optimize } });
            const loader = wireLoader(plan);
            const row = {
                seed: 12345,
                score: -7n,
                ratio: 1.5,
                ok: true,
                name: 'héllo ☃',
                tags: ['a', 'b'],
                inner: { label: 'n', count: 9n },
                values: [1n, 2n, 3n],
            };
            const rowResult = loader.call(0, [row]);
            expect(rowResult.outcome).toEqual({ status: 0, value: row });
            const expectedRowFrame = writeOutcomeFrame(rowResult.entry.result, row, plan.boundary);
            expect(Array.from(rowResult.raw)).toEqual(Array.from(expectedRowFrame));

            const node = {
                id: 5n,
                weight: 2.25,
                label: 'root',
                next: [{ id: 6n, weight: -1.5, label: 'child', next: [] }],
            };
            const nodeResult = loader.call(1, [node]);
            expect(nodeResult.outcome).toEqual({ status: 0, value: node });
            const expectedNodeFrame = writeOutcomeFrame(
                nodeResult.entry.result,
                node,
                plan.boundary,
            );
            expect(Array.from(nodeResult.raw)).toEqual(Array.from(expectedNodeFrame));
        });
    }
});
