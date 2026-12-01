import { expect, it } from 'bun:test';
import { checkSource, compileSource, CompileError } from '../src/compiler.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { expectRun, selectedBackends } from './backend/backends.ts';
import { goTarget, wasm32Emscripten } from '../src/backend/target.ts';
import { arrayResourceMessage } from '../src/resource-limits.ts';

const failures = [
    'array(9223372036854775807, "owned initializer")',
    'array(2147483648, ())',
    '{let make = array\n make(9223372036854775807, true)}',
    'allocate(9223372036854775807, "owned initializer")',
];
for (const expression of failures) {
    const source = `fn allocate(n, x) {array(n, x)}\ntry {let _ = ${expression}\n false} catch {ResourceLimit(message) -> message == "${arrayResourceMessage}"\n InvalidArrayLength(_) -> false}`;
    it(`checks representational resource failure: ${expression}`, () => {
        expect(executeTypedProgram(checkSource(source))).toBe(true);
        for (const target of [goTarget('test'), wasm32Emscripten('test')])
            expect(compileSource(source, {target}).code.length).toBeGreaterThan(0);
    });
    for (const backend of selectedBackends().filter(b => b !== 'reference'))
        it(`${backend} catches representational resource failure: ${expression}`,
            () => expectRun(backend, source, {expected: true}), 60000);
}

it('requires explicit handling or propagation of array resource errors', () => {
    try {
        checkSource('try {let _ = array(0, 1)\n ()} catch {InvalidArrayLength(_) -> ()}');
        throw Error('accepted');
    } catch (error) {
        expect(error).toBeInstanceOf(CompileError);
        expect((error as CompileError).code).toBe('uncaught-error');
        expect((error as Error).message).toContain('ResourceLimit');
    }
});

it('keeps negative lengths distinct from resource capacity and preserves small arrays', () => {
    const source = 'try {let _ = array(-1, "owned")\n 0} catch {InvalidArrayLength(n) -> n\n ResourceLimit(_) -> -2}';
    expect(executeTypedProgram(checkSource(source))).toBe(-1);
    expect(executeTypedProgram(checkSource('try {let v = array(3, 7)\n size(~v)} catch {_ -> -1}'))).toBe(3);
});
