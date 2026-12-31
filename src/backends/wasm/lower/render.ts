import {
    displayKey,
    displayPlan,
    type DisplayPart,
    type DisplayScalar,
    type DisplayShape,
} from '@/src/display-shape.ts';
import { child, key } from '@/src/keys.ts';
import { add, drop, load, op } from '../runtime.ts';
import { call, func, get, i32, iff, ins, set, type Instruction as I } from '../syntax.ts';
import type { ValueType } from '../syntax.ts';
import { Builder, blockLoop, each } from './builder.ts';
import { element, layout, scalarRead, tag, type WasmLowering } from './module.ts';
import { eachSlot, slotKey, slotValue } from './tables.ts';
import { loadStorageField, vectorPlan, type StoragePlan } from './storage.ts';

/**
 * The host builds the text of an assertion's operands, since it writes numbers, Chars and
 * Strings. A module imports these only if it renders.
 */
function host(low: WasmLowering, name: string, params: ValueType[], ...args: I[]): I {
    const results: ValueType[] = name === 'display_finish' ? ['i32'] : [];
    if (!low.module.imports.some((i) => i.name === name))
        low.module.imports.push({ module: 'laminar', name, params, results });
    return call(name, ...args);
}

/** Append the same text for every value. */
export function appendLiteral(low: WasmLowering, b: Builder, value: string): void {
    const bytes = new TextEncoder().encode(value),
        offset = low.dataEnd;
    low.module.data.push({ offset, bytes });
    low.dataEnd += bytes.length;
    b.emit(host(low, 'display_text', ['i32', 'i32'], i32(offset), i32(bytes.length)));
}

/** The text appended since the last call, as a new String. */
export const finishText = (low: WasmLowering): I => host(low, 'display_finish', []);

/** Append a scalar that is a raw Wasm value, so not a String. */
function appendScalar(low: WasmLowering, b: Builder, scalar: DisplayScalar, value: I): void {
    if (scalar === 'bool')
        b.emit(
            iff(
                value,
                b.into(() => appendLiteral(low, b, 'true')),
                b.into(() => appendLiteral(low, b, 'false')),
            ),
        );
    else if (scalar === 'f64') b.emit(host(low, 'display_float', ['f64'], value));
    else if (scalar === 'i64') b.emit(host(low, 'display_int', ['i64'], value));
    else if (scalar === 'u64') b.emit(host(low, 'display_word', ['i64'], value));
    else if (scalar === 'u8' || scalar === 'u32')
        b.emit(host(low, 'display_word', ['i64'], op('i64.extend_i32_u', value)));
    else b.emit(host(low, 'display_char', ['i32'], value));
}

/** Append an element stored inline in a vector, whose fields are all scalars. */
function appendElement(
    low: WasmLowering,
    b: Builder,
    shape: DisplayShape,
    id: string,
    node: number,
    storage: StoragePlan,
    address: I,
): void {
    const plan = displayPlan((l) => layout(low, l), shape, id, node);
    if (plan.kind === 'text') appendLiteral(low, b, plan.text);
    else if (plan.kind === 'scalar')
        appendScalar(low, b, plan.scalar, loadStorageField(storage.fields[0]!, address));
    else if (plan.kind === 'record')
        for (const part of plan.parts) {
            if (typeof part === 'string') appendLiteral(low, b, part);
            else
                appendElement(
                    low,
                    b,
                    shape,
                    part.layout,
                    part.node,
                    { ...storage, fields: [storage.fields[part.field!]!] },
                    address,
                );
        }
    else throw Error(`A ${plan.kind} is not stored inline`);
}

/**
 * A function of one boxed value of layout `id` that appends it as node `node` of `shape`. It
 * borrows the value.
 */
export function renderer(low: WasmLowering, shape: DisplayShape, id: string, node = 0): string {
    const identity = key('render', id, node, child(key('shape', displayKey(shape))));
    const old = low.renderNames.get(identity);
    if (old) return old;
    const name = `show${low.renderNames.size}`;
    low.renderNames.set(identity, name);
    const fn = func(name, 1),
        b = new Builder(fn),
        p = get('p0');
    low.module.functions.push(fn);
    const plan = displayPlan((l) => layout(low, l), shape, id, node);
    const append = (at: string, n: number, value: I) =>
        b.emit(drop(call(renderer(low, shape, at, n), value)));
    /** The fields are those of the record at `whole`; a part with none is `whole` itself. */
    const parts = (all: DisplayPart[], whole: I) => {
        for (const part of all)
            if (typeof part === 'string') appendLiteral(low, b, part);
            else
                append(
                    part.layout,
                    part.node,
                    part.field === undefined ? whole : load(whole, part.field * 4),
                );
    };
    if (plan.kind === 'text') appendLiteral(low, b, plan.text);
    else if (plan.kind === 'scalar') {
        if (plan.scalar === 'string')
            b.emit(host(low, 'display_quoted', ['i32', 'i32'], load(p), load(p, 4)));
        else appendScalar(low, b, plan.scalar, scalarRead(low, id, p));
    } else if (plan.kind === 'record') parts(plan.parts, p);
    else if (plan.kind === 'union')
        layout(low, id).fields.forEach((f, n) => {
            const side = b.into(() => parts(plan.cases[n]!, load(p, 4)));
            b.emit(iff(op('i32.eq', load(p), i32(tag(low, f.name))), side));
        });
    else if (plan.kind === 'vector') {
        const storage = vectorPlan(low, id),
            stride = storage?.stride ?? 4;
        appendLiteral(low, b, '[:');
        each(b, load(p, 4), (k) => {
            b.emit(
                iff(
                    k,
                    b.into(() => appendLiteral(low, b, ', ')),
                ),
            );
            const address = add(load(p), op('i32.mul', k, i32(stride)));
            const at = element(low, id);
            if (storage) appendElement(low, b, shape, at, plan.element.node, storage, address);
            else append(at, plan.element.node, load(address));
        });
        appendLiteral(low, b, ':]');
    } else if (plan.kind === 'table') {
        const comma = b.local();
        appendLiteral(low, b, plan.value ? 'Map([' : 'Set([');
        eachSlot(b, p, (slot) => {
            b.emit(
                iff(
                    get(comma),
                    b.into(() => appendLiteral(low, b, ', ')),
                ),
            );
            b.emit(set(comma, i32(1)));
            if (plan.value) appendLiteral(low, b, '(');
            append(plan.key.layout, plan.key.node, slotKey(slot));
            if (plan.value) {
                appendLiteral(low, b, ', ');
                append(plan.value.layout, plan.value.node, slotValue(slot));
                appendLiteral(low, b, ')');
            }
        });
        appendLiteral(low, b, '])');
    } else {
        // A loop, so a list's length is not bounded by the stack.
        const rest = b.local(),
            first = b.local();
        b.emit(set(rest, p));
        b.emit(set(first, i32(1)));
        appendLiteral(low, b, '[');
        const cons = tag(low, 'cons');
        const body = b.into(() => {
            b.emit(ins('br_if', [op('i32.ne', load(get(rest)), i32(cons))], 'end'));
            b.emit(
                iff(
                    op('i32.eqz', get(first)),
                    b.into(() => appendLiteral(low, b, ', ')),
                ),
            );
            b.emit(set(first, i32(0)));
            append(plan.head.layout, plan.head.node, load(load(get(rest), 4)));
            b.emit(set(rest, load(load(get(rest), 4), 4)));
            b.emit(ins('br', [], 'again'));
        });
        blockLoop(b, 'end', 'again', body);
        appendLiteral(low, b, ']');
    }
    b.emit(i32(0));
    return name;
}
