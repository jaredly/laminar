import type { ConcreteInstruction } from '@/src/concrete-ir/concrete-ir.ts';
import { loadField, storeField } from '../layout.ts';
import { add, load, op, store } from '../runtime.ts';
import { call, get, i32, i64, iff, set, type Instruction as I } from '../syntax.ts';
import {
    directIndexCall,
    directSizeCall,
    directSwapElementsCall,
    directVectorMoveCall,
    directVectorPushCall,
    directVectorTakeLastCall,
    nativeCallName,
    scalarReaderCall,
    vectorFieldReaderCall,
    type ScalarLensReader,
    type VectorFieldReader,
} from './access.ts';
import {
    copyReadDirectPlace,
    directPlaceForLens,
    dupDirectPlace,
    extendDirectPlace,
    inlineFieldsFrom,
    materializeInline,
    moveDirectPlace,
    readDirectPlacePointer,
    readDirectPlaceScalar,
    swapDirectPlace,
    writeInlineElement,
    type DirectPlace,
} from './direct-place.ts';
import { emitFailure, finishAll } from './failure.ts';
import { headerField, layout, raiseRecord, sameLayout, scalarKind, unsupported } from './module.ts';
import { endpoint } from './patterns.ts';
import {
    boxedValue,
    inlineValue,
    lensOf,
    pointerWord,
    readScalar,
    saveValue,
    scalarValue,
    unitValue,
    value,
    type FunctionState,
    type LoweredValue,
} from './state.ts';
import { elementBytes, loadStorageField, storeStorageField, vectorPlan } from './storage.ts';
import { appendVectorElement, moveVectorElements } from './natives.ts';

type CallInstruction = Extract<ConcreteInstruction, { op: 'native' | 'invoke' }>;
type ScalarReadInstruction = Extract<
    ConcreteInstruction,
    { op: 'scalar-read' | 'copy-read' | 'borrow-read' }
>;
type SwapInstruction = Extract<ConcreteInstruction, { op: 'swap' }>;

const layoutsOf = (f: FunctionState) => (id: string) => f.types.get(id);

const adaptersOf = (f: FunctionState, i: CallInstruction): string[] =>
    i.args.filter((id) => f.lensValues.has(id)).reverse();

/** Lowers a proven direct call (size, index, dup, swapElements) or returns undefined for the generic path. */
export function lowerDirectCall(f: FunctionState, i: CallInstruction): LoweredValue | undefined {
    if (!f.allowDirect) return undefined;
    const plan = f.directIndex.get(i.out.id);
    if (plan) return lowerDirectIndex(f, i, plan);
    const reader = scalarReaderCall(f.low, i, 0, layoutsOf(f));
    if (reader) return lowerDirectReader(f, i, reader);
    const fieldReader = vectorFieldReaderCall(f.low, i, layoutsOf(f));
    if (fieldReader) return lowerVectorFieldReader(f, i, fieldReader);
    const name = nativeCallName(f.low, i);
    if (name === 'dup' && i.args.length === 1) {
        const token = f.directValues.get(i.args[0]!);
        if (token) return dupDirectPlace(f, token, i.out.layout, i.out.id);
    }
    const layoutOf = layoutsOf(f);
    if (name === 'size' && directSizeCall(f.low, i, layoutOf)) return lowerDirectSize(f, i);
    if (name === 'swapElements' && directSwapElementsCall(f.low, i, layoutOf))
        return lowerDirectSwapElements(f, i);
    if (name === 'vectorPush' && directVectorPushCall(f.low, i, layoutOf))
        return lowerDirectVectorPush(f, i);
    if (name === 'vectorTakeLast' && directVectorTakeLastCall(f.low, i, layoutOf))
        return lowerDirectVectorTakeLast(f, i);
    if (name === 'vectorMove' && directVectorMoveCall(f.low, i, layoutOf))
        return lowerDirectVectorMove(f, i);
    return undefined;
}

