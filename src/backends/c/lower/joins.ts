import { joinData, type JoinKeep } from '@/src/backend/lens-joins.ts';
import type { Cell, Data } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { unsupported } from './layouts.ts';
import { agreeOnTargets, declare, type FunctionState } from './state.ts';
import { read } from './storage.ts';

/** One way through a branch: its statements, and the storage it ends with. */
export type Path = { nested: Statement[]; state: Map<Cell, Data> };

/**
 * One storage state for the cells in `before` after any of `paths`. Each path gets the assignments
 * that make it agree, to variables declared in `declarations`.
 */
export const joinPaths = (
    f: FunctionState,
    paths: Path[],
    before: Map<Cell, Data>,
    declarations: Statement[],
    /** What the paths agree on that is kept as it is. */
    keep: JoinKeep,
    /** Each path only says what the storage is, so a piece that nothing reads needs none. */
    pure = false,
): void => {
    // The restoration of a lens that a path gives may already have done what the path left to do.
    if (keep !== 'owner' && !pure) before = agreeOnTargets(f, paths, before);
    joinData(f.storage, paths, before, {
        keep,
        adapter:
            keep === 'owner'
                ? 'Branch owner storage requires an adapter'
                : 'Storage version join requires an adapter',
        unsupported,
        phi: (layout, inputs) => phi(f, layout, inputs, declarations, pure),
    });
};

/** A variable declared in `into` that each path sets, at its end, to its own data. */
function phi(
    f: FunctionState,
    layout: string,
    inputs: { data: Data; body: Statement[] }[],
    into: Statement[],
    pure: boolean,
): Data {
    const variable = declare(f, layout, f.low.code.zero(layout), into);
    for (const { data, body } of inputs)
        body.push(f.locals.assign(variable, read(f.low, data, layout), pure));
    return { expression: variable, layout };
}
