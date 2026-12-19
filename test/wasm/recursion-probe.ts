// The engine recursion probe of stage 3 phase 6 (the spike behind the depth contract).
//
// `PROBE_MODULE` is an ES module that runs INSIDE the engine under test (a Node child process, a
// Chromium page) against a `wasm-direct` bundle whose recursion cap was raised far above the
// engine's stack. It reports how many levels of a recursive nominal (`Chain`) each side holds
// before the engine's stack overflows, and how many frames one level costs:
//
//   - `guestMaxLevels`: the Wasm guest decoding, echoing and encoding a raw `Chain` frame (the
//     codec helpers, the cursor globals and the iterative-but-nested disposer all count);
//   - `jsMaxLevels`: the generated loader's JavaScript codec (validate, size, write and read of a
//     host `Chain`);
//   - `jsFramesPerLevel` / `guestFramesPerLevel`: frames per level from a stack trace taken at a
//     deliberate failure at the bottom of a 200-level value (V8 formats; zero elsewhere).
//
// The probe is deliberately engine-neutral JavaScript with no Node or DOM API, so the same source
// runs in both.
export const PROBE_MODULE = String.raw`
const FRAMES = 200;

const branch = (kids) => ({ tag: 'Branch', items: [kids] });
const SHAPES = {
    // A Chain of n links is n + 1 levels: Link(Int, Chain) around End.
    chain: {
        value(levels) {
            let chain = { tag: 'End' };
            for (let n = levels - 1; n >= 1; n--) chain = { tag: 'Link', items: [BigInt(n), chain] };
            return chain;
        },
        // A Link is 12 bytes (discriminator 2, Int), End is 4 (discriminator 1).
        raw(levels, endDiscriminator = 1) {
            const bytes = new Uint8Array((levels - 1) * 12 + 4);
            const view = new DataView(bytes.buffer);
            for (let n = 0; n < levels - 1; n++) {
                view.setUint32(n * 12, 2, true);
                view.setBigInt64(n * 12 + 4, BigInt(n + 1), true);
            }
            view.setUint32((levels - 1) * 12, endDiscriminator, true);
            return bytes;
        },
        // The innermost value, made invalid for the validator.
        corrupt(value) {
            let tail = value;
            while (tail.tag === 'Link' && tail.items[1].tag === 'Link') tail = tail.items[1];
            tail.items[0] = 'not a bigint';
        },
    },
    // Tree := [Leaf(Int), Branch(List(Tree))]: a level is a union and a list.
    tree: {
        value(levels) {
            let tree = { tag: 'Leaf', items: [7n] };
            for (let n = 1; n < levels; n++) tree = branch([tree]);
            return tree;
        },
        // Branch is discriminator 1 then a count of 1 (8 bytes); Leaf is 2 then an Int (12 bytes).
        raw(levels, endDiscriminator = 2) {
            const bytes = new Uint8Array((levels - 1) * 8 + 12);
            const view = new DataView(bytes.buffer);
            for (let n = 0; n < levels - 1; n++) {
                view.setUint32(n * 8, 1, true);
                view.setUint32(n * 8 + 4, 1, true);
            }
            view.setUint32((levels - 1) * 8, endDiscriminator, true);
            view.setBigInt64((levels - 1) * 8 + 4, 7n, true);
            return bytes;
        },
        corrupt(value) {
            let tail = value;
            while (tail.tag === 'Branch') tail = tail.items[0][0];
            tail.items[0] = 'not a bigint';
        },
    },
};

const isStackOverflow = (error) =>
    (error instanceof RangeError && /call stack/i.test(String(error.message))) ||
    /Maximum call stack|stack overflow|too much recursion/i.test(String(error && error.message));

/**
 * How deep an engine goes: the last level count in a 1.5x ladder from 1000 that fits and the first
 * that does not (null if every rung fits). Not a bisection on purpose: a JIT-optimized codec uses
 * less stack than a cold one, so "fits" is not monotone and the first failure is the honest bound.
 */
const ladder = (fits, high) => {
    let holds = 0;
    for (let levels = 1000; levels <= high; levels = Math.ceil(levels * 1.5)) {
        if (!fits(levels)) return { holds, failsAt: levels };
        holds = levels;
    }
    return { holds, failsAt: null };
};

const countFrames = (error, pattern) =>
    String(error && error.stack).split('\n').filter((line) => pattern.test(line)).length;

export function runProbe({ loader, bytes, shapes, highest }) {
    Error.stackTraceLimit = Infinity;
    const bridge = loader.__bridge;
    const module = bytes instanceof WebAssembly.Module ? bytes : new WebAssembly.Module(bytes);
    let trapCode;
    const guestRun = (shape, entry, levels, endDiscriminator) => {
        const importObject = {};
        for (const imported of WebAssembly.Module.imports(module)) {
            (importObject[imported.module] ||= {})[imported.name] =
                imported.name === 'trap' ? (code) => { trapCode = code; } : () => 0;
        }
        const instance = new WebAssembly.Instance(module, importObject);
        trapCode = undefined;
        const { memory, allocate, reset } = instance.exports;
        reset();
        const frame = SHAPES[shape].raw(levels, endDiscriminator);
        const pointer = allocate(frame.length);
        new Uint8Array(memory.buffer, pointer, frame.length).set(frame);
        return instance.exports['entry_' + entry](pointer, frame.length);
    };
    const report = {};
    for (const [shape, { wire, entry }] of Object.entries(shapes)) {
        const jsFits = (levels) => {
            try {
                const value = SHAPES[shape].value(levels);
                const size = bridge.encodedSize(wire, value);
                const frame = new Uint8Array(size);
                const view = new DataView(frame.buffer);
                bridge.writeWireValue(wire, value, view, 0);
                bridge.readWireValue(wire, view, 0, size);
                return true;
            } catch (error) {
                if (isStackOverflow(error)) return false;
                throw error;
            }
        };
        const guestFits = (levels) => {
            try {
                guestRun(shape, entry, levels, undefined);
                return true;
            } catch (error) {
                return false;
            }
        };
        const frames = {};
        try {
            const bad = SHAPES[shape].value(FRAMES);
            SHAPES[shape].corrupt(bad);
            bridge.encodedSize(wire, bad);
        } catch (error) {
            frames.jsValidate = countFrames(error, /\bassert(WireValue|Union|Vector|Record)\b/) / FRAMES;
        }
        try {
            const frame = SHAPES[shape].raw(FRAMES, 99);
            bridge.readWireValue(wire, new DataView(frame.buffer), 0, frame.length);
        } catch (error) {
            frames.jsRead = countFrames(error, /\bread(Value|Union|Vector|Record)\b/) / FRAMES;
        }
        try {
            guestRun(shape, entry, FRAMES, 99);
        } catch (error) {
            frames.guestRead = countFrames(error, /wasm-function/) / FRAMES;
        }
        report[shape] = {
            js: ladder(jsFits, highest),
            guest: ladder(guestFits, highest),
            frames,
        };
    }
    return report;
}
`;

