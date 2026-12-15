import {
    goTarget,
    targetConfig,
    tsTarget,
    wasm32Emscripten,
    wasmTarget,
} from '../src/backend/target.ts';
import type { ReplCellEngine } from './repl-protocol.ts';

/**
 * Laminar's own binary emitter, run by the browser's WebAssembly engine. `wasm-browser` is the
 * emitter's runtime name; it is unrelated to the Emscripten profile below.
 */
export const directWasmTarget = wasmTarget({ runtime: 'wasm-browser' });
/** The playground's bound on a Direct Wasm execution arena, in 64KiB pages (64MiB). */
export const directWasmMaxMemoryPages = 1024;

// These are emission profiles, not claims about an installed native toolchain. `reference` is
// the exception: the evaluator runs the checked program directly, so it has no profile.
// `replCapable` says the backend has an in-browser runner for documents and prompt cells.
export const backends = {
    reference: {
        label: 'Reference interpreter',
        extension: undefined,
        replCapable: true,
    },
    c: {
        label: 'C · 64-bit',
        extension: 'c',
        replCapable: false,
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
    ts: {
        label: 'Typescript',
        extension: 'ts',
        replCapable: true,
        target: tsTarget('preview'),
    },
    go: { label: 'Go · 64-bit', extension: 'go', replCapable: false, target: goTarget('preview') },
    // The WAT is a diagnostic view of the lowered module, not an artifact to build from.
    wasm: {
        label: 'Direct Wasm',
        extension: 'wat',
        replCapable: true,
        target: directWasmTarget,
    },
    // Still C: the Emscripten profile changes layout and runtime, not the emitter.
    'c-wasm32': {
        label: 'C · Wasm32',
        extension: 'c',
        replCapable: false,
        target: wasm32Emscripten('preview', 'emscripten-browser'),
    },
} as const;
export type Backend = keyof typeof backends;

/** The backend selected before the user chooses one. */
export const defaultBackend: Backend = 'ts';

/**
 * The engine that runs documents and prompt cells for a backend, or `undefined` when it has no
 * in-browser runner. The capable backends are exactly the `ReplCellEngine` set; the cast is
 * sound because `replCapable` is only ever true on those three.
 */
export function replEngine(backend: Backend): ReplCellEngine | undefined {
    return backends[backend].replCapable ? (backend as ReplCellEngine) : undefined;
}
