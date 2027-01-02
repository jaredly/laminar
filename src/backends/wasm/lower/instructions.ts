import type { ConcreteBlock, ConcreteInstruction } from '@/src/concrete-ir/concrete-ir.ts';
import { storeField } from '../layout.ts';
import { drop } from '../runtime.ts';
import { call, get, i32, set, type Instruction as I } from '../syntax.ts';
import { beginArenaRegion, endArenaRegion } from './arena.ts';
import { lowerCase, lowerLoop, lowerThrow, lowerTry } from './branches.ts';
import { lowerCall } from './calls.ts';
import { directCopyRead, directMoveToken, directScalarRead, directSwapToken } from './direct.ts';
import { directPlaceForLens, extendDirectPlace, readDirectPlacePointer } from './direct-place.ts';
import {
    layout,
    literal,
    literalScalar,
    physicalLayout,
    sameLayout,
    scalarKind,
    tableIndex,
    tag,
    text,
    unit,
    unsupported,
    variantLayout,
} from './module.ts';
import { bindLowered, endpoint, makesTupleLenses, partsLens, tupleShape } from './patterns.ts';
import {
    blockValueUses,
    clean,
    cleanupValueUses,
    defer,
    dropPointer,
    inlineValue,
    lensOf,
    lensValue,
    pointerWord,
    layoutAtSlot,
    readScalar,
    rebuildPlacePath,
    ref,
    saveValue,
    scalarValue,
    unitValue,
    value,
    valueFromPointer,
    type FunctionState,
    type LensValue,
    type LoweredValue,
} from './state.ts';
import { inlineRecordPlanForLayout, planForElement } from './storage.ts';
import { clone, display, disposer } from './values.ts';

/** The instruction with a given `op`. */
type Of<Op extends ConcreteInstruction['op']> = Extract<ConcreteInstruction, { op: Op }>;

/** An instruction whose `out` is a value. A trap's is only nominal. */
type ValueInstruction = Exclude<ConcreteInstruction, { op: 'bind' | 'borrow' | 'trap' }>;

/** Lowers a block and returns its result. */
export function lowerBlock(f: FunctionState, block: ConcreteBlock): LoweredValue {
    const starts = f.regions.starts.get(block),
        ends = f.regions.ends.get(block);
    for (let index = 0; index < block.instructions.length; index++) {
        const i = block.instructions[index]!;
        const start = starts?.get(index);
        if (start) beginArenaRegion(f, start);
        if (!(i.op === 'make-callable' && f.skipInstructions.has(i.out.id))) {
            if (i.op === 'bind')
                bindLowered(f, i.pattern, value(f, i.value), f.types.get(i.value)!);
            else if (i.op === 'borrow') lowerBorrow(f, i);
            else if (i.op === 'trap') lowerTrap(f, i);
            else define(f, i);
        }
        const end = ends?.get(index);
        if (end) endArenaRegion(f, end);
    }
    if (block.diverges) return unitValue();
    const result = value(f, block.result);
    switch (result.kind) {
        case 'lens':
            if (block.cleanup.length)
                return defer(
                    f,
                    result,
                    (inner) => clean(inner, block.cleanup),
                    cleanupValueUses(block.cleanup),
                );
            break;
        case 'boxed':
        case 'scalar':
        case 'inline':
        case 'unit':
            break;
        default:
            result satisfies never;
            return unsupported(`Block result ${block.result}`);
    }
    clean(f, block.cleanup);
    return result;
}

function lowerBorrow(f: FunctionState, i: Of<'borrow'>): void {
    const loan = f.low.loans.get(i.loan) ?? unsupported('Missing loan');
    const direct = f.directValues.get(i.lens);
    if (direct) {
        if (loan.owners) {
            f.directPlaces.set(loan.place, direct);
            f.placeTypes.set(loan.place, endpoint(f.low, f.types.get(i.lens)!));
        }
        f.directLoans.set(i.loan, direct);
        return;
    }
    const lens = lensOf(value(f, i.lens), 'borrow lens');
    if (loan.owners) {
        f.places.set(loan.place, lens);
        f.placeTypes.set(loan.place, endpoint(f.low, f.types.get(i.lens)!));
    }
    f.loans.set(i.loan, lens);
}

