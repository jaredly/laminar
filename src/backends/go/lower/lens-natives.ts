import { same, type Expr } from '@/src/backend/imperative/code.ts';
import type { ConcreteABI } from '@/src/concrete-ir/concrete-ir.ts';
import type { Statement } from '../syntax.ts';
import { goText } from './code.ts';
import { copyRead } from './copies.ts';
import type { Operands } from './operands.ts';
import {
    declare,
    defer,
    fresh,
    onDemand,
    type CallInstruction,
    type FunctionState,
    type Lens,
} from './state.ts';
import { read } from './storage.ts';
import { swapElements, vectorAt, vectorSlice, vectorUnsliced, writeBytes } from './vectors.ts';

/** A native that reads or gives a lens, being called in place. */
type LensCall = {
    readonly f: FunctionState;
    readonly i: CallInstruction;
    readonly body: Statement[];
    /** The local for its result. */
    readonly name: string;
    readonly operands: Operands;
};

/** Lowers a native that works on a lens in place, if `native` is one. */
export function lowerLensNative(
    f: FunctionState,
    i: CallInstruction,
    native: string | undefined,
    abi: ConcreteABI,
    body: Statement[],
    name: string,
    operands: Operands,
): boolean {
    if (native === undefined) return false;
    // A native that may throw is checked in its wrapper's function.
    const lower = always.get(native) ?? (abi.error ? undefined : unchecked.get(native));
    lower?.({ f, i, body, name, operands });
    return lower !== undefined;
}

const always: ReadonlyMap<string, (call: LensCall) => void> = new Map([
    ['dup', lowerDup],
    ['size', lowerSize],
    ['fst', lowerFst],
    ['[:pop:]', lowerPop],
]);
const unchecked: ReadonlyMap<string, (call: LensCall) => void> = new Map([
    ['swapElements', lowerSwapElements],
    ['writeBytes', lowerWriteBytes],
    ['slice', lowerSlice],
    ['[]', lowerElement],
]);

/**
 * The lens on a vector in argument `n`, the vector's layout, and its value. Reading the value can
 * make a helper, so it is read where the call names it.
 */
function vectorLens(
    { f, i }: LensCall,
    n: number,
): { lens: Lens; vector: string; source: () => Expr } {
    const lens = f.lenses.get(i.args[n]!)!,
        vector = f.low.layouts.endpoint(f.outputLayouts.get(i.args[n]!)!, 'read');
    return { lens, vector, source: () => read(f.low, f.storage.get(lens.view), vector) };
}

function lowerDup({ f, i, body, name }: LensCall): void {
    const { layout, id } = i.out;
    const lens = f.lenses.get(i.args[0]!)!;
    const copy = copyRead(f, f.storage.get(lens.view), layout, body, name, !!i.share);
    f.dataValues.set(id, copy);
    f.values.set(id, () => read(f.low, copy, layout));
    lens.finish(body);
}

function lowerSize(call: LensCall): void {
    const { f, i, body, name } = call;
    const { lens, source } = vectorLens(call, 0);
    // The local exists only if something reads it: Go rejects unused
    // locals, and an unused length has no effect to preserve.
    // The read happens here, where the view has its current contents.
    const length = f.low.code.go`int64(len(${source()}))`;
    const at: Statement[] = [];
    body.push(at);
    f.values.set(
        i.out.id,
        onDemand(name, () => {
            const type = f.low.names.type(i.out.layout);
            at.push(f.locals.declaration(name, type, length, { pure: true }));
        }),
    );
    lens.finish(body);
}

