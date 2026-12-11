import { describe, expect, it } from 'bun:test';
import { checkSource, compileSource, CompileError } from './backend/checked-source.ts';
import { goTarget } from '../src/backend/target.ts';
import { formatReports, runTests as baseRunTests } from '../src/test-runner.ts';
import type { Mode } from '../src/frontend/mode.ts';
import { internalOutputBindings, needsInternalOutput } from './backend/internal-output.ts';
import { legacyTaskSelection, needsLegacyTaskBindings } from './platforms/test-host.ts';

/** Test fixtures still print and spawn; bind the removed globals from the test platform. */
const runTests: typeof baseRunTests = (source, options = {}) =>
    baseRunTests(source, {
        ...options,
        ...(needsInternalOutput(source) && !options.serviceBindings
            ? { serviceBindings: internalOutputBindings(/^\s*\/\/\s*laminar: dual/m.test(source)) }
            : {}),
        ...(needsLegacyTaskBindings(source) && !options.platformSelection
            ? {
                  platformSelection: legacyTaskSelection(
                      /^\s*\/\/\s*laminar: dual/m.test(source),
                  ),
              }
            : {}),
    });

/** Each test's name, with the code and message of its failure if it failed. */
const outcomes = (source: string, mode?: Mode) =>
    runTests(source, { mode }).map(({ name, failure }) =>
        failure ? `${name}: ${failure.code}: ${failure.message}` : `${name}: ok`,
    );
/** The code a file is refused with. */
const refused = (source: string) => {
    try {
        runTests(source);
    } catch (error) {
        if (error instanceof CompileError) return error.code;
        throw error;
    }
    return 'accepted';
};

describe('test items', () => {
    it('reports a checked error after cleanup and continues with the next test', () => {
        expect(outcomes('test "error" { throw Bad(3) }\ntest "next" { () }')).toEqual([
            'error: uncaught-error: Bad(3)',
            'next: ok',
        ]);
    });

    it('allows a test to handle its own checked error', () => {
        expect(outcomes('test "caught" { try { throw Bad(3) } catch { Bad(_) -> () } }')).toEqual([
            'caught: ok',
        ]);
    });
    it('runs every test, whether or not an earlier one fails', () => {
        const source = `fn double(x) { x * 2 }
test "passes" { if double(2) == 4 then () else panic("wrong") }
test "fails" { panic("boom \${double(1)}") }
test "still runs" { () }`;
        expect(outcomes(source)).toEqual(['passes: ok', 'fails: panic: boom 2', 'still runs: ok']);
    });

    it('reports the checked failure origin and what the test printed', () => {
        const source = 'test "a" {\n    print("before")\n    panic("here")\n}';
        const reports = runTests(source);
        expect(reports[0]).toMatchObject({
            output: 'before\n',
            failure: { location: { line: 3, column: 5 } },
        });
        expect(formatReports(reports, 'f.lm')).toBe(
            'FAIL a\n  f.lm:3:5: panic: here\n' +
                '    |\n  3 |     panic("here")\n    |     ^^^^^\n' +
                '  output:\n    before\n0 passed, 1 failed\n',
        );
    });

    it('selects tests by name', () => {
        const source = 'test "one: a" { () }\ntest "two: b" { () }';
        expect(runTests(source, { filter: 'two' }).map((r) => r.name)).toEqual(['two: b']);
    });

    it('lets a test use a definition written after it', () => {
        expect(outcomes('test "a" { later() }\nfn later() { () }')).toEqual(['a: ok']);
    });

    it('runs no other top-level expression', () => {
        const [report] = runTests(
            '{try {print("program")} catch {IoError(_) -> ()}}\ntest "a" { () }\n{try {panic("program")} catch {Panic(_) -> ()}}',
        );
        expect(report).toMatchObject({ output: '' });
        expect(report!.failure).toBeUndefined();
    });

    it.each([
        ['test "a" { 1 }', 'type-mismatch'],
        ['test "a" { () }\ntest "a" { () }', 'duplicate-test'],
        ['f :: () => ()\ntest "a" { () }', 'orphan-declaration'],
        ['test "a" { #log("x") }', 'missing-dependency'],
    ])('refuses %s', (source, code) => expect(refused(source)).toBe(code));

    it('ends a test that never finishes, or can never continue', () => {
        const source = `// laminar: dual
fn loop() { loop() }
test "loops" { loop() }
test "waits" {
    let ch = chanNew()
    let _ = chanRecv(ch)
    ()
}`;
        expect(runTests(source).map((r) => r.failure?.code)).toEqual([
            'reference-step-limit',
            'reference-deadlock',
        ]);
    });

    it('leaves tests out of the program', () => {
        const program = 'fn one() { 1 }\n{ one() }';
        const tested = 'fn one() { 1 }\ntest "a" { panic("x") }\n{ one() }\ntest "b" { () }';
        expect(checkSource(tested).units.map((u) => u.id)).toEqual(
            checkSource(program).units.map((u) => u.id),
        );
        const target = goTarget('test');
        expect(compileSource(tested, { target }).code).toBe(
            compileSource(program, { target }).code,
        );
    });

    it('still type checks a test that is left out', () => {
        expect(() => checkSource('test "a" { 1 + "b" }')).toThrow(
            'must be `Int`, but it is `String`',
        );
    });

    it('does not reserve the word', () => {
        expect(refused('fn test(x) { x }\n{ test("a") }')).toBe('accepted');
    });
});

