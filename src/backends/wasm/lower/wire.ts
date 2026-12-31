import type { ConcreteABI, ConcreteWrapper } from '@/src/concrete-ir/concrete-ir.ts';
import { LM_WIRE_MAX_DEPTH } from '@/src/backend/boundary-wire.ts';
import { child, key } from '@/src/keys.ts';
import { maxCollectionBytes } from '@/src/resource-limits.ts';
import {
    HEADER_BYTES,
    HOST_IMPORT_NAME,
    MAX_BRIDGE_FRAME_BYTES,
    STATUS_DECLARED_ERROR,
    STATUS_OK,
    TRAP_WIRE_DEPTH,
    fixedWidth,
    type WasmWireRecord,
    type WasmWireUnion,
    type WasmWireValue,
} from '../bridge.ts';
import {
    call,
    func,
    get,
    i32,
    i64,
    iff,
    ins,
    set,
    type Instruction as I,
    type ValueType,
} from '../syntax.ts';
import { loadField, storeField, type FieldAccess } from '../layout.ts';
import { add, global, globalSet, load, op, ret, store, trap } from '../runtime.ts';
import { Builder, each, eachCons } from './builder.ts';
import {
    type BridgeHelpers,
    type WasmLowering,
    constructorTag,
    headerField,
    headerRecord,
    layout,
    listPairLayout,
    physicalFields,
    physicalLayout,
    scalarRead,
    tableIndex,
    tag,
    unit,
    unsupported,
} from './module.ts';
import {
    loadStorageField,
    planRecordLayout,
    storeStorageField,
    vectorPlan,
    type StoragePlan,
} from './storage.ts';
import { disposer } from './values.ts';

type VectorWire = Extract<WasmWireValue, { readonly tag: 'vector' }>;
type ScalarWire = Extract<WasmWireValue, { readonly tag: 'scalar' }>;

// ---- Private bridge (boundary mode) -------------------------------------------------------
// Every distinct wire type (structure plus concrete layout ids) gets a lazily generated trio
// of helpers `bridge_size_N`, `bridge_write_N` and `bridge_read_N`. The frame cursor and end
// live in two private mutable globals so the helpers recurse without multi-value returns.
// Encoding is size-then-write into one scratch frame; decoded values allocate in the normal arena.

/** A vector of zero-width elements is capped at this many elements (mirrors `bridge.ts`). */
const ZERO_WIDTH_ELEMENT_CAP = 2 ** 24;
const frameCap = i64(BigInt(MAX_BRIDGE_FRAME_BYTES));
const bridgeCursor = () => global('bridge_cursor');
const bridgeEnd = () => global('bridge_end');
const bridgeAdvance = (bytes: I) => globalSet('bridge_cursor', add(bridgeCursor(), bytes));
const u32Wide = (value: I): I => op('i64.extend_i32_u', value);

// Recursive nominals (`ref` wires) are named definitions: one helper trio per definition, called
// by every position of it with the level one deeper. The level is an argument (`p1` of the
// size and write helpers, `p0` of the read helper), never state, so nothing needs unwinding;
// a definition's helper traps 9 when the level passes the cap.
const resolveWire = (low: WasmLowering, wire: WasmWireValue): WasmWireValue =>
    wire.tag === 'ref'
        ? ((low.options.boundary?.definitions ?? [])[wire.id] ??
          unsupported(`Unknown wire definition ${wire.id}`))
        : wire;
const maxDepth = (low: WasmLowering): number => low.options.boundary?.maxDepth ?? LM_WIRE_MAX_DEPTH;
/** The level a helper of `wire` runs at when its caller is at `depth`. */
const nextDepth = (wire: WasmWireValue, depth: I): I =>
    wire.tag === 'ref' ? add(depth, i32(1)) : depth;
const requireWireDepth = (low: WasmLowering, b: Builder, wire: WasmWireValue, depth: I): void => {
    if (wire.tag === 'ref')
        b.emit(iff(op('i32.gt_u', depth, i32(maxDepth(low))), trap(TRAP_WIRE_DEPTH)));
};
const wireKey = (wire: WasmWireValue): string => {
    switch (wire.tag) {
        case 'scalar':
            return key('scalar', wire.scalar, wire.layout);
        case 'string':
            return key('string', wire.layout);
        case 'bytes':
            return key('bytes', wire.layout);
        case 'record':
            return key(
                'record',
                wire.nominal ?? null,
                wire.layout,
                ...wire.fields.map((field) =>
                    child(key('field', field.name, child(wireKey(field.type)))),
                ),
            );
        case 'union':
            return key(
                'union',
                wire.layout,
                ...wire.cases.map((entry) =>
                    child(
                        key(
                            'case',
                            entry.name,
                            entry.discriminator,
                            child(
                                key(
                                    'payload',
                                    ...entry.payload.map((payload) => child(wireKey(payload))),
                                ),
                            ),
                        ),
                    ),
                ),
            );
        case 'vector':
            return key('vector', wire.container, wire.layout, child(wireKey(wire.element)));
        case 'ref':
            return key('ref', wire.id);
    }
};
const bridgeHelpers = (low: WasmLowering, wire: WasmWireValue): BridgeHelpers => {
    const bridgeKey = wireKey(wire);
    let entry = low.bridges.get(bridgeKey);
    if (!entry) low.bridges.set(bridgeKey, (entry = { id: low.bridges.size }));
    return entry;
};

