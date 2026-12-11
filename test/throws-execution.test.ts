import { checkedEntry, successfulValue } from './backend/checked-entry.ts';
import { describe, expect, it } from 'bun:test';
import { checkSource } from './backend/checked-source.ts';
import { compileLibrary, compileSource } from './backend/checked-source.ts';
import { wasm32Emscripten } from '../src/backend/target.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { backendAvailable, expectRun, normalize, selectedBackends } from './backend/backends.ts';
import { nestedBlocks, type IRBlock, type UnwindStep } from '../src/typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { throwsSamples } from './backend/throws-samples.ts';

export const reference = (source: string) => {
    let output = '';
    const value = successfulValue(executeTypedProgram(checkSource(checkedEntry(source), { mode: 'dual' }), {
        stdout: (text) => (output += text),
    }));
    return { output, value };
};

describe('throwing programs in the reference evaluator', () => {
    for (const sample of throwsSamples)
        it(sample.name, () => {
            expect(reference(sample.source)).toMatchSnapshot();
        });
});

// The reference runs the typed IR directly, so it does not share the backends' lowering. Each
// backend must print and return what it does.
for (const backend of selectedBackends().filter((b) => b !== 'reference'))
    for (const sample of throwsSamples)
        (backendAvailable(backend) ? it : it.skip)(
            `${backend} runs as the reference does: ${sample.name}`,
            async () => {
                const { output, value } = reference(sample.source);
                await expectRun(backend, sample.source, { expected: normalize(value), output });
            },
        );

// Wasm builds the same C through Emscripten.
for (const sample of throwsSamples)
    it(`emits C for wasm: ${sample.name}`, () => {
        expect(() =>
            compileSource(checkedEntry(sample.source), { target: wasm32Emscripten('test') }),
        ).not.toThrow();
    });

it('adds nothing to the instance of a function whose callback cannot throw', () => {
    const sample = throwsSamples.find(
        (s) => s.name === 'one higher-order function with a pure and a throwing callback',
    )!;
    const { code } = compileSource(checkedEntry(sample.source), { target: wasm32Emscripten('test') });
    const instances = [...code.matchAll(/^(\w+) (twice\w*)\(.*\) \{\n([\s\S]*?)^\}/gm)].map(
        ([, result, , body]) => ({ result: result!, body: body! }),
    );
    expect(instances.map((i) => i.result.replace(/^Outcome\d+$/, 'Outcome')).sort()).toEqual([
        'Outcome',
        'int64_t',
    ]);
    const pure = instances.find((i) => i.result === 'int64_t')!;
    expect(pure.body).not.toMatch(/Outcome|raised|failed/);
    // The throwing instance is the one these words would find.
    expect(instances.find((i) => i !== pure)!.body).toMatch(/failed/);
});

describe('what cannot be compiled yet', () => {
    const rejection = (run: () => unknown) => {
        try {
            run();
        } catch (e) {
            return (e as { code?: string }).code;
        }
        return 'accepted';
    };
    const throwing = '// laminar: dual\nfn f(n) { if n > 5 then throw Big else n * 1 }';
    const library = (source: string) => () =>
        compileLibrary(source, { target: wasm32Emscripten('test'), exports: [{ name: 'f' }] });

    it('a host export that can throw', () => {
        expect(rejection(library(throwing))).toBe('unsupported-export');
        expect(
            rejection(library('// laminar: dual\nfn f() { fn () { throw Big } }')),
        ).toBe('unsupported-export');
        expect(rejection(library('// laminar: dual\nfn f(n) { n + 1 }'))).toBe('accepted');
    });
});

describe('throwing programs in the IR verifier', () => {
    /** The first instruction that unwinds through something, in a copy of the program. */
    const tampered = (name: string, change: (steps: UnwindStep[]) => void) => {
        const sample = throwsSamples.find((s) => s.name === name)!;
        const program = structuredClone(checkSource(checkedEntry(sample.source), { mode: 'dual' }));
        const found: UnwindStep[][] = [];
        const visit = (b: IRBlock): void =>
            b.instructions.forEach((i) => {
                if ((i.op === 'throw' || i.op === 'call') && i.unwind?.length)
                    found.push(i.unwind);
                nestedBlocks(i).forEach(visit);
            });
        for (const unit of program.units) unit.functions.forEach((f) => visit(f.body));
        return found.map((_, n) => () => {
            const copy = structuredClone(program);
            const again: UnwindStep[][] = [];
            const walk = (b: IRBlock): void =>
                b.instructions.forEach((i) => {
                    if ((i.op === 'throw' || i.op === 'call') && i.unwind?.length)
                        again.push(i.unwind);
                    nestedBlocks(i).forEach(walk);
                });
            for (const unit of copy.units) unit.functions.forEach((f) => walk(f.body));
            change(again[n]!);
            verifyTypedProgram(copy);
        });
    };
    const rejected = (run: () => void) => {
        try {
            run();
        } catch (e) {
            return (e as { code?: string }).code === 'invalid-ir';
        }
        return false;
    };

    it('rejects a throw that leaves a lens pending', () => {
        const runs = tampered('cleanups run innermost first on the way out', (steps) => {
            const at = steps.findIndex((s) => s.kind === 'release');
            if (at >= 0) steps.splice(at, 1);
            else steps.length = 0;
        });
        expect(runs.length).toBeGreaterThan(0);
        expect(runs.some(rejected)).toBe(true);
    });
    it('rejects a throw that leaves an owned lens unended', () => {
        const runs = tampered('an owned lens captured by a closure that throws ends once', (steps) => {
            steps.splice(0, steps.length, ...steps.filter((s) => s.kind !== 'end'));
        });
        expect(runs.some(rejected)).toBe(true);
    });
    it('rejects a throw that keeps a temporary', () => {
        const runs = tampered('heap values in scope are dropped on the way out', (steps) => {
            steps.splice(0, steps.length, ...steps.filter((s) => s.kind !== 'discard'));
        });
        expect(runs.some(rejected)).toBe(true);
    });
});
