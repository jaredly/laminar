import { expect, test } from 'bun:test';
import { compileLeanSource } from '../src/compiler-core.ts';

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
