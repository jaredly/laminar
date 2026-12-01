import {expect, it} from 'bun:test';
import {checkedEntry, returned} from './backend/checked-entry.ts';
import {checkSource} from '../src/compiler.ts';
import {executeTypedProgram} from '../src/eval-typed.ts';

it('reports checked failures distinctly from every successful corpus value', () => {
    expect<unknown>(executeTypedProgram(checkSource(checkedEntry('1 + 2')))).toEqual(returned(3));
    const failed = executeTypedProgram(checkSource(checkedEntry('1 / 0')));
    expect(failed).toEqual({kind: 'variant', name: 'CorpusFailed', items: [{kind: 'variant', name: 'DivisionByZero', items: []}]});
    expect(failed).not.toEqual(returned(0));
    expect(() => checkSource('1 / 0')).toThrow('Nothing catches DivisionByZero');
});

it('keeps declarations, mode pragmas, and trailing comments intact', () => {
    const source = '// laminar: dual\nfn twice(x) {x + x}\ntwice(3) // trailing comment';
    expect<unknown>(executeTypedProgram(checkSource(checkedEntry(source)))).toEqual(returned(6));
});
