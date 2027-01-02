import { child, key } from '@/src/keys.ts';
import { layoutReportingDescriptor, reportingName } from '@/src/reporting.ts';
import { maxCollectionBytes } from '@/src/resource-limits.ts';
import { constructorArity, layoutTypeName } from '@/src/concrete-ir/layout-definitions.ts';
import { loadField, storeField } from '../layout.ts';
import { call, func, get, i32, i64, iff, ins, set, type Instruction as I } from '../syntax.ts';
import { add, drop, load, op, ret, store, trap } from '../runtime.ts';
import { Builder, blockLoop, each } from './builder.ts';
import {
    children,
    element,
    headerField,
    headerRecord,
    layout,
    lensLayout,
    listPairLayout,
    physicalField,
    physicalFields,
    physicalLayout,
    scalarRead,
    scalarType,
    tableIndex,
    tag,
    text,
    unsupported,
    variantLayout,
    type WasmLowering,
} from './module.ts';
import {
    capacityOf,
    countOf,
    eachSlot,
    emptySlot,
    home,
    maskOf,
    newSlots,
    next,
    slotAt,
    slotHash,
    slotKey,
    slotValue,
    writeCount,
    writeSlot,
} from './tables.ts';
import { copyBuilder, lengthOf, textOf } from './builder-text.ts';
import { loadStorageField, vectorPlan, type StoragePlan } from './storage.ts';

/** Put a string on the output, one character per call. */
function emitText(b: Builder, value: string): void {
    for (const c of value) b.emit(call('putchar', i32(c.codePointAt(0)!)));
}

/** Print one raw scalar value in the same protocol as its boxed printer. */
function printScalarValue(low: WasmLowering, b: Builder, id: string, value: I): void {
    const l = layout(low, id);
    if (l.kind === 'unit') emitText(b, 'null');
    else if (l.kind === 'bool')
        b.emit(
            iff(
                value,
                b.into(() => emitText(b, 'true')),
                b.into(() => emitText(b, 'false')),
            ),
        );
    else if (l.kind === 'i64' || l.kind === 'f64')
        b.emit(call(l.kind === 'i64' ? 'print_int' : 'print_number', value));
    else if (['u8', 'u32', 'u64'].includes(l.kind))
        b.emit(
            call(
                'print_word',
                l.kind === 'u64' ? value : op('i64.extend_i32_u', value),
                i32(l.kind === 'u8' ? 8 : l.kind === 'u32' ? 32 : 64),
            ),
        );
    else if (l.kind === 'char') b.emit(call('print_char', value));
    else unsupported(`Printing scalar ${l.kind}`);
}

const callableLayout = (low: WasmLowering, id: string): boolean =>
    low.program.callables.some((c) => c.layout === id);

const callableRecord = (low: WasmLowering, id: string) =>
    low.program.callables.find((c) => c.layout === id);

/**
 * A shape key covers everything a generated helper's body depends on: the physical value layout
 * and the operation, not the layout id or caller. Layouts with the same required shape share one
 * helper. Recursive visits are cut by a layout-specific cycle marker, which keeps cyclic shapes
 * conservative and deterministic.
 */
const shapeVisit = (key: string, active: Set<string>, cycle: string, run: () => string): string => {
    if (active.has(key)) return cycle;
    active.add(key);
    try {
        return run();
    } finally {
        active.delete(key);
    }
};

/**
 * A record's physical layout as part of a shape key. A helper shared between layouts reads and
 * writes their fields, so the layouts must agree on where each field is and how wide it is; equal
 * child shapes do not imply that.
 */
const fieldsShape = (low: WasmLowering, id: string): string =>
    key(
        'fields',
        ...physicalFields(low, id).map((f) =>
            child(key('at', f.offset, f.access === 'inline' ? f.loadOp : 'reference')),
        ),
    );

