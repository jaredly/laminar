// Phase 5 of docs/done/ts-pointer-lenses-plan.md: long lists are copied, swapped, frozen, disposed
// and returned without recursion once per cell.
//
// Three kinds of check. The runtime functions get 100,000-item lists directly. Compiled programs
// get 100,000 items in ordinary builds. Debug builds get fewer items because they still walk the
// whole list on every fullness and disposal check, so a list built by a recursive loop costs time
// quadratic in its length there. The reference evaluator runs out of memory on 100,000 items, so
// every sample is checked against the value worked out here.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { buildTs } from '@/src/backends/ts/build.ts';
import { gate } from './phase6-gate.ts';
import { createRuntime, resultProtocol } from '@/src/backends/ts/runtime.ts';

setDefaultTimeout(900_000);

const count = 100_000;
/** Debug builds use this size. */
const debugCount = 2_000;
/**
 * Constants are emitted as one statement per cell. Bun 1.4.2 overflows its own stack when it compiles
 * a function of 2,000 such statements, whatever they do.
 */
const constantCount = 1_000;
/** `build(n, [])` is `[1, ..., n]`. */
const counted = (n: number) => Array.from({ length: n }, (_, k) => k + 1);
const sum = (n: number) => (n * (n + 1)) / 2;

const build = `
fn build(i: Int, acc: List(Int)): List(Int) {
    if i <= 0 { acc } else { build(i - 1, [i, ...acc]) }
}
`;

/** A list built the way generated code builds one: `{tag, items: [head, tail]}` cells. */
const cons = (n: number): unknown => {
    let list: unknown = { tag: 'nil', items: [] };
    for (let k = n; k >= 1; k--) list = { tag: 'cons', items: [k, list] };
    return list;
};

/**
 * Compile `source` once, then run it in the requested builds and check each result. `disposed`
 * is the closure count a debug build reports; ordinary builds report none.
 */
function expectRuns(
    name: string,
    source: string,
    expected: { result: unknown; disposed: number },
    modes: { debug: boolean; disposed: number }[],
) {
    const program = checkSource(source);
    const entries = modes.map(({ debug, disposed }) => {
        const code = compileTs(program, { debug, ints: 'default' }).code.replace(
            'export function main(host:',
            'export function programMain(host:',
        );
        return {
            name: `${name}_${debug ? 'debug' : 'release'}`,
            source:
                code +
                '\nexport function main(host:TsHost={}) {const value=programMain(host);return [value,disposalCount()] as const;}',
            want: [expected.result, disposed],
        };
    });
    const built = buildTs(entries.map(({ name, source }) => ({ name, source, stdin: '' })));
    try {
        for (const entry of entries) {
            const run = built.runs.find((r) => r.name === entry.name)!;
            const outcome = run.result as {
                result?: unknown;
                trap?: string;
                runtimeFailure?: string;
            };
            expect([run.runtime, outcome.runtimeFailure, outcome.trap]).toEqual([
                run.runtime,
                undefined,
                undefined,
            ]);
            expect([run.runtime, outcome.result]).toEqual([run.runtime, entry.want]);
        }
    } finally {
        built.cleanup();
    }
}

describe('long lists, compiled', () => {
    // Results are sums, so the output stays small; the runtime tests compare every cell.
    const total = `fn total(xs: List(Int), acc: Int): Int {
    match xs {
        [] -> acc
        [x, ...rest] -> total(rest, acc + x)
    }
}
`;
    it('copies a 100,000-item list with dup, and the copies are independent', () => {
        expectRuns(
            'll_dup',
            `${build}${total}{
let xs = build(${count}, [])
let mut ys = dup(xs)
let old = ys := dup(build(3, []))
(total(xs, 0), total(old, 0), total(ys, 0))
}`,
            { result: [sum(count), sum(count), 6], disposed: 0 },
            [{ debug: false, disposed: 0 }],
        );
    });

    it('swaps out a 100,000-item list and returns it', () => {
        expectRuns(
            'll_swap',
            `${build}${total}{
let mut ys = dup(build(${count}, []))
let previous = ys := dup([])
(total(previous, 0), total(ys, 0))
}`,
            { result: [sum(count), 0], disposed: 0 },
            [{ debug: false, disposed: 0 }],
        );
    });

    it('copies, swaps and disposes a list in debug builds, as the reference evaluator does', () => {
        gate(
            [
                {
                    name: 'debug copy, swap and closure disposal of a long list',
                    source: `${build}${total}
fn adder(i: Int) { fn (x) { x + i } }
fn make(i: Int, acc) {
    if i <= 0 { acc } else { make(i - 1, [adder(i), ...acc]) }
}
fn drop(fs) { 7 }
{
let xs = build(${debugCount}, [])
let mut ys = dup(xs)
let old = ys := dup(build(3, []))
(total(xs, 0), total(old, 0), total(ys, 0), drop(make(${debugCount}, [])))
}`,
                },
            ],
            'll_debug',
            [true, false],
        );
    });

    it('freezes a constant list in ordinary and debug builds', () => {
        const n = constantCount;
        expectRuns(
            'll_constant',
            `${build}
const big = build(${n}, [])
big
`,
            { result: counted(n), disposed: 0 },
            [
                { debug: false, disposed: 0 },
                { debug: true, disposed: 0 },
            ],
        );
    });
});

describe('long lists, runtime', () => {
    for (const debug of [false, true]) {
        it(`copies a 100,000-item list into independent cells (debug: ${debug})`, () => {
            const rt = createRuntime({ debug });
            const original = cons(count) as { items: unknown[] };
            const copied = rt.copy(original) as { items: unknown[] };
            expect(copied).not.toBe(original);
            expect(resultProtocol(copied)).toEqual(counted(count));
            // Changing one copy's cells leaves the other unaffected.
            const copiedSecond = copied.items[1] as { items: unknown[] };
            const originalSecond = original.items[1] as { items: unknown[] };
            copied.items[0] = -1;
            copiedSecond.items[0] = -2;
            expect([original.items[0], originalSecond.items[0]]).toEqual([1, 2]);
            expect(resultProtocol(original)).toEqual(counted(count));
        });

        it(`swaps a 100,000-item list out and returns it (debug: ${debug})`, () => {
            const rt = createRuntime({ debug });
            const cell = rt.cell<unknown>(cons(count));
            const previous = rt.swap(cell, { tag: 'nil', items: [] });
            expect(resultProtocol(previous)).toEqual(counted(count));
            expect(resultProtocol(cell.peek())).toEqual([]);
        });
    }

    it('disposes every closure in a 100,000-item list once in debug builds', () => {
        const rt = createRuntime({ debug: true });
        const adder = (i: number) => rt.closure((k: number) => () => k, [i]);
        let list: unknown = { tag: 'nil', items: [] };
        for (let k = count; k >= 1; k--) list = { tag: 'cons', items: [adder(k), list] };
        rt.dispose(list);
        expect(rt.disposalCount()).toBe(count);
    });

    it('turns a list whose tail is not a list into tagged cells', () => {
        expect(resultProtocol({ tag: 'cons', items: [1, { tag: 'some', items: [2] }] })).toEqual({
            tag: 'cons',
            items: [1, { tag: 'some', items: [2] }],
        });
    });
});
