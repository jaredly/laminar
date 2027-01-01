import type { Instruction as I, WasmModule } from '../syntax.ts';

/**
 * Drops functions that no exported entry, start function or reachable indirect table use can
 * reach. Direct-call lowering and inlined readers leave most wrappers, and some generated code,
 * without callers; pruning them happens after lowering so it sees those eliminated calls.
 *
 * Roots are the functions named by module exports (including generated loaders' entry thunks,
 * `reset` and `allocate`, and standalone `main`), the start function, and any table slot named by
 * a reachable tagged `tableTarget` constant (closures, disposers, restoration callbacks, header
 * table slots). Table entries are compacted in their original relative order and tagged slots
 * are rewritten; slot zero is still reserved by the encoder. Static bytes that no kept function
 * has the address of are dropped. Functions, signatures and names stay deterministic.
 */
export type PruneResult = {
    readonly removed: readonly string[];
    readonly reachable: ReadonlySet<string>;
    /** The kept table entries in their deterministic (original relative) order. */
    readonly table: readonly string[];
    /** Old table name to new one-based slot index. */
    readonly tableSlots: ReadonlyMap<string, number>;
};

type Refs = {
    readonly calls: Set<string>;
    readonly tableTargets: Set<string>;
    readonly data: Set<number>;
};

const collectRefs = (instructions: readonly I[], out: Refs): void => {
    for (const i of instructions) {
        if (i.op === 'call' && typeof i.immediate === 'string') out.calls.add(i.immediate);
        if (i.tableTarget !== undefined) out.tableTargets.add(i.tableTarget);
        if (i.dataAddress) out.data.add(Number(i.immediate));
        collectRefs(i.args, out);
        if (i.then) collectRefs(i.then, out);
        if (i.else) collectRefs(i.else, out);
    }
};

const references = (module: WasmModule): Map<string, Refs> => {
    const map = new Map<string, Refs>();
    for (const fn of module.functions) {
        const refs: Refs = { calls: new Set(), tableTargets: new Set(), data: new Set() };
        collectRefs(fn.body, refs);
        map.set(fn.name, refs);
    }
    return map;
};

/** Rewrites tagged table slot constants in place and drops unreachable functions and slots. */
export function pruneUnreachable(module: WasmModule): PruneResult {
    const refs = references(module);
    const byName = new Map(module.functions.map((fn) => [fn.name, fn]));
    const roots = new Set<string>();
    for (const e of module.exports)
        if (e.kind === 'function' && byName.has(e.value)) roots.add(e.value);
    if (module.start !== undefined && byName.has(module.start)) roots.add(module.start);

    const reachable = new Set<string>();
    const tableNeeded = new Set<string>();
    const queue = [...roots];
    while (queue.length) {
        const name = queue.pop()!;
        if (reachable.has(name) || !byName.has(name)) continue;
        reachable.add(name);
        const one = refs.get(name)!;
        for (const called of one.calls)
            if (byName.has(called) && !reachable.has(called)) queue.push(called);
        for (const target of one.tableTargets) {
            tableNeeded.add(target);
            if (!byName.has(target)) throw Error(`Table slot names unknown function ${target}`);
            if (!reachable.has(target)) queue.push(target);
        }
    }

    // Keep referenced slots in their original relative order; null slot zero is the encoder's.
    const table = module.table.filter((name) => tableNeeded.has(name));
    const tableSlots = new Map(table.map((name, n) => [name, n + 1]));
    const rewrite = (instructions: readonly I[]): void => {
        for (const i of instructions) {
            if (i.tableTarget !== undefined) {
                const slot = tableSlots.get(i.tableTarget);
                if (slot === undefined) throw Error(`Missing table slot for ${i.tableTarget}`);
                i.immediate = slot;
            }
            rewrite(i.args);
            if (i.then) rewrite(i.then);
            if (i.else) rewrite(i.else);
        }
    };
    const kept = module.functions.filter((fn) => reachable.has(fn.name));
    for (const fn of kept) rewrite(fn.body);
    const removed = module.functions.filter((fn) => !reachable.has(fn.name)).map((fn) => fn.name);
    module.functions = kept;
    // A segment keeps its address, so what is dropped leaves a gap in memory but no bytes here.
    const data = new Set(kept.flatMap((fn) => [...refs.get(fn.name)!.data]));
    module.data = module.data.filter((segment) => data.has(segment.offset));
    module.table = table;
    return { removed, reachable, table, tableSlots };
}