describe('panic', () => {
    it('fits any type', () => {
        const source = `fn first(list) {
    match list {
        [] -> panic("empty")
        [x, ..._] -> x * 1
    }
}
test "a" { if first([2]) == 2 then () else panic("wrong") }
test "b" {
    let _ = first([])
    ()
}`;
        expect(outcomes(source)).toEqual(['a: ok', 'b: panic: empty']);
    });

    it('rejects throwing panic while a linear value is live', () => {
        const source = `// laminar: dual
type linear Conn := Int
fn close(mut c) { match c { Conn.(_) -> () } }
fn replace(~x, f) {
    panic("first")
    x := f(x)
}
test "a" {
    let mut c = Conn.(1)
    panic("with a connection")
    close(c)
}`;
        expect(refused(source)).toBe('linear-live-at-throw');
    });
});

describe('assert', () => {
    it('passes or fails on its condition', () => {
        const source = 'test "yes" { assert(1 < 2) }\ntest "no" { assert(2 < 1) }';
        expect(outcomes(source)).toEqual(['yes: ok', 'no: assert: The condition is false']);
    });
    it('fails at the line that called it', () => {
        const [report] = runTests('test "a" {\n    assert(true)\n    assert(false)\n}');
        expect(report!.failure!.location).toEqual({ line: 3, column: 5 });
    });
});

describe('assertEqual', () => {
    /** What one failed assertion says the two sides are. */
    const sides = (actual: string, expected: string, prelude = '', mode?: Mode) => {
        const source = `${prelude}\ntest "a" { assertEqual(${actual}, ${expected}) }`;
        const [report] = runTests(source, { mode });
        if (!report!.failure) return 'equal';
        expect(report!.failure.code).toBe('assert-equal');
        return report!.failure.message
            .split('\n')
            .slice(1)
            .map((line) => line.replace(/^ *(actual|expected): */, ''));
    };

    it.each([
        ['1', '2'],
        ['true', 'false'],
        ['"a b"', '"c"'],
        ['(1, "a")', '(2, "a")'],
        ['{x: 1, y: "a"}', '{x: 2, y: "a"}'],
        ['[1, 2]', '[1]'],
        ['[]', '[[1]]'],
        ['[(1, 2)]', '[(1, 3)]'],
        ['[:1, 2:]', '[:1:]'],
        ['Some([1])', 'None'],
        ['Point(1, 2)', 'Origin'],
    ])('shows %s and %s as they are written', (actual, expected) => {
        for (const mode of ['pure', 'dual'] as const) {
            expect(sides(actual, expected, '', mode)).toEqual([actual, expected]);
            expect(sides(actual, actual, '', mode)).toBe('equal');
        }
    });

    it('tells lists from tuples inside a generic helper', () => {
        const helper = 'fn same(a, b) { assertEqual(a, b) }';
        const [report] = runTests(`${helper}
test "a" { same(([1, 2], (1, 2)), ([1], (1, 3))) }`);
        expect(report!.failure!.message).toBe(
            'assertEqual failed\n  actual:   ([1, 2], (1, 2))\n  expected: ([1], (1, 3))',
        );
    });

    it('shows a list built or taken apart by the program as a list', () => {
        const prelude = `fn tail(list) {
    match list {
        [] -> []
        [_, ...rest] -> rest
    }
}`;
        expect(sides('tail([1, 2, 3])', 'tail([1])', prelude)).toEqual(['[2, 3]', '[]']);
        expect(sides('String.charList("ab")', '[]')).toEqual(["['a', 'b']", '[]']);
    });

    it.each(['pure', 'dual'] as const)('has the operand rules of == in %s mode', (mode) => {
        const use = (compare: string) => {
            const source = `test "a" {
    let v = [:1:]
    ${compare}
    assertEqual(Vector.size(~v), 1)
}`;
            try {
                return outcomes(source, mode);
            } catch (error) {
                return (error as CompileError).code;
            }
        };
        const withEquals = use('assert(v == [:1:])');
        expect(use('assertEqual(v, [:1:])')).toEqual(withEquals);
    });

    it('cannot compare functions', () => {
        expect(refused('test "a" { assertEqual(fn () { 1 }, fn () { 1 }) }')).toBe(
            'not-comparable',
        );
    });
});

