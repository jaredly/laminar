import { describe, expect, it } from 'bun:test';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import { CompileError, checkSource } from './backend/checked-source.ts';

// `fn f(x: A): mut B { ... }`: the caller owns the result, as in the signature `(A) => mut B`.

const program = `type Point = {x: Int, y: Int}
fn half(x: Float): mut Float { x / 2.0 }
fn digits(): mut Vector(Int) { [:1, 2:] }
fn origin(): mut {x: Int} { {x: 0} }
fn across(mut ~p: mut ~Point): mut ~Int { ~p.x }
fn even(n: Int): mut List(Int) { if n == 0 { [0] } else { odd(n - 1) } }
fn odd(n: Int): mut List(Int) { if n == 0 { [1] } else { even(n - 1) } }
{
    let next = fn (n: Int): mut Int { n + 1 }
    let mut o = origin()
    o.x = next(4)
    let mut p = Point.{x: 1, y: 2}
    across(~p) = 7
    let mut v = digits()
    for mut ~n in ~v { n = n * 10 }
    (half(3.0), v, o, p.x, even(3))
}
`;

for (const backend of selectedBackends())
    it.skipIf(!backendAvailable(backend))(
        `runs on ${backend}`,
        () => expectRun(backend, program, { expected: [1.5, [10, 20], [5], 7, [1]] }),
        120_000,
    );

const outcome = (source: string): string => {
    try {
        checkSource(source);
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        return error.code;
    }
    return 'ok';
};

describe('a result annotated `mut`', () => {
    it.each([
        ['Float', 'x: Float', 'x', 'ok'],
        ['Int', 'r: {a: Int}', 'r.a', 'ok'],
        ['Vector(Int)', 'mut v: Vector(Int)', 'v', 'ok'],
        ['Vector(Int)', 'v: Vector(Int)', 'dup(v)', 'ok'],
        ['Vector(Int)', 'v: Vector(Int)', 'v', 'shared-into-mut'],
        ['a', 'x: a', 'x', 'shared-into-mut'],
        ['Vector(Int)', 'v: Vector(Int), b: Bool', 'if b { v } else { [::] }', 'shared-into-mut'],
        ['Int', 'x: Float', 'x', 'type-mismatch'],
    ])('mut %s, given (%s) and `%s`', (type, parameters, body, code) => {
        expect(outcome(`fn f(${parameters}): mut ${type} { ${body} }`)).toBe(code);
        expect(outcome(`fn f() { fn (${parameters}): mut ${type} { ${body} } }`)).toBe(code);
    });
    it('is not needed for the ownership to be inferred', () => {
        expect(outcome('fn f(v: Vector(Int)): Vector(Int) { v }')).toBe('ok');
    });
    it('is refused in pure syntax', () => {
        expect(() => checkSource('fn f(x: Int): mut Int { x }', { pure: true })).toThrow(/`mut`/);
    });
});
