import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { lowerWasm } from './lower.ts';
import type { WasmOptions } from './lower/module.ts';
import { encodeWasm } from './encode.ts';
import type { WasmModule } from './syntax.ts';
export { lowerWasm, encodeWasm };
export type WasmEmitOptions = WasmOptions & {
    /**
     * Observe the lowered module between lowering and binary encoding, for diagnostic views.
     * It must not retain or mutate the module; emission is unaffected by it.
     */
    onLowered?: (module: WasmModule) => void;
};
export function emitWasm(
    program: ConcreteProgram,
    options: WasmEmitOptions = {},
): Uint8Array<ArrayBuffer> {
    const { onLowered, ...lowering } = options;
    const module = lowerWasm(program, lowering);
    onLowered?.(module);
    return encodeWasm(module);
}
