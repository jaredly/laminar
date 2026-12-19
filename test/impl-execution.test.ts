/**
 * Programs over `impl` blocks and constants, run on the backends the shared corpus selects.
 */
import { describe, expect, it } from 'bun:test';
import { implSamples } from './backend/impl-samples.ts';
import {
    backendAvailable,
    corpusBackends,
    expectRun,
    linearRejection,
} from './backend/backends.ts';
import { checkedEntry } from './backend/checked-entry.ts';
import { compileSource } from './backend/checked-source.ts';
import { goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';

describe('impl on the backends', () => {
    for (const sample of implSamples) {
        it(`emits C and Go: ${sample.name}`, () => {
            const source = checkedEntry(sample.source);
            expect(() => compileSource(source, { target: cTestTarget('test') })).not.toThrow();
            expect(() => compileSource(source, { target: goTarget('test') })).not.toThrow();
        });
        for (const backend of corpusBackends()) {
            const dual = sample.source.startsWith('// laminar: dual');
            // The value-passing backend takes no dual-mode programs.
            const rejected = backend === 'linear' && (dual || linearRejection(sample.source));
            (backendAvailable(backend) && !rejected ? it : it.skip)(
                `${backend}: ${sample.name}`,
                () => expectRun(backend, sample.source, { expected: sample.expected }),
                120_000,
            );
        }
    }
});
