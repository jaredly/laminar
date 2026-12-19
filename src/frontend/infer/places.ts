import { OWNED, type Ty } from '../types.ts';
import type { Spot } from '../mismatch.ts';
import type { ElaborationBuilder, Step } from '../elaborated.ts';
import type { Binding, InferContext, OnceParameters, PathState, Root } from './context.ts';

/**
 * The places a body reads, writes and moves out of: its bindings, the roots they stand on, and
 * the paths through them. This is the ownership half of the checker; what it says about the
 * body's effects and throws is `EffectAndThrowChecker`'s.
 */
export class PlaceEnvironment {
    /** The places in scope, with what a throw may not lose. */
    readonly places = new Map<Root, { name: string; kept?: boolean }>();
    /** Values built for an expression that is not finished. */
    readonly temporaries: { type: Ty; loc: number }[] = [];
    /** The ownership of each expression: shared if it is a plain read or holds one. */
    readonly modes = new Map<object, Ty>();
    readonly resultModes = new Map<object, Ty>();
    readonly bindings = new Map<object, Binding>();
    /** Variable reads that consume a closure exactly once: calls, and accepting arguments. */
    readonly consumingUses = new Set<string>();
    readonly callsOnce = new WeakMap<object, OnceParameters>();
    constructor(
        private readonly context: InferContext,
        private readonly builder: ElaborationBuilder,
    ) {}
    modeOf(n: object): Ty {
        return this.modes.get(n) ?? OWNED;
    }
    /** Where what `path` held was moved from `root`, if that is known. */
    movedAt(root: Root, path: Step[]) {
        let at: Spot | undefined;
        for (const [moved, spot] of root.vacatedAt ?? [])
            if (this.overlaps(JSON.parse(moved), path)) at = spot;
        return this.context.labelled(at, 'it is moved here');
    }
    overlaps(a: Step[], b: Step[]): boolean {
        return a.slice(0, Math.min(a.length, b.length)).every((v, i) => v === b[i]);
    }
    // A computed focus depends on its logical path, including ancestor and
    // descendant writes, rather than the identity of its containing tuple type.
    revision(b: Binding): number {
        return [...b.root.revisions].reduce(
            (n, [path, count]) => n + (this.overlaps(JSON.parse(path), b.path) ? count : 0),
            0,
        );
    }
    joinRevisions(states: Map<string, number>[]): Map<string, number> {
        return new Map(
            [...new Set(states.flatMap((s) => [...s.keys()]))].map((path) => [
                path,
                Math.max(...states.map((s) => s.get(path) ?? 0)),
            ]),
        );
    }
    isOwnedLens(b: Binding): boolean {
        return !!b.root.ownedLens && !b.path.length && b.permit === b.root.ownedLens.permit;
    }
    freshBinding(type: Ty): Binding {
        return {
            root: {
                place: this.builder.place(),
                type,
                empty: [],
                borrows: new Set(),
                revisions: new Map(),
            },
            path: [],
        };
    }
    /** What a path may change about a place that outlives it. */
    pathState(r: Root): PathState {
        return {
            type: r.type,
            empty: [...r.empty],
            revisions: new Map(r.revisions),
            moved: r.moved,
            callsOnce: r.callsOnce,
        };
    }
    restorePaths(roots: Root[], states: PathState[]): void {
        roots.forEach((r, i) => {
            const state = states[i]!;
            r.type = state.type;
            r.empty = [...state.empty];
            r.revisions = new Map(state.revisions);
            r.moved = state.moved;
            r.callsOnce = state.callsOnce;
        });
    }
}