/** The smallest encoded width of one value; mirrors `minimumWidth` in `bridge.ts`. */
function bridgeMinWidth(
    low: WasmLowering,
    wire: WasmWireValue,
    open: readonly number[] = [],
): number {
    switch (wire.tag) {
        case 'scalar':
            return fixedWidth(wire)!;
        case 'string':
        case 'bytes':
        case 'vector':
            return 4;
        case 'record':
            return wire.fields.reduce(
                (sum, field) => sum + bridgeMinWidth(low, field.type, open),
                0,
            );
        case 'union':
            return Math.min(
                ...wire.cases.map(
                    (c) => 4 + c.payload.reduce((s, p) => s + bridgeMinWidth(low, p, open), 0),
                ),
            );
        case 'ref':
            // Mirrors `minimumWidth` in `bridge.ts`: nothing while its own definition is open.
            return open.includes(wire.id)
                ? 0
                : bridgeMinWidth(low, resolveWire(low, wire), [...open, wire.id]);
    }
}

/** Trap 7 unless `bytes` bytes remain between the cursor and the frame end. */
function requireBridgeBytes(b: Builder, bytes: I): void {
    b.emit(
        iff(
            op(
                'i32.or',
                op('i32.gt_u', bridgeCursor(), bridgeEnd()),
                op('i32.lt_u', op('i32.sub', bridgeEnd(), bridgeCursor()), bytes),
            ),
            trap(7),
        ),
    );
}

/**
 * The field tuple of a record value. A nominal record is a one-case union box `[tag, tuple]`
 * (its concrete constructor is `wire.nominal`); any other record is the tuple itself.
 */
const recordFields = (low: WasmLowering, wire: WasmWireRecord, p: I): I =>
    wire.nominal !== undefined ? loadField(headerField(low, wire.layout, 1), p) : p;

/** The physical payload layout of one union case, by its wire (reporting) name. */
const wireCaseLayout = (
    low: WasmLowering,
    wire: WasmWireUnion,
    name: string,
): string | undefined => {
    const l = low.layouts.get(wire.layout);
    if (!l || l.kind !== 'union') return undefined;
    const concrete = low.tagNames[constructorTag(low, name) - 1];
    const field = l.fields.find((f) => f.name === concrete);
    return field && 'layout' in field && field.layout ? field.layout : undefined;
};

/** The concrete record layout of a wire record (unwrapping a nominal one-case union). */
const wireRecordLayout = (low: WasmLowering, wire: WasmWireRecord): string => {
    if (wire.nominal !== undefined) {
        const l = low.layouts.get(wire.layout);
        if (l?.kind === 'union') {
            const only = l.fields[0];
            const inner =
                only && only.kind !== 'code' && only.kind !== 'tag' ? only.layout : undefined;
            if (inner) return inner;
        }
    }
    return wire.layout;
};

/** The private element plan of a wire position's concrete vector layout, if any. */
const wireVectorPlan = (low: WasmLowering, wire: WasmWireValue): StoragePlan | undefined =>
    wire.layout && low.layouts.has(wire.layout) ? vectorPlan(low, wire.layout) : undefined;

const wireScalarKind = (kind: string): string | undefined =>
    ({ int: 'i64', u64: 'u64', float: 'f64', bool: 'bool', u8: 'u8', u32: 'u32' })[kind];

const wireMatchesField = (low: WasmLowering, wire: WasmWireValue, field: FieldAccess): boolean => {
    if (wire.tag !== 'scalar' || field.access !== 'inline') return false;
    if (wireScalarKind(wire.scalar) !== field.kind) return false;
    if (!wire.layout || wire.layout === field.layout) return true;
    const concrete = low.layouts.get(wire.layout);
    return concrete !== undefined && concrete.key === low.layouts.get(field.layout)?.key;
};

/** Whether a wire element's bytes can be read/written directly from inline storage fields. */
const wireMatchesPlan = (low: WasmLowering, wire: WasmWireValue, plan: StoragePlan): boolean => {
    if (plan.kind === 'scalar') return wireMatchesField(low, wire, plan.fields[0]!);
    if (wire.tag !== 'record') return false;
    if ((plan.body === undefined) !== (wire.nominal === undefined)) return false;
    return (
        wire.fields.length === plan.fields.length &&
        wire.fields.every((field, n) => wireMatchesField(low, field.type, plan.fields[n]!))
    );
};

/** The fixed encoded width of an inline wire element, when every field has one. */
const inlineWireWidth = (
    low: WasmLowering,
    wire: WasmWireValue,
    plan: StoragePlan,
): number | undefined => {
    if (!wireMatchesPlan(low, wire, plan)) return undefined;
    if (plan.kind === 'scalar') return fixedWidth(wire);
    let total = 0;
    for (const field of (
        wire as Exclude<
            WasmWireValue,
            { tag: 'scalar' | 'string' | 'bytes' | 'vector' | 'union' | 'ref' }
        >
    ).fields) {
        const width = fixedWidth(field.type);
        if (width === undefined) return undefined;
        total += width;
    }
    return total;
};

