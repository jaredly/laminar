import type { Expr } from '@/src/backend/imperative/code.ts';
import { boxPart, boxLayout } from '@/src/backend/storage.ts';
import * as lensStorage from '@/src/backend/lens-storage.ts';
import { variantPointers } from '@/src/backend/lens-storage.ts';
import { type View, type Leaf, type Data, Storage } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { cText } from './code.ts';
import { unsupported, type Variant } from './layouts.ts';
import type { CLowering } from './module.ts';

/** The storage of one function. */
export const newStorage = (low: CLowering): Storage => new Storage((s) => split(low, s));

/** What a value holds, each part as storage of its own. */
function split(low: CLowering, s: Leaf): Data[] {
    const { layout, onlyCase } = low.layouts;
    const { cc, field, star } = low.code;
    const wrapped = onlyCase(s.layout);
    if (wrapped) return splitWrapper(low, s, wrapped);
    return layout(s.layout).fields.map((f, i) => {
        if (f.kind !== 'value' || !f.name.startsWith('item'))
            return unsupported('Non-data projection');
        return {
            expression: field(s.expression, i),
            layout: f.layout,
            ...(s.address
                ? {
                      address: cc`&(*${s.address}).item${i}`,
                      lvalue: field(star(s.address), i),
                      ...(s.heap ? { heap: true } : {}),
                  }
                : {}),
        };
    });
}

const parts = (low: CLowering, data: Data): Data[] =>
    Array.isArray(data) ? data : split(low, data);
/** What a wrapper holds, as storage, then the box it is in if it is boxed. */
function splitWrapper(low: CLowering, s: Leaf, held: Variant): Data[] {
    const { sumParts } = low.layouts;
    const { cc, dot, star, variantField } = low.code;
    if (s.scattered) {
        // Its parts are what the lens points at, read and written where they are.
        const { lens, layout: lensLayout } = s.scattered;
        // A wrapper's lens union has one case, so its pointers are all variant 0's.
        const pointers = variantPointers(sumParts(lensLayout)!, 0);
        const leaf = (q: (typeof pointers)[number]): Data => ({
            expression: star(dot(lens, q.name)),
            layout: q.layout,
            address: dot(lens, q.name),
            heap: true,
        });
        if (pointers.length)
            return [pointers[0]!.name.includes('_') ? pointers.map(leaf) : leaf(pointers[0]!)];
    }
    const slot = variantField(s.expression, s.layout, 0);
    if (held.boxed)
        return [
            {
                expression: star(slot),
                layout: held.layout,
                address: slot,
                heap: true,
            },
            { expression: slot, layout: boxLayout(s.layout) },
        ];
    const place = s.address ? variantField(star(s.address), s.layout, 0) : undefined;
    return [
        {
            expression: slot,
            layout: held.layout,
            ...(place
                ? {
                      address: cc`&${place}`,
                      lvalue: place,
                      ...(s.heap ? { heap: true } : {}),
                  }
                : {}),
        },
    ];
}

/** A split wrapper as a value again, in the box it came in if it has one. */
function rewrap(low: CLowering, data: Data[], id: string): Expr {
    const { onlyCase } = low.layouts;
    const { tagValue, type } = low.names;
    const { caseMember, cc } = low.code;
    const held = onlyCase(id)!;
    const contents = read(low, data[0]!, held.layout);
    const box = boxPart(data);
    if (!box)
        return cc`(${type(id)}){.tag=${tagValue(id, 0)}, .as.${caseMember(id, 0)}=${contents}}`;
    // A helper, so that what is held is all read before any of it is overwritten.
    const name = low.registry.unionHelper(
        'rewrap',
        id,
        () => type(id),
        (body) =>
            body.push(
                '*box = value;',
                cText`return (${type(id)}){.tag=${tagValue(id, 0)}, .as.${caseMember(id, 0)}=box};`,
            ),
        () => cText`${type(boxLayout(id))}box, ${type(held.layout)}`,
    );
    return cc`${name}(${box.expression}, ${contents})`;
}

/** Storage as a value of layout `id`. */
export function read(low: CLowering, data: Data, id: string): Expr {
    const { layout, onlyCase } = low.layouts;
    const { type } = low.names;
    const { cc, joinCode, zero } = low.code;
    if (layout(id).kind === 'unit') return zero(id);
    if (!Array.isArray(data) && data.layout === id) return data.expression;
    if (Array.isArray(data) && onlyCase(id)) return rewrap(low, data, id);
    const items = parts(low, data),
        fields = layout(id).fields;
    if (!fields.length || items.length !== fields.length)
        return unsupported('Mismatched storage read');
    return cc`(${type(id)}){${
        joinCode(
            items.map((d, i) => read(low, d, (fields[i] as { layout: string }).layout)),
            ', ',
        ) || '0'
    }}`;
}

