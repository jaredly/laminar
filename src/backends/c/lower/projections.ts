import type { Expr } from '@/src/backend/imperative/code.ts';
import { focusWriter } from '@/src/backend/lens-focus.ts';
import type { IRPattern } from '@/src/typed-ir/typed-ir.ts';
import type { Data, Leaf } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { unsupported } from './layouts.ts';
import type { CLowering } from './module.ts';
import { drop, reaches, shareValue } from './ownership.ts';
import { declare, fresh, type FunctionState } from './state.ts';
import { read } from './storage.ts';

/** Puts the parts of `data` in the places that a pattern names. */
export function bind(
    f: FunctionState,
    p: IRPattern,
    data: Data,
    body: Statement[],
    /** The value may be shared, so a box is emptied only if nothing else holds it. */
    dynamic: boolean,
): void {
    const { low, storage } = f;
    const { tagOf, variant } = low.layouts;
    const { use } = low.names;
    const { cc, payload, variantField } = low.code;
    if (p.kind === 'bind') f.places.set(p.slot.place, storage.own(data));
    else if (p.kind === 'tuple')
        p.items.forEach((p, i) => bind(f, p, storage.parts(data)[i]!, body, dynamic));
    else if (p.kind === 'constructor') {
        if (Array.isArray(data)) return unsupported('Constructor pattern over a tuple');
        const n = tagOf(data.layout, p.name),
            v = variant(data.layout, n);
        // The case already selected this variant; take its payload and free the box.
        let contents: Data = {
            expression: payload(data.expression, data.layout, n),
            layout: v.layout,
        };
        if (v.boxed) {
            const taken =
                dynamic && reaches(low.layouts, v.layout)
                    ? cc`(${use('unique_context')}(${variantField(data.expression, data.layout, n)}) ? ${contents.expression} : ${shareValue(low, contents.expression, v.layout)})`
                    : contents.expression;
            contents = {
                expression: declare(f, v.layout, taken, body),
                layout: v.layout,
            };
            body.push(
                cc`${use('release_context')}(${variantField(data.expression, data.layout, n)});`,
            );
        }
        if (p.items.length === 1) bind(f, p.items[0]!, contents, body, dynamic);
        else
            p.items.forEach((item, k) => bind(f, item, storage.parts(contents)[k]!, body, dynamic));
    } else if (p.kind === 'drop' || p.kind === 'literal') drop(low, data, body);
}

/**
 * Puts the parts of `data` in the places that a pattern names, where they are: `data` keeps its
 * references, and outlives the places.
 */
export function bindInPlace(f: FunctionState, p: IRPattern, data: Data, body: Statement[]): void {
    const { low, storage } = f;
    if (p.kind === 'bind') f.places.set(p.slot.place, storage.own(data));
    else if (p.kind === 'tuple')
        p.items.forEach((item, i) => bindInPlace(f, item, storage.parts(data)[i]!, body));
    else if (p.kind === 'constructor') {
        if (Array.isArray(data)) return unsupported('Constructor pattern over a tuple');
        const n = low.layouts.tagOf(data.layout, p.name),
            { boxed, layout } = low.layouts.variant(data.layout, n);
        let expression = low.code.variantField(data.expression, data.layout, n);
        if (boxed) {
            const box = fresh(f),
                type = low.code.cc`${low.names.type(layout)} *`;
            f.variables.push({ name: box, type: String(type) });
            body.push(f.locals.declaration(box, String(type), expression, { pure: true }));
            expression = low.code.star(box);
        }
        const contents: Data = { expression, layout };
        if (p.items.length === 1) bindInPlace(f, p.items[0]!, contents, body);
        else p.items.forEach((item, k) => bindInPlace(f, item, storage.parts(contents)[k]!, body));
    }
}

/** An lvalue for the storage behind a leaf's address. */
export const through = (low: CLowering, leaf: Leaf): Expr =>
    leaf.lvalue ?? low.code.star(leaf.address!);

/** A copy of what `data` holds now, which later writes to its storage leave alone. */
export const copied = (f: FunctionState, data: Data, body: Statement[]): Data =>
    Array.isArray(data)
        ? data.map((d) => copied(f, d, body))
        : data.address
          ? {
                expression: declare(f, data.layout, data.expression, body),
                layout: data.layout,
            }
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
        assign: (lvalue, value) => low.code.cc`${lvalue} = ${value};`,
    }).settle(before, after, body);
}
