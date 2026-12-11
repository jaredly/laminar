import { describe, expect, it } from 'bun:test';
import { compileWasmSource } from '../../src/compiler-core.ts';
import { runWasm } from '../../src/backends/wasm/run.ts';
import { checkedEntry, returned, successfulValue } from '../../src/entry-boundary.ts';
import { printWasm } from '../../src/backends/wasm/print.ts';
import { lowerWasm } from '../../src/backends/wasm/lower.ts';
import { typedProgram } from '../backend/typed-program.ts';
import { compileConcreteProgram } from '../../src/concrete-ir/lower-concrete.ts';
import { wasmTarget } from '../../src/backend/target.ts';
import { checkSource } from '../../src/compiler.ts';
import { referenceRun } from '../backend/reference-run.ts';

/**
 * A self tail call becomes a loop on Wasm, as it does on C and Go: the function body runs
 * inside a loop, and each self call in tail position reassigns the parameters and jumps back.
 * The programs run with a count small enough that the engine's call stack would hold, and
 * again with one far past it, so a call that stayed a call would overflow.
 */
const dual = (source: string) => `// laminar: dual\n${source}`;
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
        source: (n) => `fn sum(n, acc) { if n == 0 then acc else sum(n - 1, acc + n) }
{sum(${n}, 0)}`,
        expected: (n) => (n * (n + 1)) / 2,
    },
    {
        // Every argument is another parameter's value, so none may be stored early.
        name: 'permuted arguments',
        source: (
            n,
        ) => `fn permute(n, a, b, c) { if n == 0 then (a, b, c) else permute(n - 1, c, a, b) }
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
        source: (n) => `fn countdown(n) { if n == 0 then () else countdown(n - 1) }
{countdown(${n})}`,
        expected: () => null,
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

/** A call that is not in tail position, or has something to drop after it, stays a call. */
describe('self calls that stay calls on Wasm', () => {
    for (const [name, source, expected] of [
        [
            'its result is used',
            dual('fn sum(n) { if n == 0 then 0 else dup(n) + sum(n - 1) }\n{sum(30)}'),
            465,
        ],
        [
            'it has a value to drop afterwards',
            dual(`type Term := [Num(Int), Named(String, Term)]
fn strip(term) {
    match term {
        Term.Named(_, inner) -> { let owned = inner
            strip(inner) }
        other -> other
    }
}
{strip(Term.Named("a", Term.Num(1)))}`),
            { kind: 'variant', name: 'Num', items: [1] },
        ],
    ] as const)
        it(`keeps a call when ${name}`, () => {
            expect(wat(source)).not.toContain('(loop $tail');
            const compiled = compileWasmSource(checkedEntry(source));
            const result = runWasm(compiled.bytes);
            expect(result.results).toEqual([returned(expected)]);
        });
});