function lowerTrap(f: FunctionState, i: Of<'trap'>): void {
    const diagnostics = (f.low.module.traps ??= []);
    const code = 10 + diagnostics.length;
    diagnostics.push(i.diagnostic);
    f.b.trap(code);
}

/** Lowers an instruction and names its value. A boxed value records its disposer in its header. */
function define(f: FunctionState, i: ValueInstruction): void {
    const { low, b } = f;
    const { id, layout: type } = i.out;
    f.types.set(id, type);
    if (i.out.type.tag === 'flow') f.lensValues.add(id);
    const saved = saveValue(f, lowerInstruction(f, i));
    // Only a genuine box gets a disposer header. A scalar or inline aggregate stays raw until a
    // consuming edge materializes it with its own header; a lens or unit keeps its own form.
    // What was borrowed has a header already.
    if (
        saved.kind === 'boxed' &&
        i.op !== 'borrow-read' &&
        !f.lensValues.has(id) &&
        layout(low, type).kind !== 'unit'
    )
        b.disposerHeader(saved.pointer, tableIndex(low, disposer(low, type)));
    f.values.set(id, saved);
}

function lowerInstruction(f: FunctionState, i: ValueInstruction): LoweredValue {
    switch (i.op) {
        case 'constant': {
            const scalar = literalScalar(f.low, i.out.layout, i.value);
            if (scalar) return scalarValue(i.out.layout, scalar.type, scalar.value);
            return valueFromPointer(f.low, i.out, literal(f.b, i.value));
        }
        case 'string':
            return valueFromPointer(f.low, i.out, lowerString(f, i));
        case 'tuple': {
            const plan = f.inlineValues.has(i.out.id)
                ? inlineRecordPlanForLayout(f.low, i.out.layout)
                : undefined;
            if (plan?.kind === 'record') {
                const fields = i.items.map((v, n) => {
                    const field = plan.fields[n]!;
                    const raw = readScalar(f, value(f, v), 'tuple item');
                    return scalarValue(field.layout, field.type, f.b.save(raw, field.type));
                });
                return inlineValue(i.out.layout, plan, fields);
            }
            return valueFromPointer(
                f.low,
                i.out,
                constructRecord(
                    f,
                    i.out.layout,
                    i.items.map((v) => value(f, v)),
                    'tuple item',
                ),
            );
        }
        case 'construct': {
            const plan = f.inlineValues.has(i.out.id)
                ? planForElement(f.low, i.out.layout)
                : undefined;
            if (plan?.kind === 'record' && plan.body !== undefined && i.items.length === 1) {
                const payload = value(f, i.items[0]!);
                if (
                    payload.kind === 'inline' &&
                    sameLayout(f.low, payload.layout, plan.body) &&
                    payload.fields.length === plan.fields.length
                )
                    return inlineValue(i.out.layout, plan, payload.fields);
            }
            return valueFromPointer(f.low, i.out, lowerConstruct(f, i));
        }
        case 'move': {
            const place = i.slot.path.length ? undefined : f.scalarPlaces.get(i.slot.place);
            if (place)
                return scalarValue(
                    place.layout,
                    place.type,
                    get(place.local),
                    place.box !== undefined ? get(place.box) : undefined,
                );
            const direct = directMoveToken(f, i);
            if (direct) return direct;
            return valueFromPointer(f.low, i.out, lowerMove(f, i));
        }
        case 'scalar-read':
        case 'copy-read': {
            if (i.slot.path.length === 0) {
                const place = f.scalarPlaces.get(i.slot.place);
                if (place)
                    return scalarValue(
                        place.layout,
                        place.type,
                        get(place.local),
                        place.box !== undefined ? get(place.box) : undefined,
                    );
            }
            const direct = directCopyRead(f, i);
            if (direct) return direct;
            const slot = ref(f, i.slot);
            return valueFromPointer(
                f.low,
                i.out,
                call(clone(f.low, i.out.layout), call('lens_get', slot.pointer)),
            );
        }
        case 'borrow-read': {
            f.borrowed.add(i.out.id);
            const place = i.slot.path.length ? undefined : f.scalarPlaces.get(i.slot.place);
            if (place)
                return scalarValue(
                    place.layout,
                    place.type,
                    get(place.local),
                    place.box !== undefined ? get(place.box) : undefined,
                );
            if (scalarKind(f.low, i.out.layout) !== undefined) {
                const direct = directScalarRead(f, i);
                if (direct) return direct;
            }
            const rootToken = f.allowDirect ? f.directPlaces.get(i.slot.place) : undefined;
            if (rootToken) {
                const token = extendDirectPlace(f.low, rootToken, i.slot.path);
                if (token && sameLayout(f.low, token.layout, i.out.layout))
                    return valueFromPointer(
                        f.low,
                        i.out,
                        readDirectPlacePointer(f, token, i.out.layout, 'borrow-read'),
                    );
            }
            return valueFromPointer(f.low, i.out, call('lens_get', ref(f, i.slot).pointer));
        }
        case 'acquire': {
            f.lensSlots.set(i.out.id, i.slot);
            if (f.scalarAcquires.has(i.out.id)) return unitValue();
            const scalarValuePlace = f.scalarValueAcquires.get(i.out.id);
            if (scalarValuePlace !== undefined) {
                const scalar = f.scalarPlaces.get(scalarValuePlace);
                if (scalar && i.slot.path.length === 0) {
                    f.directValues.set(i.out.id, {
                        layout: scalar.layout,
                        base: {
                            kind: 'scalar-value',
                            layout: scalar.layout,
                            value: get(scalar.local),
                        },
                        path: [],
                    });
                    return unitValue();
                }
            }
            if (f.allowDirect) {
                const direct = f.directPlaces.get(i.slot.place);
                if (direct) {
                    const token = extendDirectPlace(f.low, direct, i.slot.path);
                    if (!token) return unsupported('Direct acquire leaves its place path');
                    f.directValues.set(i.out.id, token);
                    return unitValue();
                }
                if (f.directAcquires.has(i.out.id)) {
                    const base = f.places.get(i.slot.place);
                    const placeLayout = f.placeTypes.get(i.slot.place);
                    if (base?.storage && placeLayout) {
                        const token = directPlaceForLens(f.low, base, placeLayout, i.slot.path);
                        if (token) {
                            f.directValues.set(i.out.id, token);
                            return unitValue();
                        }
                    }
                }
                if (f.elidedAcquires.has(i.out.id) && i.slot.path.length === 0) {
                    const base = f.places.get(i.slot.place);
                    if (base) return lensValue(base.pointer, true, base.storage);
                }
            }
            return valueFromPointer(f.low, i.out, f.b.reborrow(ref(f, i.slot).pointer));
        }
        case 'lens-tuple':
            f.lensTuples.set(i.out.id, i.items);
            return valueFromPointer(
                f.low,
                i.out,
                lensTuple(f, i.items, endpoint(f.low, i.out.layout)),
            );
        case 'lens-construct':
            return valueFromPointer(f.low, i.out, lowerLensConstruct(f, i));
        case 'swap': {
            const written = f.scalarAcquires.get(i.lens);
            if (written !== undefined) return swapScalarPlace(f, i, written);
            const direct = directSwapToken(f, i);
            if (direct) return direct;
            return valueFromPointer(f.low, i.out, lowerSwap(f, i));
        }
        case 'give':
            return lowerGive(f, i);
        case 'loop':
            return lowerLoop(f, i, lowerBlock);
        case 'scope': {
            const result = lowerBlock(f, i.body);
            const token = f.directValues.get(i.body.result);
            if (token && !f.directValues.has(i.out.id)) f.directValues.set(i.out.id, token);
            // A diverging block has no result value; keep the nominal output representation
            // so its dead definition matches the old pointer path without a raw scalar.
            return i.body.diverges ? valueFromPointer(f.low, i.out, unit) : result;
        }
        case 'aslens':
            return lowerAsLens(f, i);
        case 'make-callable':
            return valueFromPointer(f.low, i.out, lowerMakeCallable(f, i));
        case 'native':
        case 'invoke':
            return lowerCall(f, i);
        case 'case':
        case 'case-focus':
            return lowerCase(f, i, lowerBlock);
        case 'try':
            return lowerTry(f, i, lowerBlock);
        case 'throw':
            return lowerThrow(f, i);
        // Specialization expands these, so concrete code has none.
        case 'record':
        case 'need':
        case 'inject':
        case 'supply':
        case 'widen':
        case 'variant':
        case 'lens-variant':
            break;
        default:
            i satisfies never;
    }
    return unsupported(`Concrete operation ${i.op}`);
}

