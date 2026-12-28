import { describe, expect, it } from 'bun:test';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { checkedEntry, returned, successfulValue } from '@/src/entry-boundary.ts';
import { printWasm } from '@/src/backends/wasm/print.ts';
import { lowerWasm } from '@/src/backends/wasm/lower.ts';
import { typedProgram } from '../backend/typed-program.ts';
import { compileConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import { wasmTarget } from '@/src/backend/target.ts';
import { checkSource, compileWasmSource } from '../backend/checked-source.ts';
import { internalOutputBindings } from '../backend/internal-output.ts';
import { referenceRun } from '../backend/reference-run.ts';

/**
 * A self tail call becomes a loop on Wasm, as it does on C and Go: the function body runs
 * inside a loop, and each self call in tail position reassigns the parameters and jumps back.
 * The programs run with a count small enough that the engine's call stack would hold, and
 * again with one far past it, so a call that stayed a call would overflow.
 */
const dual = (source: string) => `${source}`;
const small = 30;
const large = 200_000;

/** The folded WAT of a program, for asserting on its shape. */
const wat = (source: string): string => {
    const p = typedProgram(dual(source));
    const program = compileConcreteProgram(p, wasmTarget(), [
        { unit: p.units.at(-1)!.id, arguments: [] },
    ]);
    return printWasm(lowerWasm(program));
};

type Program = {
    name: string;
    source: (n: number) => string;
    expected: (n: number) => unknown;
};

const programs: Program[] = [
    {
        name: 'an accumulator',
        source: (n) => `fn sum(n, acc) { if n == 0 { acc } else { sum(n - 1, acc + n) } }
{sum(${n}, 0)}`,
        expected: (n) => (n * (n + 1)) / 2,
    },
    {
        // Every argument is another parameter's value, so none may be stored early.
        name: 'permuted arguments',
        source: (
            n,
        ) => `fn permute(n, a, b, c) { if n == 0 { (a, b, c) } else { permute(n - 1, c, a, b) } }
{permute(${n}, 1, 2, 3)}`,
        expected: (n) =>
            [
                [1, 2, 3],
                [3, 1, 2],
                [2, 3, 1],
            ][n % 3],
    },
    {
        name: 'a unit function that counts down',
        source: (n) => `fn countdown(n) { if n == 0 { () } else { countdown(n - 1) } }
{countdown(${n})}`,
        expected: () => null,
    },
    {
        // The drop of `kept` after the call cannot be observed, so it does not prevent the loop.
        name: 'a call with a value to drop afterwards',
        source: (n) => `fn sum(n: Int, acc: Int): Int { let mut kept = [dup(n)]
    if !n == 0 { acc } else { sum(n - 1, acc + 1) } }
{sum(${n}, 0)}`,
        expected: (n) => n,
    },
    {
        name: 'a self call in each of two arms',
        source: (n) => `fn walk(n: Int, evens: Int): Int {
    if n == 0 { evens } else { if n % 2 == 0 { walk(n - 1, evens + 1) } else { walk(n - 1, evens) } }
}
{try { walk(${n}, 0) } catch { _ -> -1 }}`,
        expected: (n) => n / 2,
    },
];

describe('self tail calls on Wasm', () => {
    for (const p of programs) {
        it(`loops ${p.name}`, () => {
            const text = wat(p.source(small));
            // The body is a loop, and a self call jumps back to its head.
            expect(text).toContain('(loop $tail');
            expect(text).toContain('(br $tail');
        });
        it(`runs ${p.name} on Wasm in a bounded stack`, () => {
            for (const n of [small, large]) {
                const compiled = compileWasmSource(checkedEntry(dual(p.source(n))), {
                    maxMemoryPages: 4096,
                });
                const result = runWasm(compiled.bytes);
                expect(result.results).toEqual([returned(p.expected(n))]);
            }
        });
        it(`agrees with the reference evaluator on ${p.name}`, () => {
            const run = referenceRun(checkSource(checkedEntry(dual(p.source(small)))));
            const compiled = compileWasmSource(checkedEntry(dual(p.source(small))));
            expect(runWasm(compiled.bytes).results).toEqual([
                returned(successfulValue(run.result)),
            ]);
        });
    }
});

/** A call that is not in tail position stays a call. */
describe('self calls that stay calls on Wasm', () => {
    for (const [name, source, expected] of [
        [
            'its result is used',
            dual('fn sum(n) { if n == 0 { 0 } else { dup(n) + sum(n - 1) } }\n{sum(30)}'),
            465,
        ],
    ] as const)
        it(`keeps a call when ${name}`, () => {
            expect(wat(source)).not.toContain('(loop $tail');
            const compiled = compileWasmSource(checkedEntry(source));
            const result = runWasm(compiled.bytes);
            expect(result.results).toEqual([returned(expected)]);
        });
});

/**
 * A pass of the loop reuses the Wasm locals of the one before, so an arm must not be taken because
 * its pattern matched on an earlier pass. In each program the first arm is the one that loops, and
 * a later pass needs another arm.
 */
describe('a match in a looped self tail call on Wasm', () => {
    const cases: [name: string, source: string, expected: unknown][] = [
        [
            'a constructor',
            `fn find(n: Int): Option(Int) { if n == 2 { None } else { Some(n) } }
fn walk(n: Int, log: String): String {
    if !n == 0 { log } else {
        match find(!n) {
            Some(_) -> walk(n - 1, "\${log}s")
            None -> walk(n - 1, "\${log}n")
        }
    }
}
{walk(4, "")}`,
            'ssns',
        ],
        [
            // The wrong arm copies the payload of `None` as a union, which stops with trap 5.
            'a constructor whose payload is copied',
            `fn find(n: Int): Option(Option(Int)) { if n == 2 { None } else { Some(Some(n)) } }
fn walk(n: Int, log: String): String {
    if !n == 0 { log } else {
        match find(!n) {
            Some(value) -> {
                assertEqual(!value, !value)
                walk(n - 1, "\${log}s")
            }
            None -> walk(n - 1, "\${log}n")
        }
    }
}
{try { walk(4, "") } catch { _ -> "failed" }}`,
            'ssns',
        ],
        [
            'a literal inside constructors',
            `fn find(n: Int): Option(Option(Int)) {
    if !n == 4 { Some(None) } else {
        if !n == 2 { None } else { if n == 1 { Some(Some(6)) } else { Some(Some(5)) } }
    }
}
fn walk(n: Int, log: String): String {
    if !n == 0 { log } else {
        match find(!n) {
            Some(Some(5)) -> walk(n - 1, "\${log}a")
            Some(Some(_)) -> walk(n - 1, "\${log}b")
            Some(None) -> walk(n - 1, "\${log}c")
            None -> walk(n - 1, "\${log}d")
        }
    }
}
{walk(5, "")}`,
            'acadb',
        ],
    ];
    for (const [name, source, expected] of cases)
        it(`tests ${name} afresh on each pass`, () => {
            expect(wat(source)).toContain('(loop $tail');
            const entry = checkedEntry(source);
            const reference = successfulValue(referenceRun(checkSource(entry)).result);
            expect(returned(reference)).toEqual(returned(expected));
            expect(runWasm(compileWasmSource(entry).bytes).results).toEqual([returned(expected)]);
        });
});

/**
 * A jump never comes back, so a self call in tail position must stay a call when something that can
 * be observed is due after it: a lens to end, or an enclosing `try` that must catch its error.
 */
describe('what follows a self tail call on Wasm', () => {
    const lens = `fn held(mut n: Int, s: String) ~{
    lens final <- n
    try { print(s) } catch { _ -> () }
}
`;
    const cases: [name: string, source: string, expected: unknown, output: string][] = [
        [
            'ends a lens of the function body',
            `${lens}fn go(n: Int): () {
    let l = ~held(1, "\${n}")
    if n == 0 { () } else { go(n - 1) }
}
{go(2)}`,
            null,
            '0\n1\n2\n',
        ],
        [
            'ends a lens of a block between the body and the call',
            `${lens}fn go(n: Int): () {
    if n == 0 { () } else {
        let l = ~held(1, "\${n}")
        if n == 1 { go(0) } else { go(n - 1) }
    }
}
{go(3)}`,
            null,
            '1\n2\n3\n',
        ],
        [
            'ends a lens passed to the call',
            `${lens}fn go(n: Int, mut ~x: mut ~Int): () {
    if n == 0 { print("base") } else { go(n - 1, ~held(1, "\${n}")) }
}
{ let mut start = 0
  go(2, ~start) }`,
            null,
            'base\n1\n2\n',
        ],
        [
            'catches its error in the enclosing try',
            `fn go(n: Int): String {
    if n == 0 { if true { throw Bad(1) } else { "none" } } else {
        try { go(n - 1) } catch { Bad(_) -> "caught \${n}" }
    }
}
{try { go(2) } catch { _ -> "escaped" }}`,
            'caught 1',
            '',
        ],
    ];
    for (const [name, source, expected, output] of cases)
        it(name, () => {
            const options = { serviceBindings: internalOutputBindings() };
            const entry = checkedEntry(source);
            const reference = referenceRun(checkSource(entry, options));
            expect(returned(successfulValue(reference.result))).toEqual(returned(expected));
            expect(reference.output).toBe(output);
            const run = runWasm(compileWasmSource(entry, options).bytes);
            expect(run.results).toEqual([returned(expected)]);
            expect(run.output).toBe(output);
        });

    it('still loops when the lens passed on is a plain borrow', () => {
        const source = (n: number) => `fn go(n: Int, mut ~x: mut ~Int): () {
    if n == 0 { () } else {
        x := !x + 1
        go(n - 1, ~x)
    }
}
{ let mut count = 0
  go(${n}, ~count)
  count }`;
        expect(wat(source(small))).toContain('(loop $tail');
        const compiled = compileWasmSource(checkedEntry(source(large)), { maxMemoryPages: 4096 });
        expect(runWasm(compiled.bytes).results).toEqual([returned(large)]);
    });

    it('still loops inside a try when the call cannot throw', () => {
        const source = `fn go(n: Int): Int {
    try {
        if !n == -1 { throw Bad(1) } else { () }
        if !n == 0 { 0 } else { go(n - 1) }
    } catch { Bad(_) -> 1 }
}
{go(30)}`;
        expect(wat(source)).toContain('(loop $tail');
        const run = runWasm(compileWasmSource(checkedEntry(source)).bytes);
        expect(run.results).toEqual([returned(0)]);
    });
});
