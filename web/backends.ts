import {
    goTarget,
    targetConfig,
    tsTarget,
    wasm32Emscripten,
    wasmTarget,
} from '../src/backend/target.ts';

/**
 * Laminar's own binary emitter, run by the browser's WebAssembly engine. `wasm-browser` is the
 * emitter's runtime name; it is unrelated to the Emscripten profile below.
 */
export const directWasmTarget = wasmTarget({ runtime: 'wasm-browser' });
/** The playground's bound on a Direct Wasm execution arena, in 64KiB pages (64MiB). */
export const directWasmMaxMemoryPages = 1024;

// These are emission profiles, not claims about an installed native toolchain.
export const backends = {
    c: {
        label: 'C · 64-bit',
        extension: 'c',
        target: targetConfig({
            schemaVersion: 1,
            triple: 'x86_64-unknown-linux-gnu',
            pointerBits: 64,
            byteOrder: 'little',
            abi: 'c11',
            toolchain: { compiler: 'clang', version: 'preview' },
            runtime: 'native',
            features: [],
        }),
    },
    ts: { label: 'Typescript', extension: 'ts', target: tsTarget('preview') },
    go: { label: 'Go · 64-bit', extension: 'go', target: goTarget('preview') },
    // The WAT is a diagnostic view of the lowered module, not an artifact to build from.
    wasm: { label: 'Direct Wasm', extension: 'wat', target: directWasmTarget },
    // Still C: the Emscripten profile changes layout and runtime, not the emitter.
    'c-wasm32': {
        label: 'C · Wasm32',
        extension: 'c',
        target: wasm32Emscripten('preview', 'emscripten-browser'),
    },
} as const;
export type Backend = keyof typeof backends;
