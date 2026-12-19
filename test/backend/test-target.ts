import { targetConfig, type TargetConfig } from '@/src/backend/target.ts';

/** A fixed native C target for tests that only need C emission, without probing a toolchain. */
export const cTestTarget = (version = 'test'): TargetConfig =>
    targetConfig({
        schemaVersion: 1,
        triple: 'i686-unknown-linux-gnu',
        pointerBits: 32,
        byteOrder: 'little',
        abi: 'c11',
        toolchain: { compiler: 'clang', version },
        runtime: 'native',
        features: [],
    });
