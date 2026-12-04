/**
 * What a throw leaves behind (docs/done/exceptions-plan.md, "Cleanup safety").
 *
 * A throw point leaves every scope between itself and its handler. The checker records what is
 * in scope there, which values are half built, and which lens ends are still pending. Replaying
 * those ends, innermost first, gives the state the handler finds and everything that would go
 * wrong on the way. An end's effect is learnt by watching it happen on the normal path, so it
 * is known only once its scope has been checked.
 */
import type { Step } from './frontend/elaborated.ts';
import type { Ty } from './frontend/types.ts';

/** A place's storage, as the checker holds it. */
export type Storage = {
    type: Ty;
    empty: Step[][];
    ownedLens?: unknown;
    moved?: boolean;
};

/** A place that is in scope. */
export type Place<S extends Storage> = {
    root: S;
    name: string;
    /** Shared values and lent storage are not this scope's to lose. */
    kept?: boolean;
};

/** What a lens end puts back where the lens left nothing. */
export type Restored<S extends Storage> = { root: S; path: Step[]; type: Ty };

/** A lens whose end is pending. */
export type Pending<S extends Storage> = {
    what: string;
    /** Storage that must hold a value for the lens to end. */
    holds?: { root: S; path: Step[]; name: string };
    /** The type `holds` has at the normal end, which the cleanup was checked against. */
    final?: Ty;
    /** Known once the lens has ended normally. */
    restores?: Restored<S>[];
    /** The effect variable of ending it. */
    effects?: number;
};

export type State = {
    type: Ty;
    empty: Step[][];
    moved?: boolean;
};

export type ThrowPoint<S extends Storage> = {
    /** What can be thrown here. */
    row: Ty;
    loc: number;
    /** `throw`, or what is called. */
    what: string;
    places: (Place<S> & State & { owned: boolean })[];
    temporaries: { type: Ty; loc: number }[];
    pending: Pending<S>[];
};

/** Where a throw goes: the nearest `try` body around it, or the caller of the function. */
export type Handler<S extends Storage> = {
    /** The places that were in scope outside, which the handler can still reach. */
    outer: Set<S>;
    pending: number;
    temporaries: number;
    points: ThrowPoint<S>[];
};

export type Hazard = {
    /** The row that must be empty, or whose lost value must be one that can be dropped. */
    row: Ty;
    loc: number;
    what: string;
} & (
    | { kind: 'hole'; name: string }
    | { kind: 'lost'; name: string; type: Ty }
    /** A lens the cleanup or the caller expects at another type. */
    | { kind: 'retyped'; name: string; found: Ty; expected: Ty }
);

const startsWith = (path: Step[], prefix: Step[]) =>
    prefix.length <= path.length && prefix.every((step, i) => path[i] === step);
export const overlapping = (a: Step[], b: Step[]) => startsWith(a, b) || startsWith(b, a);

/**
 * Replay the lens ends a throw runs on its way to `handler`. `place` gives the type at a path
 * of a type, and `replace` sets it.
 */
export function unwind<S extends Storage>(
    point: ThrowPoint<S>,
    handler: Handler<S>,
    shape: {
        at: (type: Ty, path: Step[]) => Ty;
        replace: (type: Ty, path: Step[], value: Ty, empty: Step[][]) => Ty;
        /** A type with its emptied parts erased. */
        erase: (type: Ty, empty: Step[][]) => Ty;
    },
): { states: Map<S, State>; hazards: Hazard[]; lost: Set<S> } {
    const states = new Map<S, State>(
        point.places.map((p) => [p.root, { type: p.type, empty: [...p.empty], moved: p.moved }]),
    );
    const hazards: Hazard[] = [],
        lost = new Set<S>();
    const base = { row: point.row, loc: point.loc, what: point.what };
    for (const end of point.pending.slice(handler.pending).reverse()) {
        const held = end.holds && states.get(end.holds.root);
        if (held && !held.moved) {
            const { path, name } = end.holds!;
            if (held.empty.some((p) => overlapping(p, path)))
                hazards.push({ ...base, kind: 'hole', name });
            else if (end.final)
                hazards.push({
                    ...base,
                    kind: 'retyped',
                    name,
                    found: shape.at(held.type, path),
                    expected: end.final,
                });
        }
        for (const restored of end.restores ?? []) {
            const state = states.get(restored.root);
            if (!state || !state.empty.some((p) => startsWith(p, restored.path))) continue;
            state.empty = state.empty.filter((p) => !startsWith(p, restored.path));
            state.type = shape.replace(state.type, restored.path, restored.type, state.empty);
        }
    }
    for (const place of point.places) {
        if (handler.outer.has(place.root)) continue;
        const state = states.get(place.root)!;
        if (state.moved || state.empty.some((p) => !p.length)) continue;
        // An owned lens ends here, which takes a whole value.
        if (place.owned && state.empty.length)
            hazards.push({ ...base, kind: 'hole', name: place.name });
        else if (!place.kept) {
            lost.add(place.root);
            hazards.push({
                ...base,
                kind: 'lost',
                name: place.name,
                type: shape.erase(state.type, state.empty),
            });
        }
    }
    for (const temporary of point.temporaries.slice(handler.temporaries))
        hazards.push({
            ...base,
            kind: 'lost',
            name: 'a value built before it',
            type: temporary.type,
        });
    return { states, hazards, lost };
}
