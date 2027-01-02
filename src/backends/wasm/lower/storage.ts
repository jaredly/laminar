import type { ConcreteLayout } from '@/src/concrete-ir/concrete-ir.ts';
import { maxCollectionBytes } from '@/src/resource-limits.ts';
import {
    inlineField,
    loadField,
    scalarAccessOf,
    storeField,
    wasmLayout,
    type InlineField,
} from '../layout.ts';
import { ins, i32, type Instruction as I } from '../syntax.ts';
import { element, layout, type WasmLowering } from './module.ts';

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
export type StorageField = InlineField;

export type StoragePlan = {
    readonly layout: string;
    /** The layout's physical key, which includes its target and origin. */
    readonly key: string;
    readonly kind: 'scalar' | 'record';
    /**
     * For a nominal record's one-case union, the concrete record layout whose scalar fields are
     * stored inline. Its tag is implicit in the element type and its payload pointer is omitted.
     */
    readonly body?: string;
    /** Bytes per element in a vector buffer. */
    readonly stride: number;
    readonly align: number;
    readonly fields: readonly StorageField[];
    /** Plain scalar fields need no logical disposal. */
    readonly dispose: false;
};

/** The concrete record layout whose fields a record plan stores inline. */
export const planRecordLayout = (plan: StoragePlan): string => plan.body ?? plan.layout;

/** The nominal record body of a one-case union layout, when it is a plain record layout. */
function nominalBodyLayout(low: WasmLowering, l: ConcreteLayout): string | undefined {
    if (l.kind !== 'union' || l.origin.kind !== 'data' || l.origin.type.tag !== 'con')
        return undefined;
    if (l.fields.length !== 1) return undefined;
    const only = l.fields[0];
    if (!only || only.kind !== 'value' || only.name !== l.origin.type.name) return undefined;
    const body = only.layout;
    const record = low.layouts.get(body);
    if (!record || record.kind !== 'record') return undefined;
    if (record.origin.kind !== 'data' && record.origin.kind !== 'aggregate') return undefined;
    if (!record.fields.length || record.fields.some((field) => field.kind !== 'value'))
        return undefined;
    return body;
}

function plainRecordPlan(
    low: WasmLowering,
    layoutId: string,
    key: string,
    bodyId: string,
): StoragePlan | undefined {
    const body = layout(low, bodyId);
    const physical = wasmLayout(
        body,
        (child) => low.layouts.get(child),
        low.wordRecords.has(bodyId),
    );
    if (!physical.fields.length || physical.fields.some((field) => field.access !== 'inline'))
        return undefined;
    const fields = physical.fields as readonly StorageField[];
    const align = fields.reduce((most, field) => Math.max(most, field.align), 1);
    const end = fields.reduce((last, field) => Math.max(last, field.offset + field.size), 0);
    const stride = Math.ceil(end / align) * align;
    return {
        layout: layoutId,
        key,
        ...(bodyId === layoutId ? {} : { body: bodyId }),
        kind: 'record',
        stride,
        align,
        fields,
        dispose: false,
    };
}

/**
 * The inline storage plan for one element layout, if it is a plain-value family: a fixed scalar,
 * or a record of fixed scalars (including the sort pair and the AVL node). Recursive data,
 * closures, strings, vectors, unions and records containing owning handles return undefined.
 * Field offsets, sizes and typed access kinds come from `layout.ts`.
 */
export function baseElementPlan(low: WasmLowering, layoutId: string): StoragePlan | undefined {
    const l = layout(low, layoutId);
    const scalar = scalarAccessOf(l);
    if (scalar) {
        const stride = Math.max(scalar.size, scalar.align);
        return {
            layout: layoutId,
            key: l.key,
            kind: 'scalar',
            stride,
            align: scalar.align,
            fields: [inlineField(scalar, 0)],
            dispose: false,
        };
    }
    if (l.kind === 'record') {
        if (l.origin.kind !== 'data' && l.origin.kind !== 'aggregate') return undefined;
        if (l.fields.some((field) => field.kind !== 'value')) return undefined;
        return plainRecordPlan(low, layoutId, l.key, layoutId);
    }
    const body = nominalBodyLayout(low, l);
    return body === undefined ? undefined : plainRecordPlan(low, layoutId, l.key, body);
}

/** The selected record plan whose inline fields match a concrete record layout. */
export function inlineRecordPlanForLayout(
    low: WasmLowering,
    layoutId: string,
): StoragePlan | undefined {
    const direct = planForElement(low, layoutId);
    if (direct?.kind === 'record') return direct;
    for (const plan of low.storagePlans.values())
        if (plan.kind === 'record' && plan.body === layoutId) return plan;
    return undefined;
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
    let fields = path;
    if (plan.body !== undefined) {
        if (path.length !== 2 || Number(path[0]) !== 0) return undefined;
        fields = path.slice(1);
    } else if (path.length !== 1) return undefined;
    const n = Number(fields[0]);
    if (!Number.isInteger(n) || n < 0 || n >= plan.fields.length) return undefined;
    return { field: plan.fields[n]!, index: n };
}

/** A typed load of a storage field at an address. */
export const loadStorageField = (field: StorageField, address: I, extraOffset = 0): I =>
    loadField(field, address, extraOffset);

/** A typed store of a storage field at an address. */
export const storeStorageField = (field: StorageField, address: I, value: I): I =>
    storeField(field, address, value);

/** Bytes for `count` elements, rejecting lengths whose byte count cannot fit wasm32 memory. */
export const elementBytes = (count: I, stride: number): I =>
    stride === 1 ? count : ins('i32.mul', [count, i32(stride)]);

/**
 * The largest element count whose bytes fit the language collection byte budget. Keeping the
 * language's length limit (the element count) and checking this before multiplying by stride
 * prevents wasm32 address overflow and preserves the ResourceLimit boundary.
 */
export const maxPlanLength = (stride: number): number => Math.floor(maxCollectionBytes / stride);
