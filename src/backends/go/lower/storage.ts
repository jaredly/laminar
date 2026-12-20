import { Storage, expression as code, type View, type Leaf, type Data } from '../storage.ts';
import { same, type Expr } from '@/src/backend/imperative/code.ts';
import { boxPart, boxLayout } from '@/src/backend/storage.ts';
import type { Statement } from '../syntax.ts';
import type { LowerContext } from './context.ts';

/** Storage and lens endpoints: how a value is split into storage, read back, and flushed through a lens. Moved verbatim out of `lowerGo`; `ctx` carries what these bodies read. */
export function storageFamily(ctx: LowerContext) {
    const {
        addHelper,
        dot,
        field,
        go,
        goText,
        joinCode,
        layout,
        onlyCase,
        packageNames,
        program,
        star,
        sumParts,
        sumValue,
        tagValue,
        type,
        unsupported,
        use,
        variant,
        zero,
    } = ctx;
    const storage = new Storage((s) => {
        const wrapped = onlyCase(s.layout);
        if (wrapped) return splitWrapper(s, wrapped);
        return layout(s.layout).fields.map((f, i) => {
            if (f.kind !== 'value' || !f.name.startsWith('item')) {
                return unsupported('Non-data projection');
            }
            return {
                expression: () => dot(code(s.expression), f.name),
                key: goText`${s.key ?? s.expression}.${f.name}`,
                layout: f.layout,
                ...(s.address
                    ? {
                          address: go`&(*${s.address}).${field(f.name)}`,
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
                          address: go`&(*${s.address}).${field('v0')}`,
                          ...(s.heap ? { heap: true } : {}),
                      }
                    : {}),
            },
        ];
    };
    /** A split wrapper as a value again, in the box it came in if it has one. */
    const rewraps = new Map<string, string>();
    const rewrap = (data: Data[], id: string): Expr => {
        const held = onlyCase(id)!;
        const contents = read(data[0]!, held.layout);
        const box = boxPart(data);
        if (!box) return go`${type(id)}{tag: ${tagValue(id, 0)}, v0: ${contents}}`;
        // A helper, so that what is held is all read before any of it is overwritten.
        let name = rewraps.get(id);
        if (!name) {
            rewraps.set(id, (name = packageNames.unique(goText`rewrap_${type(id)}`)));
            const helper = name;
            addHelper(helper, () => ({
                signature: goText`func ${helper}(box ${type(boxLayout(id))}, value ${type(held.layout)}) ${type(id)}`,
                body: [
                    '*box = value',
                    goText`return ${type(id)}{tag: ${tagValue(id, 0)}, v0: box}`,
                ],
            }));
        }
        return go`${use(name)}(${code(box.expression)}, ${contents})`;
    };

    const read = (data: Data, id: string): Expr => {
        if (layout(id).kind === 'unit') return zero(id);
        if (!Array.isArray(data) && data.layout === id) return code(data.expression);
        if (Array.isArray(data) && onlyCase(id)) return rewrap(data, id);
        const parts = storage.parts(data);
        const fields = layout(id).fields;
        if (!fields.length || parts.length !== fields.length) {
            return unsupported('Mismatched storage read');
        }
        const items = parts.map((d, i) => read(d, (fields[i] as { layout: string }).layout));
        const value = go`${type(id)}{${joinCode(
            items.map((item, i) => go`${field(fields[i]!.name)}: ${item}`),
            ', ',
        )}}`;
        return ctx.activeLocals ? ctx.activeLocals.aggregate(value, items) : value;
    };
    const endpoint = (id: string, which: 'read' | 'replacement'): string => {
        const scattered = sumParts(id);
        if (scattered) return scattered.union;
        const l = layout(id);
        const f = l.fields.find((f) => f.name === which) ?? l.fields.find((f) => f.name === 'read');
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

    const incoming = (expression: Expr, id: string): View => {
        if (sumParts(id))
            return storage.own({
                // Built only if something reads the whole union: a match dispatches on the tag
                // and binds the field pointers instead.
                expression: () => sumValue(expression, id),
                key: goText`scattered ${expression}`,
                layout: sumParts(id)!.union,
                scattered: { lens: expression, layout: id },
            });
        const l = layout(id);
        const f = l.fields.find((f) => f.name === 'read');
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
        const l = layout(id);
        const f =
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
            body.push(go`${star(dot(expression, f.name))} = ${read(data, f.layout)}`);
            return;
        }
        const parts = storage.parts(data);
        l.fields
            .filter((f) => f.name.startsWith('item'))
            .forEach((f, i) =>
                flush(dot(expression, f.name), (f as { layout: string }).layout, parts[i]!, body),
            );
    };
    return { storage, read, endpoint, incoming, flush };
}
