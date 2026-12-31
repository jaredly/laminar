import type { ConcreteInstruction } from '@/src/concrete-ir/concrete-ir.ts';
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
    sameLayout,
    staticPath,
    vectorFieldReaderCall,
    type ScalarLensReader,
    type VectorFieldReader,
} from './access.ts';
import { emitFailure, finishAll } from './failure.ts';
import { layout, raise, scalarKind, scalarRead, tableIndex, unsupported } from './module.ts';
import { endpoint } from './patterns.ts';
import {
    boxedValue,
    inlineValue,
    lensOf,
    pointerWord,
    readScalar,
    scalarValue,
    unitValue,
    value,
    type DirectAccess,
    type FunctionState,
    type LoweredValue,
    type ScalarValue,
} from './state.ts';
import {
    elementBytes,
    loadStorageField,
    planFieldPath,
    storeStorageField,
    vectorPlan,
    type StorageField,
    type StoragePlan,
} from './storage.ts';
import { appendVectorElement, moveVectorElements } from './natives.ts';
import { disposer } from './values.ts';

type CallInstruction = Extract<ConcreteInstruction, { op: 'native' | 'invoke' }>;
type ScalarReadInstruction = Extract<ConcreteInstruction, { op: 'scalar-read' | 'copy-read' }>;
type SwapInstruction = Extract<ConcreteInstruction, { op: 'swap' }>;

const layoutsOf = (f: FunctionState) => (id: string) => f.types.get(id);

const adaptersOf = (f: FunctionState, i: CallInstruction): string[] =>
    i.args.filter((id) => f.lensValues.has(id)).reverse();

/** A scalar field already resolved inside an inline element, with its address. */
const directField = (token: DirectAccess): { field: StorageField; address: I } | undefined => {
    if (token.field) return { field: token.field, address: token.address };
    if (token.plan?.kind === 'scalar')
        return { field: token.plan.fields[0]!, address: token.address };
    return undefined;
};

/** Materializes an inline element as the standard boxed value, for a conversion boundary. */
function materializeInline(f: FunctionState, plan: StoragePlan, address: I): I {
    const { b } = f;
    if (plan.kind === 'scalar') {
        const field = plan.fields[0]!;
        return b.materializeScalar(
            loadStorageField(field, address),
            field.type,
            tableIndex(f.low, disposer(f.low, field.layout)),
        );
    }
    return b.words(
        plan.fields.map((field) =>
            b.materializeScalar(
                loadStorageField(field, address),
                field.type,
                tableIndex(f.low, disposer(f.low, field.layout)),
            ),
        ),
    );
}

/** Reads each scalar field of an inline record element into a scalar local. */
function inlineFieldsFrom(f: FunctionState, plan: StoragePlan, address: I): ScalarValue[] {
    return plan.fields.map((field) => {
        const raw = f.b.save(loadStorageField(field, address), field.type);
        return scalarValue(field.layout, field.type, raw);
    });
}

