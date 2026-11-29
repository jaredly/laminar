/**
 * Where errors go (docs/done/exceptions-plan.md). Needs flow by equality; errors flow by
 * inclusion, so that a caller may throw more than what it calls. Each function body and `try`
 * body collects what is thrown in it. Cases that are known are added at once. A row that is
 * not known yet waits until the body is done.
 */
import { NO_THROWS, TypeDiagnostic, record, type Solver, type Ty } from './frontend/types.ts';

export type Sink = {
    /** Everything thrown here: a union's row. */
    row: Ty;
    /** Rows included in `row` whose remainders were not known when they were. */
    pending: { from: Ty; loc: number }[];
    /** Where each case first arose, for diagnostics. */
    origins: Map<string, number>;
};

type Variable = Ty & { tag: 'meta' | 'rigid' };

export class Throws {
    constructor(private solver: Solver) {}

    /** A throws row that nothing has said anything about yet. */
    freshRow(loc: number): Ty {
        const row = this.solver.fresh() as Ty & { tag: 'meta' };
        this.solver.markRow(row, 'union', loc);
        return row;
    }
    sink(row: Ty = this.freshRow(0)): Sink {
        return { row, pending: [], origins: new Map() };
    }
    /** The variable standing for the cases `row` does not list, if it is open. */
    tail(row: Ty): Variable | undefined {
        const t = this.solver.prune(row);
        if (t.tag === 'meta' || t.tag === 'rigid') return t;
        if (t.tag !== 'record' || !t.rest) return undefined;
        return this.tail(t.rest);
    }
    private bindable(v: Variable): v is Ty & { tag: 'meta' } {
        return v.tag === 'meta' && !this.solver.frozen.has(v.id);
    }
    /** Everything in the row `from` can be thrown into `sink`. */
    include(sink: Sink, from: Ty, loc: number): void {
        const t = this.solver.prune(from);
        if (t.tag === 'record') {
            for (const f of t.fields) this.addCase(sink, f.name, f.type, loc);
            if (t.rest) this.include(sink, t.rest, loc);
        } else if (t.tag === 'meta' || t.tag === 'rigid') {
            if (this.tail(sink.row)?.id !== t.id) sink.pending.push({ from: t, loc });
        }
    }
    private addCase(sink: Sink, name: string, type: Ty, loc: number): void {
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
    /** The one limit of rows with unique names (docs/done/exceptions-plan.md). */
    private collision(name: string | undefined, loc: number): never {
        throw new TypeDiagnostic(
            'throws-lacks',
            loc,
            `${name ?? 'An error'} cannot be thrown here: these errors include whatever else another function throws, which then may not include ${name ?? 'it'}`,
        );
    }
    /**
     * The body that `sink` collects is done. Each row still unknown is either one something
     * outside can still add to, one of the `external` variables, so it becomes part of the
     * sink's own remainder, or nothing can, so it is empty.
     */
    settle(sink: Sink, external: ReadonlySet<number>): void {
        // First everything that is known, so that remainders are joined after their cases.
        for (;;) {
            const at = sink.pending.findIndex((p) => this.solver.prune(p.from).tag === 'record');
            if (at < 0) break;
            const [{ from, loc }] = sink.pending.splice(at, 1);
            this.include(sink, from, loc);
        }
        const next = sink.pending.shift();
        if (!next) return;
        const { from, loc } = next;
        const t = this.solver.prune(from);
        if (t.tag === 'meta' || t.tag === 'rigid') this.join(sink, t, external, loc);
        this.settle(sink, external);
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
            if (e instanceof TypeDiagnostic && e.code === 'row-lacks') this.collision(undefined, loc);
            throw e;
        }
    }
}
