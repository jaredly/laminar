/** A folded core instruction tree, shared by binary and WAT emission. */
export type ValueType = 'i32' | 'i64' | 'f64';
export type Instruction = {
    op: string;
    args: Instruction[];
    immediate?: string | number | bigint;
    then?: Instruction[];
    else?: Instruction[];
    /**
     * On an `i32.const` holding a funcref table slot, the table function's name. Pruning compacts
     * the table and rewrites these slots; plain constants without it are never treated as slots.
     */
    tableTarget?: string;
    /** On an `i32.const`: it is the address of a data segment. Pruning drops a segment without one. */
    dataAddress?: true;
};
export const ins = (
    op: string,
    args: Instruction[] = [],
    immediate?: Instruction['immediate'],
): Instruction => ({ op, args, immediate });
export const i32 = (n: number) => ins('i32.const', [], n);
export const i64 = (n: bigint) => ins('i64.const', [], n);
export const f64 = (n: number) => ins('f64.const', [], n);
export const get = (name: string) => ins('local.get', [], name);
export const set = (name: string, value: Instruction) => ins('local.set', [value], name);
export const call = (name: string, ...args: Instruction[]) => ins('call', args, name);
export const iff = (
    condition: Instruction,
    yes: Instruction[],
    no: Instruction[] = [],
): Instruction => ({ op: 'if', args: [condition], then: yes, else: no });
export type WasmFunction = {
    name: string;
    params: { name: string; type: ValueType }[];
    results: ValueType[];
    locals: { name: string; type: ValueType }[];
    body: Instruction[];
};
export type WasmModule = {
    imports: { module: string; name: string; params: ValueType[]; results: ValueType[] }[];
    functions: WasmFunction[];
    globals: { name: string; value: number; mutable: boolean }[];
    memory: { min: number; max: number };
    exports: { name: string; kind: 'function' | 'global' | 'memory'; value: string }[];
    /** A function of no arguments that runs when the module is instantiated. */
    start?: string;
    /** Slot zero is deliberately left null. */
    table: string[];
    data: { offset: number; bytes: Uint8Array }[];
    traps?: {
        code: string;
        message: string;
        source?: { file: string; span: { start: number; end: number } };
    }[];
};
export function func(name: string, count: number, results: ValueType[] = ['i32']): WasmFunction {
    return {
        name,
        params: Array.from({ length: count }, (_, n) => ({ name: `p${n}`, type: 'i32' })),
        results,
        locals: [],
        body: [],
    };
}
