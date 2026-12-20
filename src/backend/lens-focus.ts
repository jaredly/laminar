import type { Expr } from '@/src/backend/imperative/code.ts';
import { same } from '@/src/backend/imperative/code.ts';
import type { LayoutLookup } from '@/src/backend/lens-storage.ts';
import type { Data } from '@/src/backend/storage.ts';

/**
 * Whether a lens over `id` has a plain read pointer at every endpoint, so it needs no
 * restoration. A replacement endpoint always does.
 */
export const homogeneous = (layout: LayoutLookup, id: string): boolean => {
    const l = layout(id);
    // restore/context are ABI capacity; finish establishes whether
    // this logical lens actually has an active restoration frontend.
    if (l.fields.some((f) => f.name === 'replacement')) return false;
    if (l.fields.some((f) => f.name === 'read')) return true;
    return l.fields
        .filter((f) => f.name.startsWith('item'))
        .every((f) => f.kind === 'value' && homogeneous(layout, f.layout));
};

/** Both denote the same live storage at every endpoint. Equal values are not enough. */
export const sameStorage = <L extends { layout: string; address?: Expr }>(
    storage: { parts(data: Data<L>): Data<L>[] },
    a: Data<L>,
    b: Data<L>,
): boolean => {
    if (
        !Array.isArray(a) &&
        !Array.isArray(b) &&
        a.layout === b.layout &&
        a.address &&
        same(a.address, b.address)
    )
        return true;
    if (!Array.isArray(a) && !Array.isArray(b)) return false;
    const left = storage.parts(a),
        right = storage.parts(b);
    return left.length === right.length && left.every((d, n) => sameStorage(storage, d, right[n]!));
};
