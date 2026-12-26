import type { Expr } from '@/src/backend/imperative/code.ts';
import { boxPart, boxLayout } from '@/src/backend/storage.ts';
import * as lensStorage from '@/src/backend/lens-storage.ts';
import { variantPointers } from '@/src/backend/lens-storage.ts';
import { Storage, expression as code, type View, type Leaf, type Data } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { goText } from './code.ts';
import { unsupported, type Variant } from './layouts.ts';
import type { GoLowering } from './module.ts';

/** The storage of one function. */
export const newStorage = (low: GoLowering): Storage => new Storage((s) => split(low, s));

/** The address of `place`, and `place` itself for writes through that address. */
export const addressed = (low: GoLowering, place: Expr): Pick<Leaf, 'address' | 'place'> => ({
    address: low.code.go`&${place}`,
    place,
});

/** What a value holds, each part as storage of its own. */
function split(low: GoLowering, s: Leaf): Data[] {
    const { layout, onlyCase } = low.layouts;
    const { dot, go, member } = low.code;
    const wrapped = onlyCase(s.layout);
    if (wrapped) return splitWrapper(low, s, wrapped);
    return layout(s.layout).fields.map((f) => {
        if (f.kind !== 'value' || !f.name.startsWith('item'))
            return unsupported('Non-data projection');
        return {
            expression: () => dot(code(s.expression), f.name),
            key: goText`${s.key ?? s.expression}.${f.name}`,
            layout: f.layout,
            ...(s.address
                ? {
                      ...addressed(low, go`(*${s.address}).${member(f.name)}`),
                      ...(s.heap ? { heap: true } : {}),
                  }
                : {}),
        };
    });
}

const parts = (low: GoLowering, data: Data): Data[] =>
    Array.isArray(data) ? data : split(low, data);

/** What a wrapper holds, as storage, then the box it is in if it is boxed. */
function splitWrapper(low: GoLowering, s: Leaf, held: Variant): Data[] {
    const { sumParts } = low.layouts;
    const { dot, go, member, star } = low.code;
    if (s.scattered) {
        // Its parts are what the lens points at, read and written where they are.
        const { lens, layout: lensLayout } = s.scattered;
        // A wrapper's lens union has one case, so its pointers are all variant 0's.
        const pointers = variantPointers(sumParts(lensLayout)!, 0);
        const leaf = (q: (typeof pointers)[number]): Data => ({
            expression: () => star(dot(lens, q.name)),
            key: goText`${lens}.${q.name}`,
            layout: q.layout,
            address: dot(lens, q.name),
            heap: true,
        });
        if (pointers.length)
            return [pointers[0]!.name.includes('_') ? pointers.map(leaf) : leaf(pointers[0]!)];
    }
    const slot = () => dot(code(s.expression), 'v0');
    const key = goText`${s.key ?? s.expression}.v0`;
    if (held.boxed)
        return [
            {
                expression: () => star(slot()),
                key: goText`*${key}`,
                layout: held.layout,
                address: slot(),
                heap: true,
            },
            { expression: slot, key, layout: boxLayout(s.layout) },
        ];
    return [
        {
            expression: slot,
            key,
            layout: held.layout,
            ...(s.address
                ? {
                      ...addressed(low, go`(*${s.address}).${member('v0')}`),
                      ...(s.heap ? { heap: true } : {}),
                  }
                : {}),
        },
    ];
}

/** A split wrapper as a value again, in the box it came in if it has one. */
function rewrap(low: GoLowering, data: Data[], id: string): Expr {
    const { onlyCase } = low.layouts;
    const { tagValue, type } = low.names;
    const { go } = low.code;
    const held = onlyCase(id)!;
    const contents = read(low, data[0]!, held.layout);
    const box = boxPart(data);
    if (!box) return go`${type(id)}{tag: ${tagValue(id, 0)}, v0: ${contents}}`;
    // A helper, so that what is held is all read before any of it is overwritten.
    const name = low.registry.unionHelper('rewrap', id, (name) => ({
        signature: goText`func ${name}(box ${type(boxLayout(id))}, value ${type(held.layout)}) ${type(id)}`,
        body: ['*box = value', goText`return ${type(id)}{tag: ${tagValue(id, 0)}, v0: box}`],
    }));
    return go`${name}(${code(box.expression)}, ${contents})`;
}

/** Storage as a value of layout `id`. */
export function read(low: GoLowering, data: Data, id: string): Expr {
    const { layout, onlyCase } = low.layouts;
    const { type } = low.names;
    const { activeLocals, go, joinCode, member, zero } = low.code;
    if (layout(id).kind === 'unit') return zero(id);
    if (!Array.isArray(data) && data.layout === id) return code(data.expression);
    if (Array.isArray(data) && onlyCase(id)) return rewrap(low, data, id);
    const held = parts(low, data),
        fields = layout(id).fields;
    if (!fields.length || held.length !== fields.length)
        return unsupported('Mismatched storage read');
    const items = held.map((d, i) => read(low, d, (fields[i] as { layout: string }).layout));
    const value = go`${type(id)}{${joinCode(
        items.map((item, i) => go`${member(fields[i]!.name)}: ${item}`),
        ', ',
    )}}`;
    return activeLocals ? activeLocals.aggregate(value, items) : value;
}

