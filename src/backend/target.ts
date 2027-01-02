import { freezeChecked } from '../frontend/elaborated.ts';
import { BackendDiagnostic } from '../core/errors.ts';
import { child, key } from '../keys.ts';

/** Defined in core so every layer can raise one; re-exported here for existing import sites. */
export { BackendDiagnostic };

export type TargetConfig = {
    schemaVersion: 1;
    triple: string;
    pointerBits: 32 | 64;
    byteOrder: 'little' | 'big';
    abi: 'c11' | 'go' | 'esnext' | 'wasm';
    toolchain: {
        compiler: 'clang' | 'gcc' | 'go' | 'tsc' | 'laminar-wasm';
        version: string;
    };
    runtime:
        | 'native'
        | 'android'
        | 'go'
        | 'js'
        | 'wasm-node'
        | 'wasm-browser'
        /** The direct Wasm platform product imported by a page: no stdin, files or Node features. */
        | 'wasm-direct-browser';
    features: readonly string[];
};

/** The Android ABI targets accepted by the first cut: 64-bit only, one per build. */
export const ANDROID_TARGET_POINTER_BITS = {
    'aarch64-linux-android': 64,
    'x86_64-linux-android': 64,
} as const satisfies Record<string, 32 | 64>;

export type AndroidTargetTriple = keyof typeof ANDROID_TARGET_POINTER_BITS;
export const ANDROID_TARGET_TRIPLES = Object.keys(
    ANDROID_TARGET_POINTER_BITS,
) as readonly AndroidTargetTriple[];

export const isAndroidTargetTriple = (triple: string): triple is AndroidTargetTriple =>
    Object.prototype.hasOwnProperty.call(ANDROID_TARGET_POINTER_BITS, triple);

/** A build host never supplies defaults for a target's physical layout. */
export function targetConfig(config: TargetConfig): TargetConfig {
    if (config.schemaVersion !== 1 || !config.triple.trim() || !config.toolchain.version.trim())
        throw new BackendDiagnostic(
            'invalid-target',
            'Target triple and exact compiler identity are required',
        );
    if (
        ![32, 64].includes(config.pointerBits) ||
        !['little', 'big'].includes(config.byteOrder) ||
        !['c11', 'go', 'esnext', 'wasm'].includes(config.abi)
    )
        throw new BackendDiagnostic(
            'invalid-target',
            'Unsupported address width, byte order, or ABI',
        );
    if (
        config.abi === 'wasm' ||
        config.runtime.startsWith('wasm-') ||
        config.toolchain.compiler === 'laminar-wasm'
    ) {
        if (
            config.abi !== 'wasm' ||
            config.toolchain.compiler !== 'laminar-wasm' ||
            config.triple !== 'wasm32-unknown-unknown' ||
            config.pointerBits !== 32 ||
            config.byteOrder !== 'little' ||
            !['wasm-node', 'wasm-browser', 'wasm-direct-browser'].includes(config.runtime)
        )
            throw new BackendDiagnostic(
                'invalid-target',
                'Direct Wasm requires wasm32 little-endian, laminar-wasm and an explicit Wasm runtime',
            );
        if (
            !config.features.includes('bulk-memory') ||
            config.features.some(
                (f) => f !== 'bulk-memory' && !(f === 'stdin' && config.runtime === 'wasm-node'),
            )
        )
            throw new BackendDiagnostic('invalid-target', 'Unsupported direct Wasm feature');
    }
    if (config.abi === 'go' && config.toolchain.compiler !== 'go')
        throw new BackendDiagnostic('invalid-target', 'Go ABI requires the Go compiler toolchain');
    if (config.runtime === 'native' && config.triple.startsWith('wasm'))
        throw new BackendDiagnostic(
            'invalid-target',
            'A Wasm target needs an explicit host runtime profile',
        );
    if (config.runtime === 'android') {
        const expectedBits = isAndroidTargetTriple(config.triple)
            ? ANDROID_TARGET_POINTER_BITS[config.triple]
            : undefined;
        if (
            config.abi !== 'c11' ||
            config.byteOrder !== 'little' ||
            expectedBits === undefined ||
            config.pointerBits !== expectedBits
        )
            throw new BackendDiagnostic(
                'invalid-target',
                'Android requires a supported 64-bit little-endian C11 ABI target (aarch64-linux-android or x86_64-linux-android)',
            );
    } else if (isAndroidTargetTriple(config.triple)) {
        throw new BackendDiagnostic(
            'invalid-target',
            'An Android ABI target needs the android runtime',
        );
    }
    return freezeChecked({
        ...config,
        toolchain: { ...config.toolchain },
        features: [...new Set(config.features)].sort(),
    });
}

/** Canonical key for physical layouts and concrete specializations, not semantic inference. */
export function targetKey(config: TargetConfig): string {
    const c = targetConfig(config);
    return key(
        'target',
        c.schemaVersion,
        c.triple,
        c.pointerBits,
        c.byteOrder,
        c.abi,
        c.toolchain.compiler,
        c.toolchain.version,
        c.runtime,
        child(key('features', ...c.features)),
    );
}

export function tsTarget(
    compilerVersion: string,
    options: {
        /** Environment features such as `browser`; they distinguish otherwise equal targets. */
        features?: readonly string[];
    } = {},
): TargetConfig {
    return targetConfig({
        schemaVersion: 1,
        triple: 'ts',
        pointerBits: 64,
        byteOrder: 'little',
        abi: 'esnext',
        toolchain: { compiler: 'tsc', version: compilerVersion },
        runtime: 'js',
        features: options.features ?? [],
    });
}

export function androidTarget(
    compilerVersion: string,
    options: {
        triple?: AndroidTargetTriple;
        pointerBits?: 32 | 64;
        byteOrder?: 'little' | 'big';
    } = {},
): TargetConfig {
    const triple = options.triple ?? 'aarch64-linux-android';
    return targetConfig({
        schemaVersion: 1,
        triple,
        pointerBits: options.pointerBits ?? ANDROID_TARGET_POINTER_BITS[triple],
        byteOrder: options.byteOrder ?? 'little',
        abi: 'c11',
        toolchain: { compiler: 'clang', version: compilerVersion },
        runtime: 'android',
        features: [],
    });
}

export function goTarget(
    compilerVersion: string,
    options: {
        triple?: string;
        pointerBits?: 32 | 64;
        byteOrder?: 'little' | 'big';
        runtime?: 'native' | 'go';
    } = {},
): TargetConfig {
    return targetConfig({
        schemaVersion: 1,
        triple: options.triple ?? 'native-go',
        pointerBits: options.pointerBits ?? 64,
        byteOrder: options.byteOrder ?? 'little',
        abi: 'go',
        toolchain: { compiler: 'go', version: compilerVersion },
        runtime: options.runtime ?? 'go',
        features: [],
    });
}

/** The version identifies Laminar's binary encoding and physical representation. */
export const wasmEncoderVersion = '1';
export function wasmTarget(
    options: {
        runtime?: 'wasm-node' | 'wasm-browser' | 'wasm-direct-browser';
        stdin?: boolean;
    } = {},
): TargetConfig {
    return targetConfig({
        schemaVersion: 1,
        triple: 'wasm32-unknown-unknown',
        pointerBits: 32,
        byteOrder: 'little',
        abi: 'wasm',
        toolchain: { compiler: 'laminar-wasm', version: wasmEncoderVersion },
        runtime: options.runtime ?? 'wasm-node',
        features: options.stdin ? ['bulk-memory', 'stdin'] : ['bulk-memory'],
    });
}
