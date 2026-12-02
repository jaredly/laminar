import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { expect, it } from 'bun:test';
import { checkSource, compileSource, CompileError } from '../src/compiler.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { expectRun, selectedBackends } from './backend/backends.ts';
import { goTarget, wasm32Emscripten } from '../src/backend/target.ts';

const failures: [string, string][] = [
    ['1 / 0', 'DivisionByZero'],
    ['1 % 0', 'DivisionByZero'],
    ...['U8', 'U32', 'U64'].flatMap((t) =>
        ['/', '%'].map(
            (op) =>
                [`${t}.fromInteger(1) ${op} ${t}.fromInteger(0)`, 'DivisionByZero'] as [
                    string,
                    string,
                ],
        ),
    ),
    ['bitShiftLeft(U8.fromInteger(1), -1)', 'NegativeShift(_)'],
    ['bitShiftRight(U64.fromInteger(1), -64)', 'NegativeShift(_)'],
    ['Char.fromCode(-1)', 'InvalidCharCode(_)'],
    ['Char.fromCode(55296)', 'InvalidCharCode(_)'],
    ['Char.fromCode(1114112)', 'InvalidCharCode(_)'],
    ...['round', 'floor', 'ceil', 'trunc'].flatMap((op) =>
        ['9223372036854775808.0', '-9223372036854777856.0'].map(
            (x) => [`Float.${op}(${x})`, 'IntConversion(_)'] as [string, string],
        ),
    ),
    ['random(0)', 'InvalidRandomBound(_)'],
    ['random(4294967296)', 'InvalidRandomBound(_)'],
    ['panic("boom")', 'Panic(_)'],
    ['assert(false)', 'AssertionFailed(_)'],
    ['assertEqual([:"a", "b":], [:"a":])', 'AssertionFailed(_)'],
];
const source = (expression: string, pattern: string) =>
    `try { let _ = ${expression}\n 0 } catch { ${pattern} -> 42 }`;
for (const [expression, pattern] of failures) {
    const text = source(expression, pattern);
    it(`checks and catches ${expression}`, () => {
        expect(executeTypedProgram(checkSource(text))).toBe(42);
        for (const target of [goTarget('test'), wasm32Emscripten('test')])
            expect(compileSource(text, { target }).code.length).toBeGreaterThan(0);
    });
    for (const backend of selectedBackends().filter((b) => b !== 'reference'))
        it(
            `${backend} catches ${expression}`,
            () => expectRun(backend, text, { expected: 42 }),
            60000,
        );
}

it('checks unused failures and requires a handler at top level', () => {
    for (const [expression] of failures) {
        try {
            checkSource(`{let _ = ${expression}\n ()}`);
            throw Error('accepted');
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            expect((error as CompileError).code).toBe('uncaught-error');
        }
    }
});

it('preserves the exact scalar failure payload', () => {
    expect(
        executeTypedProgram(
            checkSource(
                'try { bitShiftLeft(U8.fromInteger(1), -7) } catch { NegativeShift(n) -> U8.fromInteger(n) }',
            ),
        ),
    ).toBe(249);
    expect(
        executeTypedProgram(checkSource('try { random(0) } catch { InvalidRandomBound(n) -> n }')),
    ).toBe(0);
});

it('preserves IEEE Float success and integer wrapping', () => {
    const text =
        'try { (1.0 / 0.0, 0.0 % 0.0, -9223372036854775808 / -1) } catch { DivisionByZero -> (0.0, 0.0, 0) }';
    const result = executeTypedProgram(checkSource(text)) as unknown[];
    expect(result[0]).toBe(Infinity);
    expect(result[1]).toBeNaN();
    expect(result[2]).toBe(-9223372036854775808n);
});

it('rejects forged native imports that erase a checked error', () => {
    const p = structuredClone(checkSource(source('1 / 0', 'DivisionByZero')));
    const native = p.imports.find((i) => i.definition === 'native//')!;
    if (native.type.tag !== 'fn') throw Error('Expected function');
    delete native.type.throws;
    expect(() => verifyTypedProgram(p)).toThrow('omits checked error DivisionByZero');
});