/** Writes a replacement value of the element layout into inline element storage. */
function writeInlineElement(
    f: FunctionState,
    plan: StoragePlan,
    address: I,
    input: LoweredValue,
): void {
    const { low, b } = f;
    if (input.kind === 'inline') {
        if (
            input.fields.length !== plan.fields.length ||
            !sameLayout(low, input.layout, plan.layout)
        )
            unsupported('Inline value layout does not match element storage');
        plan.fields.forEach((field, n) =>
            b.emit(storeStorageField(field, address, input.fields[n]!.value)),
        );
        return;
    }
    if (plan.kind === 'scalar') {
        const field = plan.fields[0]!;
        if (input.kind === 'scalar') {
            if (!sameLayout(low, input.layout, field.layout))
                unsupported('Scalar swap layout mismatch');
            b.emit(storeStorageField(field, address, input.value));
            return;
        }
        if (input.kind === 'boxed') {
            if (!sameLayout(low, input.layout, plan.layout))
                unsupported('Boxed swap layout mismatch');
            b.emit(storeStorageField(field, address, scalarRead(low, field.layout, input.pointer)));
            return;
        }
        unsupported(`Cannot store a ${input.kind} value in inline scalar storage`);
    }
    if (input.kind === 'boxed' && sameLayout(low, input.layout, plan.layout)) {
        plan.fields.forEach((field, n) => {
            const fieldPointer = load(input.pointer, n * 4);
            b.emit(storeStorageField(field, address, scalarRead(low, field.layout, fieldPointer)));
        });
        return;
    }
    unsupported(`Cannot store a ${input.kind} value in inline record storage`);
}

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
        if (token) {
            if (!sameLayout(f.low, token.layout, i.out.layout))
                return unsupported('Direct dup layout mismatch');
            const field = directField(token);
            if (field) {
                return scalarValue(
                    i.out.layout,
                    field.field.type,
                    loadStorageField(field.field, field.address),
                );
            }
            if (token.plan?.kind === 'record') {
                if (f.inlineValues.has(i.out.id))
                    return inlineValue(
                        token.layout,
                        token.plan,
                        inlineFieldsFrom(f, token.plan, token.address),
                    );
                return boxedValue(i.out.layout, materializeInline(f, token.plan, token.address));
            }
            if (scalarKind(f.low, token.layout) === undefined)
                return unsupported('Direct dup on a non-scalar element');
            return boxedValue(i.out.layout, load(token.address));
        }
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
    if (!check || !sameLayout(low, check.element, plan.elementLayout))
        return unsupported('Invalid direct index plan');
    const storage = vectorPlan(low, plan.vectorLayout);
    const stride = storage?.stride ?? 4;
    // Keep the original i64 unsigned comparison against the zero-extended length, including
    // negative indices, before narrowing the index for the address computation.
    const index = b.save(readScalar(f, value(f, plan.index), 'index operand'), 'i64');
    const parent = lensOf(value(f, plan.parent), 'index parent');
    const vector = b.save(call('lens_get', parent.pointer));
    const length = (): I => op('i64.extend_i32_u', load(vector, 4));
    const failure = b.into(() => {
        const count = b.scalar(length(), 'i64');
        const indexPointer = pointerWord(f, value(f, plan.index), 'index payload');
        raise(low, b, 'IndexOutOfBounds', b.words([indexPointer, count]));
        emitFailure(f, i, [...plan.adapters]);
    });
    b.emit(iff(op('i64.ge_u', index, length()), failure));
    const offset = op('i32.mul', op('i32.wrap_i64', index), i32(stride));
    const address = b.save(add(load(vector), offset));
    f.directValues.set(i.out.id, {
        layout: plan.elementLayout,
        address,
        ...(storage ? { plan: storage } : {}),
    });
    return unitValue(address);
}

