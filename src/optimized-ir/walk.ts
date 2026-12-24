import {
    nestedBlocks,
    type TypedProgram,
    type IRBlock,
    type IRUnit,
    type Instruction,
} from '../typed-ir/typed-ir.ts';
import { isInterned } from '../core/intern.ts';

/** Semantic order, including cleanup/handler bodies; functions are separate roots.
 * Captures, arm setup/restoration, loans and unwind edges live in the full node index. */
export function walkProgram(
    body: TypedProgram,
    visit: (instruction: Instruction, block: IRBlock, unit: IRUnit) => void,
): void {
    for (const unit of body.units) {
        const walk = (block: IRBlock) => {
            for (const instruction of block.instructions) {
                visit(instruction, block, unit);
                nestedBlocks(instruction).forEach(walk);
            }
        };
        walk(unit.entry);
        unit.functions.forEach((fn) => walk(fn.body));
    }
}

/** Canonical property order, preserving semantic array order and shared identities.
 * Typed IR is a serializable DTO. Reject mutable collection/prototype extensions
 * rather than claiming Object.freeze(Map/Set/Date) makes them immutable. */
export function graphNodes(
    value: object,
    /** What to leave out, with all it holds. */
    skip: (node: object) => boolean = () => false,
): object[] {
    const nodes: object[] = [];
    const seen = new Set<object>();
    const visit = (value: unknown) => {
        if (!value || typeof value !== 'object' || seen.has(value) || skip(value)) return;
        const prototype = Object.getPrototypeOf(value);
        if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null)
            throw new Error('Optimized IR requires plain DTO objects and arrays');
        seen.add(value);
        nodes.push(value);
        const keys = Object.keys(value);
        if (!Array.isArray(value)) keys.sort();
        for (const key of keys) visit((value as Record<string, unknown>)[key]);
    };
    visit(value);
    return nodes;
}

/**
 * Freeze everything reachable from `value` that is not frozen yet, not looking inside what is:
 * a frozen object here is a unit the optimizer made, which was frozen whole.
 */
export function freezeFresh<T>(value: T): T {
    const visit = (node: unknown): void => {
        if (!node || typeof node !== 'object' || Object.isFrozen(node)) return;
        Object.freeze(node);
        for (const child of Object.values(node)) visit(child);
    };
    visit(value);
    return value;
}

/**
 * A mutable copy of plain data, in one walk, keeping which objects are the same one. It rejects
 * what `graphNodes` rejects, where `structuredClone` would silently drop a custom prototype.
 * An interned type is not copied: it is frozen, and a pass replaces a type rather than edit it.
 */
export function clonePlain<T>(value: T): T {
    const copies = new Map<object, object>();
    const copy = (node: unknown): unknown => {
        if (typeof node === 'function' || typeof node === 'symbol')
            throw new Error('Optimized IR requires plain DTO objects and arrays');
        if (!node || typeof node !== 'object') return node;
        const known = copies.get(node);
        if (known) return known;
        if (isInterned(node)) return node;
        if (Array.isArray(node)) {
            const items: unknown[] = new Array(node.length);
            copies.set(node, items);
            for (let i = 0; i < node.length; i++) items[i] = copy(node[i]);
            return items;
        }
        const prototype = Object.getPrototypeOf(node);
        if (prototype !== Object.prototype && prototype !== null)
            throw new Error('Optimized IR requires plain DTO objects and arrays');
        const fields: Record<string, unknown> = {};
        copies.set(node, fields);
        for (const key of Object.keys(node))
            fields[key] = copy((node as Record<string, unknown>)[key]);
        return fields;
    };
    return copy(value) as T;
}