function storeWirePlanElement(
    low: WasmLowering,
    b: Builder,
    plan: StoragePlan,
    address: I,
    pointer: I,
): void {
    if (plan.kind === 'scalar') {
        const field = plan.fields[0]!;
        b.emit(storeStorageField(field, address, scalarRead(low, plan.layout, pointer)));
        return;
    }
    const sourceFields = physicalFields(low, planRecordLayout(plan));
    const source =
        plan.body === undefined
            ? pointer
            : b.save(loadField(physicalFields(low, plan.layout)[1]!, pointer));
    plan.fields.forEach((field, n) => {
        const sourceField = sourceFields[n];
        if (!sourceField) return unsupported('Inline record source field is missing');
        const raw =
            sourceField.access === 'inline'
                ? loadField(sourceField, source)
                : scalarRead(low, field.layout, loadField(sourceField, source));
        b.emit(storeStorageField(field, address, raw));
    });
}

function materializeWirePlanElement(
    low: WasmLowering,
    b: Builder,
    plan: StoragePlan,
    address: I,
): I {
    if (plan.kind === 'scalar') {
        const field = plan.fields[0]!;
        return b.materializeScalar(
            loadStorageField(field, address),
            field.type,
            tableIndex(low, disposer(low, field.layout)),
        );
    }
    const bodyLayout = planRecordLayout(plan);
    const physical = physicalLayout(low, bodyLayout);
    const record = b.alloc(physical.size);
    plan.fields.forEach((field, n) => {
        const dest = physical.fields[n];
        if (!dest || dest.access !== 'inline')
            return unsupported('Inline record storage field is not inline');
        b.emit(storeField(dest, record, loadStorageField(field, address)));
    });
    b.disposerHeader(record, tableIndex(low, disposer(low, bodyLayout)));
    if (plan.body === undefined) return record;
    const name = layout(low, plan.layout).fields[0]?.name;
    if (name === undefined) return unsupported('Nominal record storage has no body case');
    const boxed = b.save(call('make_union', i32(tag(low, name)), record));
    b.disposerHeader(boxed, tableIndex(low, disposer(low, plan.layout)));
    return boxed;
}

function growWireField(
    low: WasmLowering,
    b: Builder,
    wireValue: WasmWireValue,
    field: FieldAccess | undefined,
    record: I,
    total: string,
    depth: I,
): void {
    if (field?.access === 'inline' && wireMatchesField(low, wireValue, field)) {
        const width = fixedWidth(wireValue);
        if (width !== undefined) {
            grow(b, total, i64(BigInt(width)));
            return;
        }
    }
    const value = field && field.access === 'reference' ? loadField(field, record) : record;
    grow(b, total, bridgeSizeOf(low, wireValue, value, depth));
}

/** Encoded size (an i64 expression) of one boxed value. */
export const bridgeSizeOf = (low: WasmLowering, wire: WasmWireValue, value: I, depth: I): I => {
    const width = fixedWidth(wire);
    return width === undefined
        ? call(bridgeSize(low, wire), value, nextDepth(wire, depth))
        : i64(BigInt(width));
};

/** Adds one encoded size to the running total, trapping 8 past the frame cap. */
const grow = (b: Builder, total: string, amount: I): void => {
    b.emit(set(total, op('i64.add', get(total), amount)));
    b.emit(iff(op('i64.gt_u', get(total), frameCap), trap(8)));
};

function bridgeSize(low: WasmLowering, reference: WasmWireValue): string {
    const entry = bridgeHelpers(low, reference);
    if (entry.size) return entry.size;
    const name = (entry.size = `bridge_size_${entry.id}`);
    const wire = resolveWire(low, reference);
    const fn = func(name, 2, ['i64']),
        b = new Builder(fn),
        p = get('p0'),
        d = get('p1');
    low.module.functions.push(fn);
    requireWireDepth(low, b, reference, d);
    const total = b.local('i64');
    switch (wire.tag) {
        case 'scalar':
            b.emit(i64(BigInt(fixedWidth(wire)!)));
            return name;
        case 'string':
        case 'bytes': {
            const length = loadField(headerField(low, wire.layout, 1), p);
            b.emit(op('i64.add', u32Wide(length), i64(4n)));
            return name;
        }
        case 'vector':
            sizeVector(low, b, wire, p, d, total);
            break;
        case 'record':
            sizeRecord(low, b, wire, p, d, total);
            break;
        case 'union':
            sizeUnion(low, b, wire, p, d, total);
            return name;
    }
    b.emit(get(total));
    return name;
}

/** A count, then each element. A list is walked along its cells. */
function sizeVector(
    low: WasmLowering,
    b: Builder,
    wire: VectorWire,
    p: I,
    d: I,
    total: string,
): void {
    b.emit(set(total, i64(4n)));
    if (wire.container === 'list') {
        const pairFields = physicalFields(low, listPairLayout(low, wire.layout));
        const headField = pairFields[0]!,
            tailField = pairFields[1]!;
        eachCons(b, tag(low, 'cons'), p, headField, tailField, (pair, head) =>
            growWireField(low, b, wire.element, head, pair, total, d),
        );
    } else {
        const dataField = headerField(low, wire.layout, 0),
            lengthField = headerField(low, wire.layout, 1),
            length = loadField(lengthField, p);
        const plan = wireVectorPlan(low, wire);
        if (plan) {
            const width = inlineWireWidth(low, wire.element, plan);
            if (width !== undefined) {
                grow(b, total, op('i64.mul', u32Wide(length), i64(BigInt(width))));
                return;
            }
            each(b, length, (k) =>
                grow(
                    b,
                    total,
                    bridgeSizeOf(
                        low,
                        wire.element,
                        materializeWirePlanElement(
                            low,
                            b,
                            plan,
                            add(loadField(dataField, p), op('i32.mul', k, i32(plan.stride))),
                        ),
                        d,
                    ),
                ),
            );
        } else
            each(b, length, (k) =>
                grow(
                    b,
                    total,
                    bridgeSizeOf(
                        low,
                        wire.element,
                        load(add(loadField(dataField, p), op('i32.mul', k, i32(4)))),
                        d,
                    ),
                ),
            );
    }
}

