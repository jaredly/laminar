// Toolchain-free profile selection for platform checks and source previews.
import {
    goTarget,
    targetConfig,
    tsTarget,
    wasm32Emscripten,
    wasmTarget,
    type TargetConfig,
} from './backend/target.ts';
import type { BoundaryProfile } from './boundary/types.ts';
import { CompileError } from './frontend.ts';

/** The boundary profile each CLI command target selects. */
export function profileForTarget(target: string): BoundaryProfile {
    if (target === 'native') return 'c-native';
    if (target === 'go') return 'go-native';
    if (target === 'ts') return 'ts-node';
    if (target === 'wasm32') return 'emscripten-node';
    if (target === 'ts-browser') return 'ts-browser';
    if (target === 'wasm-browser') return 'wasm-browser';
    // The direct (non-Emscripten) Wasm backend, with an authored Node host module.
    if (target === 'wasm') return 'wasm-direct-node';
    // The same backend as an embedded browser product: a page imports it and passes the bytes.
    if (target === 'wasm-direct-browser') return 'wasm-direct-browser';
    throw new CompileError(
        'usage',
        'platform/unsupported-target',
        `Explicit platforms support --target native, wasm32, go, ts, ts-browser, wasm-browser, wasm or wasm-direct-browser, not ${target}`,
    );
}

/** The chosen profile's target for contract checks and previews, not for builds. */
export function contractCheckTarget(profile: BoundaryProfile): TargetConfig {
    const version = 'check-only';
    switch (profile) {
        case 'ts-node':
            return tsTarget(version);
        case 'ts-browser':
            return tsTarget(version, { features: ['browser'] });
        case 'wasm-browser':
            return wasm32Emscripten(version, 'emscripten-browser');
        case 'emscripten-node':
            return wasm32Emscripten(version);
        case 'go-native':
            return goTarget(version);
        case 'wasm-direct-node':
            // No host probing: the direct Wasm target is a fixed compiler identity.
            return wasmTarget();
        case 'wasm-direct-browser':
            return wasmTarget({ runtime: 'wasm-direct-browser' });
        case 'c-native':
            return targetConfig({
                schemaVersion: 1,
                triple: 'x86_64-unknown-linux-gnu',
                pointerBits: 64,
                byteOrder: 'little',
                abi: 'c11',
                toolchain: { compiler: 'clang', version },
                runtime: 'native',
                features: [],
            });
        default:
            throw Error(`Profile ${profile} has no contract-check target`);
    }
}