/** The end of a lens that restores nothing. Compared by identity. */
export const noFinish = (_body: Statement[]): void => {};
/** The union value a scattered lens currently denotes, read through its field pointers. */
export function sumValue(low: CLowering, expression: Expr, id: string): Expr {
    const { layout, sumParts, variant } = low.layouts;
    const { tagValue, type } = low.names;
    const { caseMember, cc, dot, joinCode, star, zero } = low.code;
    const parts = sumParts(id)!;
    const arms = layout(parts.union).fields.map((_, k) => {
        const v = variant(parts.union, k);
        const pointers = variantPointers(parts, k);
        const contents: Expr =
            pointers.length === 0
                ? zero(v.layout)
                : pointers[0]!.name.includes('_')
                  ? cc`(${type(v.layout)}){${joinCode(
                        pointers.map((p) => star(dot(expression, p.name))),
                        ', ',
                    )}}`
                  : star(dot(expression, pointers[0]!.name));
        return cc`(${type(parts.union)}){.tag=${tagValue(parts.union, k)}, .as.${caseMember(parts.union, k)}=${contents}}`;
    });
    return arms.reduceRight((rest, arm, k) =>
        k === arms.length - 1
            ? arm
            : cc`(${dot(expression, 'tag')} == ${tagValue(parts.union, k)} ? ${arm} : ${rest})`,
    );
}

/** Write a replacement union back through a scattered lens's field pointers. */
export function sumWriteBack(
    low: CLowering,
    expression: Expr,
    id: string,
    replacement: Expr,
    body: Statement[],
): void {
    const { layout, sumParts } = low.layouts;
    const { tagValue } = low.names;
    const { cc, dot, payload } = low.code;
    const parts = sumParts(id)!;
    body.push({
        head: cc`if (${dot(replacement, 'tag')} != ${dot(expression, 'tag')})`,
        body: ['abort();'],
    });
    layout(parts.union).fields.forEach((_, k) => {
        const pointers = variantPointers(parts, k);
        if (!pointers.length) return;
        const payloadOf = payload(replacement, parts.union, k);
        body.push({
            head: cc`if (${dot(replacement, 'tag')} == ${tagValue(parts.union, k)})`,
            body: pointers.map((p) =>
                pointers[0]!.name.includes('_')
                    ? cc`*${dot(expression, p.name)} = ${dot(payloadOf, `item${p.index}`)};`
                    : cc`*${dot(expression, p.name)} = ${payloadOf};`,
            ),
        });
    });
}

/** What the lens `expression` points at, as storage that a function reads and writes. */
export function incoming(low: CLowering, storage: Storage, expression: Expr, id: string): View {
    const { layout, sumParts } = low.layouts;
    const { dot, star } = low.code;
    if (sumParts(id))
        return storage.own({
            expression: sumValue(low, expression, id),
            layout: sumParts(id)!.union,
            scattered: { lens: expression, layout: id },
        });
    const l = layout(id),
        f = l.fields.find((f) => f.name === 'read');
    if (f?.kind === 'pointer' && f.layout)
        return storage.own({
            expression: star(dot(expression, 'read')),
            layout: f.layout,
            address: dot(expression, 'read'),
            heap: true,
        });
    return l.fields
        .filter((f) => f.name.startsWith('item'))
        .map((f) =>
            incoming(low, storage, dot(expression, f.name), (f as { layout: string }).layout),
        );
}

/** The value that the lens `expression` points at. */
export function readLens(low: CLowering, expression: Expr, id: string, value: string): Expr {
    const storage = newStorage(low);
    return read(low, storage.get(incoming(low, storage, expression, id)), value);
}

/** Write `data` back through the lens `expression`. */
export function flush(
    low: CLowering,
    expression: Expr,
    id: string,
    data: Data,
    body: Statement[],
): void {
    const { cc, dot, star } = low.code;
    lensStorage.flush(
        { dot, store: (pointer, value) => cc`${star(pointer)} = ${value};` },
        low.layouts.layout,
        { parts: (data: Data) => parts(low, data) },
        (data, id) => read(low, data, id),
        expression,
        id,
        data,
        body,
    );
}
