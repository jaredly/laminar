import { maxCollectionBytes } from '@/src/resource-limits.ts';
import { ins, i32, type Instruction as I, type ValueType } from '../syntax.ts';
import { element, layout, scalarKind, type WasmLowering } from './module.ts';

/**
 * Private element storage for a vector layout.
 *
 * A storage plan describes one closed family of producers and consumers for a concrete element
 * layout. It is keyed by the element layout id and its origin (not by byte size): an Int pair
 * and two unrelated `i64` fields are different plans even when both occupy 16 bytes. A plan
 * stores elements inline in the vector buffer, using natural alignment and typed loads and
 * stores. Every field of an eligible plan is a plain scalar, so values need no disposal and
 * may be copied as contiguous bytes.
 *
 * Only vectors of a planned element layout use this storage. Standalone values of the same
 * layout (records, scalars) keep the boxed representation; converting between the two is an
 * explicit materialization at the consuming edge.
 */
export type StorageField = {
    /** Concrete layout of the field (for a scalar plan, the element layout itself). */
    readonly layout: string;
    /** Concrete scalar kind (`i64`, `u8`, `f64`, ...). */
    readonly kind: string;
    /** Wasm value type used by the typed load and store. */
    readonly type: ValueType;
    readonly loadOp: string;
    readonly storeOp: string;
    /** Byte offset from the element start. */
    readonly offset: number;
    /** Width in bytes. */
    readonly size: number;
    readonly align: number;
};

export type StoragePlan = {
    readonly layout: string;
    /** The layout's physical key, which includes its target and origin. */
    readonly key: string;
    readonly kind: 'scalar' | 'record';
    /** Bytes per element in a vector buffer. */
    readonly stride: number;
    readonly align: number;
    readonly fields: readonly StorageField[];
    /** Plain scalar fields need no logical disposal. */
    readonly dispose: false;
};

const scalarField = (
    low: WasmLowering,
    layoutId: string,
): Omit<StorageField, 'offset'> | undefined => {
    const kind = scalarKind(low, layoutId);
    if (!kind) return undefined;
    switch (kind) {
        case 'u8':
            return {
                layout: layoutId,
                kind,
                type: 'i32',
                loadOp: 'i32.load8_u',
                storeOp: 'i32.store8',
                size: 1,
                align: 1,
            };
        case 'bool':
        case 'u32':
        case 'char':
            return {
                layout: layoutId,
                kind,
                type: 'i32',
                loadOp: 'i32.load',
                storeOp: 'i32.store',
                size: 4,
                align: 4,
            };
        case 'i64':
        case 'u64':
            return {
                layout: layoutId,
                kind,
                type: 'i64',
                loadOp: 'i64.load',
                storeOp: 'i64.store',
                size: 8,
                align: 8,
            };
        case 'f64':
            return {
                layout: layoutId,
                kind,
                type: 'f64',
                loadOp: 'f64.load',
                storeOp: 'f64.store',
                size: 8,
                align: 8,
            };
        default:
            return undefined;
    }
};

/**
 * The inline storage plan for one element layout, if it is a plain-value family: a fixed scalar,
 * or a record of fixed scalars (including the sort pair and the AVL node). Recursive data,
 * closures, strings, vectors, unions and records containing owning handles return undefined.
 */
export function baseElementPlan(low: WasmLowering, layoutId: string): StoragePlan | undefined {
    const l = layout(low, layoutId);
    const scalar = scalarField(low, layoutId);
    if (scalar) {
        const stride = Math.max(scalar.size, scalar.align);
        return {
            layout: layoutId,
            key: l.key,
            kind: 'scalar',
            stride,
            align: scalar.align,
            fields: [{ ...scalar, offset: 0 }],
            dispose: false,
        };
    }
    if (l.kind !== 'record') return undefined;
    if (l.origin.kind !== 'data' && l.origin.kind !== 'aggregate') return undefined;
    if (l.fields.some((field) => field.kind !== 'value')) return undefined;
    let offset = 0,
        align = 1;
    const fields: StorageField[] = [];
    for (const field of l.fields) {
        if (field.kind !== 'value') return undefined;
        const storage = scalarField(low, field.layout);
        if (!storage) return undefined;
        offset = Math.ceil(offset / storage.align) * storage.align;
        fields.push({ ...storage, offset });
        offset += storage.size;
        align = Math.max(align, storage.align);
    }
    if (!fields.length) return undefined;
    const stride = Math.ceil(offset / align) * align;
    return {
        layout: layoutId,
        key: l.key,
        kind: 'record',
        stride,
        align,
        fields,
        dispose: false,
    };
}

/** Every candidate element layout that appears in a vector layout of the program. */
export function baseElementPlans(low: WasmLowering): Map<string, StoragePlan> {
    const plans = new Map<string, StoragePlan>();
    for (const l of low.program.layouts) {
        if (l.kind !== 'vector') continue;
        const elementLayout = element(low, l.id);
        if (plans.has(elementLayout)) continue;
        const plan = baseElementPlan(low, elementLayout);
        if (plan) plans.set(elementLayout, plan);
    }
    return plans;
}

/** The selected storage plan for an element layout, after whole-program closure analysis. */
export function planForElement(low: WasmLowering, layoutId: string): StoragePlan | undefined {
    return low.storagePlans.get(layoutId);
}

/** The storage plan of a vector layout's elements, if the layout is specialized. */
export function vectorPlan(low: WasmLowering, vectorLayoutId: string): StoragePlan | undefined {
    if (layout(low, vectorLayoutId).kind !== 'vector') return undefined;
    return planForElement(low, element(low, vectorLayoutId));
}

/** The fields a static logical path selects in an inline element, or undefined if it leaves the plan. */
export function planFieldPath(
    plan: StoragePlan,
    path: readonly unknown[],
): { readonly field: StorageField; readonly index: number } | undefined {
    if (plan.kind === 'scalar')
        return path.length === 0 ? { field: plan.fields[0]!, index: 0 } : undefined;
    if (path.length !== 1) return undefined;
    const n = Number(path[0]);
    if (!Number.isInteger(n) || n < 0 || n >= plan.fields.length) return undefined;
    return { field: plan.fields[n]!, index: n };
}

/** A typed load of a storage field at an address. */
export const loadStorageField = (field: StorageField, address: I, extraOffset = 0): I =>
    ins(field.loadOp, [address], field.offset + extraOffset);

/** A typed store of a storage field at an address. */
export const storeStorageField = (field: StorageField, address: I, value: I): I =>
    ins(field.storeOp, [address, value], field.offset);

/** Bytes for `count` elements, rejecting lengths whose byte count cannot fit wasm32 memory. */
export const elementBytes = (count: I, stride: number): I =>
    stride === 1 ? count : ins('i32.mul', [count, i32(stride)]);

/**
 * The largest element count whose bytes fit the language collection byte budget. Keeping the
 * language's length limit (the element count) and checking this before multiplying by stride
 * prevents wasm32 address overflow and preserves the ResourceLimit boundary.
 */
export const maxPlanLength = (stride: number): number => Math.floor(maxCollectionBytes / stride);
