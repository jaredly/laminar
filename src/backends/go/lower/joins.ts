import { joinData, type JoinKeep } from '@/src/backend/lens-joins.ts';
import type { Cell, Data } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import type { JoinGroup, PendingJoin } from '../writeback.ts';
import { unsupported } from './layouts.ts';
import { defer, fresh, type FunctionState } from './state.ts';
import { read } from './storage.ts';

/** One way through a branch: its statements, and the storage it ends with. */
export type Path = { nested: Statement[]; state: Map<Cell, Data> };
/** What a path gives to a join, at the end of its body. */
export type JoinInput = { data: Data; body: Statement[] };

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
    group?: JoinGroup,
    /** Called when something first reads a variable, before the paths set it. */
    demanded: () => void = () => {},
): void =>
    joinData(f.storage, paths, before, {
        keep,
        adapter:
            keep === 'owner'
                ? 'Branch owner storage requires an adapter'
                : 'Storage version join requires an adapter',
        unsupported,
        phi: (layout, inputs) =>
            phi(
                f,
                layout,
                () => {
                    demanded();
                    return inputs;
                },
                declarations,
                group,
            ),
    });

/**
 * A variable declared in `into` that each path sets, at its end, to its own data. Only the parts
 * that something reads have one. `inputs` is asked for then, so paths may still be added.
 */
export function phi(
    f: FunctionState,
    id: string,
    inputs: () => JoinInput[],
    into: Statement[],
    group?: JoinGroup,
): Data {
    const { low, locals, storage } = f;
    const l = low.layouts.layout(id);
    if (
        l.kind === 'record' &&
        l.fields.length &&
        l.fields.every((field) => field.kind === 'value' && field.name.startsWith('item'))
    )
        return l.fields.map((field, n) =>
            phi(
                f,
                (field as { layout: string }).layout,
                () =>
                    inputs().map((input) => ({
                        data: storage.parts(input.data)[n]!,
                        body: input.body,
                    })),
                into,
                group,
            ),
        );
    const name = fresh(f);
    const pending: PendingJoin | undefined = group && { group, inputs, materialized: false };
    const result = defer(
        f,
        id,
        () => {
            if (pending) pending.materialized = true;
            inputs().forEach((input) =>
                input.body.push(locals.assign(name, read(low, input.data, id))),
            );
            return low.code.zero(id);
        },
        into,
        name,
    );
    if (pending) f.pendingJoins.set(result, pending);
    return result;
}