function lowerDirectReader(
    f: FunctionState,
    i: CallInstruction,
    reader: ScalarLensReader,
): LoweredValue {
    const { low, b } = f,
        argId = i.args[0]!;
    const token = f.directValues.get(argId);
    let pointer: I;
    if (token) {
        if (!sameLayout(low, token.layout, reader.paramReadLayout))
            return unsupported('Direct reader token layout mismatch');
        const field = directField(token);
        if (field) {
            if (reader.readPath.length !== 0)
                return unsupported('Direct reader token path mismatch');
            const saved = b.save(loadStorageField(field.field, field.address), field.field.type);
            finishAll(f, adaptersOf(f, i));
            return scalarValue(i.out.layout, field.field.type, saved);
        }
        if (token.plan) {
            const mapped = planFieldPath(token.plan, reader.readPath);
            if (!mapped || !sameLayout(low, mapped.field.layout, reader.readLayout))
                return unsupported('Direct reader token path mismatch');
            const saved = b.save(loadStorageField(mapped.field, token.address), mapped.field.type);
            finishAll(f, adaptersOf(f, i));
            return scalarValue(i.out.layout, mapped.field.type, saved);
        }
        const mapped = staticPath(low, token.layout, reader.readPath);
        if (!mapped || !sameLayout(low, mapped.layout, reader.readLayout))
            return unsupported('Direct reader token path mismatch');
        pointer = load(token.address);
        for (const offset of mapped.offsets) pointer = load(pointer, offset);
    } else {
        const argLayout = f.types.get(argId);
        if (!argLayout || layout(low, argLayout).origin.kind !== 'lens')
            return unsupported('Direct reader requires a lens argument');
        const focused = endpoint(low, argLayout);
        if (!sameLayout(low, focused, reader.paramReadLayout))
            return unsupported('Direct reader lens layout mismatch');
        const mapped = staticPath(low, focused, reader.readPath);
        if (!mapped || !sameLayout(low, mapped.layout, reader.readLayout))
            return unsupported('Direct reader lens path mismatch');
        const lens = lensOf(value(f, argId), 'reader lens');
        pointer = call('lens_get', lens.pointer);
        for (const offset of mapped.offsets) pointer = load(pointer, offset);
    }
    // Read before any adapter completion, then finish the argument exactly as the call did.
    const saved = b.save(pointer);
    finishAll(f, adaptersOf(f, i));
    return boxedValue(i.out.layout, saved);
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
    const field = reader.field,
        stride = reader.plan.stride;
    const readField = (): I => {
        const parent = lensOf(value(f, i.args[1]!), 'reader lens');
        const header = b.save(call('lens_get', parent.pointer));
        const length = (): I => op('i64.extend_i32_u', load(header, 4));
        const failure = b.into(() => {
            const count = b.scalar(length(), 'i64');
            const indexPointer = pointerWord(
                f,
                scalarValue(reader.indexLayout, 'i64', index),
                'reader index payload',
            );
            raise(low, b, 'IndexOutOfBounds', b.words([indexPointer, count]));
            emitFailure(f, i, [...adapters]);
        });
        b.emit(iff(op('i64.ge_u', index, length()), failure));
        const address = add(load(header), op('i32.mul', op('i32.wrap_i64', index), i32(stride)));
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
    const length = b.save(op('i32.sub', load(header, 4), i32(1)));
    b.emit(store(header, length, 4));
    const address = b.save(add(load(header), elementBytes(length, stride)));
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
    const { b } = f;
    const lens = lensOf(value(f, i.args[0]!), 'size lens');
    const length = b.save(op('i64.extend_i32_u', load(call('lens_get', lens.pointer), 4)), 'i64');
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
    const lens = lensOf(value(f, lensId), 'swapElements lens');
    const vector = b.save(call('lens_get', lens.pointer));
    const vectorLayout = endpoint(low, f.types.get(lensId)!);
    const storage = vectorPlan(low, vectorLayout);
    const stride = storage?.stride ?? 4;
    const adapters = adaptersOf(f, i);
    const length = (): I => op('i64.extend_i32_u', load(vector, 4));
    const failAt = (argId: string): I[] =>
        b.into(() => {
            const count = b.scalar(length(), 'i64');
            const index = pointerWord(f, value(f, argId), 'swap index payload');
            raise(f.low, b, 'IndexOutOfBounds', b.words([index, count]));
            emitFailure(f, i, [...adapters]);
        });
    b.emit(iff(op('i64.ge_u', first, length()), failAt(firstId)));
    const address = b.save(
        add(load(vector), op('i32.mul', op('i32.wrap_i64', first), i32(stride))),
    );
    b.emit(iff(op('i64.ge_u', second, length()), failAt(secondId)));
    const other = add(load(vector), op('i32.mul', op('i32.wrap_i64', second), i32(stride)));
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

/** Reads a scalar through a short-lived index or a fixed tuple projection without projection lenses. */
export function directScalarRead(
    f: FunctionState,
    i: ScalarReadInstruction,
): LoweredValue | undefined {
    if (!f.allowDirect) return undefined;
    const { low } = f,
        outLayout = i.out.layout;
    if (scalarKind(low, outLayout) === undefined) return undefined;
    const token = f.directPlaces.get(i.slot.place);
    if (token) {
        if (token.plan) {
            const mapped = planFieldPath(token.plan, i.slot.path);
            if (!mapped || !sameLayout(low, mapped.field.layout, outLayout)) return undefined;
            return scalarValue(
                outLayout,
                mapped.field.type,
                loadStorageField(mapped.field, token.address),
            );
        }
        if (token.field) {
            if (i.slot.path.length !== 0 || !sameLayout(low, token.layout, outLayout))
                return undefined;
            return scalarValue(
                outLayout,
                token.field.type,
                loadStorageField(token.field, token.address),
            );
        }
        const mapped = staticPath(low, token.layout, i.slot.path);
        if (!mapped || !sameLayout(low, mapped.layout, outLayout)) return undefined;
        let pointer: I = load(token.address);
        for (const offset of mapped.offsets) pointer = load(pointer, offset);
        return boxedValue(outLayout, pointer);
    }
    if (f.unstablePlaces.has(i.slot.place)) return undefined;
    const placeLayout = f.placeTypes.get(i.slot.place);
    if (!placeLayout) return undefined;
    const mapped = staticPath(low, placeLayout, i.slot.path);
    if (!mapped || !sameLayout(low, mapped.layout, outLayout)) return undefined;
    const base = f.places.get(i.slot.place);
    if (!base) return undefined;
    let pointer: I = call('lens_get', base.pointer);
    for (const offset of mapped.offsets) pointer = load(pointer, offset);
    return boxedValue(outLayout, pointer);
}

/** Writes one scalar or aggregate into a proven direct element location, preserving the old value. */
export function directSwapToken(f: FunctionState, i: SwapInstruction): LoweredValue | undefined {
    if (!f.allowDirect) return undefined;
    const token = f.directValues.get(i.lens);
    if (!token) return undefined;
    const { low, b } = f;
    const field = directField(token);
    if (field) {
        if (
            scalarKind(low, field.field.layout) === undefined ||
            !sameLayout(low, field.field.layout, i.out.layout)
        )
            return unsupported('Direct field swap layout mismatch');
        const valueLayout = f.types.get(i.value);
        if (!valueLayout || !sameLayout(low, field.field.layout, valueLayout))
            return unsupported('Direct field swap value layout mismatch');
        const old = b.save(loadStorageField(field.field, field.address), field.field.type);
        const replacement = readScalar(f, value(f, i.value), 'swap value');
        b.emit(storeStorageField(field.field, field.address, replacement));
        return scalarValue(i.out.layout, field.field.type, old);
    }
    if (token.plan) {
        if (!sameLayout(low, token.layout, i.out.layout))
            return unsupported('Direct swap element layout mismatch');
        const valueLayout = f.types.get(i.value);
        if (!valueLayout || !sameLayout(low, token.layout, valueLayout))
            return unsupported('Direct swap value layout mismatch');
        const dead = f.deadSwaps.has(i.out.id);
        const old = dead ? undefined : b.save(materializeInline(f, token.plan, token.address));
        writeInlineElement(f, token.plan, token.address, value(f, i.value));
        return dead ? unitValue() : boxedValue(i.out.layout, old!);
    }
    const element = token.layout;
    if (
        scalarKind(low, element) === undefined ||
        scalarKind(low, i.out.layout) === undefined ||
        !sameLayout(low, element, i.out.layout)
    )
        return unsupported('Direct swap on a non-scalar element');
    const valueLayout = f.types.get(i.value);
    if (!valueLayout || !sameLayout(low, element, valueLayout))
        return unsupported('Direct swap value layout mismatch');
    // Read the old reference before evaluating or materializing the replacement, as the lens path
    // does, and replace the slot reference rather than mutating a possibly shared scalar box.
    const old = b.save(load(token.address));
    const replacement = pointerWord(f, value(f, i.value), 'swap value');
    b.emit(store(token.address, replacement));
    return boxedValue(i.out.layout, old);
}