function lowerDirectIndex(
    f: FunctionState,
    i: CallInstruction,
    plan: {
        readonly index: string;
        readonly parent: string;
        readonly adapters: readonly string[];
        readonly elementLayout: string;
        readonly vectorLayout: string;
    },
): LoweredValue {
    const { low, b } = f;
    const check = directIndexCall(low, i, layoutsOf(f));
    if (
        !check ||
        !sameLayout(low, check.element, plan.elementLayout) ||
        !sameLayout(low, check.vector, plan.vectorLayout)
    )
        return unsupported('Invalid direct index plan');
    const storage = vectorPlan(low, plan.vectorLayout);
    const stride = storage?.stride ?? 4;
    const lengthField = headerField(low, plan.vectorLayout, 1);
    // Keep the original i64 unsigned comparison against the zero-extended length, including
    // negative indices, before narrowing the index for the address computation.
    const index = b.save(readScalar(f, value(f, plan.index), 'index operand'), 'i64');
    const parentToken = f.directValues.get(plan.parent);
    const vector = parentToken
        ? b.save(readDirectPlacePointer(f, parentToken, plan.vectorLayout, 'index parent'))
        : b.save(call('lens_get', lensOf(value(f, plan.parent), 'index parent').pointer));
    const length = (): I => op('i64.extend_i32_u', loadField(lengthField, vector));
    const failure = b.into(() => {
        const count = b.scalar(length(), 'i64');
        const indexPointer = pointerWord(f, value(f, plan.index), 'index payload');
        raiseRecord(low, b, 'IndexOutOfBounds', [indexPointer, count]);
        emitFailure(f, i, [...plan.adapters]);
    });
    b.emit(iff(op('i64.ge_u', index, length()), failure));
    const place: DirectPlace = {
        layout: plan.elementLayout,
        base: {
            kind: 'vector',
            layout: plan.vectorLayout,
            pointer: vector,
            ...(storage ? { plan: storage } : {}),
        },
        path: [
            {
                kind: 'index',
                fromLayout: plan.vectorLayout,
                toLayout: plan.elementLayout,
                index,
                stride,
            },
        ],
    };
    f.directValues.set(i.out.id, place);
    return unitValue(vector);
}

function lowerDirectReader(
    f: FunctionState,
    i: CallInstruction,
    reader: ScalarLensReader,
): LoweredValue {
    const { low } = f,
        argId = i.args[0]!;
    const token = f.directValues.get(argId);
    let place: DirectPlace | undefined;
    if (token) {
        if (!sameLayout(low, token.layout, reader.paramReadLayout))
            return unsupported('Direct reader token layout mismatch');
        place = extendDirectPlace(low, token, reader.readPath);
        if (!place || !sameLayout(low, place.layout, reader.readLayout))
            return unsupported('Direct reader token path mismatch');
    } else {
        const argLayout = f.types.get(argId);
        if (!argLayout || layout(low, argLayout).origin.kind !== 'lens')
            return unsupported('Direct reader requires a lens argument');
        const focused = endpoint(low, argLayout);
        if (!sameLayout(low, focused, reader.paramReadLayout))
            return unsupported('Direct reader lens layout mismatch');
        const lens = lensOf(value(f, argId), 'reader lens');
        place = directPlaceForLens(low, lens, focused, reader.readPath);
        if (!place || !sameLayout(low, place.layout, reader.readLayout))
            return unsupported('Direct reader lens path mismatch');
    }
    // Read before any adapter completion, then finish the argument exactly as the call did.
    const read = saveValue(f, readDirectPlaceScalar(f, place, reader.readLayout));
    finishAll(f, adaptersOf(f, i));
    if (read.kind === 'scalar') return scalarValue(i.out.layout, read.type, read.value, read.box);
    if (read.kind === 'boxed') return { ...read, layout: i.out.layout };
    return unsupported('Direct reader returned a non-value');
}

