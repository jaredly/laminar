import { expect, test } from 'bun:test';
import { compileLeanSource, MemoryModuleHost } from '../src/compiler-core.ts';
import { emitLean } from '../src/backends/lean/emit.ts';
import { declarationIdentity, definitionIdentity } from '../src/frontend/identity.ts';
import type { LinearProgram, LinearType } from '../src/linear-ir/linear-ir.ts';

test('Lean extracts a recursive shared-input checker without a runnable entry', async () => {
    const checker = await Bun.file(
        new URL('../examples/lean-checker/checker.lm', import.meta.url),
    ).text();
    const source = checker + '\nfn count(): Int { 1 }';
    const code = compileLeanSource(source, 'infer');
    expect(code).toContain('inductive «Expr» where');
    expect(code).toContain('def «addTypes»');
    expect(code).toContain('def «infer»');
    expect(code.match(/Generated\.«infer» v\d+/g)).toHaveLength(2);
    expect(code).not.toContain('count');
    expect(compileLeanSource(source, 'infer')).toBe(code);
});

test('Lean extraction rejects unsupported types in reachable code at the Laminar source', () => {
    const source = 'fn count(): Int { 1 }\nfn check(): Bool {\n    let _ = count()\n    true\n}';
    try {
        compileLeanSource(source, 'check');
    } catch (error) {
        expect(error).toMatchObject({ code: 'unsupported-lean', location: { line: 3 } });
        return;
    }
    throw new Error('Expected Lean extraction to fail on the integer result');
});

test('Lean extraction always rejects Laminar type errors', () => {
    expect(() =>
        compileLeanSource('fn check(): Bool { 1 }', 'check', { typeErrors: 'defer' }),
    ).toThrow();
});

test('Lean only schedules definitions reached from the selected root', () => {
    const source = 'const unused = true\nfn select(value: Bool): Bool { value }';
    const code = compileLeanSource(source, 'select');
    expect(code).toContain('def «select»');
    expect(code).not.toContain('«unused»');
});

test('Lean retains imported module identities and dependencies passed as function values', () => {
    const source = `import Left
import Right
fn invoke(f: (Bool) => Bool, value: Bool): Bool { f(value) }
fn select(value: Bool): (Bool, Bool) { (invoke(Left.same, value), invoke(Right.same, value)) }`;
    const host = new MemoryModuleHost({
        '/app~lean/Left.lm':
            'type Left = [Tag]\nimpl Left { fn same(value: Bool): Bool { value } }',
        '/app~lean/Right.lm':
            'type Right = [Tag]\nimpl Right { fn same(value: Bool): Bool { false } }',
    });
    const code = compileLeanSource(source, 'select', {
        host,
        source: { id: '/app~lean/main.lm', path: '/app~lean/main.lm' },
    });
    expect(code).toMatch(/def Imports\.M[0-9a-f_]+\.«Left»\.«same»/);
    expect(code).toMatch(/def Imports\.M[0-9a-f_]+\.«Right»\.«same»/);
    expect(code).toMatch(/Generated\.«invoke» Generated\.Imports\.M[0-9a-f_]+\.«Left»\.«same»/);
    expect(code).toMatch(/Generated\.«invoke» Generated\.Imports\.M[0-9a-f_]+\.«Right»\.«same»/);
});

test.each([
    ['native `==`', 'fn check(value: Bool): Bool {\n    value == true\n}', 2],
    ['native `panic`', 'fn check(): Bool {\n    panic("stop")\n}', 2],
])('Lean rejects reachable %s at the Laminar source', (message, source, line) => {
    expect(() => compileLeanSource(source, 'check')).toThrow(
        expect.objectContaining({
            code: 'unsupported-lean',
            message: expect.stringContaining(message),
            location: expect.objectContaining({ line }),
        }),
    );
});

test('Lean rejects a reachable Linear IR trap at its origin', () => {
    const type: LinearType = { tag: 'con', name: 'Bool', args: [] };
    const result = { id: 'result', hint: 'result', type };
    const program: LinearProgram = {
        functions: [
            {
                name: 'check',
                definition: definitionIdentity('unit', declarationIdentity('source', ['check'])),
                origin: 'function-node',
                params: [],
                signature: { tag: 'fn', args: [], result: type },
                body: {
                    statements: [
                        {
                            op: 'let',
                            origin: 'trap-node',
                            pattern: { kind: 'bind', var: result },
                            value: {
                                op: 'trap',
                                type,
                                diagnostic: { code: 'test', message: 'trap' },
                            },
                        },
                    ],
                    result,
                },
            },
        ],
        units: [],
    };
    expect(() => emitLean(program, 'source', 'check', 'function-node')).toThrow(
        expect.objectContaining({ code: 'unsupported-lean', node: 'trap-node' }),
    );
});

test('Lean distinguishes a closed error row from same-named source constructors', () => {
    const source = `type Outcome = [Ok(Bool), Raised]
fn choose(fail: Bool, first: Bool): Outcome {
    if fail {
        if first { throw First(true) } else { throw Second }
    } else { Outcome.Ok(false) }
}
fn detect(fail: Bool, first: Bool): Outcome {
    try { choose(fail, first) } catch {
        First(value) -> Outcome.Ok(value)
        Second -> Outcome.Raised
    }
}`;
    const code = compileLeanSource(source, 'detect');
    expect(code).toContain('Generated.«Outcome».«Ok»');
    expect(code).toContain('Generated.«Outcome».«Raised»');
    expect(code).toContain('Generated.«$Outcome».ok');
    expect(code).toContain('Generated.«$Outcome».raised');
    expect(code).toContain('«First»');
    expect(code).toContain('«Second»');
});

test('Lean extracts the todo edit with strings, Option and nominal record destructuring', async () => {
    const item = await Bun.file(new URL('../examples/state/Item.lm', import.meta.url)).text();
    const code = compileLeanSource(item, 'Item.Edit.apply');
    expect(code).toContain('def «Item».«Edit».«apply»');
    expect(code).toContain('_root_.String');
    expect(code).toContain('_root_.BEq.beq');
    expect(code).toContain('_root_.Option.some');
    expect(code).toContain('_root_.Option.none');
    expect(code).toContain('Generated.«Item».«mk»');
});
