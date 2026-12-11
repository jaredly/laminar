import { describe, expect, it } from 'bun:test';
import { checkedEntry, caughtEntry } from './backend/checked-entry.ts';
import { snapshots } from './backend/corpus-cases.ts';
import { vectorFailures } from './backend/vector-samples.ts';
import { corpusBackends, expectRun } from './backend/backends.ts';
import { checkSource, compileSource, CompileError } from '../src/compiler.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { goTarget, wasm32Emscripten } from '../src/backend/target.ts';

// The sharded corpus tests cover the other backends. The linear corpus and its
// rejection ratchet live in linear-corpus.test.ts; retain its failure cases here.
if (corpusBackends().includes('linear')) {
    describe('linear corpus failures', () => {
        for (const [name, source, pattern] of vectorFailures)
            it(
                `${name} is catchable`,
                () => expectRun('linear', caughtEntry(source, pattern), { expected: true }),
                60_000,
            );
    });
}

describe('negative checker results', () => {
    // Programs the checker rejects are not backend restrictions; they are kept here,
    // apart from programs it accepts but a backend cannot yet compile.
    it('classifies the snapshot corpus', () => {
        expect(
            snapshots.map(({ file, cases, rejectedDefinitions }) => ({
                file,
                accepted: cases.filter((c) => !c.rejection()).length,
                rejectedCases: cases.flatMap((c) => {
                    const code = c.rejection();
                    return code ? [`${c.name} ${code}`] : [];
                }),
                rejectedDefinitions: rejectedDefinitions.map((d) => `${d.name} ${d.code}`),
            })),
        ).toMatchSnapshot();
    });
});

/**
 * Checked programs that a backend rejects: each must pass the checker and the
 * reference, so it is a backend restriction, not a negative checker test.
 */
const backendRestrictions = [
    {
        name: 'callable entry result',
        source: 'fn (x) {x + 1}',
        c: 'unsupported-representation',
        go: 'unsupported-representation',
    },
    {
        name: 'callable inside an entry result',
        source: '(1, fn (x) {x + 1})',
        c: 'unsupported-c',
        go: 'unsupported-go',
    },
];
describe('backend restrictions', () => {
    for (const r of backendRestrictions)
        it(r.name, () => {
            expect(() => executeTypedProgram(checkSource(r.source))).not.toThrow();
            const code = (target: Parameters<typeof compileSource>[1]['target']) => {
                try {
                    compileSource(r.source, { target });
                } catch (error) {
                    return (error as CompileError).code;
                }
                return 'compiled';
            };
            expect([code(wasm32Emscripten('test')), code(goTarget('test'))]).toEqual([r.c, r.go]);
        });
    it('rejects missing host capabilities per target', () => {
        expect(() =>
            compileSource(checkedEntry('readBytes("path")'), {
                target: wasm32Emscripten('test', 'emscripten-browser'),
            }),
        ).toThrow('needs files');
    });
});
