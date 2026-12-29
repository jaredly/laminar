import { boxedUnion, boxPart, type Data, type Storage } from '@/src/backend/storage.ts';
import type { LayoutLookup } from '@/src/backend/lens-storage.ts';
import type { ConcreteBlock } from '@/src/concrete-ir/concrete-ir.ts';
import { structuralEqual } from '@/src/structural-equal.ts';

type Leaf = { layout: string; address?: unknown; scattered?: unknown };

/** Whether a pass that reaches its end always starts the next one. */
export const alwaysAgain = (body: ConcreteBlock): boolean =>
    body.instructions.some(
        (i) => i.op === 'constant' && i.out.id === body.result && i.value === true,
    );

/**
 * A loop is emitted once and runs many times, so each piece of storage has to be in one place
 * whenever a pass starts. What has an address stays there. Anything else is given a local, which
 * `local` makes ahead of the loop and nothing assigns until the pass ends.
 *
 * Returns what to call after the body is lowered. It gives `store` each home that the pass left
 * with something else in it, and leaves storage as it is after the loop. Without `store`, no pass
 * ends. The verifier has checked that a pass leaves full what it found full, and empty the rest.
 */
export function loopStorage<L extends Leaf>(
    storage: Storage<L>,
    layout: LayoutLookup,
    local: (data: Data<L>, layout: string) => L,
) {
    const before = storage.snapshot();
    const unit = (id: string): boolean => layout(id).kind === 'unit';
    /** Whether nothing has moved out of `data`, which stands for a value of layout `id`. */
    const whole = (data: Data<L>, id: string): boolean =>
        Array.isArray(data)
            ? layout(id).fields.every(
                  (field, n) =>
                      field.kind === 'code' || !field.layout || whole(data[n]!, field.layout),
              )
            : data.layout === id;
    const seed = (data: Data<L>): Data<L> => {
        if (!Array.isArray(data))
            return data.address || data.scattered || unit(data.layout)
                ? data
                : local(data, data.layout);
        // A pass may replace the box that a wrapper is in, so what is whole is carried whole.
        const box = boxPart(data);
        const union = box && boxedUnion(box.layout)!;
        return union && whole(data, union) ? local(data, union) : data.map(seed);
    };
    for (const [cell, data] of before) cell.data = seed(data);
    const header = storage.snapshot();

    return (store?: (home: L, data: Data<L>) => void): void => {
        const carry = (home: Data<L>, data: Data<L>, write: NonNullable<typeof store>): void => {
            if (structuralEqual(home, data)) return;
            if (!Array.isArray(home)) {
                if (!unit(home.layout)) write(home, data);
                return;
            }
            const parts = storage.parts(data);
            home.forEach((part, n) => carry(part, parts[n]!, write));
        };
        for (const [cell, home] of header) {
            const after = cell.data;
            if (store && !structuralEqual(home, after)) {
                carry(home, after, store);
                cell.data = home;
            } else cell.data = before.get(cell)!;
        }
        for (const cell of storage.cells) if (!before.has(cell)) storage.cells.delete(cell);
    };
}
