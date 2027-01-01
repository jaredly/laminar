// Toolchain-free profile selection for platform checks and source previews.
import {
    androidTarget,
    goTarget,
    targetConfig,
    tsTarget,
    wasmTarget,
    type TargetConfig,
} from './backend/target.ts';
import type { BoundaryProfile } from './boundary/types.ts';
import { CompileError } from './frontend.ts';

/** The boundary profile each CLI command target selects. */
export function profileForTarget(target: string): BoundaryProfile {
    if (target === 'native') return 'c-native';
    if (target === 'android') return 'c-android';
    if (target === 'go') return 'go-native';
    if (target === 'ts') return 'ts-node';
    if (target === 'ts-browser') return 'ts-browser';
    // The direct Wasm backend, with an authored Node host module.
    if (target === 'wasm') return 'wasm-direct-node';
    // The same backend as an embedded browser product: a page imports it and passes the bytes.
    if (target === 'wasm-direct-browser') return 'wasm-direct-browser';
    throw new CompileError(
        'usage',
        'platform/unsupported-target',
        `Explicit platforms support --target native, go, ts, ts-browser, wasm, wasm-direct-browser or android, not ${target}`,
    );
}

/** The CLI target name that selects a boundary profile. */
export function targetForProfile(profile: BoundaryProfile): string {
    switch (profile) {
        case 'c-native':
            return 'native';
        case 'c-android':
            return 'android';
        case 'go-native':
            return 'go';
        case 'ts-node':
            return 'ts';
        case 'ts-browser':
            return 'ts-browser';
        case 'wasm-direct-node':
            return 'wasm';
        case 'wasm-direct-browser':
            return 'wasm-direct-browser';
        default:
            throw new CompileError(
                'usage',
                'platform/unsupported-target',
                `Platform profile ${profile} has no CLI target`,
            );
    }
}

/** The chosen profile's target for contract checks and previews, not for builds. */
export function contractCheckTarget(profile: BoundaryProfile): TargetConfig {
    const version = 'check-only';
    switch (profile) {
        case 'ts-node':
            return tsTarget(version);
        case 'ts-browser':
            return tsTarget(version, { features: ['browser'] });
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
        case 'c-android':
            return androidTarget(version);
        default:
            throw Error(`Profile ${profile} has no contract-check target`);
    }
}
