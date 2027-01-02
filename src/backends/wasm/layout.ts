import type { ConcreteLayout } from '@/src/concrete-ir/concrete-ir.ts';
import { ins, type Instruction as I, type ValueType } from './syntax.ts';

/** Arena allocations keep an eight-byte header and align every value to eight bytes. */
export const wasmHeapAlignment = 8;
export const wasmRecordSize = (bytes: number): number =>
    Math.max(wasmHeapAlignment, Math.ceil(bytes / wasmHeapAlignment) * wasmHeapAlignment);

/** A scalar value box in the arena is always eight bytes; typed accesses use its low bytes. */
export const wasmScalarSize = 8;

/** The six-word lens descriptor layout. */
export const lensDescriptor = {
    size: 24,
    fields: {
        kind: 0,
        target: 4,
        index: 8,
        callback: 12,
        context: 16,
        done: 20,
    },
} as const;

/** Allocator header bytes before a boxed pointer: union marker at -8, disposer slot at -4. */
export const wasmHeaderBytes = 8;

/** Runtime box headers. */
export const unionBox = { tag: 0, payload: 4, size: 8 } as const;
export const vectorBox = { data: 0, length: 4, capacity: 8, size: 12 } as const;
export const stringBox = { bytes: 0, length: 4, size: 8 } as const;
/** A `StringBuilder`: a buffer with room for `capacity` bytes, of which `length` are its text. */
export const builderBox = { data: 0, length: 4, capacity: 8, size: 16 } as const;
export const tableBox = { data: 0, capacity: 4, count: 8, size: 16 } as const;

export type LayoutLookup = (id: string) => ConcreteLayout | undefined;

/** The typed shape of one fixed scalar layout. */
export type ScalarAccess = {
    readonly layout: string;
    readonly kind: string;
    readonly type: ValueType;
    readonly loadOp: string;
    readonly storeOp: string;
    readonly size: number;
    readonly align: number;
};

type ScalarShape = Omit<ScalarAccess, 'layout' | 'kind'>;

const scalarShapes: Record<string, ScalarShape> = {
    u8: { type: 'i32', loadOp: 'i32.load8_u', storeOp: 'i32.store8', size: 1, align: 1 },
    bool: { type: 'i32', loadOp: 'i32.load', storeOp: 'i32.store', size: 4, align: 4 },
    u32: { type: 'i32', loadOp: 'i32.load', storeOp: 'i32.store', size: 4, align: 4 },
    char: { type: 'i32', loadOp: 'i32.load', storeOp: 'i32.store', size: 4, align: 4 },
    i64: { type: 'i64', loadOp: 'i64.load', storeOp: 'i64.store', size: 8, align: 8 },
    u64: { type: 'i64', loadOp: 'i64.load', storeOp: 'i64.store', size: 8, align: 8 },
    f64: { type: 'f64', loadOp: 'f64.load', storeOp: 'f64.store', size: 8, align: 8 },
};

/** The scalar access kind of a concrete scalar layout kind, if it is one. */
export function scalarAccess(layoutId: string, kind: string): ScalarAccess | undefined {
    const shape = scalarShapes[kind];
    return shape ? { layout: layoutId, kind, ...shape } : undefined;
}

export function scalarAccessOf(layout: ConcreteLayout): ScalarAccess | undefined {
    return scalarAccess(layout.id, layout.kind);
}

/** One physical field access in a record, union box, vector header, string header or lens. */
export type InlineField = {
    readonly access: 'inline';
    readonly offset: number;
} & ScalarAccess;

export type FieldAccess =
    | {
          readonly access: 'reference';
          readonly layout: string;
          readonly offset: number;
          readonly size: 4;
          readonly align: 4;
      }
    | InlineField;

export const referenceField = (layout: string, offset: number): FieldAccess => ({
    access: 'reference',
    layout,
    offset,
    size: 4,
    align: 4,
});

export const inlineField = (scalar: ScalarAccess, offset: number): InlineField => ({
    access: 'inline',
    ...scalar,
    offset,
});

const alignTo = (offset: number, align: number): number => Math.ceil(offset / align) * align;

export type WasmLayout = {
    readonly kind: ConcreteLayout['kind'] | 'lens';
    readonly size: number;
    readonly alignment: 8;
    readonly offsets: number[];
    readonly fields: readonly FieldAccess[];
};

/**
 * The physical wasm32 layout of one concrete layout.
 *
 * A record stores each fixed scalar field inline at natural alignment, unless `words` says that
 * it is read or written without its layout (see `word-records.ts`). Reference fields (strings,
 * vectors, records, unions, closures, units, code table indices and pointers) remain four-byte
 * references. Record bodies are rounded to eight bytes. Union boxes keep [tag, payload reference];
 * string headers keep [pointer, count]; vector headers keep [data, length, capacity]; lens
 * descriptors keep their six words. Scalar values themselves are eight-byte boxes.
 */
