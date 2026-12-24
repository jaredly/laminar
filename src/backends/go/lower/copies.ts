import { boxLayout } from '@/src/backend/storage.ts';
import type { Data } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { duplicate } from './ownership.ts';
import { defer, fresh, type FunctionState } from './state.ts';
import { read } from './storage.ts';

/** What `data` holds now, of layout `id`, read into locals if something reads it later. */
export function snapshot(
    f: FunctionState,
    data: Data,
    id: string,
    body: Statement[],
    name = fresh(f),
): Data {
    const { low } = f;
    const { layout, onlyCase, tagOf, variant } = low.layouts;
    if (layout(id).kind === 'unit') return { expression: low.code.zero(id), layout: id };
    if (Array.isArray(data)) {
        const wrapped = onlyCase(id);
        return data.map((d, n) =>
            snapshot(
                f,
                d,
                wrapped
                    ? n
                        ? boxLayout(id)
                        : wrapped.layout
                    : (layout(id).fields[n] as { layout: string }).layout,
                body,
            ),
        );
    }
    const result = defer(f, id, () => read(low, data, id), body, name, { load: !!data.address });
    const { constructed } = data;
    if (!constructed) return result;
    const held = variant(id, tagOf(id, constructed.name)).layout;
    return {
        ...result,
        constructed: {
            name: constructed.name,
            payload: snapshot(f, constructed.payload, held, body),
        },
    };
}

/**
 * Language copy at this sequencing point, shared by canonical reads and
 * opaque native dup. Heap leaves must copy before a later write can run.
 */
export function copyRead(
    f: FunctionState,
    data: Data,
    id: string,
    body: Statement[],
    name: string,
    shared: boolean,
): Data {
    const source = snapshot(f, data, id, body, name);
    return !shared && f.low.layouts.reaches(id) ? copyHeap(f, source, id, body) : source;
}

function copyHeap(f: FunctionState, data: Data, id: string, body: Statement[]): Data {
    const { low } = f;
    const { layout, reaches } = low.layouts;
    if (Array.isArray(data))
        return data.map((d, n) =>
            copyHeap(f, d, (layout(id).fields[n] as { layout: string }).layout, body),
        );
    if (!reaches(id)) return data;
    return defer(f, id, () => duplicate(low, read(low, data, id), id), body, fresh(f), {
        pure: true,
    });
}
