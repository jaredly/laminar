import { expect, it } from 'bun:test';
import { typedProgram } from '../backend/typed-program.ts';
import { compileConcreteProgram } from '../../src/concrete-ir/lower-concrete.ts';
import { wasmTarget } from '../../src/backend/target.ts';
import { emitWasm } from '../../src/backends/wasm/emit.ts';
import { runWasm } from '../../src/backends/wasm/run.ts';
import { backendCorpus } from '../backend/corpus.ts';

export function compile(source: string) {
    const p = typedProgram(source);
    return compileConcreteProgram(p, wasmTarget(), [{ unit: p.units.at(-1)!.id, arguments: [] }]);
}
for (const s of backendCorpus)
    it(s.name, () => {
        const bytes = emitWasm(compile(s.source));
        expect(WebAssembly.validate(bytes)).toBe(true);
        expect(runWasm(bytes).results).toEqual([s.expected]);
    });