// ---------------------------------------------------------------------------------------------
// Reading the report (Bun side).
import { expect } from 'bun:test';
import { LM_WIRE_MAX_DEPTH } from '@/src/backend/boundary-wire.ts';

export type ProbeSide = { readonly holds: number; readonly failsAt: number | null };
export type ProbeShape = {
    readonly js: ProbeSide;
    readonly guest: ProbeSide;
    readonly frames: { jsValidate?: number; jsRead?: number; guestRead?: number };
};
export type ProbeReport = Record<'chain' | 'tree', ProbeShape>;

/**
 * The contract: every shape, on both sides, runs to completion at the wire cap with room to
 * spare, so the cap (not the engine's stack) is what refuses a deep value. The measured numbers
 * (see recursive-conformance.test.ts) are about 1.5x to 3.4x the cap; the assertion keeps a
 * modest bound, since a JIT-cold run is the pessimistic one and CI engines differ in patch level.
 */
export function expectProbeFits(report: ProbeReport): void {
    for (const [shape, sides] of Object.entries(report))
        for (const side of ['js', 'guest'] as const) {
            expect(sides[side].holds, `${shape} ${side} holds the cap`).toBeGreaterThanOrEqual(
                LM_WIRE_MAX_DEPTH,
            );
            // A frame count per level that grows would eat the headroom; the codec is built for
            // at most one frame per union, record or list (two for a union holding a list).
            for (const frames of Object.values(sides.frames))
                expect(frames, `${shape} frames per level`).toBeLessThanOrEqual(2.1);
        }
}

