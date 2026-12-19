/**
 * Programs over `impl` blocks and constants, run on the backends: those the shared corpus
 * selects, with C through Emscripten beside the native one where its toolchain is.
 */
import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { implSamples } from './backend/impl-samples.ts';
import {
    backendAvailable,
    corpusBackends,
    expectRun,
    linearRejection,
    selectedBackends,
} from './backend/backends.ts';
import { checkedEntry, returned } from './backend/checked-entry.ts';
import { compileSource } from './backend/checked-source.ts';
import { buildAndRun } from '../src/backends/c/build.ts';
import { goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';

const emcc = spawnSync('emcc', ['--version'], { encoding: 'utf8' });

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
        (selectedBackends().includes('native') && emcc.status === 0 ? it : it.skip)(
            `wasm: ${sample.name}`,
            async () => {
                const { code } = compileSource(checkedEntry(sample.source), {
                    target: cTestTarget(emcc.stdout.split('\n')[0]!),
                });
                await buildAndRun(code, {
                    compiler: 'emcc',
                    wasm: true,
                    expected: [returned(sample.expected)],
                    output: '',
                });
            },
            120_000,
        );
    }
});
