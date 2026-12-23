import { expect, it } from 'bun:test';
import { typedProgram } from '../backend/typed-program.ts';
import { compileConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import { wasmTarget } from '@/src/backend/target.ts';
import { emitWasm } from '@/src/backends/wasm/emit.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { backendCorpus } from '../backend/corpus.ts';
import { checkedEntry, returned } from '../backend/checked-entry.ts';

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

// Direct-only callables (never escaping) have no indirect-call entries. Their callable
// values still carry the type's layout, whose entry slots are null.
for (const [name, source, expected] of [
    [
        'a named argument to a higher-order function',
        'o :: (() => Int) => Int\nfn o(f) { f() }\nfn two() { 2 }\no(two)',
        2,
    ],
    [
        'a closure argument to a higher-order function',
        'o :: (() => Int) => Int\nfn o(f) { f() }\no(fn () { 2 })',
        2,
    ],
    [
        'a once callable parameter',
        '// laminar: dual\no :: (once () => mut Int) => mut Int\nfn o(mut f) { f() }\nfn two() { 2 }\no(two)',
        2,
    ],
    [
        'a linear callable union field',
        '// laminar: dual\ntype linear J := linear () ={![]}> mut Int\nfn two() { 2 }\nmatch J.(two) { mut J.(f) -> f() }',
        2,
    ],
] as const)
    it(`lowers ${name} on direct-only callable slots`, () => {
        const bytes = emitWasm(compile(source));
        expect(WebAssembly.validate(bytes)).toBe(true);
        expect(runWasm(bytes).results).toEqual([expected]);
    });

it('clears a caught error before the handler runs, whose own calls may throw', () => {
    // The handler's calls check the same flag, so one left set would look like theirs.
    const source = `fn at(~v, i) { !v[i] }
fn first(~v) { try { at(~v, 9) } catch { IndexOutOfBounds(_) -> at(~v, 1) } }
{ let v = [:4, 5:]
  first(~v) }`;
    const bytes = emitWasm(compile(checkedEntry(source)));
    expect(runWasm(bytes).results).toEqual([returned(5)]);
});