describe('rejects', () => {
    const bad = 'fn bad(n) {\n    if n == 0 then throw Zero else 1\n}\n';

    it.each([
        ['one item', 'rejects "type-mismatch" { { 1 + "a" } }'],
        [
            'setup before the last item',
            `rejects "unrestored-lens-on-throw" {
    fn update(~x) { x := bad(x) }
}`,
        ],
        [
            'a signature, which is one item with its function',
            `rejects "type-mismatch" {
    f :: (Float) => String
    fn f(x) { x * 1 }
}`,
        ],
        [
            'a signature with no function',
            `rejects "orphan-declaration" {
    f :: () => Float
}`,
        ],
        [
            'a message',
            'rejects "type-mismatch" "must be `Int`, but it is `String`" { { 1 + "a" } }',
        ],
        ['a name that is taken', 'rejects "duplicate-definition" {\n    fn bad() { 1 }\n}'],
    ])('passes with %s', (_, block) => {
        const [report] = runTests(bad + block);
        expect(report!.failure).toBeUndefined();
    });

    it.each([
        ['nothing is refused', 'rejects "type-mismatch" {\n    fn f() { 1 }\n}', 'accepted'],
        [
            'an earlier item is refused, even with the expected code',
            'rejects "unbound-name" {\n    { nope }\n    { 1 }\n}',
            'early-rejection',
        ],
        ['the code differs', 'rejects "type-mismatch" {\n    fn f() { nope }\n}', 'wrong-code'],
        ['the message differs', 'rejects "type-mismatch" "Bool" { { 1 + "a" } }', 'wrong-message'],
    ])('fails when %s', (_, block, code) => {
        const [report] = runTests(block);
        expect(report!.failure!.code).toBe(code);
    });

    it('says where the refused item was, and what the checker said', () => {
        const reports = runTests('rejects "type-mismatch" {\n    fn f() { nope }\n}');
        expect(formatReports(reports, 'f.lm')).toBe(
            'FAIL rejects type-mismatch (line 1)\n' +
                '  f.lm:2:14: wrong-code: Expected type-mismatch, but the checker said\n' +
                '  unbound-name: Unbound name nope\n' +
                '    |\n  2 |     fn f() { nope }\n    |              ^^^^\n' +
                '0 passed, 1 failed\n',
        );
    });

    it('keeps what its items declare to itself', () => {
        const source = `rejects "unbound-name" {
    type Shape := [Square(Float)]
    fn hidden() { 1 }
    { nope }
}
type Shape := [Square(String)]
fn hidden() { "mine" }
test "a" { assertEqual(hidden(), "mine") }`;
        expect(outcomes(source)).toEqual(['rejects unbound-name (line 1): ok', 'a: ok']);
    });

    it('sees the definitions written after it', () => {
        const source = 'rejects "type-mismatch" { { later() + "a" } }\nfn later() { 1 }';
        expect(outcomes(source)).toEqual(['rejects type-mismatch (line 1): ok']);
    });

    it('does not see what depends on a later definition it declares again', () => {
        const source = `rejects "unbound-name" {
    fn base() { 1 }
    { built() }
}
fn base() { 2 }
fn built() { base() }`;
        expect(outcomes(source)).toEqual(['rejects unbound-name (line 1): ok']);
    });

    it('has the mode of its file', () => {
        const block =
            'rejects "linear-unconsumed" {\n    type linear C := Float\n    fn f() {\n        let mut c = C.(1)\n        ()\n    }\n}';
        expect(runTests(block, { mode: 'dual' })[0]!.failure).toBeUndefined();
    });

    it('is not checked when the program is compiled', () => {
        const source = 'rejects "type-mismatch" {\n    fn f() { 1 }\n}\n{ 2 }';
        expect(checkSource(source).units).toHaveLength(1);
    });

    it('needs the file to parse', () => {
        expect(() => runTests('rejects "syntax" { 1 + }')).toThrow();
    });
});

it('keeps the escaping failure origin after a cleanup handles another error', () => {
    const source = `fn hold(n) ~{
    lens value <- n
    try {assert(false)} catch {AssertionFailed(_) -> ()}
}
test "original" {
    let h = ~hold(1)
    panic("original")
}`;
    const [report] = runTests(source);
    expect(report!.failure).toMatchObject({
        code: 'panic',
        message: 'original',
        location: { line: 7, column: 5 },
    });
});
