import { same, type Expr } from '@/src/backend/imperative/code.ts';
import { boxPart, boxLayout } from '@/src/backend/storage.ts';
import { type View, type Leaf, type Data, Storage } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import type { LowerContext } from './context.ts';

/** Storage and lens endpoints: how a value is split into storage, read back, and flushed through a lens. Moved verbatim out of `lowerC`; `ctx` carries what these bodies read. */
export function storageFamily(ctx: LowerContext) {
    const {
        cText,
        cc,
        declarations,
        dot,
        field,
        helpers,
        joinCode,
        layout,
        onlyCase,
        payload,
        program,
        refs,
        spelling,
        star,
        tagValue,
        type,
        unionHelpers,
        unsupported,
        use,
        variant,
        variantField,
        zero,
    } = ctx;
    const storage = new Storage((s) => {
        const wrapped = onlyCase(s.layout);
        if (wrapped) return splitWrapper(s, wrapped);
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
    });
    /** What a wrapper holds, as storage, then the box it is in if it is boxed. */
    const splitWrapper = (s: Leaf, held: ReturnType<typeof variant>): Data[] => {
        if (s.scattered) {
            // Its parts are what the lens points at, read and written where they are.
            const { lens, layout: lensLayout } = s.scattered;
            const pointers = sumParts(lensLayout)!.pointers.sort((a, b) => a.index - b.index);
            const leaf = (q: (typeof pointers)[number]): Data => ({
                expression: star(dot(lens, q.name)),
                layout: q.layout,
                address: dot(lens, q.name),
                heap: true,
            });
            if (pointers.length)
                return [pointers[0]!.name.includes('_') ? pointers.map(leaf) : leaf(pointers[0]!)];
        }
        const slot = variantField(s.expression, 0);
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
        const place = s.address ? variantField(star(s.address), 0) : undefined;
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
    };
    /** A split wrapper as a value again, in the box it came in if it has one. */
    const rewrap = (data: Data[], id: string): Expr => {
        const held = onlyCase(id)!;
        const contents = read(data[0]!, held.layout);
        const box = boxPart(data);
        if (!box) return cc`(${type(id)}){.tag=${tagValue(id, 0)}, .as.v0=${contents}}`;
        // A helper, so that what is held is all read before any of it is overwritten.
        const key = cText`rewrap:${id}`;
        let name = unionHelpers.get(key);
        if (!name) {
            const helper = (name = cText`rewrap_${spelling(id)}`);
            unionHelpers.set(key, helper);
            use(helper);
            refs.within(helper, () => {
                const signature = cText`${type(id)} ${helper}(${type(boxLayout(id))}box, ${type(held.layout)} value)`;
                declarations.push(new Declaration(helper, signature + ';'));
                helpers.push({
                    name: helper,
                    signature,
                    body: [
                        '*box = value;',
                        cText`return (${type(id)}){.tag=${tagValue(id, 0)}, .as.v0=box};`,
                    ],
                });
            });
        } else use(name);
        return cc`${name}(${box.expression}, ${contents})`;
    };
    const read = (data: Data, id: string): Expr => {
        if (layout(id).kind === 'unit') return zero(id);
        if (!Array.isArray(data) && data.layout === id) return data.expression;
        if (Array.isArray(data) && onlyCase(id)) return rewrap(data, id);
        const parts = storage.parts(data),
            fields = layout(id).fields;
        if (!fields.length || parts.length !== fields.length)
            return unsupported('Mismatched storage read');
        return cc`(${type(id)}){${
            joinCode(
                parts.map((d, i) => read(d, (fields[i] as { layout: string }).layout)),
                ', ',
            ) || '0'
        }}`;
    };
    /** A scattered constructor lens: a tag plus a pointer to each payload field. */
    const sumParts = (
        id: string,
    ):
        | {
              union: string;
              pointers: { name: string; variant: number; index: number; layout: string }[];
          }
        | undefined => {
        const l = layout(id);
        const tag = l.fields.find((f) => f.kind === 'tag');
        if (tag?.kind !== 'tag') return undefined;
        return {
            union: tag.layout,
            pointers: l.fields.flatMap((f) => {
                const m = /^v(\d+)(?:_(\d+))?$/.exec(f.name);
                return f.kind === 'pointer' && f.layout && m
                    ? [
                          {
                              name: f.name,
                              variant: Number(m[1]),
                              index: m[2] === undefined ? 0 : Number(m[2]),
                              layout: f.layout,
                          },
                      ]
                    : [];
            }),
        };
    };
    const endpoint = (id: string, which: 'read' | 'replacement'): string => {
        const scattered = sumParts(id);
        if (scattered) return scattered.union;
        const l = layout(id),
            f = l.fields.find((f) => f.name === which) ?? l.fields.find((f) => f.name === 'read');
        if (f?.kind === 'pointer' && f.layout) return f.layout;
        const abi = l.fields.find((f) => f.name === 'restore');
        if (abi?.kind !== 'code') return unsupported('Missing restoration ABI');
        if (which === 'replacement')
            return program.abis.find((a) => a.id === abi.abi)!.arguments[0]!;
        const children = l.fields
            .filter((f) => f.name.startsWith('item'))
            .map((f) => endpoint((f as { layout: string }).layout, which));
        return (
            program.layouts.find(
                (l) =>
                    l.kind === 'record' &&
                    l.fields.length === children.length &&
                    l.fields.every((f, i) => f.kind === 'value' && f.layout === children[i]),
            )?.id ?? unsupported('Missing lens read aggregate')
        );
    };
    const noFinish = (_body: Statement[]) => {};
    /** The union value a scattered lens currently denotes, read through its field pointers. */
    const sumValue = (expression: Expr, id: string): Expr => {
        const parts = sumParts(id)!;
        const arms = layout(parts.union).fields.map((_, k) => {
            const v = variant(parts.union, k);
            const pointers = parts.pointers
                .filter((p) => p.variant === k)
                .sort((a, b) => a.index - b.index);
            const contents: Expr =
                pointers.length === 0
                    ? zero(v.layout)
                    : pointers[0]!.name.includes('_')
                      ? cc`(${type(v.layout)}){${joinCode(
                            pointers.map((p) => star(dot(expression, p.name))),
                            ', ',
                        )}}`
                      : star(dot(expression, pointers[0]!.name));
            return cc`(${type(parts.union)}){.tag=${tagValue(parts.union, k)}, .as.v${k}=${contents}}`;
        });
        return arms.reduceRight((rest, arm, k) =>
            k === arms.length - 1
                ? arm
                : cc`(${dot(expression, 'tag')} == ${tagValue(parts.union, k)} ? ${arm} : ${rest})`,
        );
    };
    /** Write a replacement union back through a scattered lens's field pointers. */
    const sumWriteBack = (expression: Expr, id: string, replacement: Expr, body: Statement[]) => {
        const parts = sumParts(id)!;
        body.push({
            head: cc`if (${dot(replacement, 'tag')} != ${dot(expression, 'tag')})`,
            body: ['abort();'],
        });
        layout(parts.union).fields.forEach((_, k) => {
            const pointers = parts.pointers
                .filter((p) => p.variant === k)
                .sort((a, b) => a.index - b.index);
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
    };
    const incoming = (expression: Expr, id: string): View => {
        if (sumParts(id))
            return storage.own({
                expression: sumValue(expression, id),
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
            .map((f) => incoming(dot(expression, f.name), (f as { layout: string }).layout));
    };
    const flush = (expression: Expr, id: string, data: Data, body: Statement[]) => {
        const l = layout(id),
            f =
                l.fields.find((f) => f.name === 'replacement') ??
                l.fields.find((f) => f.name === 'read');
        if (f?.kind === 'pointer' && f.layout) {
            // An address denotes a live read of that exact storage, not a
            // snapshot. Restoring it to itself cannot change the owner.
            if (
                !Array.isArray(data) &&
                data.layout === f.layout &&
                same(data.address, dot(expression, f.name))
            )
                return;
            body.push(cc`${star(dot(expression, f.name))} = ${read(data, f.layout)};`);
            return;
        }
        const parts = storage.parts(data);
        l.fields
            .filter((f) => f.name.startsWith('item'))
            .forEach((f, i) =>
                flush(dot(expression, f.name), (f as { layout: string }).layout, parts[i]!, body),
            );
    };
    return {
        storage,
        rewrap,
        read,
        sumParts,
        endpoint,
        noFinish,
        sumValue,
        sumWriteBack,
        incoming,
        flush,
    };
}