/**
 * Inlines a small vector-field reader (key/left/right and the guarded height reader). The bounds
 * check, IndexOutOfBounds payload and adapter cleanup match the callee exactly, but the field is
 * read from inline storage without boxing an argument or a boxed return value per call.
 */
function lowerVectorFieldReader(
    f: FunctionState,
    i: CallInstruction,
    reader: VectorFieldReader,
): LoweredValue {
    const { low, b } = f;
    const index = b.save(readScalar(f, value(f, i.args[0]!), 'reader index'), 'i64');
    const adapters = adaptersOf(f, i);
    const parentToken = f.directValues.get(i.args[1]!);
    const field = reader.field,
        stride = reader.plan.stride;
    const dataField = headerField(low, reader.vectorLayout, 0),
        lengthField = headerField(low, reader.vectorLayout, 1);
    const readField = (): I => {
        const header = parentToken
            ? b.save(readDirectPlacePointer(f, parentToken, reader.vectorLayout, 'reader vector'))
            : b.save(call('lens_get', lensOf(value(f, i.args[1]!), 'reader lens').pointer));
        const length = (): I => op('i64.extend_i32_u', loadField(lengthField, header));
        const failure = b.into(() => {
            const count = b.scalar(length(), 'i64');
            const indexPointer = pointerWord(
                f,
                scalarValue(reader.indexLayout, 'i64', index),
                'reader index payload',
            );
            raiseRecord(low, b, 'IndexOutOfBounds', [indexPointer, count]);
            emitFailure(f, i, [...adapters]);
        });
        b.emit(iff(op('i64.ge_u', index, length()), failure));
        const address = add(
            loadField(dataField, header),
            op('i32.mul', op('i32.wrap_i64', index), i32(stride)),
        );
        return loadStorageField(field, address);
    };
    if (reader.guard) {
        const result = b.local(field.type);
        const guard = b.into(() => b.emit(set(result, i64(reader.guard!.value))));
        const read = b.into(() => b.emit(set(result, readField())));
        b.emit(iff(op('i64.lt_s', index, i64(reader.guard.threshold)), guard, read));
        finishAll(f, adapters);
        return scalarValue(i.out.layout, field.type, get(result));
    }
    const result = b.save(readField(), field.type);
    finishAll(f, adapters);
    return scalarValue(i.out.layout, field.type, result);
}

function lowerDirectVectorPush(f: FunctionState, i: CallInstruction): LoweredValue {
    const { low, b } = f;
    const check = directVectorPushCall(low, i, layoutsOf(f));
    if (!check) return unsupported('Invalid direct vectorPush plan');
    const lens = lensOf(value(f, i.args[0]!), 'vectorPush lens');
    const header = b.save(call('lens_get', lens.pointer));
    const plan = vectorPlan(low, check.vector);
    const input = value(f, i.args[1]!);
    appendVectorElement(b, header, plan, (at) => {
        if (plan) writeInlineElement(f, plan, at, input);
        else b.emit(store(at, pointerWord(f, input, 'vector push value')));
    });
    finishAll(f, adaptersOf(f, i));
    return unitValue();
}