// ---------------------------------------------------------------------------------------------
// Building the probe bundle (Bun side).
import { wasmTarget } from '@/src/backend/target.ts';
import { emitWasm } from '@/src/backends/wasm/emit.ts';
import { generateWasmLoader } from '@/src/backends/wasm/loader.ts';
import { planWasmBoundary } from '@/src/backends/wasm/boundary.ts';
import { buildBoundaryFixture } from '@/test/boundary/fixture.ts';
import { boundaryEffectAliases } from '../boundary/helpers.ts';

const PROBE_SOURCE = `type Lookup := {}
impl Lookup {
    type Chain := [End, Link(Int, Chain)]
    type Tree := [Leaf(Int), Branch(List(Tree))]
}

echo_chain :: (Lookup.Chain) => Lookup.Chain
fn echo_chain(c) { c }
echo_tree :: (Lookup.Tree) => Lookup.Tree
fn echo_tree(t) { t }
`;

/** The cap the probe plans with: far above any engine's stack, so the stack is what ends a run. */
export const PROBE_RAISED_CAP = 2 ** 30;
/** The deepest value the probe tries (levels); a stack that holds this many is "unbounded". */
export const PROBE_HIGHEST = 2 ** 19;

export type ProbeBundle = {
    readonly loader: string;
    readonly wasm: Uint8Array;
    readonly input: {
        readonly shapes: Record<string, { readonly wire: unknown; readonly entry: number }>;
        readonly highest: number;
    };
};

/** A `wasm-direct` bundle of one recursive `echo_chain` entry with the recursion cap raised. */
export function buildProbeBundle(
    profile: 'wasm-direct-node' | 'wasm-direct-browser' = 'wasm-direct-node',
    optimize = true,
): ProbeBundle {
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': PROBE_SOURCE },
        operations: [],
        exports: [{ name: 'echo_chain' }, { name: 'echo_tree' }],
        effectAliases: boundaryEffectAliases,
        profile,
        target: wasmTarget(
            profile === 'wasm-direct-browser' ? { runtime: 'wasm-direct-browser' } : {},
        ),
        abiVersion: 1,
    });
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: [],
            exports: fixture.exports.map((entry, index) => ({
                definition: entry.definition,
                symbol: ['echo_chain', 'echo_tree'][index]!,
            })),
        },
    };
    const result = fixture.validate();
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, undefined, 2));
    const plan = planWasmBoundary(result.value, {
        optimization: { optimize },
        maxDepth: PROBE_RAISED_CAP,
    });
    const wasm = emitWasm(plan.concrete, { boundary: plan.boundary, maxMemoryPages: 8192 });
    const files = generateWasmLoader(plan.boundary, {
        abiVersion: result.value.abiVersion,
        targetKey: result.value.targetKey,
        generatorVersion: result.value.generatorVersion,
        loweringFingerprint: 'sha256:probe',
        host: profile === 'wasm-direct-browser' ? 'browser' : 'node',
        embedded: false,
    });
    const shape = (symbol: string) => {
        const entry = plan.boundary.entries.findIndex((candidate) => candidate.symbol === symbol);
        return { wire: plan.boundary.entries[entry]!.parameters[0], entry };
    };
    return {
        loader: files.loader,
        wasm,
        input: {
            shapes: { chain: shape('echo_chain'), tree: shape('echo_tree') },
            highest: PROBE_HIGHEST,
        },
    };
}
