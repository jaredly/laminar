import { refuseLoops, targetNames } from '@/src/backend/loops.ts';
import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { selectStoragePlans } from './lower/access.ts';
import { addEntries } from './lower/entries.ts';
import { addCode, addWrappers } from './lower/functions.ts';
import { checkOptions, finishModule, startModule, type WasmOptions } from './lower/module.ts';
import type { WasmModule } from './syntax.ts';

/**
 * Direct concrete-IR lowering. Values use an execution-scoped, boxed wasm32 representation.
 * All computation and control flow execute in Wasm; the host only formats scalar output.
 */
export function lowerWasm(program: ConcreteProgram, options: WasmOptions = {}): WasmModule {
    refuseLoops(program.semantic.program.units, targetNames.wasm);
    const maxPages = checkOptions(program, options);
    const low = startModule(program, options, maxPages);
    selectStoragePlans(low);
    addCode(low);
    addWrappers(low);
    addEntries(low);
    return finishModule(low);
}
