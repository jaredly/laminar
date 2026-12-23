import { expect, it } from 'bun:test';
import { typedProgram } from './backend/typed-program.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';

const cases = [
    {
        name: 'aslens backing survives fst projection',
        source: '{let mut seen = 0\n let mut old = fst(~{lens (a, b) <- (3, 4)\n seen := a}) := 7\n (old, seen)}',
        expected: [3, 7],
    },
    {
        name: 'callable temporary argument completes after replacement',
        source: '{let mut f = fn () 3\n let mut n = 4\n let mut seen = 0\n let mut old = fst(~{{lens finalFocus <- (f, n)\n(f, n) := finalFocus\n{let mut installed = f := fn () 9\n seen := installed()\n ()}}}) := fn () 7\n (old(), seen, f(), n)}',
        expected: [3, 7, 9, 4],
    },
    {
        name: 'returned lens cleanup precedes argument cleanup',
        source: 'fn first(mut ~(x, y)) ~{{lens finalFocus <- x\nx := finalFocus\n{x := x + 1}}}\n{let mut seen = 0\n let mut old = first(~{lens (a, b) <- (3, 4)\n seen := a}) := 7\n (old, seen)}',
        expected: [3, 8],
    },
];
for (const c of cases)
    it(c.name, () => {
        expect(executeTypedProgram(typedProgram(c.source))).toEqual(c.expected);
    });
