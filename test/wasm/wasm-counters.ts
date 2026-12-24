/**
 * Shared test-only counter instrumentation for folded Wasm modules. Counters live on a copy of
 * a lowered module, never on a production module or host.
 */
import {
    i32,
    iff,
    ins,
    type Instruction as I,
    type WasmModule,
} from '@/src/backends/wasm/syntax.ts';

/** Increment a mutable i32 counter global by one. */
export const incrementCounterStatement = (counter: string): I =>
    ins('global.set', [ins('i32.add', [ins('global.get', [], counter), i32(1)])], counter);

/**
 * Mark overflow when a non-negative i32 counter crossed the signed boundary. Test counters stay
 * below 2^31; a negative value therefore means the counter wrapped and cannot be trusted.
 */
export const overflowCheckStatement = (counter: string, overflow: string): I =>
    iff(ins('i32.lt_s', [ins('global.get', [], counter), i32(0)]), [
        ins('global.set', [i32(1)], overflow),
    ]);

/** Add a mutable i32 counter global and export it under its own name. */
export function addCounterGlobal(module: WasmModule, name: string, initial = 0): void {
    module.globals.push({ name, value: initial, mutable: true });
    module.exports.push({ name, kind: 'global', value: name });
}

/** Count every call to `fnName`, including recursive entries and entries from other functions. */
export function instrumentFunctionEntry(
    module: WasmModule,
    fnName: string,
    counter: string,
    overflow?: string,
    optional = false,
): void {
    const fn = module.functions.find((candidate) => candidate.name === fnName);
    if (!fn) {
        if (optional) return;
        throw Error(`Missing runtime function ${fnName}`);
    }
    fn.body.unshift(
        incrementCounterStatement(counter),
        ...(overflow ? [overflowCheckStatement(counter, overflow)] : []),
    );
}
