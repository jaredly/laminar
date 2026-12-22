import { expect, it } from 'bun:test';
import { checkedEntry, returned } from './backend/checked-entry.ts';
import { checkSource } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';

it('reports checked failures distinctly from every successful corpus value', () => {
    expect<unknown>(executeTypedProgram(checkSource(checkedEntry('1 + 2')))).toEqual(returned(3));
    const failed = executeTypedProgram(checkSource(checkedEntry('1 / 0')));
    expect(failed).toEqual({
        kind: 'variant',
        name: 'CorpusFailed',
        items: [{ kind: 'variant', name: 'DivisionByZero', items: [] }],
    });
    expect(failed).not.toEqual(returned(0));
    expect(() => checkSource('1 / 0')).toThrow('Nothing catches DivisionByZero');
});

it('keeps declarations, mode pragmas, and trailing comments intact', () => {
    const source = '// laminar: dual\nfn twice(x) {x + x}\ntwice(3) // trailing comment';
    expect<unknown>(executeTypedProgram(checkSource(checkedEntry(source)))).toEqual(returned(6));
});

it('finds the entry before a trailing `impl` or constant', () => {
    // Constants are only for dual mode.
    for (const after of [
        'const two = 2\nimpl N {\n    fn double(n) { n * two }\n}\ntype N := Int',
        'type N := Int\nimpl N {\n    fn double(n) { n * two }\n}\nconst two = 2',
        'const two = 2\ntype N := Int\nimpl N { fn double(n) { n * two } }',
    ])
        expect<unknown>(
            executeTypedProgram(
                checkSource(checkedEntry(`N.double(3)\n${after}`), { mode: 'dual' }),
            ),
        ).toEqual(returned(6));
    // Nothing to adapt.
    for (const source of ['const two = 2', 'type N := Int\nimpl N {\n    const zero = 0\n}'])
        expect(checkedEntry(source)).toBe(source);
});