function sizeRecord(
    low: WasmLowering,
    b: Builder,
    wire: WasmWireRecord,
    p: I,
    d: I,
    total: string,
): void {
    b.emit(set(total, i64(0n)));
    const fields = physicalFields(low, wireRecordLayout(low, wire));
    const record = recordFields(low, wire, p);
    wire.fields.forEach((field, n) =>
        growWireField(low, b, field.type, fields[n], record, total, d),
    );
}

/** Each case is tried by tag. A tag outside the declared cases is unreachable after type checking. */
function sizeUnion(
    low: WasmLowering,
    b: Builder,
    wire: WasmWireUnion,
    p: I,
    d: I,
    total: string,
): void {
    const tagField = headerField(low, wire.layout, 0),
        payloadField = headerField(low, wire.layout, 1);
    for (const entry of wire.cases) {
        const side = b.into(() => {
            b.emit(set(total, i64(4n)));
            if (entry.payload.length === 1) {
                const item = loadField(payloadField, p);
                grow(b, total, bridgeSizeOf(low, entry.payload[0]!, item, d));
            } else if (entry.payload.length > 1) {
                const caseLayout = wireCaseLayout(low, wire, entry.name);
                const fields = caseLayout ? physicalFields(low, caseLayout) : [];
                const payload = b.save(loadField(payloadField, p));
                entry.payload.forEach((field, n) =>
                    growWireField(low, b, field, fields[n], payload, total, d),
                );
            }
            b.emit(ret(get(total)));
        });
        b.emit(
            iff(op('i32.eq', loadField(tagField, p), i32(constructorTag(low, entry.name))), side),
        );
    }
    b.trap(4);
}

/** Write one boxed value of `wire`, which is `depth` levels deep, at the cursor. */
export const bridgeWriteOf = (low: WasmLowering, wire: WasmWireValue, value: I, depth: I): I =>
    call(bridgeWrite(low, wire), value, nextDepth(wire, depth));

function bridgeWrite(low: WasmLowering, reference: WasmWireValue): string {
    const entry = bridgeHelpers(low, reference);
    if (entry.write) return entry.write;
    const name = (entry.write = `bridge_write_${entry.id}`);
    const wire = resolveWire(low, reference);
    const fn = func(name, 2, []),
        b = new Builder(fn),
        p = get('p0'),
        d = get('p1');
    low.module.functions.push(fn);
    requireWireDepth(low, b, reference, d);
    switch (wire.tag) {
        case 'scalar':
            writeScalar(b, wire, p);
            break;
        case 'string':
            writeString(low, b, wire, p);
            break;
        case 'bytes':
            writeBytes(low, b, wire, p);
            break;
        case 'vector':
            writeVector(low, b, wire, p, d);
            break;
        case 'record':
            writeRecord(low, b, wire, p, d);
            break;
        case 'union':
            writeUnion(low, b, wire, p, d);
            break;
    }
    return name;
}

function writeScalar(b: Builder, wire: ScalarWire, p: I): void {
    const put = (store: string, value: I, width: number) => {
        b.emit(ins(store, [bridgeCursor(), value]));
        b.emit(bridgeAdvance(i32(width)));
    };
    switch (wire.scalar) {
        case 'unit':
            break;
        case 'bool':
        case 'u8':
            put('i32.store8', load(p), 1);
            break;
        case 'u32':
            put('i32.store', load(p), 4);
            break;
        case 'int':
        case 'u64':
            put('i64.store', ins('i64.load', [p]), 8);
            break;
        case 'float':
            put('f64.store', ins('f64.load', [p]), 8);
            break;
    }
}

function writeScalarRaw(b: Builder, wire: ScalarWire, value: I): void {
    const put = (storeOp: string, width: number) => {
        b.emit(ins(storeOp, [bridgeCursor(), value]));
        b.emit(bridgeAdvance(i32(width)));
    };
    switch (wire.scalar) {
        case 'unit':
            break;
        case 'bool':
        case 'u8':
            put('i32.store8', 1);
            break;
        case 'u32':
            put('i32.store', 4);
            break;
        case 'int':
        case 'u64':
            put('i64.store', 8);
            break;
        case 'float':
            put('f64.store', 8);
            break;
    }
}

function writeWireField(
    low: WasmLowering,
    b: Builder,
    wireValue: WasmWireValue,
    field: FieldAccess | undefined,
    record: I,
    depth: I,
): void {
    if (field?.access === 'inline' && wireMatchesField(low, wireValue, field)) {
        writeScalarRaw(b, wireValue as ScalarWire, loadField(field, record));
        return;
    }
    const value = field && field.access === 'reference' ? loadField(field, record) : record;
    b.emit(bridgeWriteOf(low, wireValue, value, depth));
}

