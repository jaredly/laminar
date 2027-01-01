import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Statement } from '../syntax.ts';
import { copyRead } from './copies.ts';
import { stringFromUtf8 } from './natives.ts';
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
import { vectorMove } from './vectors.ts';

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
    body: Statement[],
    name: string,
    operands: Operands,
): boolean {
    if (native === undefined) return false;
    const lower = lensNatives.get(native);
    lower?.({ f, i, body, name, operands });
    return lower !== undefined;
}

/** A native that can throw, such as `[]` or `slice`, is called through its wrapper instead. */
const lensNatives: ReadonlyMap<string, (call: LensCall) => void> = new Map([
    ['dup', lowerDup],
    ['size', lowerSize],
    ['stringFromUtf8', lowerFromUtf8],
    ['fst', lowerFst],
    ['[:pop:]', lowerPop],
    ['vectorTakeLast', lowerPop],
    ['vectorPush', lowerPush],
    ['vectorMove', lowerMove],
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

/** The bytes are read here, before anything that follows can change them. */
function lowerFromUtf8(call: LensCall): void {
    const { f, i, body, name } = call;
    const { lens, vector, source } = vectorLens(call, 0);
    const { layout, id } = i.out;
    const decoded = stringFromUtf8(f.low, layout, source(), vector);
    f.values.set(id, defer(f, layout, () => decoded, body, name).expression);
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

/**
 * `vectorPush`, which appends through the lens and leaves the longer vector in its place. A slice
 * view's capped capacity keeps `append` from writing into the owner's next element, and a copy has
 * an array of its own, so growing can only move the vector it was called on.
 */
function lowerPush(call: LensCall): void {
    const { f, i, body, operands } = call;
    const { low, storage } = f;
    const { go } = low.code;
    const { lens, vector, source } = vectorLens(call, 0);
    const whole = declare(f, vector, source(), body);
    storage.put(
        lens.view,
        defer(
            f,
            vector,
            () => go`append(${whole}, ${operands.value(i.args[1]!)})`,
            body,
            fresh(f),
            { pure: true },
        ),
    );
    lens.finish(body);
    f.values.set(i.out.id, low.code.zero(i.out.layout));
}

/**
 * `vectorMove`, which takes the element at `from` to `to`, shifting those between them. The move
 * runs once, here, and the lens reads the very slice it rearranged.
 */
function lowerMove(call: LensCall): void {
    const { f, i, body, operands } = call;
    const { low, storage } = f;
    const { go } = low.code;
    const { lens, vector, source } = vectorLens(call, 0);
    const whole = declare(f, vector, source(), body);
    body.push(
        go`${vectorMove(low, vector)}(${whole}, ${operands.value(i.args[1]!)}, ${operands.value(i.args[2]!)})`,
    );
    storage.put(lens.view, { expression: whole, layout: vector });
    lens.finish(body);
    f.values.set(i.out.id, low.code.zero(i.out.layout));
}

/** The lens on a pair's first part, which ends as the lens on the pair does. */
function lowerFst({ f, i }: LensCall): void {
    const parent = f.lenses.get(i.args[0]!)!;
    f.lenses.set(i.out.id, {
        view: f.storage.project(parent.view, [0]),
        finish: parent.finish,
    });
}
