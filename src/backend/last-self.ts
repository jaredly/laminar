import type { ConcreteLayout } from '@/src/concrete-ir/concrete-ir.ts';

type Layouts = {
    layout(id: string): ConcreteLayout;
    variant(id: string, n: number): { boxed: boolean; layout: string };
};

/**
 * Where the last value of the union `id` is in what one of its boxes holds, of the layout `within`,
 * as a path of fields held by value: the rest of a list, in a cell. So a copy can go along a list
 * instead of calling itself for the rest. Nothing if there is none.
 */
export function lastSelf(
    layouts: Layouts,
    id: string,
    /** The union itself says whether a box of any case has one. */
    within?: string,
): readonly number[] | undefined {
    if (within === id) return [];
    const l = layouts.layout(within ?? id);
    if (within === undefined)
        return l.kind === 'union' &&
            l.fields.some((_, n) => {
                const v = layouts.variant(id, n);
                return v.boxed && lastSelf(layouts, id, v.layout);
            })
            ? []
            : undefined;
    // A record with code is a function, which is shared and not copied.
    if (l.kind !== 'record' || l.fields.some((f) => f.kind === 'code')) return undefined;
    for (let n = l.fields.length - 1; n >= 0; n--) {
        const f = l.fields[n]!;
        if (f.kind !== 'value') continue;
        const path = lastSelf(layouts, id, f.layout);
        if (path) return [n, ...path];
    }
    return undefined;
}
