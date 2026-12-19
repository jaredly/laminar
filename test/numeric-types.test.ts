import { checkedEntry, caughtEntry, successfulValue } from './backend/checked-entry.ts';
import { describe, expect, it } from 'bun:test';
import { checkSource } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';
import { specializeProgram } from '../src/specialize/specialize.ts';

const run = (source: string) =>
    successfulValue(executeTypedProgram(checkSource(checkedEntry(source))));

const code = (source: string): string | undefined => {
    try {
        checkSource(source);
    } catch (e) {
        return (e as { code: string }).code;
    }
    return undefined;
};

describe('numeric types', () => {
    it('never converts between Int and Float', () => {
        expect(
            code('fn f(x, y) { x + y }\n{let a = 1.0\n let b = Float.fromInt(2)\n f(a, b)}'),
        ).toBe(undefined);
        expect(code('{1.0 + Float.round(2.5)}')).toBe('type-mismatch');
        expect(code('{let v = [:1:]\n let i = 0.0\n dup(~v[i])}')).toBe('type-mismatch');
    });

    it('needs numbers for arithmetic and comparison', () => {
        expect(code('fn add(x, y) { x + y }\n{add("a", "b")}')).toBe('not-numeric');
        expect(code('fn less(x, y) { x < y }\n{less(true, false)}')).toBe('not-ordered');
    });

    it('instantiates a generic operator at both types, with and without a signature', () => {
        for (const signature of ['', 'add :: (a, a) => a\n'])
            expect(run(`${signature}fn add(x, y) { x + y }\n{(add(1, 2), add(1.5, 2.0))}`)).toEqual(
                [3, 3.5],
            );
    });

    it('lets an operand, a signature, a pattern or a later use decide a literal', () => {
        expect(run('fn half(x) { x / 2.0 }\n{half(3)}')).toBe(1.5);
        expect(
            run('half :: (Float) ={[DivisionByZero]}> Float\nfn half(x) { x / 2 }\n{half(3)}'),
        ).toBe(1.5);
        expect(run('two :: () => Float\nfn two() { 2 }\n{two() / 4}')).toBe(0.5);
        expect(run('{let x = 2.0\n match x { 2 -> true\n _ -> false }}')).toBe(true);
        expect(run('{let h = 1 / 2\n h * 3.0}')).toBe(1.5);
        expect(run('{1 / 2}')).toBe(0);
    });

    it('never makes a definition generic because of a literal', () => {
        expect(code('fn double(x) { x * 2 }\n{double(1.0)}')).toBe('type-mismatch');
        expect(code('fn two() { 2 }\n{two() + 1.0}')).toBe('type-mismatch');
        expect(code('double :: (a) => a\nfn double(x) { x * 2 }\n1')).toBe('type-mismatch');
        expect(code('{1 == "one"}')).toBe('type-mismatch');
    });

    it('checks that a literal fits the type it gets', () => {
        expect(run('{-9223372036854775808}')).toBe(-(2n ** 63n));
        expect(run('{9223372036854775807}')).toBe(2n ** 63n - 1n);
        expect(code('{9223372036854775808}')).toBe('literal-range');
        expect(code('{9007199254740993 + 0.0}')).toBe('literal-range');
        expect(run('{9007199254740992 + 0.0}')).toBe(9007199254740992);
        expect(Object.is(run('{let z = 0.0\n -0 + -z}'), -0)).toBe(true);
    });

    it('wraps Int arithmetic and truncates its division', () => {
        expect(run('{9223372036854775807 + 1}')).toBe(-(2n ** 63n));
        const least = '-9223372036854775808';
        expect(
            run(`fn negate(x) { -x }\n{(${least} / -1, ${least} % -1, negate(${least}))}`),
        ).toEqual([-(2n ** 63n), 0, -(2n ** 63n)]);
        expect(run('{(-7 / 2, -7 % 2, 7 / -2, 7 % -2)}')).toEqual([-3, -1, -3, 1]);
        expect(run(caughtEntry('{1 / 0}', 'DivisionByZero'))).toBe(true);
        expect(run(caughtEntry('{1 % 0}', 'DivisionByZero'))).toBe(true);
        expect(run('{(1.0 / 0.0, -7.5 % 2)}')).toEqual([Infinity, -1.5]);
    });

    it('converts explicitly and throws IntConversion when there is no Int', () => {
        expect(
            run(
                '{(Float.round(2.5), Float.round(-2.5), Float.floor(-1.5), Float.ceil(-1.5), Float.trunc(-1.5))}',
            ),
        ).toEqual([3, -2, -2, -1, -1]);
        for (const bad of ['1.0 / 0.0', '0.0 / 0.0', '9223372036854775807.0'])
            expect(run(caughtEntry(`{Float.trunc(${bad})}`, 'IntConversion(_)'))).toBe(true);
    });

    it('makes a number nothing decides an Int, so specialization can still bound it', () => {
        const sources = [
            '// laminar: dual\nfn f() {\n let unused = fn (a, b) { a < b }\n 1\n }\n{f()}',
            '// laminar: dual\nfn f() {\n let unused = fn (a) { a + a }\n 1\n }\n{f()}',
        ];
        for (const source of sources)
            for (const target of [cTestTarget('test'), goTarget('test')]) {
                const program = checkSource(source);
                expect(() =>
                    specializeProgram(program, target, [
                        { unit: program.units.at(-1)!.id, arguments: [] },
                    ]),
                ).not.toThrow();
            }
    });
});
