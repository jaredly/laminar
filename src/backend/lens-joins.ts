import {
    armPatterns,
    patternBinders,
    type IRArmPattern,
    type IRPattern,
} from '@/src/typed-ir/typed-ir.ts';
import type { Statement } from '@/src/backend/imperative/statements.ts';
import type { Cell, Data, Storage, View } from '@/src/backend/storage.ts';
import { structuralEqual } from '@/src/structural-equal.ts';

/**
 * The pair of lens maps a function keeps, `loans` and `held`, which paths copy, restore and
 * forget together. `K` is the target's lens; only its `view` is read here.
 */
export const lensMapPair = <K>(loans: Map<string, K>, held: Map<string, K>) => {
    const maps = [loans, held];
    return {
        maps,
        /** A copy of each map, in order. */
        snapshot: (): Map<string, K>[] => maps.map((map) => new Map(map)),
        /** Make each map hold exactly the entries of `to` at its position. */
        restore: (to: Map<string, K>[]): void =>
            maps.forEach((map, n) => {
                map.clear();
                to[n]!.forEach((lens, key) => map.set(key, lens));
            }),
    };
};

/**
 * A lens that moved or ended on some path has nothing left to join, and no path may be left
 * reading its storage: each one's view gets `nothing()` in every path's state.
 */
export const forgetEnded = <L extends object, K extends { view: View<L> }>(
    storage: Pick<Storage<L>, 'reset' | 'put' | 'snapshot'>,
    nothing: () => Data<L>,
    paths: { state: Map<Cell<L>, Data<L>> }[],
    ended: K[],
): void => {
    for (const lens of ended)
        for (const path of paths) {
            storage.reset(path.state);
            storage.put(lens.view, nothing());
            path.state = storage.snapshot();
        }
};

/**
 * The lenses of `entering` that some path moved or ended are forgotten on every path: they
 * leave each path's lens maps and their views are emptied. A lens every path still holds is
 * kept.
 */
export const forgetGone = <L extends object, K extends { view: View<L> }>(
    storage: Pick<Storage<L>, 'reset' | 'put' | 'snapshot'>,
    nothing: () => Data<L>,
    paths: { state: Map<Cell<L>, Data<L>>; lenses: Map<string, K>[] }[],
    entering: Map<string, K>[],
): void => {
    const ended: K[] = [];
    entering.forEach((lensesThen, k) => {
        for (const [key, lens] of lensesThen) {
            if (paths.every((path) => path.lenses[k]!.has(key))) continue;
            for (const path of paths) path.lenses[k]!.delete(key);
            ended.push(lens);
        }
    });
    forgetEnded(storage, nothing, paths, ended);
};

/**
 * When the paths agree on a piece of storage, whether it is kept as it is instead of joined:
 * `versions` when there is more than one path or it equals what was there before, `scoped`
 * when it equals what was there before (a `try` body's paths may agree on something local to
 * it), `owner` as `versions`, or when it is live storage that outlives the frame.
 */
export type JoinKeep = 'versions' | 'scoped' | 'owner';

/** What a storage join needs of its target: the keep rule, the failure and the one hook. */
export type JoinOptions<L extends { layout: string; heap?: boolean }> = {
    keep: JoinKeep;
    /** The message when the paths differ in shape and no leaf can join them. */
    adapter: string;
    unsupported: (message: string) => never;
    /**
     * A leaf of `layout` that holds, after each path's body, that path's data. Whether the
     * result is built now or deferred is the hook's own business.
     */
    phi: (layout: string, inputs: { data: Data<L>; body: Statement[] }[]) => Data<L>;
};

/**
 * One storage state for the cells in `before` after any of several paths, each of which gets
 * the assignments that make it agree (through `phi`). A piece the paths agree on is kept as
 * it is when `keep` says so; otherwise it is joined: a leaf through `phi`, anything else part
 * by part. Each cell in `before` is set to the joined data.
 */
