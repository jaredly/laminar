import { it, expect } from 'bun:test';
import { typedProgram } from '../backend/typed-program.ts';
import { compileConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import { cTestTarget } from '@/test/backend/test-target.ts';
import { emitC } from '@/src/backends/c/emit.ts';
it('rejects corrupted concrete IR before emission', () => {
    const p = typedProgram('1');
    const c = structuredClone(
        compileConcreteProgram(p, cTestTarget('test'), [
            { unit: p.units.at(-1)!.id, arguments: [] },
        ]),
    );
    c.code[0]!.body.layout = 'forged';
    expect(() => emitC(c)).toThrow();
});