function lowerString(f: FunctionState, i: Of<'string'>): I {
    const { low, b } = f;
    let result = text(low, b, i.head);
    for (const part of i.parts) {
        const shown = call(
            display(low, f.types.get(part.value)!),
            pointerWord(f, value(f, part.value), 'interpolation operand'),
        );
        result = b.save(call('string_concat', result, shown));
        result = b.save(call('string_concat', result, text(low, b, part.tail)));
    }
    return result;
}

/** Builds one physical record from lowered field values using `layout.ts` accessors. */
function constructRecord(
    f: FunctionState,
    id: string,
    values: readonly LoweredValue[],
    operation: string,
): I {
    const { low, b } = f;
    const physical = physicalLayout(low, id);
    if (physical.fields.length !== values.length)
        unsupported(`Record ${id} expects ${physical.fields.length} fields, got ${values.length}`);
    const record = b.alloc(physical.size);
    physical.fields.forEach((field, n) => {
        const input = values[n]!;
        const value =
            field.access === 'inline'
                ? readScalar(f, input, operation)
                : pointerWord(f, input, operation);
        b.emit(storeField(field, record, value));
    });
    return record;
}

function lowerConstruct(f: FunctionState, i: Of<'construct'>): I {
    const { low } = f;
    const values = i.items.map((v) => value(f, v));
    const inner =
        values.length === 0
            ? unit
            : values.length === 1
              ? pointerWord(f, values[0]!, 'constructor payload')
              : constructRecord(
                    f,
                    variantLayout(low, i.out.layout, i.name),
                    values,
                    'constructor payload',
                );
    return call('make_union', i32(tag(low, i.name)), inner);
}