const printShape = (low: WasmLowering, id: string, active = new Set<string>()): string => {
    const l = layout(low, id);
    const opaque = layoutReportingDescriptor(l, low.descriptors);
    if (opaque) return key('opaque', opaque.opaque);
    return shapeVisit(`print:${id}`, active, key('cycle', 'print', id), () => {
        if (l.kind === 'unit') return key('unit');
        if (['bool', 'i64', 'f64', 'u8', 'u32', 'u64', 'char', 'string'].includes(l.kind))
            return key('scalar', l.kind);
        if (l.kind === 'string_builder') return key('builder');
        if (l.kind === 'record') {
            if (callableLayout(low, id))
                return key('callable', low.options.singleValue ? 'single' : 'multi');
            return key(
                'record',
                ...children(low, id).map((c) => child(printShape(low, c, active))),
            );
        }
        if (l.kind === 'union') {
            const names = l.fields
                .map((f) => f.name)
                .sort()
                .join(',');
            if (names === 'cons,nil') {
                const head = children(low, variantLayout(low, id, 'cons'))[0]!;
                return key(
                    'list',
                    tag(low, 'nil'),
                    tag(low, 'cons'),
                    child(printShape(low, head, active)),
                );
            }
            const arms = l.fields.map((f) => {
                const v = variantLayout(low, id, f.name);
                const arity =
                    constructorArity(
                        low.program.semantic.program.imports,
                        layoutTypeName(l),
                        f.name,
                    ) ?? (layout(low, v).kind === 'unit' ? 0 : 1);
                const payload =
                    arity === 1
                        ? child(printShape(low, v, active))
                        : arity > 1
                          ? child(
                                key(
                                    'items',
                                    ...children(low, v).map((c) =>
                                        child(printShape(low, c, active)),
                                    ),
                                ),
                            )
                          : child(key('none'));
                return child(key('arm', reportingName(f.name), tag(low, f.name), arity, payload));
            });
            return key('union', ...arms);
        }
        if (l.kind === 'vector') {
            const plan = vectorPlan(low, id);
            if (plan)
                return key(
                    'vecplan',
                    plan.kind,
                    plan.stride,
                    plan.body === undefined ? '' : (layout(low, plan.layout).fields[0]?.name ?? ''),
                    ...plan.fields.map((f) => child(key('field', f.kind, f.offset, f.loadOp))),
                );
            return key('vec', child(printShape(low, element(low, id), active)));
        }
        if (l.kind === 'map' || l.kind === 'set')
            return key(l.kind, ...children(low, id).map((c) => child(printShape(low, c, active))));
        return unsupported(`Printing ${l.kind}`);
    });
};

const cloneShape = (low: WasmLowering, id: string, active = new Set<string>()): string => {
    const l = layout(low, id);
    return shapeVisit(`clone:${id}`, active, key('cycle', 'clone', id), () => {
        if (l.kind === 'record') {
            if (callableLayout(low, id)) return key('identity');
            return key(
                'record',
                child(fieldsShape(low, id)),
                ...children(low, id).map((c) => child(cloneShape(low, c, active))),
            );
        }
        if (l.kind === 'union')
            return key(
                'union',
                ...l.fields.map((f) =>
                    child(
                        key(
                            'arm',
                            tag(low, f.name),
                            child(cloneShape(low, variantLayout(low, id, f.name), active)),
                        ),
                    ),
                ),
            );
        if (l.kind === 'vector') {
            const plan = vectorPlan(low, id);
            if (plan) return key('vecplan', plan.stride);
            return key('vec', child(cloneShape(low, element(low, id), active)));
        }
        if (l.kind === 'map' || l.kind === 'set')
            return key(l.kind, ...children(low, id).map((c) => child(cloneShape(low, c, active))));
        if (l.kind === 'string_builder') return key('builder');
        return key('identity');
    });
};

const equalityShape = (low: WasmLowering, id: string, active = new Set<string>()): string => {
    const l = layout(low, id);
    return shapeVisit(`equal:${id}`, active, key('cycle', 'equal', id), () => {
        if (l.kind === 'record')
            return key(
                'record',
                child(fieldsShape(low, id)),
                ...children(low, id).map((c) => child(equalityShape(low, c, active))),
            );
        if (l.kind === 'union')
            return key(
                'union',
                ...l.fields.map((f) =>
                    child(
                        key(
                            'arm',
                            tag(low, f.name),
                            child(equalityShape(low, variantLayout(low, id, f.name), active)),
                        ),
                    ),
                ),
            );
        if (l.kind === 'vector') {
            const plan = vectorPlan(low, id);
            if (plan)
                return key(
                    'vecplan',
                    plan.stride,
                    ...plan.fields.map((f) => child(key('field', f.type, f.offset, f.loadOp))),
                );
            return key('vec', child(equalityShape(low, element(low, id), active)));
        }
        if (l.kind === 'map' || l.kind === 'set')
            return key(
                l.kind,
                id,
                ...children(low, id).map((c) => child(equalityShape(low, c, active))),
            );
        if (l.kind === 'string') return key('string');
        if (l.kind === 'unit') return key('unit');
        if (l.kind === 'string_builder') return unsupported(`Equality of ${l.kind}`);
        return key('scalar', scalarType(low, id));
    });
};

const displayShape = (
    low: WasmLowering,
    id: string,
    nested: boolean,
    active = new Set<string>(),
): string => {
    const l = layout(low, id);
    return shapeVisit(
        `display:${id}:${nested}`,
        active,
        key('cycle', 'display', id, nested),
        () => {
            if (l.kind === 'unit') return key('unit');
            if (l.kind === 'string') return key('string', nested);
            if (l.kind === 'record')
                return key(
                    'record',
                    child(fieldsShape(low, id)),
                    ...children(low, id).map((c) => child(displayShape(low, c, true, active))),
                );
            if (l.kind === 'bool') return key('bool');
            if (l.kind === 'f64' || l.kind === 'i64' || l.kind === 'char')
                return key('fmt', l.kind);
            if (l.kind === 'u8' || l.kind === 'u32') return key('fmt', 'word32');
            if (l.kind === 'u64') return key('fmt', 'word64');
            return unsupported(`String interpolation of ${l.kind}`);
        },
    );
};

