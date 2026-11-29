import { describe, expect, it } from 'bun:test';
import { checkSource, compileSource, CompileError } from '../src/compiler.ts';
import { goTarget } from '../src/backend/target.ts';
import { formatReports, runTests } from '../src/test-runner.ts';
import type { Mode } from '../src/mode.ts';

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
    it('runs every test, whether or not an earlier one fails', () => {
        const source = `fn double(x) { x * 2 }
test "passes" { if double(2) == 4 then () else panic("wrong") }
test "fails" { panic("boom \${double(1)}") }
test "still runs" { () }`;
        expect(outcomes(source)).toEqual(['passes: ok', 'fails: panic: boom 2', 'still runs: ok']);
    });

    it('says where a test trapped, and what it had printed', () => {
        const source = 'test "a" {\n    print("before")\n    panic("here")\n}';
        const reports = runTests(source);
        expect(reports[0]).toMatchObject({
            output: 'before\n',
            failure: { location: { line: 3, column: 5 } },
        });
        expect(formatReports(reports, 'f.lm')).toBe(
            'FAIL a\n  f.lm:3:5: panic: here\n  output:\n    before\n0 passed, 1 failed\n',
        );
    });

    it('selects tests by name', () => {
        const source = 'test "one: a" { () }\ntest "two: b" { () }';
        expect(runTests(source, { filter: 'two' }).map((r) => r.name)).toEqual(['two: b']);
    });

    it('lets a test use only the definitions above it', () => {
        expect(refused('test "a" { later() }\nfn later() { () }')).toBe('unbound-name');
    });

    it('runs no other top-level expression', () => {
        const [report] = runTests('{ print("program") }\ntest "a" { () }\n{ panic("program") }');
        expect(report).toMatchObject({ output: '' });
        expect(report!.failure).toBeUndefined();
    });

    it.each([
        ['test "a" { 1 }', 'type-mismatch'],
        ['test "a" { () }\ntest "a" { () }', 'duplicate-test'],
        ['f :: () => ()\ntest "a" { () }', 'orphan-declaration'],
        ['test "a" { throw Bad }', 'uncaught-error'],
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
        expect(() => checkSource('test "a" { 1 + "b" }')).toThrow('Cannot unify');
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

    it('may be called while a lens is empty and a linear value is live', () => {
        const source = `// laminar: dual
type linear Conn { Conn(Number) }
fn close(mut c) { match c { Conn(_) -> () } }
fn replace(~x, f) {
    panic("first")
    x := f(x)
}
test "a" {
    let mut c = Conn(1)
    panic("with a connection")
    close(c)
}`;
        expect(outcomes(source)).toEqual(['a: panic: with a connection']);
    });
});