function lowerMove(f: FunctionState, i: Of<'move'>): I {
    const { b } = f;
    const lens = ref(f, i.slot);
    const result = b.save(call('lens_get', lens.pointer));
    b.emit(drop(call('lens_set', lens.pointer, unit)));
    if (!i.slot.path.length) f.placeTypes.delete(i.slot.place);
    return result;
}

function lensTuple(f: FunctionState, items: string[], layoutId: string): I {
    return partsLens(
        f,
        items.map((v) => pointerWord(f, value(f, v), 'lens tuple item')),
        layoutId,
    );
}

function lowerLensConstruct(f: FunctionState, i: Of<'lens-construct'>): I {
    const payload =
        i.items.length === 1
            ? pointerWord(f, value(f, i.items[0]), 'constructor lens payload')
            : lensTuple(f, i.items, variantLayout(f.low, endpoint(f.low, i.out.layout), i.name));
    return f.b.lens(3, payload, tag(f.low, i.name));
}

/** Writes a place that is kept in a typed local, and gives what it held. */
function swapScalarPlace(f: FunctionState, i: Of<'swap'>, id: string): LoweredValue {
    const { b } = f;
    const place = f.scalarPlaces.get(id) ?? unsupported(`Missing scalar place ${id}`);
    const old =
        layout(f.low, i.out.layout).kind === 'unit'
            ? unitValue()
            : scalarValue(
                  i.out.layout,
                  place.type,
                  b.save(get(place.local), place.type),
                  place.box !== undefined ? b.save(get(place.box)) : undefined,
              );
    b.emit(set(place.local, readScalar(f, value(f, i.value), 'swap value')));
    return old;
}

