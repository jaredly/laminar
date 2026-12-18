/**
 * The assertion natives and compiled test runs. Select backends as for the corpus: only the
 * reference runs by default, and `LAMINAR_EXEC=1` adds the compiled ones.
 */
import { describe, expect, it } from 'bun:test';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import { detectTarget } from '../src/backend/host.ts';
import { runCompiledTests as baseRunCompiledTests } from '../src/compiled-test-runner.ts';
import { runTests as baseRunTests, type TestReport } from '../src/test-runner.ts';
import { needsInternalOutput } from './backend/internal-output.ts';
import { legacySelection } from './platforms/legacy-host.ts';
import { testPlatformSelection } from './platforms/test-platform.ts';

/** Test fixtures still print; keep their output oracle through the test platform selection. */
const withOutput = <T extends { platform?: unknown; platformSelection?: unknown }>(
    source: string,
    options: T,
): T =>
    needsInternalOutput(source) && !options.platform && !options.platformSelection
        ? {
              ...options,
              platformSelection: legacySelection(/^\s*\/\/\s*laminar: dual/m.test(source)),
          }
        : options.platform || options.platformSelection
          ? options
          : { ...options, platform: testPlatformSelection() };
const runTests: typeof baseRunTests = (source, options = {}) =>
    baseRunTests(source, withOutput(source, options));
const runCompiledTests: typeof baseRunCompiledTests = (source, options) =>
    baseRunCompiledTests(source, withOutput(source, options));

/** Programs whose assertions all hold. A native build also fails if one leaks an operand. */
const passing = [
    {
        name: 'scalars and unit',
        source: `{
    assert(1 < 2)
    assertEqual(1, 1)
    assertEqual(true, true)
    assertEqual((), ())
    if false then panic("never") else ()
}`,
    },
    {
        name: 'data on the heap',
        source: `{
    assertEqual("a", "a")
    assertEqual((1, "a"), (1, "a"))
    assertEqual({x: 1, y: "b"}, {x: 1, y: "b"})
    assertEqual([[1], [2, 3]], [[1], [2, 3]])
    assertEqual([:"a", "b":], [:"a", "b":])
    assertEqual(Some([1]), Some([1]))
    assertEqual(String.charList("ab"), ['a', 'b'])
}`,
    },
    {
        name: 'a generic helper',
        source: `fn same(a, b) { assertEqual(a, b) }
{
    same(1, 1)
    same(["a"], ["a"])
}`,
    },
    {
        name: 'the natives as values',
        source: `fn holds(check) { check(true) }
fn compares(check) { check("a", "a") }
{
    holds(assert)
    compares(assertEqual)
}`,
    },
    {
        name: 'a panic that is not reached, in a branch with a value',
        source: `fn pick(b) { if b then "yes" else panic("no") }
{ assertEqual(pick(true), "yes") }`,
    },
];

/** One test for each way to fail, and one of each kind that passes. */
const failing = `fn first(list) {
    match list {
        [] -> panic("empty")
        [x, ..._] -> x * 1
    }
}
test "passes" { assertEqual(first([1]), 1) }
test "values" {
    print("before")
    assertEqual({xs: [1, 2]}, {xs: [1]})
}
test "panic" {
    write("partial")
    let _ = first([])
    ()
}
test "assert" { assert(false) }
rejects "non-exhaustive-match" {
    match 3 {
        1 -> ()
    }
}
rejects "type-mismatch" { { 1 + "a" } }
test "checked error" { throw Bad(3) }
test "still runs" { () }`;

const summary = (reports: TestReport[]) =>
    reports.map(({ name, output, failure }) => ({
        name,
        failure: failure && {
            code: failure.code,
            // The reference report also displays the assertion operands.
            message:
                failure.code === 'assert-equal' ? failure.message.split('\n')[0] : failure.message,
        },
        output: failure ? output : '',
    }));

for (const backend of selectedBackends()) {
    const enabled = backendAvailable(backend);
    const test = enabled ? it : it.skip;

    describe(`assertions: ${backend}`, () => {
        for (const { name, source } of passing)
            test(`accepts ${name}`, () => expectRun(backend, source, { expected: null }), 60_000);
    });

    // `laminar test` takes a compiled target, which `linear` and `ts` are not.
    if (backend === 'reference' || backend === 'linear' || backend === 'ts') continue;

    describe(`laminar test: ${backend}`, () => {
        const run = (source: string, timeout?: number) =>
            runCompiledTests(source, { target: detectTarget(backend), timeout });

        test(
            'reports what the reference evaluator does',
            () => expect(summary(run(failing))).toEqual(summary(runTests(failing))),
            120_000,
        );

        test('stops a test that runs too long', () => {
            // Not recursion that clang can see never ends, which it refuses to build.
            const source =
                '// laminar: dual\nfn spin(n) { if n < 0 then () else spin(n + 1) }\ntest "a" { spin(0) }';
            const [report] = run(source, 500);
            // A build may run out of stack first, and then the reference accounts for it.
            expect(['timeout', 'reference-step-limit']).toContain(report!.failure!.code);
        }, 60_000);
    });
}
