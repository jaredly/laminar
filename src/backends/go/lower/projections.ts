import type { Expr } from '@/src/backend/imperative/code.ts';
import { focusWriter } from '@/src/backend/lens-focus.ts';
import type { IRPattern } from '@/src/typed-ir/typed-ir.ts';
import { expression as code, type Data, type Leaf } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { snapshot } from './copies.ts';
import { unsupported } from './layouts.ts';
import type { GoLowering } from './module.ts';
import { defer, type FunctionState } from './state.ts';
import { read } from './storage.ts';

/** Puts the parts of `data` in the places that a pattern names. Go's collector ends the rest. */
export function bind(f: FunctionState, p: IRPattern, data: Data, body: Statement[]): void {
    const { low, storage } = f;
    const { tagOf, variant } = low.layouts;
    const { payload, zero } = low.code;
    if (p.kind === 'bind') f.places.set(p.slot.place, storage.own(data));
    else if (p.kind === 'tuple')
        p.items.forEach((item, i) => bind(f, item, storage.parts(data)[i]!, body));
    else if (p.kind === 'constructor') {
        // A wrapper moved while split is already apart: its payload, then any box.
        if (Array.isArray(data) && p.items.length === 1)
            return bind(f, p.items[0]!, data[0]!, body);
        if (Array.isArray(data)) return unsupported('Constructor pattern over a tuple');
        const n = tagOf(data.layout, p.name),
            v = variant(data.layout, n);
        const contents: Data = data.constructed
            ? data.constructed.name === p.name
                ? data.constructed.payload
                : { expression: zero(v.layout), layout: v.layout }
            : defer(f, v.layout, () => payload(code(data.expression), data.layout, n), body);
        if (p.items.length === 1) bind(f, p.items[0]!, contents, body);
        else p.items.forEach((item, k) => bind(f, item, storage.parts(contents)[k]!, body));
    }
}

/** An lvalue for the storage behind a leaf's address. */
export function through(low: GoLowering, leaf: Leaf): Expr {
    const text = String(leaf.address);
    return text.startsWith('&') ? text.slice(1) : low.code.go`*${leaf.address!}`;
}

/** A copy of what `data` holds now, which later writes to its storage leave alone. */
export const copied = (f: FunctionState, data: Data, body: Statement[]): Data =>
    Array.isArray(data)
        ? data.map((d) => copied(f, d, body))
        : data.address
          ? snapshot(f, data, data.layout, body)
          : data;

/**
 * Leave `after` where `before` was opened in place. What has an address is written through it,
 * and the answer is `before` itself unless some part has none.
 */
export function settle(
    { low, storage }: FunctionState,
    before: Data,
    after: Data,
    body: Statement[],
): Data {
    return focusWriter<Leaf>({
        layout: low.layouts.layout,
        storage,
        read: (data, id) => read(low, data, id),
        through: (leaf) => through(low, leaf),
        assign: (lvalue, value) => low.code.go`${lvalue} = ${value}`,
    }).settle(before, after, body);
}