/**
 * Whether dropping a value of layout `id` does nothing: it can hold no closure or lens, so it has no
 * code to run, and dropping frees no storage here. A type that holds itself is assumed to be free of
 * them until something else in it is not. A disposer for one would recurse as deep as its data is.
 */
function dropsNothing(low: WasmLowering, id: string, assumed = new Set<string>()): boolean {
    if (assumed.has(id)) return true;
    assumed.add(id);
    if (lensLayout(low, id) || callableRecord(low, id)) return false;
    const free = (one: string): boolean => dropsNothing(low, one, assumed);
    const l = layout(low, id);
    if (l.kind === 'record') return children(low, id).every(free);
    if (l.kind === 'union') return l.fields.every((f) => free(variantLayout(low, id, f.name)));
    if (l.kind === 'string_builder') return true;
    if (l.kind === 'map' || l.kind === 'set') return children(low, id).every(free);
    return l.kind !== 'vector' || free(element(low, id));
}

const noDisposal = key('noop');
const plainData = new WeakMap<WasmLowering, Map<string, boolean>>();
/** `dropsNothing`, asked once for each layout. */
function needsNoDisposal(low: WasmLowering, id: string): boolean {
    let known = plainData.get(low);
    if (!known) plainData.set(low, (known = new Map()));
    let answer = known.get(id);
    if (answer === undefined) known.set(id, (answer = dropsNothing(low, id)));
    return answer;
}

const disposerShape = (low: WasmLowering, id: string, active = new Set<string>()): string => {
    if (lensLayout(low, id)) return key('lens');
    if (needsNoDisposal(low, id)) return noDisposal;
    const l = layout(low, id);
    return shapeVisit(`dispose:${id}`, active, key('cycle', 'dispose', id), () => {
        if (l.kind === 'record') {
            const callable = callableRecord(low, id);
            if (callable) {
                const env = l.fields.findIndex((f) => f.name === 'environment'),
                    dispose = l.fields.findIndex((f) => f.name === 'dispose');
                return key('callable', env, dispose, child(fieldsShape(low, id)));
            }
            return key(
                'record',
                child(fieldsShape(low, id)),
                ...children(low, id).map((c) => child(disposerShape(low, c, active))),
            );
        }
        const head = consList(low, id);
        if (head) return key('list', tag(low, 'cons'), child(disposerShape(low, head, active)));
        if (l.kind === 'union')
            return key(
                'union',
                ...l.fields.map((f) =>
                    child(
                        key(
                            'arm',
                            tag(low, f.name),
                            child(disposerShape(low, variantLayout(low, id, f.name), active)),
                        ),
                    ),
                ),
            );
        if (l.kind === 'vector') {
            if (vectorPlan(low, id)) return key('noop');
            return key('vec', child(disposerShape(low, element(low, id), active)));
        }
        if (l.kind === 'map' || l.kind === 'set')
            return key(
                l.kind,
                ...children(low, id).map((c) => child(disposerShape(low, c, active))),
            );
        return key('noop');
    });
};

/** Print one inline element from its storage address. */
function printPlanElement(low: WasmLowering, b: Builder, plan: StoragePlan, address: I): void {
    if (plan.kind === 'scalar') {
        const field = plan.fields[0]!;
        printScalarValue(low, b, field.layout, loadStorageField(field, address));
        return;
    }
    if (plan.body !== undefined) {
        const name = layout(low, plan.layout).fields[0]?.name;
        if (name === undefined) return unsupported('Nominal record storage has no body case');
        emitText(b, `{"kind":"variant","name":${JSON.stringify(reportingName(name))},"items":[`);
    }
    emitText(b, '[');
    plan.fields.forEach((field, n) => {
        if (n) emitText(b, ',');
        printScalarValue(low, b, field.layout, loadStorageField(field, address));
    });
    emitText(b, ']');
    if (plan.body !== undefined) emitText(b, ']}');
}

/** A function of one boxed value that prints it, or the layout's opaque text. */
export function printer(low: WasmLowering, id: string): string {
    const key = printShape(low, id);
    const existing = low.printerNames.get(key);
    if (existing) return existing;
    const name = `print${low.printerNames.size}`;
    low.printerNames.set(key, name);
    const fn = func(name, 1, []),
        b = new Builder(fn),
        p = get('p0');
    low.module.functions.push(fn);
    const opaque = layoutReportingDescriptor(layout(low, id), low.descriptors);
    if (opaque) emitText(b, JSON.stringify(opaque.opaque));
    else printKind(low, b, id, p);
    return name;
}