function writeInlineWireElement(
    low: WasmLowering,
    b: Builder,
    wire: WasmWireValue,
    plan: StoragePlan,
    address: I,
    d: I,
): void {
    if (wireMatchesPlan(low, wire, plan)) {
        if (plan.kind === 'scalar') {
            const field = plan.fields[0]!;
            writeScalarRaw(b, wire as ScalarWire, loadStorageField(field, address));
        } else {
            const fields = wire as Extract<WasmWireValue, { tag: 'record' }>;
            plan.fields.forEach((field, n) =>
                writeScalarRaw(
                    b,
                    fields.fields[n]!.type as ScalarWire,
                    loadStorageField(field, address),
                ),
            );
        }
        return;
    }
    b.emit(bridgeWriteOf(low, wire, materializeWirePlanElement(low, b, plan, address), d));
}

function writeString(
    low: WasmLowering,
    b: Builder,
    wire: Extract<WasmWireValue, { readonly tag: 'string' }>,
    p: I,
): void {
    const bytesField = headerField(low, wire.layout, 0),
        lengthField = headerField(low, wire.layout, 1);
    const length = b.save(loadField(lengthField, p));
    b.emit(store(bridgeCursor(), length));
    b.emit(ins('memory.copy', [add(bridgeCursor(), i32(4)), loadField(bytesField, p), length]));
    b.emit(bridgeAdvance(add(i32(4), length)));
}

function writeBytes(low: WasmLowering, b: Builder, wire: WasmWireValue, p: I): void {
    const dataField = headerField(low, wire.layout, 0),
        lengthField = headerField(low, wire.layout, 1);
    const count = b.save(loadField(lengthField, p));
    b.emit(store(bridgeCursor(), count));
    b.emit(bridgeAdvance(i32(4)));
    const plan = wireVectorPlan(low, wire);
    const data = loadField(dataField, p);
    if (plan?.kind === 'scalar' && plan.fields[0]?.kind === 'u8' && plan.stride === 1) {
        b.emit(ins('memory.copy', [bridgeCursor(), data, count]));
        b.emit(bridgeAdvance(count));
        return;
    }
    each(b, count, (k) =>
        b.emit(
            ins('i32.store8', [
                add(bridgeCursor(), k),
                load(load(add(data, op('i32.mul', k, i32(4))))),
            ]),
        ),
    );
    b.emit(bridgeAdvance(count));
}

function writeVector(low: WasmLowering, b: Builder, wire: VectorWire, p: I, d: I): void {
    if (wire.container === 'list') {
        const pairFields = physicalFields(low, listPairLayout(low, wire.layout));
        const headField = pairFields[0]!,
            tailField = pairFields[1]!;
        // The count prefix comes first on the wire, so count the chain, then write it.
        const count = b.local();
        b.emit(set(count, i32(0)));
        eachCons(b, tag(low, 'cons'), p, headField, tailField, () =>
            b.emit(set(count, add(get(count), i32(1)))),
        );
        b.emit(store(bridgeCursor(), get(count)));
        b.emit(bridgeAdvance(i32(4)));
        eachCons(b, tag(low, 'cons'), p, headField, tailField, (pair, head) =>
            writeWireField(low, b, wire.element, head, pair, d),
        );
        return;
    }
    const count = b.save(loadField(headerField(low, wire.layout, 1), p));
    b.emit(store(bridgeCursor(), count));
    b.emit(bridgeAdvance(i32(4)));
    const plan = wireVectorPlan(low, wire);
    const dataField = headerField(low, wire.layout, 0);
    if (plan) {
        each(b, count, (k) =>
            writeInlineWireElement(
                low,
                b,
                wire.element,
                plan,
                add(loadField(dataField, p), op('i32.mul', k, i32(plan.stride))),
                d,
            ),
        );
        return;
    }
    each(b, count, (k) =>
        b.emit(
            bridgeWriteOf(
                low,
                wire.element,
                load(add(loadField(dataField, p), op('i32.mul', k, i32(4)))),
                d,
            ),
        ),
    );
}

function writeRecord(low: WasmLowering, b: Builder, wire: WasmWireRecord, p: I, d: I): void {
    const fields = physicalFields(low, wireRecordLayout(low, wire));
    const record = recordFields(low, wire, p);
    wire.fields.forEach((field, n) => writeWireField(low, b, field.type, fields[n], record, d));
}

function writeUnion(low: WasmLowering, b: Builder, wire: WasmWireUnion, p: I, d: I): void {
    const tagField = headerField(low, wire.layout, 0),
        payloadField = headerField(low, wire.layout, 1);
    for (const entry of wire.cases) {
        const side = b.into(() => {
            b.emit(store(bridgeCursor(), i32(entry.discriminator)));
            b.emit(bridgeAdvance(i32(4)));
            if (entry.payload.length === 1) {
                b.emit(bridgeWriteOf(low, entry.payload[0]!, loadField(payloadField, p), d));
            } else if (entry.payload.length > 1) {
                const caseLayout = wireCaseLayout(low, wire, entry.name);
                const fields = caseLayout ? physicalFields(low, caseLayout) : [];
                const payload = b.save(loadField(payloadField, p));
                entry.payload.forEach((field, n) =>
                    writeWireField(low, b, field, fields[n], payload, d),
                );
            }
            b.emit(ins('return'));
        });
        b.emit(
            iff(op('i32.eq', loadField(tagField, p), i32(constructorTag(low, entry.name))), side),
        );
    }
    b.trap(4);
}

/** Read one boxed value of `wire` at the cursor; unit needs no helper call. */
export const bridgeReadOf = (low: WasmLowering, b: Builder, wire: WasmWireValue, depth: I): I =>
    (wire.tag === 'scalar' && wire.scalar === 'unit') ||
    // An empty record lowers to the unit layout and encodes as nothing.
    (wire.tag === 'record' && wire.fields.length === 0 && wire.nominal === undefined)
        ? unit
        : b.save(call(bridgeRead(low, wire), nextDepth(wire, depth)));

