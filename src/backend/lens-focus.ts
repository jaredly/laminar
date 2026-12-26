import { same, type Expr } from '@/src/backend/imperative/code.ts';
import type { Statement } from '@/src/backend/imperative/statements.ts';
import type { LayoutLookup } from '@/src/backend/lens-storage.ts';
import type { Cell, Data, View } from '@/src/backend/storage.ts';
import { pathKey } from '@/src/keys.ts';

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

/** The layout of field `n` of `id`, as the layout the field holds. */
export const fieldLayout = (layout: LayoutLookup, id: string, n: number): string =>
    (layout(id).fields[n] as { layout: string }).layout;

/**
 * The spellings a target gives the focus write-back: the lvalue behind a leaf's address, and
 * an assignment to an lvalue.
 */
export type FocusDialect<L> = {
    through: (leaf: L) => Expr;
    assign: (lvalue: Expr, value: Expr) => Statement;
};

/** What the write-back reads: each target's layouts, storage parts, leaf reads and dialect. */
export type FocusContext<L> = FocusDialect<L> & {
    layout: LayoutLookup;
    storage: { parts(data: Data<L>): Data<L>[] };
    read: (data: Data<L>, id: string) => Expr;
};

/**
 * The write-back of a focus: `writeBack` stores each payload field that no longer reads its
 * own live storage, and `settle` leaves an opened value where it was opened.
 */
export const focusWriter = <L extends { layout: string; address?: Expr; heap?: boolean }>(
    focus: FocusContext<L>,
) => {
    /** Store each payload field that no longer reads its own live storage. */
    const writeBack = (before: Data<L>, after: Data<L>, id: string, body: Statement[]): void => {
        if (Array.isArray(before) || !before.address) return;
        if (!Array.isArray(after) && same(after.address, before.address)) return;
        const items = focus.layout(id).fields.filter((f) => f.name.startsWith('item'));
        if (focus.layout(id).kind !== 'record' || !items.length) {
            body.push(focus.assign(focus.through(before), focus.read(after, id)));
            return;
        }
        const from = focus.storage.parts(before),
            to = focus.storage.parts(after);
        items.forEach((f, n) =>
            writeBack(from[n]!, to[n]!, (f as { layout: string }).layout, body),
        );
    };
    /**
     * Leave `after` where `before` was opened in place. What has an address is written
     * through it, and the answer is `before` itself unless some part has none.
     */
    const settle = (before: Data<L>, after: Data<L>, body: Statement[]): Data<L> => {
        if (before === after) return before;
        if (Array.isArray(before)) {
            const parts = focus.storage.parts(after);
            const settled = before.map((d, n) => settle(d, parts[n]!, body));
            return settled.every((d, n) => d === before[n]) ? before : settled;
        }
        if (!before.address) return after;
        writeBack(before, after, before.layout, body);
        return before;
    };
    return { writeBack, settle };
};

/**
 * Remember, per in-place cell and path, the live leaf a field had before a move emptied it.
 * `homes` and `inPlaceCells` belong to the function being lowered.
 */
export const homeTracker = <L extends { address?: Expr }>(state: {
    storage: { get(view: View<L>): Data<L> };
    inPlaceCells: Set<Cell<L>>;
    homes: Map<Cell<L>, Map<string, Data<L>>>;
}) => {
    const rememberHome = (view: View<L>): void => {
        if (Array.isArray(view) || !state.inPlaceCells.has(view.cell)) return;
        const leaf = state.storage.get(view);
        if (Array.isArray(leaf) || !leaf.address) return;
        const at = state.homes.get(view.cell) ?? new Map<string, Data<L>>();
        at.set(pathKey(view.path), leaf);
        state.homes.set(view.cell, at);
    };
    const home = (view: View<L>): Data<L> | undefined =>
        Array.isArray(view) ? undefined : state.homes.get(view.cell)?.get(pathKey(view.path));
    return { rememberHome, home };
};