function lowerDirectVectorTakeLast(f: FunctionState, i: CallInstruction): LoweredValue {
    const { low, b } = f;
    const check = directVectorTakeLastCall(low, i, layoutsOf(f));
    if (!check) return unsupported('Invalid direct vectorTakeLast plan');
    const lens = lensOf(value(f, i.args[0]!), 'vectorTakeLast lens');
    const header = b.save(call('lens_get', lens.pointer));
    const plan = vectorPlan(low, check.vector);
    const stride = plan?.stride ?? 4;
    const dataField = headerField(low, check.vector, 0),
        lengthField = headerField(low, check.vector, 1);
    const length = b.save(op('i32.sub', loadField(lengthField, header), i32(1)));
    b.emit(storeField(lengthField, header, length));
    const address = b.save(add(loadField(dataField, header), elementBytes(length, stride)));
    const adapters = adaptersOf(f, i);
    if (!plan) {
        const pointer = b.save(load(address));
        finishAll(f, adapters);
        return boxedValue(i.out.layout, pointer);
    }
    if (plan.kind === 'scalar') {
        const field = plan.fields[0]!;
        const raw = b.save(loadStorageField(field, address), field.type);
        finishAll(f, adapters);
        return scalarValue(i.out.layout, field.type, raw);
    }
    if (f.inlineValues.has(i.out.id)) {
        const fields = inlineFieldsFrom(f, plan, address);
        finishAll(f, adapters);
        return inlineValue(i.out.layout, plan, fields);
    }
    const pointer = b.save(materializeInline(f, plan, address));
    finishAll(f, adapters);
    return boxedValue(i.out.layout, pointer);
}

function lowerDirectVectorMove(f: FunctionState, i: CallInstruction): LoweredValue {
    const { low, b } = f;
    const check = directVectorMoveCall(low, i, layoutsOf(f));
    if (!check) return unsupported('Invalid direct vectorMove plan');
    const from = b.save(readScalar(f, value(f, i.args[1]!), 'vector move from'), 'i64');
    const to = b.save(readScalar(f, value(f, i.args[2]!), 'vector move to'), 'i64');
    const lens = lensOf(value(f, i.args[0]!), 'vectorMove lens');
    const header = b.save(call('lens_get', lens.pointer));
    const plan = vectorPlan(low, check.vector);
    moveVectorElements(low, b, header, from, to, plan?.stride ?? 4);
    finishAll(f, adaptersOf(f, i));
    return unitValue();
}

function lowerDirectSize(f: FunctionState, i: CallInstruction): LoweredValue {
    const { low, b } = f;
    const argId = i.args[0]!;
    const vectorLayout = endpoint(low, f.types.get(argId)!);
    const token = f.directValues.get(argId);
    const vector = token
        ? b.save(readDirectPlacePointer(f, token, vectorLayout, 'size vector'))
        : b.save(call('lens_get', lensOf(value(f, argId), 'size lens').pointer));
    const length = b.save(
        op('i64.extend_i32_u', loadField(headerField(low, vectorLayout, 1), vector)),
        'i64',
    );
    finishAll(f, adaptersOf(f, i));
    return scalarValue(i.out.layout, 'i64', length);
}

function lowerDirectSwapElements(f: FunctionState, i: CallInstruction): LoweredValue {
    const { low, b } = f;
    const lensId = i.args[0]!,
        firstId = i.args[1]!,
        secondId = i.args[2]!;
    const first = b.save(readScalar(f, value(f, firstId), 'swap index'), 'i64');
    const second = b.save(readScalar(f, value(f, secondId), 'swap index'), 'i64');
    const vectorLayout = endpoint(low, f.types.get(lensId)!);
    const token = f.directValues.get(lensId);
    const vector = token
        ? b.save(readDirectPlacePointer(f, token, vectorLayout, 'swapElements vector'))
        : b.save(call('lens_get', lensOf(value(f, lensId), 'swapElements lens').pointer));
    const storage = vectorPlan(low, vectorLayout);
    const stride = storage?.stride ?? 4;
    const dataField = headerField(low, vectorLayout, 0),
        lengthField = headerField(low, vectorLayout, 1);
    const adapters = adaptersOf(f, i);
    const length = (): I => op('i64.extend_i32_u', loadField(lengthField, vector));
    const failAt = (argId: string): I[] =>
        b.into(() => {
            const count = b.scalar(length(), 'i64');
            const index = pointerWord(f, value(f, argId), 'swap index payload');
            raiseRecord(f.low, b, 'IndexOutOfBounds', [index, count]);
            emitFailure(f, i, [...adapters]);
        });
    b.emit(iff(op('i64.ge_u', first, length()), failAt(firstId)));
    const address = b.save(
        add(loadField(dataField, vector), op('i32.mul', op('i32.wrap_i64', first), i32(stride))),
    );
    b.emit(iff(op('i64.ge_u', second, length()), failAt(secondId)));
    const other = add(
        loadField(dataField, vector),
        op('i32.mul', op('i32.wrap_i64', second), i32(stride)),
    );
    if (storage) {
        const pairs = storage.fields.map((field) => {
            const a = b.save(loadStorageField(field, address), field.type);
            const c = b.save(loadStorageField(field, other), field.type);
            return { field, a, c };
        });
        for (const { field, a, c } of pairs) {
            b.emit(storeStorageField(field, address, c));
            b.emit(storeStorageField(field, other, a));
        }
    } else {
        const old = b.save(load(address));
        b.emit(store(address, load(other)));
        b.emit(store(other, old));
    }
    finishAll(f, adapters);
    return unitValue();
}