/** The union value a scattered lens currently denotes, read through its field pointers. */
export function sumValue(low: GoLowering, expression: Expr, id: string): Expr {
    const { sumParts } = low.layouts;
    const { tagValue, type } = low.names;
    const { dot, go, joinCode } = low.code;
    const { union } = sumParts(id)!;
    const arms = sumCases(low, expression, id);
    if (arms.length === 1) return arms[0]!;
    return go`func() ${type(union)} {
\tswitch ${dot(expression, 'tag')} {
${joinCode(
    arms.slice(0, -1).map((value, k) => go`\tcase ${tagValue(union, k)}:\n\t\treturn ${value}\n`),
    '',
)}\t}
\treturn ${arms[arms.length - 1]!}
}()`;
}

/** For each case of the union that a scattered lens denotes, its value if the tag says so. */
export function sumCases(low: GoLowering, expression: Expr, id: string): Expr[] {
    const { layout, sumParts, variant } = low.layouts;
    const { tagValue, type } = low.names;
    const { dot, go, joinCode, member, star, zero } = low.code;
    const parts = sumParts(id)!;
    return layout(parts.union).fields.map((_, k) => {
        const v = variant(parts.union, k);
        const pointers = variantPointers(parts, k);
        const contents: Expr =
            pointers.length === 0
                ? zero(v.layout)
                : pointers[0]!.name.includes('_')
                  ? go`${type(v.layout)}{${joinCode(
                        pointers.map(
                            (p) =>
                                go`${member(`item${p.index}`)}: ${star(dot(expression, p.name))}`,
                        ),
                        ', ',
                    )}}`
                  : star(dot(expression, pointers[0]!.name));
        return go`${type(parts.union)}{tag: ${tagValue(parts.union, k)}, v${k}: ${contents}}`;
    });
}

/** Write a replacement union back through a scattered lens's field pointers. */
export function sumWriteBack(
    low: GoLowering,
    expression: Expr,
    id: string,
    replacement: Expr,
    body: Statement[],
): void {
    const { layout, sumParts } = low.layouts;
    const { tagValue } = low.names;
    const { dot, go, payload, star } = low.code;
    const parts = sumParts(id)!;
    body.push({
        kind: 'if',
        arms: [
            {
                condition: go`${dot(replacement, 'tag')} != ${dot(expression, 'tag')}`,
                body: ['panic("constructor lens tag mismatch")'],
            },
        ],
    });
    layout(parts.union).fields.forEach((_, k) => {
        const pointers = variantPointers(parts, k);
        if (!pointers.length) return;
        const payloadOf = payload(replacement, parts.union, k);
        body.push({
            kind: 'if',
            arms: [
                {
                    condition: go`${dot(replacement, 'tag')} == ${tagValue(parts.union, k)}`,
                    body: pointers.map((p) =>
                        pointers[0]!.name.includes('_')
                            ? go`${star(dot(expression, p.name))} = ${dot(payloadOf, `item${p.index}`)}`
                            : go`${star(dot(expression, p.name))} = ${payloadOf}`,
                    ),
                },
            ],
        });
    });
}

/** What the lens `expression` points at, as storage that a function reads and writes. */
export function incoming(low: GoLowering, storage: Storage, expression: Expr, id: string): View {
    const { layout, sumParts } = low.layouts;
    const { dot, star } = low.code;
    if (sumParts(id))
        return storage.own({
            // Built only if something reads the whole union: a match dispatches on the tag
            // and binds the field pointers instead.
            expression: () => sumValue(low, expression, id),
            key: goText`scattered ${expression}`,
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
export function readLens(low: GoLowering, expression: Expr, id: string, value: string): Expr {
    const storage = newStorage(low);
    return read(low, storage.get(incoming(low, storage, expression, id)), value);
}

/** Write `data` back through the lens `expression`. */
export function flush(
    low: GoLowering,
    expression: Expr,
    id: string,
    data: Data,
    body: Statement[],
): void {
    const { dot, go, star } = low.code;
    lensStorage.flush(
        { dot, store: (pointer, value) => go`${star(pointer)} = ${value}` },
        low.layouts.layout,
        { parts: (data: Data) => parts(low, data) },
        (data, id) => read(low, data, id),
        expression,
        id,
        data,
        body,
    );
}

/** The end of a lens that restores nothing. Compared by identity. */
export const noFinish = (_body: Statement[]): void => {};
