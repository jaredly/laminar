import { expect, it } from 'bun:test';
import { checkSource, CompileError } from '../src/frontend.ts';
import { builtinSourceBindings, movedBuiltinNames } from '../src/frontend/builtin-modules.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { MemoryModuleHost } from '../src/modules.ts';

it('removes every old member spelling from the source prelude', () => {
    const bindings = builtinSourceBindings();
    for (const [old, replacement] of movedBuiltinNames) {
        expect(bindings.has(old)).toBe(false);
        expect(bindings.get(replacement)?.definition).toBe(`native/${old}`);
    }
});

for (const [old, replacement] of movedBuiltinNames) {
    // `not` is still an operator keyword, and has never been an ordinary source identifier.
    if (old === 'not') continue;
    it(`suggests ${replacement} only when ${old} has no binding`, () => {
        for (const host of [undefined, new MemoryModuleHost({})]) {
            try {
                checkSource(old, { host });
                throw Error('accepted');
            } catch (error) {
                expect(error).toBeInstanceOf(CompileError);
                const found = error as CompileError;
                expect(found.code).toBe('unbound-name');
                expect(found.render()).toContain(replacement);
                expect(found.render()).not.toContain('native/');
                expect(found.diagnostics[0]?.primary?.span.start).toBe(0);
            }
        }
        expect(executeTypedProgram(checkSource(`fn ${old}(x) { x }\n${old}(7)`))).toBe(7);
        expect(
            executeTypedProgram(checkSource(`{ let ${old} = fn (x) { x + 1 }\n${old}(7) }`)),
        ).toBe(8);
    });
}

it('keeps record fields and user members named after moved globals', () => {
    const source = `type Local := Int
impl Local { fn size(x) { x + 1 } }
{ let item = {size: 3, array: 4, slice: 5}
 (item.size, item.array, item.slice, Local.size(6)) }`;
    expect(executeTypedProgram(checkSource(source))).toEqual([3, 4, 5, 7]);
});

for (const mode of ['pure', 'dual'] as const) {
    it(`${mode}: all moved operations have qualified success examples`, () => {
        const source = `try {
 let ${mode === 'dual' ? 'mut ' : ''}v = Vector.array(3, 7)
 Vector.swapElements(0, 2, ~v)
 let n = { let s = ~Vector.slice(1, 3, ~v)\n Vector.size(~s) }
 (n, String.charList("a"), Char.code(Char.fromCode(97)), Float.fromInt(2),
  Float.round(2.5), Float.floor(2.5), Float.ceil(2.5), Float.trunc(2.5),
  Int.fromInteger(U8.fromInteger(257)), U32.fromInteger(2), U64.fromInteger(3), Bool.not(false))
} catch { _ -> (0, [], 0, 0.0, 0, 0, 0, 0, 0, U32.fromInteger(0), U64.fromInteger(0), false) }`;
        expect(executeTypedProgram(checkSource(source, { mode }))).toEqual([
            2,
            ['a'],
            97,
            2,
            3,
            2,
            3,
            2,
            1,
            2,
            3,
            true,
        ]);
    });
    it(`${mode}: recognizes the native reader while a removed spelling is bound locally`, () => {
        const source = `try {
 let size = fn (x) { x + 1 }
 let ${mode === 'dual' ? 'mut ' : ''}v = [:1, 2:]
 v[0] := Vector.size(~v)
 (v, size(6))
} catch { _ -> ([::], 0) }`;
        expect(executeTypedProgram(checkSource(source, { mode }))).toEqual([[2, 2], 7]);
    });
    it(`${mode}: preserves generated operators, indexing and vector literals under shadowing`, () => {
        const lexical = `fn array(x) { x }
fn size(x) { x }
fn slice(x) { x }
try { let ${mode === 'dual' ? 'mut ' : ''}v = [:1, 2:]
 (not false, dup(~v[0]) + 2, Vector.size(~v), array(size(slice(4))))
} catch { _ -> (false, 0, 0, 0) }`;
        expect(executeTypedProgram(checkSource(lexical, { mode }))).toEqual([true, 3, 2, 4]);
    });
}