function bridgeRead(low: WasmLowering, reference: WasmWireValue): string {
    const entry = bridgeHelpers(low, reference);
    if (entry.read) return entry.read;
    const name = (entry.read = `bridge_read_${entry.id}`);
    const wire = resolveWire(low, reference);
    const fn = func(name, 1),
        b = new Builder(fn),
        d = get('p0');
    low.module.functions.push(fn);
    requireWireDepth(low, b, reference, d);
    switch (wire.tag) {
        case 'scalar':
            readScalar(b, wire);
            break;
        case 'string':
            readString(low, b, wire);
            break;
        case 'bytes':
            readBytes(low, b, wire);
            break;
        case 'vector':
            readVector(low, b, wire, d);
            break;
        case 'record':
            readRecord(low, b, wire, d);
            break;
        case 'union':
            readUnion(low, b, wire, d);
            break;
    }
    return name;
}

function readFixed(b: Builder, type: ValueType, loadOp: string, width: number): void {
    requireBridgeBytes(b, i32(width));
    const value = b.scalar(ins(loadOp, [bridgeCursor()]), type);
    b.emit(bridgeAdvance(i32(width)));
    b.emit(value);
}

function readScalar(b: Builder, wire: ScalarWire): void {
    switch (wire.scalar) {
        case 'unit':
            b.emit(unit);
            break;
        case 'bool':
        case 'u8':
            readFixed(b, 'i32', 'i32.load8_u', 1);
            break;
        case 'u32':
            readFixed(b, 'i32', 'i32.load', 4);
            break;
        case 'int':
        case 'u64':
            readFixed(b, 'i64', 'i64.load', 8);
            break;
        case 'float':
            readFixed(b, 'f64', 'f64.load', 8);
            break;
    }
}

function readString(
    low: WasmLowering,
    b: Builder,
    wire: Extract<WasmWireValue, { readonly tag: 'string' }>,
): void {
    requireBridgeBytes(b, i32(4));
    const length = b.save(load(bridgeCursor()));
    b.emit(bridgeAdvance(i32(4)));
    requireBridgeBytes(b, length);
    const bytes = b.save(call('allocate', length));
    // The result is built first: its words come out before the copy and the advance.
    const packed = headerRecord(low, b, wire.layout, bytes, length);
    b.emit(ins('memory.copy', [bytes, bridgeCursor(), length]));
    b.emit(bridgeAdvance(length));
    b.emit(packed);
}

function readBytes(low: WasmLowering, b: Builder, wire: WasmWireValue): void {
    requireBridgeBytes(b, i32(4));
    const count = b.save(load(bridgeCursor()));
    b.emit(bridgeAdvance(i32(4)));
    requireBridgeBytes(b, count);
    const plan = wireVectorPlan(low, wire);
    if (plan?.kind === 'scalar' && plan.fields[0]?.kind === 'u8' && plan.stride === 1) {
        const data = b.save(call('allocate', count));
        b.emit(ins('memory.copy', [data, bridgeCursor(), count]));
        const packed = headerRecord(low, b, wire.layout, data, count);
        b.emit(bridgeAdvance(count));
        b.emit(packed);
        return;
    }
    // Guest Vector(U8) is unpacked when its storage is not specialized: one boxed slot per byte.
    const data = b.save(call('allocate', op('i32.mul', count, i32(4))));
    each(b, count, (k) => {
        const box = b.scalar(ins('i32.load8_u', [add(bridgeCursor(), k)]), 'i32');
        b.emit(store(add(data, op('i32.mul', k, i32(4))), box));
    });
    // As for a string, the result is built before the advance.
    const packed = headerRecord(low, b, wire.layout, data, count);
    b.emit(bridgeAdvance(count));
    b.emit(packed);
}

function readScalarRaw(b: Builder, wire: ScalarWire, type: ValueType): I {
    const width = fixedWidth(wire)!;
    requireBridgeBytes(b, i32(width));
    const loadOp =
        wire.scalar === 'bool' || wire.scalar === 'u8'
            ? 'i32.load8_u'
            : wire.scalar === 'u32'
              ? 'i32.load'
              : wire.scalar === 'float'
                ? 'f64.load'
                : 'i64.load';
    const local = b.local(type);
    b.emit(set(local, ins(loadOp, [bridgeCursor()])));
    b.emit(bridgeAdvance(i32(width)));
    return get(local);
}

function readInlineWireElement(
    low: WasmLowering,
    b: Builder,
    wire: WasmWireValue,
    plan: StoragePlan,
    address: I,
    d: I,
): void {
    if (wireMatchesPlan(low, wire, plan)) {
        if (plan.kind === 'scalar') {
            const field = plan.fields[0]!;
            const raw = readScalarRaw(b, wire as ScalarWire, field.type);
            b.emit(storeStorageField(field, address, raw));
        } else {
            const fields = wire as Extract<WasmWireValue, { tag: 'record' }>;
            plan.fields.forEach((field, n) => {
                const raw = readScalarRaw(b, fields.fields[n]!.type as ScalarWire, field.type);
                b.emit(storeStorageField(field, address, raw));
            });
        }
        return;
    }
    const boxed = bridgeReadOf(low, b, wire, d);
    storeWirePlanElement(low, b, plan, address, boxed);
}

