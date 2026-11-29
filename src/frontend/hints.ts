// What the checker already knows about the type expected somewhere, before it checks what is
// written there. A hint is only read: nothing is ever unified with it, so a hint that turns out
// to be wrong changes no type, and the real comparison still happens where it always did.
import { mapType, type FlowTy, type Solver, type Scheme, type Ty } from './types.ts';

/** `undefined` where nothing is known. */
export type Hint = Ty | undefined;

/** `hint`, if it says more than "some type". */
export const known = (solver: Solver, hint: Hint): Hint => {
    const t = hint && solver.prune(hint);
    return t && t.tag !== 'meta' ? t : undefined;
};

/** The first of `hints` that says something. */
export const either = (solver: Solver, ...hints: Hint[]): Hint =>
    hints.find((h) => known(solver, h));

export const itemHint = (solver: Solver, hint: Hint, index: number): Hint => {
    const t = known(solver, hint);
    return t?.tag === 'tuple' ? t.items[index] : undefined;
};

export const fieldHint = (solver: Solver, hint: Hint, name: string): Hint => {
    const t = known(solver, hint);
    return t?.tag === 'record' ? t.fields.find((f) => f.name === name)?.type : undefined;
};

export const argumentHint = (solver: Solver, hint: Hint, name: string, index: number): Hint => {
    const t = known(solver, hint);
    return t?.tag === 'con' && t.name === name ? t.args[index] : undefined;
};

/** What the case `name` of an expected structural union holds. */
export const caseHints = (solver: Solver, hint: Hint, name: string): Ty[] | undefined => {
    const t = known(solver, hint);
    if (t?.tag !== 'union') return undefined;
    const row = solver.prune(t.row);
    if (row.tag !== 'record') return undefined;
    const payload = row.fields.find((f) => f.name === name)?.type;
    const items = payload && solver.prune(payload);
    return items?.tag === 'tuple' ? items.items : undefined;
};

export const parameterHint = (solver: Solver, hint: Hint, index: number): Hint => {
    const t = known(solver, hint);
    return t?.tag === 'fn' ? valueOf(t.args[index]) : undefined;
};

export const resultHint = (solver: Solver, hint: Hint): Hint => {
    const t = known(solver, hint);
    return t?.tag === 'fn' ? valueOf(t.result) : undefined;
};

export const valueOf = (t: FlowTy | undefined): Hint =>
    t && (t.tag === 'plain' ? t.value : t.read);

/**
 * What each of some positions of a generic shape is expected to hold, as the others are
 * learned. `variables` are the ones of `parameters` that a match may decide.
 */
export class Matcher {
    private found = new Map<number, Ty>();
    constructor(
        private solver: Solver,
        private variables: (id: number) => boolean,
    ) {}
    /** Learn what the variables of `generic` stand for, going by `actual`. */
    learn(generic: Ty, actual: Hint): void {
        if (!actual) return;
        const g = this.solver.prune(generic),
            a = this.solver.prune(actual);
        if (g.tag === 'meta') {
            if (this.variables(g.id) && !this.found.has(g.id) && known(this.solver, a))
                this.found.set(g.id, a);
        } else if (g.tag === 'con') {
            if (a.tag === 'con' && a.name === g.name)
                g.args.forEach((arg, i) => this.learn(arg, a.args[i]));
        } else if (g.tag === 'tuple') {
            if (a.tag === 'tuple') g.items.forEach((item, i) => this.learn(item, a.items[i]));
        } else if (g.tag === 'record') {
            for (const f of g.fields) this.learn(f.type, fieldHint(this.solver, a, f.name));
        } else if (g.tag === 'union' && a.tag === 'union') {
            const row = this.solver.prune(g.row);
            if (row.tag === 'record')
                for (const f of row.fields) {
                    const items = caseHints(this.solver, a, f.name),
                        payload = this.solver.prune(f.type);
                    if (items && payload.tag === 'tuple')
                        payload.items.forEach((item, i) => this.learn(item, items[i]));
                }
        }
    }
    /** `generic` with every variable that has been learned filled in. */
    fill(generic: Ty): Ty {
        return mapType(this.solver.resolve(generic), (v) =>
            v.tag === 'meta' ? this.found.get(v.id) : undefined,
        );
    }
}

/**
 * What the arguments of a constructor with `scheme` are expected to be, given the type
 * expected of what it makes.
 */
export const payloadMatcher = (
    solver: Solver,
    scheme: Scheme,
    expected: Hint,
): { at: (index: number, earlier: readonly Ty[]) => Hint } => {
    const quantified = new Set(scheme.quantified),
        body = solver.prune(scheme.body),
        matcher = new Matcher(solver, (id) => quantified.has(id));
    if (body.tag === 'fn') matcher.learn(valueOf(body.result)!, expected);
    return {
        at: (index, earlier) => {
            if (body.tag !== 'fn') return undefined;
            earlier.forEach((t, i) => {
                const parameter = valueOf(body.args[i]);
                if (parameter) matcher.learn(parameter, t);
            });
            const parameter = valueOf(body.args[index]);
            return parameter && matcher.fill(parameter);
        },
    };
};