function lowerSwap(f: FunctionState, i: Of<'swap'>): I {
    const { b, low } = f;
    const lens = lensOf(value(f, i.lens), 'swap lens');
    const replacement = value(f, i.value);
    const replacementLayout = f.types.get(i.value)!;
    const slot = f.lensSlots.get(i.lens);
    // Between reading the old value and writing the new one.
    const reshape = (): void => {
        if (!makesTupleLenses(low) || layout(low, replacementLayout).kind !== 'record') return;
        const shape = tupleShape(f, replacementLayout, true);
        b.emit(drop(call('lens_reshape', lens.pointer, shape)));
    };
    if (slot && slot.path.length) {
        const target = layoutAtSlot(f, slot);
        const composite = f.places.get(slot.place)?.composite;
        if (!composite && target && !sameLayout(low, target, replacementLayout)) {
            const result = b.save(call('lens_get', lens.pointer));
            reshape();
            if (rebuildPlacePath(f, slot, replacement, replacementLayout) === undefined)
                b.emit(
                    drop(call('lens_set', lens.pointer, pointerWord(f, replacement, 'swap value'))),
                );
            if (!lens.noFinish) b.finish(lens.pointer);
            return result;
        }
    }
    const result = b.save(call('lens_get', lens.pointer));
    reshape();
    b.emit(drop(call('lens_set', lens.pointer, pointerWord(f, value(f, i.value), 'swap value'))));
    if (!lens.noFinish) b.finish(lens.pointer);
    if (slot && !slot.path.length) rebuildPlacePath(f, slot, replacement, replacementLayout);
    return result;
}

function lowerGive(f: FunctionState, i: Of<'give'>): LensValue {
    const lens = 'loan' in i.from ? f.loans.get(i.from.loan) : f.places.get(i.from.place);
    return lens ?? unsupported('Missing owned lens');
}

function lowerAsLens(f: FunctionState, i: Of<'aslens'>): LensValue {
    const lens = lensValue(
        f.b.own(pointerWord(f, value(f, i.initial), 'aslens backing')),
        false,
        true,
    );
    f.places.set(i.backing, lens);
    f.placeTypes.set(i.backing, f.types.get(i.initial)!);
    return defer(
        f,
        lens,
        (inner) => {
            const result = lowerBlock(inner, i.cleanup);
            inner.b.emit(
                drop(
                    call(
                        disposer(f.low, i.cleanup.layout),
                        dropPointer(inner, result, 'aslens cleanup result'),
                    ),
                ),
            );
        },
        blockValueUses(i.cleanup),
    );
}

function lowerMakeCallable(f: FunctionState, i: Of<'make-callable'>): I {
    const { low, b } = f;
    const callable = low.callables.get(i.callable)!;
    const env = constructRecord(
        f,
        callable.environment,
        i.captures.map((c) => value(f, c.value)),
        'closure capture',
    );
    const physical = physicalLayout(low, callable.layout);
    const values = layout(low, callable.layout).fields.map((field) => {
        if (field.name === 'environment') return env;
        if (field.name === 'dispose') return tableIndex(low, low.wrappers.get(callable.dispose)!);
        // A member that never escapes is only called directly; its
        // indirect-call slots are empty, as in C and Go (0 is null).
        const entry = callable.entries.find((e) => e.field === field.name);
        return entry?.wrapper ? tableIndex(low, low.wrappers.get(entry.wrapper)!) : i32(0);
    });
    const record = b.alloc(physical.size);
    physical.fields.forEach((field, n) => {
        if (field.access === 'inline') unsupported('Callable record field cannot be inline');
        b.emit(storeField(field, record, values[n]!));
    });
    return record;
}
