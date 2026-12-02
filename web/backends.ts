import { goTarget, targetConfig, tsTarget, wasm32Emscripten } from '../src/backend/target.ts';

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
    wasm: {
        label: 'C · Wasm32',
        extension: 'c',
        target: wasm32Emscripten('preview', 'emscripten-browser'),
    },
} as const;
export type Backend = keyof typeof backends;
