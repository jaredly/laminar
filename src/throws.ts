/**
 * Where errors go (docs/done/exceptions-plan.md). Needs flow by equality; errors flow by
 * inclusion, so that a caller may throw more than what it calls. Each function body and `try`
 * body collects what is thrown in it. Cases that are known are added at once. A row that is
 * not known yet waits until the body is done.
 */
import { NO_THROWS, TypeDiagnostic, record, type Solver, type Ty } from './frontend/types.ts';

/**
 * A function value that a call was given. Which cases it carries is decided when the graph
 * is built, since not every body has been checked when the call is.
 */
export type PassedValue =
    /** A top-level function, a builtin or an import. */
    | {
          kind: 'named';
          name: string;
          definition: string;
          cases: readonly string[];
      }
    /** A closure written in place, with what its own body saw. */
    | {
          kind: 'inline';
          loc: number;
          sightings: ReadonlyMap<string, readonly ThrowSighting[]>;
      }
    | { kind: 'other'; name?: string; cases: readonly string[] };

/** How a call was given a function: as an argument, or by an `inject` around it. */
export type Passed = { value: PassedValue; dependency?: string };

/** Where a lens whose end performs an effect came from. */
export type LensOrigin =
    | { kind: 'producer'; name: string; definition?: string }
    | { kind: 'parameter'; name: string }
    /** Its end is written here. */
    | { kind: 'inline'; sightings: readonly ThrowSighting[] }
    | { kind: 'unknown' };

/**
 * How a case entered a throws row, or an effect an effect set. Only effects are seen at a
 * `spawn`, at the end of a lens, or where two types were made one.
 */
export type ThrowOrigin =
    | { kind: 'throw' }
    | { kind: 'spawn' }
    | { kind: 'merge' }
    | {
          kind: 'end';
          from: LensOrigin;
          /** What is called here ends it. */
          moved?: true;
      }
    | { kind: 'rethrow' }
    | {
          kind: 'call';
          /** The callee as written at the call site, when it has a name. */
          callee?: {
              name: string;
              /** Stable identity: `native/panic`, `<unit>/definition/f`, … */
              definition?: string;
          };
          /** The cases the callee's type lists itself, before anything is passed to it. */
          own?: readonly string[];
          /** The functions through which the call may throw more than its callee does. */
          passed?: readonly Passed[];
          /** What is called is the dependency that `passed` supplies. */
          direct?: true;
      };

/** One place a case was seen, before source positions are resolved. */
export type ThrowSighting = ThrowOrigin & { loc: number };

export type Sink = {
    /** Everything thrown here: a union's row. */
    row: Ty;
    /** Rows included in `row` whose remainders were not known when they were. */
    pending: { from: Ty; loc: number; origin: ThrowOrigin; inherited?: Sink }[];
    /** Where each case first arose, for diagnostics. */
    origins: Map<string, number>;
    /** Every sighting of every case, deduplicated. */
    sightings: Map<string, ThrowSighting[]>;
    /** `${case}\0${kind}\0${loc}\0${definition}` keys already in `sightings`. */
    sightingKeys: Set<string>;
    /** The body of a `try`, whose row the arms of its `catch` also name cases in. */
    caught?: true;
};

export type Variable = Ty & { tag: 'meta' | 'rigid' };

/**
 * Rows that are included in a sink once every body of a recursion group has been checked.
 * Joining one before then would make the sink and a row that other bodies still add to one
 * row, so that what could be thrown would depend on which body came first.
 */
export type Later = {
    /** Whether another body may still decide what `row` holds. */
    unfinished: (row: Variable) => boolean;
    /** `outside`: something outside the group has a say in `from` too. */
    include: (
        into: Sink,
        from: Variable,
        loc: number,
        outside: boolean,
        origin: ThrowOrigin,
        inherited?: Sink,
    ) => void;
};

export class Throws {
    constructor(private solver: Solver) {}

