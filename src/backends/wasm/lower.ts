import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { boxParamsOfBoxedCalls, selectStoragePlans } from './lower/access.ts';
import { classifyDirectCodes } from './lower/direct-abi.ts';
import { addEntries } from './lower/entries.ts';
import { addCode, addWrappers } from './lower/functions.ts';
import { checkOptions, finishModule, startModule, type WasmOptions } from './lower/module.ts';
import type { WasmModule } from './syntax.ts';

/**
 * Direct concrete-IR lowering. Values use an execution-scoped, boxed wasm32 representation.
 * All computation and control flow execute in Wasm; the host prints results and quotes text.
 */
export function lowerWasm(program: ConcreteProgram, options: WasmOptions = {}): WasmModule {
    const maxPages = checkOptions(program, options);
    const low = startModule(program, options, maxPages);
    const boxed = new Set<string>();
    do {
        classifyDirectCodes(low, boxed);
        selectStoragePlans(low);
    } while (boxParamsOfBoxedCalls(low, boxed));
    addCode(low);
    addWrappers(low);
    addEntries(low);
    return finishModule(low);
}