function printKind(low: WasmLowering, b: Builder, id: string, p: I): void {
    const l = layout(low, id);
    if (l.kind === 'unit') emitText(b, 'null');
    else if (l.kind === 'bool')
        b.emit(
            iff(
                load(p),
                b.into(() => emitText(b, 'true')),
                b.into(() => emitText(b, 'false')),
            ),
        );
    else if (l.kind === 'i64' || l.kind === 'f64')
        b.emit(call(l.kind === 'i64' ? 'print_int' : 'print_number', scalarRead(low, id, p)));
    else if (['u8', 'u32', 'u64'].includes(l.kind))
        b.emit(
            call(
                'print_word',
                l.kind === 'u64' ? scalarRead(low, id, p) : op('i64.extend_i32_u', load(p)),
                i32(l.kind === 'u8' ? 8 : l.kind === 'u32' ? 32 : 64),
            ),
        );
    else if (l.kind === 'char') b.emit(call('print_char', load(p)));
    else if (l.kind === 'string')
        b.emit(
            call(
                'print_string',
                loadField(headerField(low, id, 0), p),
                loadField(headerField(low, id, 1), p),
            ),
        );
    else if (l.kind === 'string_builder') b.emit(call('print_string', textOf(p), lengthOf(p)));
    else if (l.kind === 'record') printRecord(low, b, id, p);
    else if (l.kind === 'union') printUnion(low, b, id, p);
    else if (l.kind === 'vector') {
        const plan = vectorPlan(low, id),
            stride = plan?.stride ?? 4;
        const data = headerField(low, id, 0),
            length = headerField(low, id, 1);
        emitText(b, '[');
        each(b, loadField(length, p), (k) => {
            b.emit(iff(k, [call('putchar', i32(44))]));
            const address = add(loadField(data, p), op('i32.mul', k, i32(stride)));
            if (plan) printPlanElement(low, b, plan, address);
            else b.emit(call(printer(low, element(low, id)), load(address)));
        });
        emitText(b, ']');
    } else if (l.kind === 'map' || l.kind === 'set') {
        const [key, value] = children(low, id);
        const comma = b.local();
        emitText(b, '[');
        eachSlot(b, p, (slot) => {
            b.emit(iff(get(comma), [call('putchar', i32(44))]));
            b.emit(set(comma, i32(1)));
            if (value) emitText(b, '[');
            b.emit(call(printer(low, key!), slotKey(slot)));
            if (value) {
                emitText(b, ',');
                b.emit(call(printer(low, value), slotValue(slot)));
                emitText(b, ']');
            }
        });
        emitText(b, ']');
    } else unsupported(`Printing ${l.kind}`);
}

function printRecord(low: WasmLowering, b: Builder, id: string, p: I): void {
    if (low.program.callables.some((c) => c.layout === id)) {
        emitText(b, low.options.singleValue ? '{"$":"function"}' : '"<function>"');
        return;
    }
    emitText(b, '[');
    const fields = physicalFields(low, id);
    children(low, id).forEach((child, n) => {
        if (n) emitText(b, ',');
        const field = fields[n]!;
        if (field.access === 'inline') printScalarValue(low, b, child, loadField(field, p));
        else b.emit(call(printer(low, child), loadField(field, p)));
    });
    emitText(b, ']');
}

function printUnion(low: WasmLowering, b: Builder, id: string, p: I): void {
    const l = layout(low, id);
    const tagField = headerField(low, id, 0),
        payloadField = headerField(low, id, 1);
    const isList =
        l.fields
            .map((f) => f.name)
            .sort()
            .join(',') === 'cons,nil';
    if (isList) printList(low, b, id, p);
    else {
        for (const f of l.fields) {
            const v = variantLayout(low, id, f.name);
            const side = b.into(() => {
                emitText(
                    b,
                    `{"kind":"variant","name":${JSON.stringify(reportingName(f.name))},"items":[`,
                );
                const arity =
                    constructorArity(
                        low.program.semantic.program.imports,
                        layoutTypeName(l),
                        f.name,
                    ) ?? (layout(low, v).kind === 'unit' ? 0 : 1);
                if (arity === 1) b.emit(call(printer(low, v), loadField(payloadField, p)));
                else if (arity > 1) {
                    const payload = b.save(loadField(payloadField, p));
                    const fields = physicalFields(low, v);
                    children(low, v).forEach((c, n) => {
                        if (n) emitText(b, ',');
                        const field = fields[n]!;
                        if (field.access === 'inline')
                            printScalarValue(low, b, c, loadField(field, payload));
                        else b.emit(call(printer(low, c), loadField(field, payload)));
                    });
                }
                emitText(b, ']}');
            });
            b.emit(
                iff(op('i32.eq', loadField(tagField, p), i32(tag(low, f.name))), [
                    ...side,
                    ins('return'),
                ]),
            );
        }
        b.trap(5);
    }
}

