import { expect, it } from 'bun:test';
import { CompileError, compileLibrary, compileSource } from './backend/checked-source.ts';
import { cTestTarget } from './backend/test-target.ts';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import { net, ownedLensSamples } from './backend/owned-lens-samples.ts';
import { internalOutputBindings } from './backend/internal-output.ts';

const outputBindings = internalOutputBindings();

for (const sample of ownedLensSamples)
    it(`emits C for wasm: ${sample.name}`, () => {
        expect(() =>
            compileSource(sample.source, {
                target: cTestTarget('test'),
                serviceBindings: outputBindings,
            }),
        ).not.toThrow();
    });

// The reference runs the typed IR directly, so it does not share the backends' lowering.
for (const backend of selectedBackends())
    for (const sample of ownedLensSamples)
        (backendAvailable(backend) ? it : it.skip)(
            `${backend} ends each lens in order: ${sample.name}`,
            async () => {
                await expectRun(backend, sample.source, { expected: null, output: sample.output });
            },
        );

it('does not hand a host a closure it could drop instead of calling', () => {
    const library = (body: string) => () =>
        compileLibrary(`${net}fn make(mut n) {${body}}`, {
            target: cTestTarget('test'),
            serviceBindings: outputBindings,
            exports: [{ name: 'make' }],
        });
    expect(library('let c = ~connection(n)\n fn () {handle("a", ~c)}')).toThrow(
        'which a host could drop',
    );
    expect(library('(fn () {n}, 1)')).not.toThrow('which a host could drop');
});

it('cannot start a task in C', () => {
    const source = `${net}{let c = ~connection(1)\n Task.detach(~async handle("a", ~c))}`;
    try {
        compileSource(source, {
            target: cTestTarget('test'),
            serviceBindings: outputBindings,
        });
        throw new Error('expected a rejection');
    } catch (error) {
        expect((error as CompileError).message).toBe(
            '`async` starts a task, which the C target does not support yet',
        );
    }
});
