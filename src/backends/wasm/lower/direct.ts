import type { ConcreteInstruction } from '@/src/concrete-ir/concrete-ir.ts';
import { add, load, op, store } from '../runtime.ts';
import { call, i32, iff, type Instruction as I } from '../syntax.ts';
import {
    directIndexCall,
    directSizeCall,
    directSwapElementsCall,
    nativeCallName,
    scalarReaderCall,
    sameLayout,
    staticPath,
    type ScalarLensReader,
} from './access.ts';
import { emitFailure, finishAll } from './failure.ts';
import { layout, raise, scalarKind, unsupported } from './module.ts';
import { endpoint } from './patterns.ts';
import {
    boxedValue,
    lensOf,
    pointerWord,
    readScalar,
    scalarValue,
    unitValue,
    value,
    type FunctionState,
    type LoweredValue,
} from './state.ts';

type CallInstruction = Extract<ConcreteInstruction, { op: 'native' | 'invoke' }>;
type ScalarReadInstruction = Extract<ConcreteInstruction, { op: 'scalar-read' | 'copy-read' }>;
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
    const name = nativeCallName(f.low, i);
    if (name === 'dup' && i.args.length === 1) {
        const token = f.directValues.get(i.args[0]!);
        if (token) {
            if (
                scalarKind(f.low, token.layout) === undefined ||
                !sameLayout(f.low, token.layout, i.out.layout)
            )
                return unsupported('Direct dup on a non-scalar element');
            return boxedValue(i.out.layout, load(token.address));
        }
    }
    const layoutOf = layoutsOf(f);
    if (name === 'size' && directSizeCall(f.low, i, layoutOf)) return lowerDirectSize(f, i);
    if (name === 'swapElements' && directSwapElementsCall(f.low, i, layoutOf))
        return lowerDirectSwapElements(f, i);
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
    const address = b.save(add(load(vector), op('i32.mul', op('i32.wrap_i64', index), i32(4))));
    f.directValues.set(i.out.id, { layout: plan.elementLayout, address: address });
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

function lowerDirectSize(f: FunctionState, i: CallInstruction): LoweredValue {
    const { b } = f;
    const lens = lensOf(value(f, i.args[0]!), 'size lens');
    const length = b.save(op('i64.extend_i32_u', load(call('lens_get', lens.pointer), 4)), 'i64');
    finishAll(f, adaptersOf(f, i));
    return scalarValue(i.out.layout, 'i64', length);
}

function lowerDirectSwapElements(f: FunctionState, i: CallInstruction): LoweredValue {
    const { b } = f;
    const firstId = i.args[0]!,
        secondId = i.args[1]!,
        lensId = i.args[2]!;
    const first = b.save(readScalar(f, value(f, firstId), 'swap index'), 'i64');
    const second = b.save(readScalar(f, value(f, secondId), 'swap index'), 'i64');
    const lens = lensOf(value(f, lensId), 'swapElements lens');
    const vector = b.save(call('lens_get', lens.pointer));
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
    const address = b.save(add(load(vector), op('i32.mul', op('i32.wrap_i64', first), i32(4))));
    b.emit(iff(op('i64.ge_u', second, length()), failAt(secondId)));
    const other = add(load(vector), op('i32.mul', op('i32.wrap_i64', second), i32(4)));
    const old = b.save(load(address));
    b.emit(store(address, load(other)));
    b.emit(store(other, old));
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

/** Writes one scalar reference through a proven direct element slot, preserving the old value. */
export function directSwapToken(f: FunctionState, i: SwapInstruction): LoweredValue | undefined {
    if (!f.allowDirect) return undefined;
    const token = f.directValues.get(i.lens);
    if (!token) return undefined;
    const { low, b } = f,
        element = token.layout;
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
