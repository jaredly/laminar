import { expect, it } from 'bun:test';
import { checkSource, compileSource, CompileError } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { expectRun, selectedBackends } from './backend/backends.ts';
import { goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';
import { arrayResourceMessage, isHostOutOfMemory } from '../src/resource-limits.ts';

const failures = [
    'Vector.array(9223372036854775807, "owned initializer")',
    'Vector.array(2147483648, ())',
    '{let mut make = Vector.array\n make(9223372036854775807, true)}',
    'allocate(9223372036854775807, "owned initializer")',
];
for (const expression of failures) {
    const source = `fn allocate(mut n, mut x) {Vector.array(n, x)}\ntry {let _ = ${expression}\n false} catch {mut ResourceLimit(message) -> message == "${arrayResourceMessage}"\n InvalidArrayLength(_) -> false}`;
    it(`checks representational resource failure: ${expression}`, () => {
        expect(executeTypedProgram(checkSource(source))).toBe(true);
        for (const target of [goTarget('test'), cTestTarget('test')])
            expect(compileSource(source, { target }).code.length).toBeGreaterThan(0);
    });
    for (const backend of selectedBackends().filter((b) => b !== 'reference'))
        it(
            `${backend} catches representational resource failure: ${expression}`,
            () => expectRun(backend, source, { expected: true }),
            60000,
        );
}

it('requires explicit handling or propagation of array resource errors', () => {
    try {
        checkSource('try {let _ = Vector.array(0, 1)\n ()} catch {InvalidArrayLength(_) -> ()}');
        throw Error('accepted');
    } catch (error) {
        expect(error).toBeInstanceOf(CompileError);
        expect((error as CompileError).code).toBe('uncaught-error');
        expect((error as Error).message).toContain('ResourceLimit');
    }
});

it('keeps negative lengths distinct from resource capacity and preserves small arrays', () => {
    const source =
        'try {let _ = Vector.array(-1, "owned")\n 0} catch {mut InvalidArrayLength(n) -> n\n ResourceLimit(_) -> -2}';
    expect(executeTypedProgram(checkSource(source))).toBe(-1);
    expect(
        executeTypedProgram(
            checkSource('try {let mut v = Vector.array(3, 7)\n Vector.size(~v)} catch {_ -> -1}'),
        ),
    ).toBe(3);
});

it('tells allocation failures from other host range errors', () => {
    const thrown = (f: () => unknown): unknown => {
        try {
            f();
        } catch (error) {
            return error;
        }
        throw Error('did not throw');
    };
    expect(isHostOutOfMemory(thrown(() => 'a'.repeat(2 ** 31)))).toBe(true);
    expect(isHostOutOfMemory(thrown(() => new Array(-1)))).toBe(false);
    expect(isHostOutOfMemory(new RangeError('Maximum call stack size exceeded.'))).toBe(false);
});
