import type { EmitCache } from '../src/emit-cache.ts';
import type { OptimizationMemo } from '../src/cache-types.ts';
import {
    CompileError,
    compileWasmProgram,
    type CompiledWasm,
    type OptimizedProgram,
} from '../src/compiler-core.ts';
import type { SourceRegistry } from '../src/sources.ts';
import type { TypedProgram } from '../src/typed-ir/typed-ir.ts';
import type { ConcreteProgram } from '../src/concrete-ir/concrete-ir.ts';
import type { WasmModule } from '../src/backends/wasm/syntax.ts';
import type { WasmValue } from '../src/backends/wasm/run.ts';
import { encodeNumber } from '../src/typed-ir/typed-ir.ts';
import { directWasmMaxMemoryPages, directWasmTarget } from './backends.ts';

/**
 * How the entry reports its outcome. A `status` entry is a platform program's final `Int`,
 * returned as the process-style exit status. A `value` entry is a standalone expression whose
 * result is reported through the emitter's single-value mode, apart from stdout.
 */
export type WasmEntryKind = 'status' | 'value';

/** A program the playground has already checked. Nothing here reparses editor text. */
export type CheckedWasmInput = {
    program: TypedProgram;
    /** The source text or registry that locates diagnostics. */
    sources: string | SourceRegistry;
    /** Present when the program links a bundled platform whose operations a host must bind. */
    hosted?: { platform: string; operations: readonly unknown[] };
};

/**
 * The message for a program whose hosted operations have no direct Wasm adapter. The Node CLI's
 * `--target wasm` also needs an adapter for the platform and authored host JavaScript that
 * `laminar emit` stages beside the module; the playground assembles no host, so it emits no
 * module either.
 */
export const hostedWasmMessage = (platform: string) =>
    `Direct Wasm cannot be shown for the \`${platform}\` platform: its hosted operations are bound by a wasm-direct adapter and an authored host module (the Node CLI's \`--target wasm\` needs the same), and the playground assembles neither. Choose Reference or TypeScript to run it, or C or Go to see its generated source.`;

/**
 * Compile an already checked program with Laminar's own binary emitter, for the browser's
 * WebAssembly engine. It never touches a filesystem, subprocess or the default Node target, and
 * it never generates WAT unless `onLowered` asks. A hosted program is refused before lowering.
 */
export function compileWebWasm(
    checked: CheckedWasmInput,
    entry: WasmEntryKind,
    options: {
        onOptimized?: (optimized: OptimizedProgram) => void;
        onConcrete?: (concrete: ConcreteProgram) => void;
        onLowered?: (module: WasmModule) => void;
        /** Keeps the binary by program (never used when a callback above inspects the way). */
        emitCache?: EmitCache;
        /** The optimizer memo of the cache the program was checked through, if any. */
        optimizationMemo?: OptimizationMemo;
    } = {},
): CompiledWasm {
    if (checked.hosted?.operations.length)
        throw new CompileError(
            'backend',
            'unsupported-platform',
            hostedWasmMessage(checked.hosted.platform),
        );
    return compileWasmProgram(checked.program, checked.sources, {
        target: directWasmTarget,
        maxMemoryPages: directWasmMaxMemoryPages,
        exitCode: entry === 'status',
        singleValue: entry === 'value',
        onOptimized: options.onOptimized,
        onConcrete: options.onConcrete,
        onLowered: options.onLowered,
        emitCache: options.emitCache,
        optimizationMemo: options.optimizationMemo,
    });
}

/**
 * A standalone document's returned value as the playground's result text. This is the JSON the
 * document result has always used, except that an `Int` or unsigned word is its exact decimal
 * token (JSON numbers would round beyond 2^53), a non-finite or negative-zero float is the
 * `{"number": ...}` object `encodeNumber` defines, and a callable is the string `"<function>"`.
 * It is not the REPL display, which `formatReplValue` owns.
 */
export function formatWasmDocumentValue(value: WasmValue): string {
    if (value === null) return 'null';
    switch (typeof value) {
        case 'bigint':
            return value.toString();
        case 'number':
            return JSON.stringify(encodeNumber(value));
        case 'boolean':
            return String(value);
        case 'string':
            return JSON.stringify(value);
    }
    if (Array.isArray(value)) return `[${value.map(formatWasmDocumentValue).join(',')}]`;
    if (value.kind === 'function') return '"<function>"';
    return `{"kind":"variant","name":${JSON.stringify(value.name)},"items":[${value.items
        .map(formatWasmDocumentValue)
        .join(',')}]}`;
}