/** A list is printed by a loop, never a recursive call, so its length is not bounded by the stack. */
function printList(low: WasmLowering, b: Builder, id: string, p: I): void {
    const node = b.local(),
        first = b.local();
    b.emit(set(node, p));
    b.emit(set(first, i32(1)));
    emitText(b, '[');
    const pairLayout = listPairLayout(low, id);
    const pairFields = physicalFields(low, pairLayout);
    const headField = pairFields[0]!,
        tailField = pairFields[1]!;
    const c = children(low, pairLayout);
    const tagField = headerField(low, id, 0),
        payloadField = headerField(low, id, 1);
    const loopBody = b.into(() => {
        b.emit(
            ins(
                'br_if',
                [op('i32.eq', loadField(tagField, get(node)), i32(tag(low, 'nil')))],
                'end',
            ),
        );
        b.emit(iff(op('i32.eqz', get(first)), [call('putchar', i32(44))]));
        b.emit(set(first, i32(0)));
        const pair = b.save(loadField(payloadField, get(node)));
        if (headField.access === 'inline')
            printScalarValue(low, b, c[0]!, loadField(headField, pair));
        else b.emit(call(printer(low, c[0]!), loadField(headField, pair)));
        b.emit(set(node, loadField(tailField, pair)));
        b.emit(ins('br', [], 'again'));
    });
    blockLoop(b, 'end', 'again', loopBody);
    emitText(b, ']');
}

/** A function that copies one boxed value, so the copy owns its own storage. */
export function clone(low: WasmLowering, id: string): string {
    const key = cloneShape(low, id);
    const old = low.cloneNames.get(key);
    if (old) return old;
    const name = `copy${low.cloneNames.size}`;
    low.cloneNames.set(key, name);
    const fn = func(name, 1),
        b = new Builder(fn),
        p = get('p0'),
        l = layout(low, id);
    low.module.functions.push(fn);
    if (l.kind === 'record' && !low.program.callables.some((c) => c.layout === id)) {
        const physical = physicalLayout(low, id);
        const result = b.alloc(physical.size);
        const layouts = children(low, id);
        physical.fields.forEach((field, n) => {
            if (field.access === 'inline') b.emit(storeField(field, result, loadField(field, p)));
            else
                b.emit(
                    storeField(field, result, call(clone(low, layouts[n]!), loadField(field, p))),
                );
        });
        b.emit(result);
    } else if (l.kind === 'union') {
        const tagField = headerField(low, id, 0),
            payloadField = headerField(low, id, 1);
        for (const f of l.fields) {
            const side = b.into(() => {
                const v = b.save(
                    call(
                        'make_union',
                        loadField(tagField, p),
                        call(
                            clone(low, variantLayout(low, id, f.name)),
                            loadField(payloadField, p),
                        ),
                    ),
                );
                b.emit(ret(v));
            });
            b.emit(iff(op('i32.eq', loadField(tagField, p), i32(tag(low, f.name))), side));
        }
        b.trap(5);
    } else if (l.kind === 'vector') {
        const dataField = headerField(low, id, 0),
            lengthField = headerField(low, id, 1);
        const plan = vectorPlan(low, id);
        if (plan) {
            const length = b.save(loadField(lengthField, p)),
                bytes = b.save(
                    op('i64.mul', op('i64.extend_i32_u', length), i64(BigInt(plan.stride))),
                    'i64',
                );
            b.emit(iff(op('i64.gt_u', bytes, i64(BigInt(maxCollectionBytes))), trap(1)));
            const size = b.save(op('i32.wrap_i64', bytes)),
                data = b.save(call('allocate', size));
            // Plain scalar fields may be copied as bytes: the destination is fresh and ordered.
            b.emit(ins('memory.copy', [data, loadField(dataField, p), size]));
            b.emit(headerRecord(low, b, id, data, length));
        } else {
            const length = b.save(loadField(lengthField, p)),
                data = b.save(call('allocate', op('i32.mul', length, i32(4))));
            each(b, length, (k) =>
                b.emit(
                    store(
                        add(data, op('i32.mul', k, i32(4))),
                        call(
                            clone(low, element(low, id)),
                            load(add(loadField(dataField, p), op('i32.mul', k, i32(4)))),
                        ),
                    ),
                ),
            );
            b.emit(headerRecord(low, b, id, data, length));
        }
    } else if (l.kind === 'map' || l.kind === 'set') {
        const [key, value] = children(low, id);
        const capacity = b.save(capacityOf(p));
        const data = newSlots(b, capacity);
        eachSlot(b, p, (slot, index) => {
            writeSlot(
                b,
                slotAt(data, index),
                call(clone(low, key!), slotKey(slot)),
                value ? call(clone(low, value), slotValue(slot)) : i32(0),
                slotHash(slot),
            );
        });
        const copied = b.words([data, capacity, countOf(p)]);
        b.emit(copied);
    } else if (l.kind === 'string_builder') b.emit(copyBuilder(b, p));
    else b.emit(p); // Scalars and immutable strings are shared; environments are immutable capture snapshots.
    return name;
}