function readVector(low: WasmLowering, b: Builder, wire: VectorWire, d: I): void {
    requireBridgeBytes(b, i32(4));
    const count = b.save(load(bridgeCursor()));
    b.emit(bridgeAdvance(i32(4)));
    const minimum = bridgeMinWidth(low, wire.element);
    // A claimed count must fit the remaining bytes; zero-width elements get a cap.
    b.emit(
        iff(
            minimum > 0
                ? op(
                      'i64.gt_u',
                      op('i64.mul', u32Wide(count), i64(BigInt(minimum))),
                      u32Wide(op('i32.sub', bridgeEnd(), bridgeCursor())),
                  )
                : op('i32.gt_u', count, i32(ZERO_WIDTH_ELEMENT_CAP)),
            trap(7),
        ),
    );
    if (wire.container === 'list') {
        // Build the chain front to back: each new cell is linked through the previous
        // cell's tail slot, so a list of any length decodes in O(1) stack. The tail
        // slot starts at the root and ends holding a fresh `nil`.
        const pairLayout = listPairLayout(low, wire.layout);
        const pairFields = physicalFields(low, pairLayout);
        const headField = pairFields[0]!,
            tailField = pairFields[1]!,
            pairSize = physicalLayout(low, pairLayout).size;
        const root = b.words([i32(0)]);
        const tail = b.local();
        b.emit(set(tail, root));
        each(b, count, () => {
            const inlineHead =
                headField.access === 'inline' && wireMatchesField(low, wire.element, headField);
            const head = inlineHead
                ? readScalarRaw(b, wire.element as ScalarWire, headField.type)
                : bridgeReadOf(low, b, wire.element, d);
            const pair = b.alloc(pairSize);
            b.emit(storeField(headField, pair, head));
            b.emit(storeField(tailField, pair, i32(0)));
            const cell = b.save(call('make_union', i32(tag(low, 'cons')), pair));
            b.emit(store(get(tail), cell));
            b.emit(set(tail, add(pair, i32(tailField.offset))));
        });
        b.emit(store(get(tail), call('make_union', i32(tag(low, 'nil')), unit)));
        b.emit(load(root));
        return;
    }
    const plan = wireVectorPlan(low, wire);
    if (plan) {
        const bytes = b.save(op('i64.mul', u32Wide(count), i64(BigInt(plan.stride))), 'i64');
        b.emit(iff(op('i64.gt_u', bytes, i64(BigInt(maxCollectionBytes))), trap(1)));
        const size = b.save(op('i32.wrap_i64', bytes)),
            data = b.save(call('allocate', size));
        each(b, count, (k) =>
            readInlineWireElement(
                low,
                b,
                wire.element,
                plan,
                add(data, op('i32.mul', k, i32(plan.stride))),
                d,
            ),
        );
        b.emit(headerRecord(low, b, wire.layout, data, count));
        return;
    }
    const data = b.save(call('allocate', op('i32.mul', count, i32(4))));
    each(b, count, (k) => {
        const item = bridgeReadOf(low, b, wire.element, d);
        b.emit(store(add(data, op('i32.mul', k, i32(4))), item));
    });
    b.emit(headerRecord(low, b, wire.layout, data, count));
}

function readRecordValues(
    low: WasmLowering,
    b: Builder,
    wireValues: readonly WasmWireValue[],
    layoutId: string,
    d: I,
): I {
    const physical = physicalLayout(low, layoutId);
    if (physical.fields.length !== wireValues.length)
        unsupported(
            `Wire record ${layoutId} has ${physical.fields.length} fields, not ${wireValues.length}`,
        );
    const values = wireValues.map((wireValue, n) => {
        const field = physical.fields[n]!;
        if (field.access === 'inline' && wireMatchesField(low, wireValue, field))
            return {
                field,
                inline: true as const,
                raw: readScalarRaw(b, wireValue as ScalarWire, field.type),
            };
        return { field, inline: false as const, value: bridgeReadOf(low, b, wireValue, d) };
    });
    const record = b.alloc(physical.size);
    for (const item of values)
        b.emit(storeField(item.field, record, item.inline ? item.raw : item.value));
    return record;
}

function readRecord(low: WasmLowering, b: Builder, wire: WasmWireRecord, d: I): void {
    const tuple =
        wire.fields.length === 0
            ? unit
            : readRecordValues(
                  low,
                  b,
                  wire.fields.map((field) => field.type),
                  wireRecordLayout(low, wire),
                  d,
              );
    // A nominal record wraps its tuple in the one-case union box.
    b.emit(
        wire.nominal !== undefined ? call('make_union', i32(tag(low, wire.nominal)), tuple) : tuple,
    );
}

function readUnion(low: WasmLowering, b: Builder, wire: WasmWireUnion, d: I): void {
    requireBridgeBytes(b, i32(4));
    const discriminator = b.save(load(bridgeCursor()));
    b.emit(bridgeAdvance(i32(4)));
    for (const entry of wire.cases) {
        const side = b.into(() => {
            let reference: I;
            if (entry.payload.length === 0) reference = unit;
            else if (entry.payload.length === 1)
                reference = bridgeReadOf(low, b, entry.payload[0]!, d);
            else {
                const caseLayout = wireCaseLayout(low, wire, entry.name);
                if (caseLayout) reference = readRecordValues(low, b, entry.payload, caseLayout, d);
                else {
                    const items = entry.payload.map((payload) => bridgeReadOf(low, b, payload, d));
                    reference = b.words(items);
                }
            }
            const made = b.save(
                call('make_union', i32(constructorTag(low, entry.name)), reference),
            );
            b.emit(ret(made));
        });
        b.emit(iff(op('i32.eq', discriminator, i32(entry.discriminator)), side));
    }
    // An unknown discriminator is a malformed frame.
    b.trap(7);
}

