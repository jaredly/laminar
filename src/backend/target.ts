import { freezeTree } from '../frontend/elaborated.ts';

export type TargetConfig = {
    schemaVersion: 1;
    triple: string;
    pointerBits: 32 | 64;
    byteOrder: 'little' | 'big';
    abi: 'c11' | 'go' | 'esnext' | 'wasm';
    toolchain: {
        compiler: 'clang' | 'gcc' | 'emscripten' | 'go' | 'tsc' | 'laminar-wasm';
        version: string;
    };
    runtime:
        | 'native'
        | 'emscripten-node'
        | 'emscripten-browser'
        | 'go'
        | 'js'
        | 'wasm-node'
        | 'wasm-browser'
        /** The direct Wasm platform product imported by a page: no stdin, files or Node features. */
        | 'wasm-direct-browser';
    features: readonly string[];
};

export class BackendDiagnostic extends Error {
    constructor(
        public code: string,
        message: string,
        public node?: string,
        public source?: { file: string; span: { start: number; end: number } },
    ) {
        super(message);
        this.name = 'BackendDiagnostic';
    }
}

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
    if (
        config.runtime.startsWith('emscripten') &&
        (config.toolchain.compiler !== 'emscripten' ||
            config.pointerBits !== 32 ||
            config.byteOrder !== 'little' ||
            config.triple !== 'wasm32-unknown-emscripten')
    )
        throw new BackendDiagnostic(
            'invalid-target',
            'The initial Emscripten profiles require wasm32 little-endian Emscripten',
        );
    if (config.runtime === 'native' && config.triple.startsWith('wasm'))
        throw new BackendDiagnostic(
            'invalid-target',
            'A Wasm target needs an explicit host runtime profile',
        );
    return freezeTree({
        ...config,
        toolchain: { ...config.toolchain },
        features: [...new Set(config.features)].sort(),
    });
}

/** Canonical key for physical layouts and concrete specializations, not semantic inference. */
export function targetKey(config: TargetConfig): string {
    const c = targetConfig(config);
    return JSON.stringify([
        c.schemaVersion,
        c.triple,
        c.pointerBits,
        c.byteOrder,
        c.abi,
        c.toolchain.compiler,
        c.toolchain.version,
        c.runtime,
        c.features,
    ]);
}

export function wasm32Emscripten(
    compilerVersion: string,
    runtime: 'emscripten-node' | 'emscripten-browser' = 'emscripten-node',
): TargetConfig {
    return targetConfig({
        schemaVersion: 1,
        triple: 'wasm32-unknown-emscripten',
        pointerBits: 32,
        byteOrder: 'little',
        abi: 'c11',
        toolchain: { compiler: 'emscripten', version: compilerVersion },
        runtime,
        features: [],
    });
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
