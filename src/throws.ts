/**
 * Where errors go (docs/done/exceptions-plan.md). Needs flow by equality; errors flow by
 * inclusion, so that a caller may throw more than what it calls. Each function body and `try`
 * body collects what is thrown in it. Cases that are known are added at once. A row that is
 * not known yet waits until the body is done.
 */
import {
    CANCELLED,
    NO_THROWS,
    NOWHERE,
    TypeDiagnostic,
    UNLISTED_ASYNC,
    record,
    type Solver,
    type Ty,
} from './frontend/types.ts';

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
 * How a case entered a throws row, or an effect an effect set. Only effects are seen at the end
 * of a lens, or where two types were made one.
 */
export type ThrowOrigin =
    | { kind: 'throw' }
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
    /**
     * Where `row` is what a `catch` handles, or what must be empty, the reserved case is no part
     * of it: it passes a `catch` by, and is discharged by a cleanup and by the entry.
     */
    aside?: {
        /** Whether something here may be cancelled as it waits, once anything may say so. */
        cancelled?: Ty;
    };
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
    /** Another body may still say what the operands of a native are: see `Throws.undecided`. */
    operands?: true;
};

export class Throws {
    constructor(private solver: Solver) {}

    /**
     * What a native throws may depend on the types of its operands. Until those are known, a row
     * of its own stands for it, under the id of its variable here with how to tell what it holds.
     */
    private undecided = new Map<number, () => Ty>();
    /** The row of a native whose operands are not known yet, which `decide` gives once they are. */
    undecidedRow(loc: number, decide: () => Ty): Ty {
        const row = this.freshRow(loc) as Variable;
        this.undecided.set(row.id, decide);
        return row;
    }
    /** Say what `row` holds, if that has waited for the operands of a native. */
    private decide(row: Ty): void {
        const t = this.solver.prune(row);
        const decide = t.tag === 'meta' ? this.undecided.get(t.id) : undefined;
        if (!decide) return;
        this.undecided.delete((t as Variable).id);
        this.solver.unify(t, decide(), NOWHERE);
    }
    /** Every body is done: decide each native that is left. */
    decideNatives(rows: readonly Ty[]): void {
        rows.forEach((row) => this.decide(row));
    }

    /**
     * Where the reserved case reached a row whose list is closed without it. What waits also
     * performs `Async`, which a signature that lists effects then lacks, and that is said better
     * where effects are checked. Anything left after that is refused here.
     */
    private unlisted?: number;
    requireListed(): void {
        if (this.unlisted === undefined) return;
        throw new TypeDiagnostic('throws-mismatch', this.unlisted, UNLISTED_ASYNC);
    }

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
        if (name === CANCELLED)
            return this.addCancelled(sink, (type as Ty & { tag: 'tuple' }).items[0]!, loc);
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
    /** What is collected here may be cancelled as it waits, if `presence` turns out to say so. */
    addCancelled(sink: Sink, presence: Ty, loc: number): void {
        let own = sink.aside ? sink.aside.cancelled : this.solver.presence(sink.row);
        if (!own) {
            const open = this.tail(sink.row);
            if (sink.aside) own = sink.aside.cancelled = this.solver.fresh();
            else if (open && this.solver.mayWait(open))
                own = this.solver.splitCancelled(open, loc).presence;
        }
        if (own) this.solver.includePresence(own, presence, loc);
        else if (!this.solver.refusePresence(presence, loc)) this.unlisted ??= loc;
    }
    /** Every body of the group is done, so what each row says of the reserved case is known. */
    settleCancelled(): void {
        this.unlisted ??= this.solver.settlePresences();
    }
    /** Whether `sink` already says whether what it collects may be cancelled. */
    holdsCancelled(sink: Sink): boolean {
        return !!(sink.aside ? sink.aside.cancelled : this.solver.presence(sink.row));
    }
    /**
     * Take the reserved case out of `from`, which stands for a row that something outside fills,
     * where the row it is to be joined with cannot have it.
     */
    private separate(sink: Sink, from: Variable, loc: number): Variable {
        const into = this.tail(sink.row);
        const apart = sink.aside || (into && !this.solver.mayWait(into)) || !into;
        if (apart && this.solver.mayWait(from)) {
            const { presence, rest } = this.solver.splitCancelled(from, loc);
            this.addCancelled(sink, presence, loc);
            return rest;
        }
        // The other way round, `sink` collects what `from`, which is without it, does not say.
        if (into && !apart && !this.solver.mayWait(from)) this.solver.splitCancelled(into, loc);
        return from;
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
        if (!later?.operands) for (const { from } of sink.pending) this.decide(from);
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
        if (t.tag === 'meta' || t.tag === 'rigid') external = this.join(sink, t, external, loc);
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
                          unfinished: this.undecided.has(t.id) || later.unfinished(t),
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
    /** Returns `external`, with the variable that stands for what is left of `from`. */
    private join(
        sink: Sink,
        from: Variable,
        external: ReadonlySet<number>,
        loc: number,
    ): ReadonlySet<number> {
        if (this.tail(sink.row)?.id === from.id && !sink.aside) return external;
        if (this.bindable(from) && !external.has(from.id)) {
            // A dependency that no signature describes throws nothing, but it may yet wait.
            if (this.solver.isDependency(from) && this.solver.mayWait(from)) {
                const { presence, rest } = this.solver.splitCancelled(from, loc);
                this.addCancelled(sink, presence, loc);
                from = rest;
            }
            this.solver.unify(from, NO_THROWS, loc);
            return external;
        }
        const whole = from;
        from = this.separate(sink, whole, loc);
        if (from !== whole) external = new Set([...external, from.id]);
        const into = this.tail(sink.row);
        if (into?.id === from.id) return external;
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
        return external;
    }
}
