import type { ConcreteLayout, ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';

/** Each target's own layout lookup, which already hides boxed unions. */
export type LayoutLookup = (id: string) => ConcreteLayout;

/** A scattered constructor lens: a union's tag plus a pointer to each payload field. */
export type ScatteredParts = {
    union: string;
    pointers: { name: string; variant: number; index: number; layout: string }[];
};

/** A scattered constructor lens's parts, or undefined if `id` is not one. */
export const sumParts = (layout: LayoutLookup, id: string): ScatteredParts | undefined => {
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

/**
 * The pointers of variant `k`, sorted by index. A variant holds several fields when its first
 * pointer's name has a `_<n>` suffix; the caller checks that.
 */
export const variantPointers = (parts: ScatteredParts, k: number) =>
    parts.pointers.filter((p) => p.variant === k).sort((a, b) => a.index - b.index);

/**
 * The layout a lens endpoint denotes: a scattered sum's union, a plain read or replacement
 * pointer's layout, or else the aggregate record of the endpoints of its items.
 */
export const endpoint = (
    layout: LayoutLookup,
    program: ConcreteProgram,
    unsupported: (message: string) => never,
    id: string,
    which: 'read' | 'replacement',
): string => {
    const scattered = sumParts(layout, id);
    if (scattered) return scattered.union;
    const l = layout(id),
        f = l.fields.find((f) => f.name === which) ?? l.fields.find((f) => f.name === 'read');
    if (f?.kind === 'pointer' && f.layout) return f.layout;
    const abi = l.fields.find((f) => f.name === 'restore');
    if (abi?.kind !== 'code') return unsupported('Missing restoration ABI');
    if (which === 'replacement') return program.abis.find((a) => a.id === abi.abi)!.arguments[0]!;
    const children = l.fields
        .filter((f) => f.name.startsWith('item'))
        .map((f) =>
            endpoint(layout, program, unsupported, (f as { layout: string }).layout, which),
        );
    return (
        program.layouts.find(
            (l) =>
                l.kind === 'record' &&
                l.fields.length === children.length &&
                l.fields.every((f, i) => f.kind === 'value' && f.layout === children[i]),
        )?.id ?? unsupported('Missing lens read aggregate')
    );
};
