import type { IRPattern } from '@/src/typed-ir/typed-ir.ts';
import type { Cell, Data, Storage, View } from '@/src/backend/storage.ts';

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

/** Whether a pattern matches every value of its type, so no test is needed. */
export const irrefutable = (p: IRPattern): boolean =>
    p.kind === 'bind' || p.kind === 'drop' || (p.kind === 'tuple' && p.items.every(irrefutable));