/** A function that tests two boxed values of one layout for equal contents. */
export function equality(low: WasmLowering, id: string): string {
    const key = equalityShape(low, id);
    const old = low.equalityNames.get(key);
    if (old) return old;
    const name = `equal${low.equalityNames.size}`;
    low.equalityNames.set(key, name);
    const fn = func(name, 2),
        b = new Builder(fn),
        p = get('p0'),
        q = get('p1'),
        l = layout(low, id);
    low.module.functions.push(fn);
    let result: I = i32(1);
    if (l.kind === 'record') {
        const fields = physicalFields(low, id);
        result = children(low, id).reduce((a, c, n) => {
            const field = fields[n]!;
            const test =
                field.access === 'inline'
                    ? op(`${field.type}.eq`, loadField(field, p), loadField(field, q))
                    : call(equality(low, c), loadField(field, p), loadField(field, q));
            return op('i32.and', a, test);
        }, result);
    } else if (l.kind === 'union') {
        const tagField = headerField(low, id, 0),
            payloadField = headerField(low, id, 1);
        b.emit(iff(op('i32.ne', loadField(tagField, p), loadField(tagField, q)), [ret(i32(0))]));
        for (const f of l.fields)
            b.emit(
                iff(op('i32.eq', loadField(tagField, p), i32(tag(low, f.name))), [
                    ret(
                        call(
                            equality(low, variantLayout(low, id, f.name)),
                            loadField(payloadField, p),
                            loadField(payloadField, q),
                        ),
                    ),
                ]),
            );
        b.trap(5);
        return name;
    } else if (l.kind === 'vector') {
        const dataField = headerField(low, id, 0),
            lengthField = headerField(low, id, 1);
        const plan = vectorPlan(low, id),
            stride = plan?.stride ?? 4;
        b.emit(
            iff(op('i32.ne', loadField(lengthField, p), loadField(lengthField, q)), [ret(i32(0))]),
        );
        each(b, loadField(lengthField, p), (k) => {
            const a = add(loadField(dataField, p), op('i32.mul', k, i32(stride))),
                c = add(loadField(dataField, q), op('i32.mul', k, i32(stride)));
            if (plan) {
                for (const field of plan.fields)
                    b.emit(
                        iff(
                            op(
                                'i32.eqz',
                                op(
                                    `${field.type}.eq`,
                                    loadStorageField(field, a),
                                    loadStorageField(field, c),
                                ),
                            ),
                            [ret(i32(0))],
                        ),
                    );
            } else
                b.emit(
                    iff(op('i32.eqz', call(equality(low, element(low, id)), load(a), load(c))), [
                        ret(i32(0)),
                    ]),
                );
        });
    } else if (l.kind === 'map' || l.kind === 'set') {
        const [key, value] = children(low, id);
        b.emit(iff(op('i32.ne', countOf(p), countOf(q)), [ret(i32(0))]));
        eachSlot(b, p, (slot) => {
            const other = findSlot(low, b, q, slotKey(slot), () => slotHash(slot), key!);
            b.emit(iff(op('i32.eqz', other), [ret(i32(0))]));
            if (value)
                b.emit(
                    iff(
                        op(
                            'i32.eqz',
                            call(equality(low, value), slotValue(slot), slotValue(other)),
                        ),
                        [ret(i32(0))],
                    ),
                );
        });
    } else if (l.kind === 'string') {
        const bytesField = headerField(low, id, 0),
            lengthField = headerField(low, id, 1);
        result = call(
            'string_equal',
            loadField(bytesField, p),
            loadField(lengthField, p),
            loadField(bytesField, q),
            loadField(lengthField, q),
        );
    } else if (l.kind !== 'unit')
        result = op(`${scalarType(low, id)}.eq`, scalarRead(low, id, p), scalarRead(low, id, q));
    b.emit(result);
    return name;
}

/** A function that returns the text of a value for string interpolation. */
function scalarDisplay(low: WasmLowering, b: Builder, id: string, raw: I): I {
    const l = layout(low, id);
    if (l.kind === 'bool') {
        const out = b.local();
        const yes = b.into(() => b.emit(set(out, text(low, b, 'true')))),
            no = b.into(() => b.emit(set(out, text(low, b, 'false'))));
        b.emit(iff(raw, yes, no));
        return get(out);
    }
    if (l.kind === 'f64') return call('format_number', raw);
    if (l.kind === 'i64') return call('format_int', raw);
    if (l.kind === 'char') return call('format_char', raw);
    if (['u8', 'u32', 'u64'].includes(l.kind))
        return call('format_word', l.kind === 'u64' ? raw : op('i64.extend_i32_u', raw));
    return unsupported(`String interpolation of ${l.kind}`);
}