function readableDirectPlace(
    f: FunctionState,
    slot: ScalarReadInstruction['slot'],
): DirectPlace | undefined {
    const { low } = f;
    const token = f.directPlaces.get(slot.place);
    if (token) return extendDirectPlace(low, token, slot.path);
    if (f.unstablePlaces.has(slot.place)) return undefined;
    const placeLayout = f.placeTypes.get(slot.place);
    if (!placeLayout) return undefined;
    const base = f.places.get(slot.place);
    if (!base) return undefined;
    return directPlaceForLens(low, base, placeLayout, slot.path);
}

/** Reads a scalar through a short-lived index or a fixed tuple projection without projection lenses. */
export function directScalarRead(
    f: FunctionState,
    i: ScalarReadInstruction,
): LoweredValue | undefined {
    if (!f.allowDirect) return undefined;
    const { low } = f,
        outLayout = i.out.layout;
    if (scalarKind(low, outLayout) === undefined) return undefined;
    const place = readableDirectPlace(f, i.slot);
    if (!place || !sameLayout(low, place.layout, outLayout)) return undefined;
    return readDirectPlaceScalar(f, place, outLayout);
}

/** Copies a direct place value without constructing a projection lens. */
export function directCopyRead(
    f: FunctionState,
    i: ScalarReadInstruction,
): LoweredValue | undefined {
    if (!f.allowDirect) return undefined;
    const { low } = f,
        outLayout = i.out.layout;
    if (scalarKind(low, outLayout) !== undefined) return directScalarRead(f, i);
    const place = readableDirectPlace(f, i.slot);
    if (!place || !sameLayout(low, place.layout, outLayout)) return undefined;
    return copyReadDirectPlace(f, place, outLayout);
}

/** Moves out of a direct place token, clearing the location when a `move` consumes it. */
export function directMoveToken(
    f: FunctionState,
    i: Extract<ConcreteInstruction, { op: 'move' }>,
): LoweredValue | undefined {
    if (!f.allowDirect) return undefined;
    const root = f.directPlaces.get(i.slot.place);
    if (!root) return undefined;
    const token = extendDirectPlace(f.low, root, i.slot.path);
    if (!token) return unsupported('Direct move leaves its place path');
    const moved = moveDirectPlace(f, token, i.out.layout);
    if (!i.slot.path.length) f.placeTypes.delete(i.slot.place);
    return moved;
}

/** Writes one scalar or aggregate into a proven direct location, preserving the old value. */
export function directSwapToken(f: FunctionState, i: SwapInstruction): LoweredValue | undefined {
    if (!f.allowDirect) return undefined;
    const token = f.directValues.get(i.lens);
    if (!token) return undefined;
    return swapDirectPlace(
        f,
        token,
        value(f, i.value),
        f.types.get(i.value),
        i.out.layout,
        f.deadSwaps.has(i.out.id),
    );
}
