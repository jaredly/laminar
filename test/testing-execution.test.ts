/**
 * The assertion natives and compiled test runs. Select backends as for the corpus: only the
 * reference runs by default, and `LAMINAR_EXEC=1` adds the compiled ones.
 */
import { describe, expect, it } from 'bun:test';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import { detectTarget } from '../src/backend/host.ts';
import { MemoryModuleHost } from '../src/modules.ts';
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
              platformSelection: legacySelection(),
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
    if false { panic("never") } else { () }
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
        source: `fn pick(b) { if b { "yes" } else { panic("no") } }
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

/** One test for each way that an error gets its location. */
const located = `fn check(n) { if n > 0 { throw Positive(n) } else { n } }
fn passes(n) { check(n) + 1 }
fn divide(n) { 10 / n }
fn apply(f) { f(false) }
fn compare(f) { f(1, 2) }
fn explode(f) { f("boom") }
fn caught() { try { divide(0) } catch { DivisionByZero -> 0 } }
// Its cleanup raises and catches errors of its own, while another is in flight.
fn noisy(x) ~{
    lens v <- x
    let _ = try { check(1) } catch { Positive(_) -> 0 }
    let _ = try { divide(0) } catch { DivisionByZero -> 0 }
    let _ = try {
        apply(assert)
        0
    } catch { AssertionFailed(_) -> 0 }
    ()
}
fn rest(n) {
    try {
        if n > 0 { throw A(n) } else { throw B(n) }
    } catch {
        A(_) -> ()
    }
}
test "assert" {
    assert(true)
    assert(false)
}
test "assertEqual" {
    assertEqual(1, 1)
    assertEqual(1, 2)
}
test "panic" {
    let _ = caught()
    panic("no")
}
test "throw" {
    let x = 1
    throw Bad(x)
}
test "rethrow" {
    try {
        let _ = check(1)
        ()
    } catch {
        Positive(n) -> throw Again(n)
    }
}
test "uncovered rethrow" { rest(0) }
test "called function" {
    let _ = passes(0)
    let _ = passes(2)
    ()
}
test "native in a function" {
        let _ = divide(0)
        ()
    }
test "native as a value" { apply(assert) }
test "comparison as a value" { compare(assertEqual) }
test "panic as a value" {
    let _ = explode(panic)
    ()
}
test "cleanups after a throw" {
    let n = ~noisy(1)
    throw Late(dup(~n))
}
test "cleanups after a call" {
    let n = ~noisy(1)
    let _ = passes(dup(~n))
    ()
}
test "cleanups after a native" {
    let n = ~noisy(1)
    assert(dup(~n) > 1)
}
test "cleanups after a native as a value" {
    let _n = ~noisy(1)
    apply(assert)
}
test "caught, then another" {
    let _ = try { check(1) } catch { Positive(_) -> 0 }
    let _ = caught()
    assert(1 > 2)
}`;

/** A root and a dependency, each of which raises in a test of the root. */
const modules = {
    '/app/main.lm': `import Lib
test "in the dependency" {
    let _ = Lib.low(0)
    ()
}
test "in the root" {
    let _ = Lib.low(1)
    panic("here")
}`,
    '/app/Lib.lm': `// Some lines, so that offsets differ.
type Lib = []
impl Lib {
    fn low(n) { if n < 1 { throw Low(n) } else { n } }
}`,
};

const summary = (reports: TestReport[]) =>
    reports.map(({ name, output, failure }) => ({
        name,
        failure: failure && {
            code: failure.code,
            message: failure.message,
            location: failure.location,
            excerpt: failure.excerpt,
            file: failure.source?.path,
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

    // `laminar test` takes a compiled target, which only `native` and `go` are.
    if (backend !== 'native' && backend !== 'go') continue;

    describe(`laminar test: ${backend}`, () => {
        const run = (source: string, timeout?: number) =>
            runCompiledTests(source, { target: detectTarget(backend), timeout });

        test(
            'reports what the reference evaluator does',
            () => expect(summary(run(failing))).toEqual(summary(runTests(failing))),
            120_000,
        );

        test('locates failures as the reference evaluator does', () => {
            const expected = summary(runTests(located));
            for (const { failure } of expected) expect(failure?.excerpt).toBeDefined();
            expect(summary(run(located))).toEqual(expected);
        }, 120_000);

        test('locates failures in the file that raised them', () => {
            const text = modules['/app/main.lm'];
            const options = {
                host: new MemoryModuleHost(modules),
                source: { id: '/app/main.lm', path: '/app/main.lm' },
            };
            const expected = summary(runTests(text, options));
            expect(expected.map((r) => r.failure?.file)).toEqual(['/app/Lib.lm', '/app/main.lm']);
            expect(
                summary(
                    runCompiledTests(text, {
                        ...options,
                        target: detectTarget(backend),
                    }),
                ),
            ).toEqual(expected);
        }, 120_000);

        test('stops a test that runs too long', () => {
            // Not recursion that clang can see never ends, which it refuses to build.
            const source =
                'fn spin(n) { if n < 0 { () } else { spin(n + 1) } }\ntest "a" { spin(0) }';
            const [report] = run(source, 500);
            // A build may run out of stack first, and then the reference accounts for it.
            expect(['timeout', 'reference-step-limit']).toContain(report!.failure!.code);
        }, 60_000);
    });
}
