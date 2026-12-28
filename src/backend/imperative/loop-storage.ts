import { boxedUnion, boxPart, type Data, type Storage } from '@/src/backend/storage.ts';
import { structuralEqual } from '@/src/structural-equal.ts';

type Leaf = { layout: string; address?: unknown; scattered?: unknown };

/** Give each cell a home that the emitted body can read on every pass. */
export function loopStorage<L extends Leaf>(
    storage: Storage<L>,
    unit: (layout: string) => boolean,
    local: (data: Data<L>, layout: string) => L,
) {
    const before = storage.snapshot();
    const seed = (data: Data<L>): Data<L> => {
        if (!Array.isArray(data))
            return data.address || data.scattered || unit(data.layout)
                ? data
                : local(data, data.layout);
        // Carry a boxed wrapper as a whole, since a pass may replace its box.
        const box = boxPart(data);
        return box ? local(data, boxedUnion(box.layout)!) : data.map(seed);
    };
    for (const [cell, data] of before) cell.data = seed(data);
    const header = storage.snapshot();

    /** Record the values that reach the next pass or leave on the normal edge. */
    return (store?: (target: L, data: Data<L>) => void): void => {
        const carry = (target: Data<L>, data: Data<L>, write: NonNullable<typeof store>): void => {
            if (structuralEqual(target, data)) return;
            if (!Array.isArray(target)) {
                if (!unit(target.layout)) write(target, data);
                return;
            }
            const parts = storage.parts(data);
            target.forEach((part, n) => carry(part, parts[n]!, write));
        };
        for (const [cell, target] of header) {
            const after = cell.data;
            if (store && !structuralEqual(target, after)) {
                carry(target, after, store);
                cell.data = target;
            } else cell.data = before.get(cell)!;
        }
        for (const cell of storage.cells) if (!before.has(cell)) storage.cells.delete(cell);
    };
}
