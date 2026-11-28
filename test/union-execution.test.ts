/**
 * Structural unions on every selected backend (`LAMINAR_BACKENDS=reference,native,go`).
 */
import { describe, expect, it } from 'bun:test';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import { unionSamples } from './backend/union-samples.ts';
import { compileConcreteProgram } from '../src/lower-concrete.ts';
import { typedProgram } from './backend/typed-program.ts';
import { wasm32Emscripten } from '../src/backend/target.ts';
import { deriveNominalLayoutDefinitions } from '../src/layout-definitions.ts';
import { verifyTypedProgram } from '../src/verify-ir.ts';

describe('structural unions: layouts', () => {
    const compile = (source: string) => {
        const p = typedProgram(source);
        return compileConcreteProgram(p, wasm32Emscripten('test'), [
            { unit: p.units.at(-1)!.id, arguments: [] },
        ]);
    };
    it('gives each set of labels and arities one nominal union, tagged in label order', () => {
        const { semantic } = compile('(B(1), A, B(true), B(1, 2), A)');
        const unions = deriveNominalLayoutDefinitions(semantic.generic.imports)
            .filter((d) => d.name.startsWith('$'))
            .map((d) => [d.name, d.fields.map((f) => f.name)]);
        expect(unions).toEqual([
            ['$A.0', ['A']],
            ['$B.1', ['B']],
            ['$B.2', ['B']],
        ]);
    });
    it('stores a case by value', () => {
        const { semantic } = compile('(A([1]), C)');
        const union = deriveNominalLayoutDefinitions(semantic.generic.imports).find(
            (d) => d.name === '$A.1',
        )!;
        expect(union.fields.every((f) => !f.indirect)).toBe(true);
    });
});

describe('structural unions: the IR verifier', () => {
    const source = `fn f(x) {
    match x {
        A(1) -> 1
        B -> 2
        ...r -> 3
    }
}
f(B)`;
    it('does not let `...rest` leave out a case that may still arrive', () => {
        const p = structuredClone(typedProgram(source));
        verifyTypedProgram(p);
        const find = (value: unknown): { excluded: string[] } | undefined => {
            if (!value || typeof value !== 'object') return undefined;
            if ((value as { kind?: string }).kind === 'others')
                return value as { excluded: string[] };
            return Object.values(value).map(find).find(Boolean);
        };
        const arm = find(p)!;
        expect(arm.excluded).toEqual(['B']);
        arm.excluded.push('A');
        expect(() => verifyTypedProgram(p)).toThrow('no earlier arm always takes');
    });
});

for (const backend of selectedBackends())
    describe.skipIf(!backendAvailable(backend))(`structural unions: ${backend}`, () => {
        for (const sample of unionSamples)
            it(sample.name, () => expectRun(backend, sample.source, sample), 120_000);
    });
