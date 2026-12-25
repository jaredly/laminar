import { expect, it } from 'bun:test';
import { checkSource, compileSource } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';

const cases = [
    ['DivisionByZero', 'DivisionByZero'],
    ['NegativeShift(Int)', 'NegativeShift(-1)'],
    ['IntConversion(Float)', 'IntConversion(1.0)'],
    ['InvalidCharCode(Int)', 'InvalidCharCode(55296)'],
    ['InvalidArrayLength(Int)', 'InvalidArrayLength(-1)'],
    ['InvalidRandomBound(Int)', 'InvalidRandomBound(0)'],
    ['IndexOutOfBounds({index: Int, length: Int})', 'IndexOutOfBounds({index: -1, length: 0})'],
    [
        'InvalidSlice({start: Int, end: Int, length: Int})',
        'InvalidSlice({start: -1, end: 1, length: 0})',
    ],
    ['Panic(String)', 'Panic("failed")'],
    ['AssertionFailed(String)', 'AssertionFailed("actual: 1, expected: 2")'],
    ['InvalidByte({index: Int, value: Int})', 'InvalidByte({index: 0, value: 256})'],
    [
        'IoError({operation: String, resource: String, message: String})',
        'IoError({operation: "read", resource: "file", message: "missing"})',
    ],
    ['InvalidPort(Int)', 'InvalidPort(-1)'],
    [
        'InvalidHandle({operation: String, handle: Int})',
        'InvalidHandle({operation: "accept", handle: -1})',
    ],
    ['ResourceLimit(String)', 'ResourceLimit("capacity")'],
] as const;

for (const [type, value] of cases) {
    const source = `alias Failure = [${type}]\nf :: () ={Failure}> Int\nfn f() { throw ${value} }\ntry { f() } catch { _ -> 42 }`;
    it(`represents and catches the runtime contract ${type}`, () => {
        expect(executeTypedProgram(checkSource(source))).toBe(42);
        // Exercise union erasure, representations, and both existing compiled error ABIs.
        for (const target of [goTarget('test'), cTestTarget('node')])
            expect(compileSource(source, { target }).code.length).toBeGreaterThan(0);
    });
}