/** `[:pop:]`, which leaves the focused vector one shorter. Its caller knows that it is not empty. */
function lowerPop(call: LensCall): void {
    const { f, i, body, name } = call;
    const { low, storage } = f;
    const { go } = low.code;
    const { lens, vector, source } = vectorLens(call, 0);
    const whole = declare(f, vector, source(), body);
    const last = go`${whole}[len(${whole})-1]`;
    f.values.set(
        i.out.id,
        defer(f, i.out.layout, () => last, body, name, { pure: true }).expression,
    );
    const rest = () => go`${whole}[:len(${whole})-1]`;
    storage.put(lens.view, defer(f, vector, rest, body, fresh(f), { pure: true }));
    lens.finish(body);
}

function lowerSwapElements(call: LensCall): void {
    const { f, i, body, operands } = call;
    const { lens, vector, source } = vectorLens(call, 2);
    const { value } = operands;
    body.push(
        f.low.code
            .go`${swapElements(f.low, vector)}(${source()}, ${value(i.args[0]!)}, ${value(i.args[1]!)})`,
    );
    f.values.set(i.out.id, () => f.low.code.zero(i.out.layout));
    lens.finish(body);
}

function lowerWriteBytes(call: LensCall): void {
    const { f, i, body, operands } = call;
    const { lens, vector, source } = vectorLens(call, 1);
    body.push(
        f.low.code.go`${writeBytes(f.low, vector)}(${operands.value(i.args[0]!)}, ${source()})`,
    );
    f.values.set(i.out.id, () => f.low.code.zero(i.out.layout));
    lens.finish(body);
}

/** The view is a slice of its own over the parent's array, so writes through it need no write-back. */
function lowerSlice(call: LensCall): void {
    const { f, i, body, operands } = call;
    const { low, locals, storage } = f;
    const { go } = low.code;
    const { value } = operands;
    const { lens: parent, vector, source } = vectorLens(call, 2);
    const type = low.names.type(vector);
    const original = fresh(f),
        header = fresh(f),
        at = fresh(f);
    body.push(
        locals.declaration(
            original,
            type,
            go`${vectorSlice(low, vector)}(${source()}, ${value(i.args[0]!)}, ${value(i.args[1]!)})`,
        ),
        locals.declaration(header, type, original),
        locals.declaration(at, goText`*${type}`, locals.address(header)),
    );
    const view = storage.own({ expression: go`*${at}`, layout: vector, address: at });
    f.lenses.set(i.out.id, {
        view,
        finish: (body) => {
            const d = storage.get(view);
            if (Array.isArray(d) || !same(d.address, at))
                body.push(go`*${at} = ${read(low, d, vector)}`);
            body.push(go`${vectorUnsliced(low, vector)}(*${at}, ${original})`);
            parent.finish(body);
        },
    });
}

/**
 * The lens `[]` on one element. It lives in the slice's backing array, so writing through its
 * address updates the vector in place.
 */
function lowerElement(call: LensCall): void {
    const { f, i, body, operands } = call;
    const { low, locals, storage } = f;
    const { go } = low.code;
    const { lens: parent, vector, source } = vectorLens(call, 1);
    const item = low.layouts.element(vector);
    const at = fresh(f);
    body.push(
        locals.declaration(
            at,
            goText`*${low.names.type(item)}`,
            go`${vectorAt(low, vector)}(${source()}, ${operands.value(i.args[0]!)})`,
        ),
    );
    const view = storage.own({ expression: go`*${at}`, layout: item, address: at });
    const readOnly = f.reading.lenses.has(i.out.id);
    f.lenses.set(i.out.id, {
        view,
        readOnly,
        finish: (body) => {
            const d = storage.get(view);
            // Restoring the element's own live contents changes nothing.
            if (!readOnly && (Array.isArray(d) || !same(d.address, at)))
                body.push(go`*${at} = ${read(low, d, item)}`);
            parent.finish(body);
        },
    });
}

/** The lens on a pair's first part, which ends as the lens on the pair does. */
function lowerFst({ f, i }: LensCall): void {
    const parent = f.lenses.get(i.args[0]!)!;
    f.lenses.set(i.out.id, {
        view: f.storage.project(parent.view, [0]),
        finish: parent.finish,
    });
}
