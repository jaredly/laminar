import type { ConcreteProgram } from '../../concrete-ir/concrete-ir.ts';
import { lowerWasm, type WasmOptions } from './lower.ts';
import { encodeWasm } from './encode.ts';
export { lowerWasm, encodeWasm };
export function emitWasm(
    program: ConcreteProgram,
    options: WasmOptions = {},
): Uint8Array<ArrayBuffer> {
    return encodeWasm(lowerWasm(program, options));
}