    /** A throws row that nothing has said anything about yet. */
    freshRow(loc: number): Ty {
        const row = this.solver.fresh() as Ty & { tag: 'meta' };
        this.solver.markRow(row, 'union', loc);
        return row;
    }
    sink(row: Ty = this.freshRow(0)): Sink {
        return {
            row,
            pending: [],
            origins: new Map(),
            sightings: new Map(),
            sightingKeys: new Set(),
        };
    }
    /** The variable standing for the cases `row` does not list, if it is open. */
    tail(row: Ty): Variable | undefined {
        const t = this.solver.prune(row);
        if (t.tag === 'meta' || t.tag === 'rigid') return t;
        if (t.tag !== 'record' || !t.rest) return undefined;
        return this.tail(t.rest);
    }
    bindable(v: Variable): v is Ty & { tag: 'meta' } {
        return v.tag === 'meta' && !this.solver.frozen.has(v.id);
    }
    /** Everything in the row `from` can be thrown into `sink`. */
    include(
        sink: Sink,
        from: Ty,
        loc: number,
        origin: ThrowOrigin = { kind: 'throw' },
        inherited?: Sink,
    ): void {
        const t = this.solver.prune(from);
        if (t.tag === 'record') {
            for (const f of t.fields) this.addCase(sink, f.name, f.type, loc, origin, inherited);
            if (t.rest) this.include(sink, t.rest, loc, origin, inherited);
        } else if (t.tag === 'meta' || t.tag === 'rigid') {
            if (this.tail(sink.row)?.id !== t.id)
                sink.pending.push({ from: t, loc, origin, inherited });
        }
    }
    private addCase(
        sink: Sink,
        name: string,
        type: Ty,
        loc: number,
        origin: ThrowOrigin,
        inherited?: Sink,
    ): void {
        this.recordSighting(sink, name, loc, origin, inherited);
        if (!sink.origins.has(name)) sink.origins.set(name, loc);
        const row = this.solver.prune(sink.row);
        const found = row.tag === 'record' ? row.fields.find((f) => f.name === name) : undefined;
        if (found) return this.solver.unify(found.type, type, loc);
        const open = this.tail(sink.row);
        if (!open || !this.bindable(open))
            throw new TypeDiagnostic(
                'undeclared-throw',
                loc,
                `${name} can be thrown here, and it is not among the errors this may throw`,
            );
        if (this.solver.rowLacks(open.id)?.has(name)) this.collision(name, loc);
        this.solver.markRow(open, 'union', loc);
        const rest = this.freshRow(loc);
        this.solver.unify(open, this.solver.row([{ name, type }], rest, loc, 'union'), loc);
    }
    /**
     * Record where the case `name` was seen. A `try` that passes on what its body throws
     * copies the body's sightings, so the route points at the original `throw` rather than
     * at the `try`.
     */
    private recordSighting(
        sink: Sink,
        name: string,
        loc: number,
        origin: ThrowOrigin,
        inherited?: Sink,
    ): void {
        const found = inherited?.sightings.get(name);
        const seen = found?.length ? found : [{ ...origin, loc }];
        for (const sighting of seen) {
            const callee = 'callee' in sighting ? sighting.callee : undefined;
            const key = `${name}\0${sighting.kind}\0${sighting.loc}\0${callee?.definition ?? ''}`;
            if (sink.sightingKeys.has(key)) continue;
            sink.sightingKeys.add(key);
            const list = sink.sightings.get(name);
            if (list) list.push(sighting);
            else sink.sightings.set(name, [sighting]);
        }
    }
    /** The one limit of rows with unique names (docs/done/exceptions-plan.md). */
    private collision(name: string | undefined, loc: number): never {
        throw new TypeDiagnostic(
            'throws-lacks',
            loc,
            `${
                name ?? 'An error'
            } cannot be thrown here: these errors include whatever else another function throws, which then may not include ${
                name ?? 'it'
            }`,
        );
    }
    /**
     * The body that `sink` collects is done. Each row still unknown is either one something
     * outside can still add to, one of the `external` variables, so it becomes part of the
     * sink's own remainder, or nothing can, so it is empty.
     *
     * A sink that has a row another body of the group may still add to is left open, and
     * `later` is told what to include in it. That goes for the rows something outside can
     * add to as well: they are joined only after every case has arrived.
     */
    settle(sink: Sink, external: ReadonlySet<number>, later?: Later): void {
        // First everything that is known, so that remainders are joined after their cases.
        for (;;) {
            const at = sink.pending.findIndex((p) => this.solver.prune(p.from).tag === 'record');
            if (at < 0) break;
            const [{ from, loc, origin, inherited }] = sink.pending.splice(at, 1);
            this.include(sink, from, loc, origin, inherited);
        }
        if (later && this.postpone(sink, external, later)) return;
        const next = sink.pending.shift();
        if (!next) return;
        const { from, loc } = next;
        const t = this.solver.prune(from);
        if (t.tag === 'meta' || t.tag === 'rigid') this.join(sink, t, external, loc);
        this.settle(sink, external, later);
    }
    /** If anything pending is unfinished, hand over all that `sink` still waits for. */
    private postpone(sink: Sink, external: ReadonlySet<number>, later: Later): boolean {
        const waiting = sink.pending.flatMap(({ from, loc, origin, inherited }) => {
            const t = this.solver.prune(from);
            return (t.tag === 'meta' || t.tag === 'rigid') && this.tail(sink.row)?.id !== t.id
                ? [
                      {
                          from: t as Variable,
                          loc,
                          unfinished: later.unfinished(t),
                          origin,
                          inherited,
                      },
                  ]
                : [];
        });
        if (!waiting.some((w) => w.unfinished)) return false;
        sink.pending = [];
        for (const { from, loc, unfinished, origin, inherited } of waiting) {
            const outside = !this.bindable(from) || external.has(from.id);
            if (unfinished || outside)
                later.include(sink, from, loc, !unfinished, origin, inherited);
            // Nothing can add to it, so it is empty.
            else this.join(sink, from, external, loc);
        }
        return true;
    }
    private join(sink: Sink, from: Variable, external: ReadonlySet<number>, loc: number): void {
        const into = this.tail(sink.row);
        if (into?.id === from.id) return;
        if (this.bindable(from) && !external.has(from.id)) {
            this.solver.unify(from, NO_THROWS, loc);
            return;
        }
        try {
            if (into && this.bindable(into)) this.solver.unify(into, from, loc);
            else if (!this.bindable(from))
                throw new TypeDiagnostic(
                    'undeclared-throw',
                    loc,
                    'This can throw errors that are not among those this may throw',
                );
            else if (into) this.solver.unify(from, into, loc);
            else {
                // A closed list: the unknown row may hold any of it that it is allowed to.
                const row = this.solver.prune(sink.row);
                const lacks = this.solver.rowLacks(from.id);
                const fields =
                    row.tag === 'record' ? row.fields.filter((f) => !lacks?.has(f.name)) : [];
                this.solver.unify(from, record(fields), loc);
            }
        } catch (e) {
            if (e instanceof TypeDiagnostic && e.code === 'row-lacks')
                this.collision(undefined, loc);
            throw e;
        }
    }
}