export function display(low: WasmLowering, id: string, nested = false): string {
    const key = displayShape(low, id, nested),
        old = low.displayNames.get(key);
    if (old) return old;
    const fn = func(`display${low.displayNames.size}`, 1),
        b = new Builder(fn),
        l = layout(low, id),
        p = get('p0');
    low.displayNames.set(key, fn.name);
    low.module.functions.push(fn);
    let result: I;
    if (l.kind === 'unit') result = text(low, b, '()');
    else if (l.kind === 'string') {
        const bytesField = headerField(low, id, 0),
            lengthField = headerField(low, id, 1);
        result = nested
            ? call('quote_string', loadField(bytesField, p), loadField(lengthField, p))
            : p;
    } else if (l.kind === 'record') {
        result = text(low, b, '(');
        const fields = physicalFields(low, id);
        children(low, id).forEach((child, n) => {
            if (n) result = b.save(call('string_concat', result, text(low, b, ', ')));
            const field = fields[n]!;
            const shown =
                field.access === 'inline'
                    ? scalarDisplay(low, b, child, loadField(field, p))
                    : call(display(low, child, true), loadField(field, p));
            result = b.save(call('string_concat', result, shown));
        });
        result = call('string_concat', result, text(low, b, ')'));
    } else if (l.kind === 'bool') result = scalarDisplay(low, b, id, scalarRead(low, id, p));
    else if (l.kind === 'f64') result = scalarDisplay(low, b, id, scalarRead(low, id, p));
    else if (l.kind === 'i64') result = scalarDisplay(low, b, id, scalarRead(low, id, p));
    else if (l.kind === 'char') result = scalarDisplay(low, b, id, scalarRead(low, id, p));
    else if (['u8', 'u32', 'u64'].includes(l.kind))
        result = scalarDisplay(low, b, id, scalarRead(low, id, p));
    else return unsupported(`String interpolation of ${l.kind}`);
    b.emit(result);
    return fn.name;
}

/**
 * The head layout when `id` is the prelude `nil | cons(head, tail)` list union (a `cons`
 * pair `[head, tail]` whose tail is the same layout), otherwise undefined.
 */
function consList(low: WasmLowering, id: string): string | undefined {
    const l = layout(low, id);
    if (l.kind !== 'union' || l.fields.length !== 2) return undefined;
    const cons = l.fields.find((f) => f.name === 'cons');
    if (!cons || !l.fields.some((f) => f.name === 'nil')) return undefined;
    const pairId = 'layout' in cons ? cons.layout : undefined;
    const pair = pairId ? layout(low, pairId) : undefined;
    if (!pairId || !pair || pair.kind !== 'record' || pair.fields.length !== 2) return undefined;
    const [head, tail] = children(low, pairId);
    return tail === id ? head : undefined;
}

/** A function that releases one boxed value, and the storage it owns, when it is dropped. */
export function disposer(low: WasmLowering, id: string): string {
    const key = disposerShape(low, id);
    const old = low.disposeNames.get(key);
    if (old) return old;
    const name = `dispose${low.disposeNames.size}`;
    low.disposeNames.set(key, name);
    const fn = func(name, 1),
        b = new Builder(fn),
        l = layout(low, id),
        p = get('p0');
    low.module.functions.push(fn);
    if (key === noDisposal) {
        b.emit(i32(0));
        return name;
    }
    if (lensLayout(low, id)) b.finish(p);
    else if (l.kind === 'record') disposeRecord(low, b, id, p);
    else if (consList(low, id)) disposeList(low, b, id, p, consList(low, id)!);
    else if (l.kind === 'union') {
        const tagField = headerField(low, id, 0),
            payloadField = headerField(low, id, 1);
        for (const f of l.fields)
            b.emit(
                iff(op('i32.eq', loadField(tagField, p), i32(tag(low, f.name))), [
                    drop(
                        call(
                            'drop_value',
                            loadField(payloadField, p),
                            tableIndex(low, disposer(low, variantLayout(low, id, f.name))),
                        ),
                    ),
                ]),
            );
    } else if (l.kind === 'map' || l.kind === 'set') disposeEntries(low, b, id, p);
    else if (l.kind === 'vector' && !vectorPlan(low, id)) {
        const dataField = headerField(low, id, 0),
            lengthField = headerField(low, id, 1);
        each(b, loadField(lengthField, p), (k) =>
            b.emit(
                drop(
                    call(
                        'drop_value',
                        load(add(loadField(dataField, p), op('i32.mul', k, i32(4)))),
                        tableIndex(low, disposer(low, element(low, id))),
                    ),
                ),
            ),
        );
    }
    b.emit(i32(0));
    return name;
}