export function wasmLayout(
    layout: ConcreteLayout,
    lookup: LayoutLookup,
    /** Keep every field a reference, for a record that `word-records.ts` names. */
    words = false,
): WasmLayout {
    const lens = layout.origin.kind === 'lens';
    if (lens) {
        const offsets = Object.values(lensDescriptor.fields);
        return {
            kind: 'lens',
            size: lensDescriptor.size,
            alignment: 8,
            offsets,
            fields: offsets.map((offset) => referenceField('', offset)),
        };
    }
    if (layout.kind === 'record') {
        let offset = 0;
        const fields: FieldAccess[] = [];
        for (const field of layout.fields) {
            const child =
                'layout' in field && field.layout !== undefined ? lookup(field.layout) : undefined;
            const scalar =
                !words && field.kind === 'value' && child ? scalarAccessOf(child) : undefined;
            if (scalar) {
                offset = alignTo(offset, scalar.align);
                fields.push(inlineField(scalar, offset));
                offset += scalar.size;
            } else {
                offset = alignTo(offset, 4);
                const childLayout =
                    'layout' in field && field.layout !== undefined ? field.layout : '';
                fields.push(referenceField(childLayout, offset));
                offset += 4;
            }
        }
        return {
            kind: 'record',
            size: wasmRecordSize(offset),
            alignment: 8,
            offsets: fields.map((field) => field.offset),
            fields,
        };
    }
    if (layout.kind === 'union' || layout.kind === 'vector' || layout.kind === 'string') {
        const first =
            layout.kind === 'union'
                ? unionBox.tag
                : layout.kind === 'vector'
                  ? vectorBox.data
                  : stringBox.bytes;
        const second =
            layout.kind === 'union'
                ? unionBox.payload
                : layout.kind === 'vector'
                  ? vectorBox.length
                  : stringBox.length;
        const fields = [referenceField(layout.id, first), referenceField(layout.id, second)];
        if (layout.kind === 'vector') fields.push(referenceField(layout.id, vectorBox.capacity));
        return {
            kind: layout.kind,
            size: wasmRecordSize(Math.max(unionBox.size, vectorBox.size, stringBox.size)),
            alignment: 8,
            offsets: fields.map((field) => field.offset),
            fields,
        };
    }
    if (layout.kind === 'map' || layout.kind === 'set') {
        const offsets = [tableBox.data, tableBox.capacity, tableBox.count];
        return {
            kind: layout.kind,
            size: tableBox.size,
            alignment: 8,
            offsets,
            fields: offsets.map((offset) => referenceField(layout.id, offset)),
        };
    }
    if (layout.kind === 'string_builder') {
        const offsets = [builderBox.data, builderBox.length, builderBox.capacity];
        return {
            kind: layout.kind,
            size: builderBox.size,
            alignment: 8,
            offsets,
            fields: offsets.map((offset) => referenceField(layout.id, offset)),
        };
    }
    return { kind: layout.kind, size: wasmScalarSize, alignment: 8, offsets: [], fields: [] };
}

/** The low-level access-code used in projection and inline-field lens descriptors. */
export const fieldAccessCode = (field: FieldAccess): number => {
    if (field.access === 'reference') return 0;
    switch (field.loadOp) {
        case 'i32.load':
            return 1;
        case 'i32.load8_u':
            return 2;
        case 'i64.load':
            return 3;
        case 'f64.load':
            return 4;
        default:
            return 0;
    }
};

/** Context word of a projection lens: field byte offset and access code. */
export const projectionContext = (field: FieldAccess): number =>
    (field.offset << 3) | fieldAccessCode(field);

/**
 * Context word of a slot projection (kind 6) that steps into a union case. The runtime picks the
 * address: the payload of a union box, or else part `n` of the parts that a tuple or constructor
 * lens reads, which are already the payload. Its access code is one that no field has.
 */
export const unionStepContext = 7;

/** Context word of a kind-zero lens: typed inline access code (zero for a word reference). */
export const cellContext = (field: FieldAccess): number => fieldAccessCode(field);

/** Load one physical field from its base address. */
export const loadField = (field: FieldAccess, base: I, extraOffset = 0): I =>
    field.access === 'inline'
        ? ins(field.loadOp, [base], field.offset + extraOffset)
        : ins('i32.load', [base], field.offset + extraOffset);

/** Store one physical field at its base address. */
export const storeField = (field: FieldAccess, base: I, value: I): I =>
    field.access === 'inline'
        ? ins(field.storeOp, [base, value], field.offset)
        : ins('i32.store', [base, value], field.offset);

/** Address of one physical field (used for mutable inline field lenses). */
export const fieldAddress = (field: FieldAccess, base: I): I =>
    field.offset === 0 ? base : ins('i32.add', [base, ins('i32.const', [], field.offset)]);
