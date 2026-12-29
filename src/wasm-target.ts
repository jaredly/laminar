import { wasmTarget } from './backend/target.ts';

/**
 * Laminar's own binary emitter, as the playground's WebAssembly engine and the CLI's cells run it.
 * `wasm-browser` is the emitter's runtime name.
 */
export const directWasmTarget = wasmTarget({ runtime: 'wasm-browser' });
/** The bound on a Direct Wasm execution arena, in 64KiB pages (64MiB). */
export const directWasmMaxMemoryPages = 1024;