function disposeRecord(low: WasmLowering, b: Builder, id: string, p: I): void {
    const l = layout(low, id);
    const callable = low.program.callables.find((c) => c.layout === id);
    if (callable) {
        const env = l.fields.findIndex((f) => f.name === 'environment'),
            dispose = l.fields.findIndex((f) => f.name === 'dispose');
        const envField = physicalField(low, id, env),
            disposeField = physicalField(low, id, dispose);
        b.emit(
            iff(loadField(disposeField, p), [
                drop(ins('call_indirect', [loadField(envField, p), loadField(disposeField, p)], 1)),
            ]),
        );
    } else {
        const fields = physicalFields(low, id);
        children(low, id).forEach((c, n) => {
            const field = fields[n]!;
            if (field.access === 'inline') return;
            b.emit(
                drop(call('drop_value', loadField(field, p), tableIndex(low, disposer(low, c)))),
            );
        });
    }
}

/**
 * A `nil | cons(head, List)` chain is disposed by a loop: recursing through the tail would bound
 * a list's length by the Wasm call stack.
 */
function disposeList(low: WasmLowering, b: Builder, id: string, p: I, head: string): void {
    const node = b.local();
    b.emit(set(node, p));
    const pairLayout = listPairLayout(low, id);
    const pairFields = physicalFields(low, pairLayout);
    const headField = pairFields[0]!,
        tailField = pairFields[1]!;
    const tagField = headerField(low, id, 0),
        payloadField = headerField(low, id, 1);
    const body = b.into(() => {
        b.emit(
            ins(
                'br_if',
                [op('i32.ne', loadField(tagField, get(node)), i32(tag(low, 'cons')))],
                'disposeEnd',
            ),
        );
        const pair = b.save(loadField(payloadField, get(node)));
        if (headField.access !== 'inline')
            b.emit(
                drop(
                    call(
                        'drop_value',
                        loadField(headField, pair),
                        tableIndex(low, disposer(low, head)),
                    ),
                ),
            );
        b.emit(set(node, loadField(tailField, pair)));
        b.emit(ins('br', [], 'disposeLoop'));
    });
    blockLoop(b, 'disposeEnd', 'disposeLoop', body);
}

const probes = new WeakMap<WasmLowering, Map<string, string>>();

/** Find an equal key or the first empty slot in a table with positive capacity. */
export function probeSlot(low: WasmLowering, table: I, key: I, hash: I, keyLayout: string): I {
    let names = probes.get(low);
    if (!names) probes.set(low, (names = new Map()));
    let name = names.get(keyLayout);
    if (!name) {
        name = 'probe_slot_' + names.size;
        names.set(keyLayout, name);
        const fn = func(name, 3);
        fn.params[2]!.type = 'i64';
        low.module.functions.push(fn);
        const b = new Builder(fn);
        const slots = b.save(load(get('p0'))),
            mask = b.save(maskOf(capacityOf(get('p0')))),
            index = b.local();
        b.emit(set(index, home(get('p2'), mask)));
        const body = b.into(() => {
            const slot = b.save(slotAt(slots, get(index))),
                key = b.save(slotKey(slot));
            b.emit(iff(op('i32.eqz', key), [ret(slot)]));
            b.emit(
                iff(op('i64.eq', slotHash(slot), get('p2')), [
                    iff(call(equality(low, keyLayout), key, get('p1')), [ret(slot)]),
                ]),
            );
            b.emit(set(index, next(get(index), mask)));
            b.emit(ins('br', [], 'probe'));
        });
        blockLoop(b, 'probeEnd', 'probe', body);
        b.trap(5);
    }
    return call(name, table, key, hash);
}

/** Find a live slot or return zero. Equality reuses the stored hash to probe. */
export function findSlot(
    low: WasmLowering,
    b: Builder,
    table: I,
    key: I,
    hash: () => I,
    keyLayout: string,
): I {
    const found = b.local();
    b.emit(set(found, i32(0)));
    b.emit(
        iff(
            countOf(table),
            b.into(() => {
                const slot = b.save(probeSlot(low, table, key, hash(), keyLayout));
                b.emit(iff(slotKey(slot), [set(found, slot)]));
            }),
        ),
    );
    return get(found);
}

export const disposeItem = (low: WasmLowering, value: I, id: string): I =>
    drop(call('drop_value', value, tableIndex(low, disposer(low, id))));

export function disposeEntries(low: WasmLowering, b: Builder, id: string, table: I): void {
    const [key, value] = children(low, id);
    eachSlot(b, table, (slot) => {
        b.emit(disposeItem(low, slotKey(slot), key!));
        if (value) b.emit(disposeItem(low, slotValue(slot), value));
        b.emit(emptySlot(slot));
    });
    b.emit(writeCount(table, i32(0)));
}