export const joinData = <L extends { layout: string; heap?: boolean }>(
    storage: Pick<Storage<L>, 'parts'>,
    paths: { nested: Statement[]; state: Map<Cell<L>, Data<L>> }[],
    before: Map<Cell<L>, Data<L>>,
    { keep, adapter, unsupported, phi }: JoinOptions<L>,
): void => {
    const kept = (data: Data<L>, previous: Data<L> | undefined): boolean =>
        keep === 'scoped'
            ? structuralEqual(data, previous)
            : paths.length > 1 ||
              structuralEqual(data, previous) ||
              // Live storage that outlives the frame needs no copy out of the arm.
              (keep === 'owner' && !Array.isArray(data) && !!data.heap);
    const merge = (data: Data<L>[], previous?: Data<L>): Data<L> => {
        if (data.every((d) => structuralEqual(d, data[0])) && kept(data[0]!, previous))
            return data[0]!;
        const first = data[0]!;
        if (
            !Array.isArray(first) &&
            data.every((d) => !Array.isArray(d) && d.layout === first.layout)
        )
            return phi(
                first.layout,
                paths.map((path, n) => ({ data: data[n]!, body: path.nested })),
            );
        const parts = data.map((d) => storage.parts(d));
        if (!parts[0]?.length || parts.some((p) => p.length !== parts[0]!.length))
            return unsupported(adapter);
        return parts[0].map((_, n) =>
            merge(
                parts.map((p) => p[n]!),
                previous && storage.parts(previous)[n],
            ),
        );
    };
    before.forEach(
        (previous, cell) =>
            (cell.data = merge(
                paths.map((path) => path.state.get(cell)!),
                previous,
            )),
    );
};

/** Whether a pattern matches every value of its type, so no test is needed. */
export const irrefutable = (p: IRPattern): boolean =>
    p.kind === 'bind' || p.kind === 'drop' || (p.kind === 'tuple' && p.items.every(irrefutable));
/** Whether an arm matches every value of its type, which one of its patterns then does. */
export const catchesAll = (p: IRArmPattern): boolean => armPatterns(p).some(irrefutable);

/**
 * Binds the places of an arm with several patterns, of which one is known to match, before its one
 * body. `bind` puts what a pattern names in `places`, with statements for that pattern alone.
 * `join` gives each place one storage after them, and `select` runs those of the first that
 * matches, given patterns the last of which takes whatever the others do not.
 */
export function bindAny<L extends object>(
    state: { storage: Storage<L>; places: Map<string, View<L>> },
    patterns: readonly IRPattern[],
    into: Statement[],
    target: {
        bind: (p: IRPattern, body: Statement[]) => void;
        nothing: () => Data<L>;
        join: (
            paths: { nested: Statement[]; state: Map<Cell<L>, Data<L>> }[],
            cells: Map<Cell<L>, Data<L>>,
            declarations: Statement[],
        ) => void;
        select: (patterns: IRPattern[], bodies: Statement[][], into: Statement[]) => void;
    },
): void {
    const { storage, places } = state;
    const cells = new Map(
        patternBinders(patterns[0]!).map((b) => [b.slot.place, { data: target.nothing() }]),
    );
    const paths = patterns.map((p) => {
        const nested: Statement[] = [];
        target.bind(p, nested);
        const held = [...cells].map(([place, cell]): [Cell<L>, Data<L>] => [
            cell,
            storage.get(places.get(place)!),
        ]);
        return { nested, state: new Map(held) };
    });
    target.join(paths, new Map([...cells.values()].map((cell) => [cell, cell.data])), into);
    cells.forEach(({ data }, place) => places.set(place, storage.own(data)));
    const rest: IRPattern = { kind: 'drop', type: patterns[0]!.type };
    const chosen: Statement[] = [];
    into.push(chosen);
    target.select(
        [...patterns.slice(0, -1), rest],
        paths.map((path) => path.nested),
        chosen,
    );
}