/**
 * The encoded size of a top-level bridge payload as an i32, trapping 8 past the frame cap.
 * Nested helpers check as they accumulate; this covers fixed-width, string and bytes values.
 */
export function bridgeFrameSize(b: Builder, sizes: I[]): I {
    const total = b.save(
        sizes.reduce((sum, size) => op('i64.add', sum, size), i64(0n)),
        'i64',
    );
    b.emit(iff(op('i64.gt_u', total, frameCap), trap(8)));
    return b.save(op('i32.wrap_i64', total));
}

/** Trap 7 unless `[start, start + length)` lies inside linear memory and starts past zero. */
export function guardBridgeFrame(b: Builder, start: I, length: I): void {
    const memoryBytes = () => op('i32.shl', ins('memory.size'), i32(16));
    b.emit(
        iff(
            op(
                'i32.or',
                op('i32.lt_u', start, i32(8)),
                op(
                    'i32.or',
                    op('i32.gt_u', start, memoryBytes()),
                    op('i32.gt_u', length, op('i32.sub', memoryBytes(), start)),
                ),
            ),
            trap(7),
        ),
    );
}

/** Point the decoder at `[start, start + length)`. */
export const bridgeFrame = (b: Builder, start: I, length: I): void => {
    b.emit(globalSet('bridge_cursor', start));
    b.emit(globalSet('bridge_end', add(start, length)));
};
/** Trap 7 unless the decoder consumed its frame exactly. */
export const requireBridgeConsumed = (b: Builder): void => {
    b.emit(iff(op('i32.ne', bridgeCursor(), bridgeEnd()), trap(7)));
};
/** Trap 8 when a frame length exceeds the cap (the loader enforces the same limit). */
export const requireBridgeCap = (b: Builder, length: I): void => {
    b.emit(iff(op('i32.gt_u', length, i32(MAX_BRIDGE_FRAME_BYTES)), trap(8)));
};

/**
 * A hosted wrapper: encode the boxed arguments into a scratch argument frame, call the private
 * import, then decode its outcome. Status 0 returns a fresh boxed result; status 1 maps the
 * one-based canonical discriminator to the concrete union tag by case name and sets `error`.
 * The caller owns the wrapper's arguments, so they are not disposed here.
 */
export function lowerHostWrapper(
    low: WasmLowering,
    b: Builder,
    wrapper: Extract<ConcreteWrapper, { kind: 'host' }>,
    abi: ConcreteABI,
    args: I[],
): I {
    const host = low.options.boundary?.hosts.find(
        (entry) => entry.definition === wrapper.definition,
    );
    if (!host) return unsupported(`Missing bridge plan for hosted operation ${wrapper.definition}`);
    if (host.parameters.length !== args.length || abi.arguments.length !== args.length)
        return unsupported(`Hosted operation ${wrapper.definition} lost a parameter`);

    const frameLength = bridgeFrameSize(
        b,
        host.parameters.map((wire, index) => bridgeSizeOf(low, wire, args[index]!, i32(0))),
    );
    b.emit(globalSet('scratch_cursor', global('scratch_base')));
    const frame = b.save(call('scratch_allocate', frameLength));
    b.emit(globalSet('bridge_cursor', frame));
    host.parameters.forEach((wire, index) =>
        b.emit(bridgeWriteOf(low, wire, args[index]!, i32(0))),
    );

    // Encoding a value temporary may have grown the heap and moved the scratch region, so pass
    // the frame's current base rather than the pre-write local.
    const response = b.save(
        call(HOST_IMPORT_NAME, i32(host.operationId), global('scratch_base'), frameLength),
    );
    guardBridgeFrame(b, response, i32(HEADER_BYTES));
    const payloadLength = b.save(load(response));
    const status = b.save(load(response, 4));
    const payload = add(response, i32(HEADER_BYTES));
    requireBridgeCap(b, payloadLength);
    guardBridgeFrame(b, payload, payloadLength);

    const ok = b.into(() => {
        bridgeFrame(b, payload, payloadLength);
        const result = b.save(bridgeReadOf(low, b, host.result, i32(0)));
        requireBridgeConsumed(b);
        // The result is an ordinary value now; release the response bytes.
        b.emit(globalSet('scratch_cursor', global('scratch_base')));
        b.emit(ret(result));
    });
    b.emit(iff(op('i32.eq', status, i32(STATUS_OK)), ok));

    // A declared error's payload is a union value over the operation's error row; decoding
    // it builds the same union box a program's own `raise` would, so unwinding is unchanged.
    const declared = b.into(() => {
        if (host.errors) {
            bridgeFrame(b, payload, payloadLength);
            const error = b.save(bridgeReadOf(low, b, host.errors, i32(0)));
            requireBridgeConsumed(b);
            b.emit(globalSet('error', error));
            b.emit(globalSet('scratch_cursor', global('scratch_base')));
            b.emit(ret(unit));
        } else b.trap(7);
    });
    b.emit(iff(op('i32.eq', status, i32(STATUS_DECLARED_ERROR)), declared));

    // Any other status is malformed.
    b.trap(7);
    return unit;
}
