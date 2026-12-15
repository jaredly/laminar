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
import { directWasmMaxMemoryPages, directWasmTarget } from './backends.ts';

/**
 * How the entry reports its outcome. A `status` entry is a platform program's final `Int`,
 * returned as the process-style exit status. A `value` entry is a standalone expression whose
 * result uses the emitter's result protocol.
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

/** The message for a program whose hosted operations have no direct Wasm adapter. */
export const hostedWasmMessage = (platform: string) =>
    `Direct Wasm cannot run the \`${platform}\` platform: its hosted operations need a browser-safe adapter that the playground does not provide yet. Choose Reference or Compiled TypeScript to run it.`;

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
        onOptimized: options.onOptimized,
        onConcrete: options.onConcrete,
        onLowered: options.onLowered,
    });
}
