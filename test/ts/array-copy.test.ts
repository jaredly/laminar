import { expect, test } from 'bun:test';
import { compileTsJavaScript } from '@/src/backends/ts/javascript.ts';
import { createRuntime, Vector } from '@/src/backends/ts/runtime.ts';
import { compileTs } from '@/src/compiler.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { checkReplCell } from '@/src/repl.ts';

function checked(text: string) {
    const result = checkReplCell([], { id: 'array-copy', text });
    if (result.kind !== 'checked') throw new Error(JSON.stringify(result));
    return result.program;
}

test('array copies records, vectors and generic elements independently', () => {
    const program = checked(`
fn make(mut x) { Vector.array(2, x) }
fn setX(mut ~record, mut x) { record.x := x
    ()
}
try {
    let mut records = Vector.array(2, {x: 1})
    setX(~records[0], 2)
    let mut vectors = Vector.array(2, [:3:])
    vectors[0][0] := 4
    let mut generic = make({x: 5})
    setX(~generic[0], 6)
    let a = dup(~records[0])
    let b = dup(~records[1])
    let c = dup(~generic[0])
    let d = dup(~generic[1])
    (a.x, b.x, dup(~vectors[0][0]), dup(~vectors[1][0]), c.x, d.x)
} catch { _ -> (0, 0, 0, 0, 0, 0) }
`);
    const expected = executeTypedProgram(program);
    expect(expected).toEqual([2, 1, 4, 3, 6, 5]);
    const { code } = compileTs(program);
    expect(code).toMatch(/rt\.array\([^\n]*,copyRecord/);
    expect(code).toMatch(/rt\.array\([^\n]*,copyVector/);
    expect(code).toMatch(/rt\.array\([^,\n]+,[^,()\n]+\)/);
    expect(compileTsJavaScript(program).program.main()).toEqual(expected);
});

test('array shares scalar elements and disposes inputs for invalid lengths', () => {
    let disposed = 0;
    const rt = createRuntime({ debug: true, onDisposeClosure: () => disposed++ });
    const scalar = rt.array(3, 7, null);
    expect(scalar).toBeInstanceOf(Vector);
    expect(scalar.items).toEqual([7, 7, 7]);
    let copies = 0;
    const record = { x: 1 };
    const values = rt.array(2, record, (value) => {
        copies++;
        return { ...value };
    });
    expect(copies).toBe(2);
    expect(values.items[0]).not.toBe(values.items[1]);
    const closure = () => rt.closure(() => () => 1, []);
    const unexpected = () => {
        throw Error('unexpected copy');
    };
    try {
        rt.array(-1, closure(), unexpected);
        throw Error('expected InvalidArrayLength');
    } catch (error) {
        expect(error).toMatchObject({ value: { tag: 'InvalidArrayLength', items: [-1] } });
    }
    expect(disposed).toBe(1);
    expect(() => rt.array(2147483647, closure(), unexpected)).toThrow();
    expect(disposed).toBe(2);
});
