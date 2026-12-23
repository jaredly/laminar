import { describe, expect, it } from 'bun:test';
import {
    Solver,
    TypeDiagnostic,
    con,
    fn,
    plain,
    record,
    tuple,
    union,
    printScheme,
    type Ty,
} from '../src/frontend/types.ts';
import { comparableUnions, requirements } from '../src/frontend/constraints.ts';
import { isLinear } from '../src/frontend/linear.ts';

const int = con('Float'),
    bool = con('Bool');
const setup = () => {
    const s = new Solver();
    const open = (rest: Ty, ...cases: [string, ...Ty[]][]) =>
        s.cases(
            cases.map(([name, ...args]) => ({ name, args })),
            rest,
            0,
        );
    const closed = (...cases: [string, ...Ty[]][]) =>
        s.cases(
            cases.map(([name, ...args]) => ({ name, args })),
            undefined,
            0,
        );
    const show = (t: Ty) => printScheme(s.generalize(t, []));
    return { s, open, closed, show };
};
const failure = (run: () => unknown) => {
    try {
        run();
    } catch (e) {
        if (e instanceof TypeDiagnostic) return [e.code, e.message] as const;
        throw e;
    }
    return ['no error', ''] as const;
};
const code = (run: () => unknown) => failure(run)[0];

describe('union rows', () => {
    it('prints cases in label order, with their arguments', () => {
        const { s, closed, open, show } = setup();
        expect(show(closed(['B'], ['A', int, bool]))).toBe('[A(Float, Bool), B]');
        expect(show(open(s.fresh(), ['A', tuple(int, bool)]))).toBe('[A((Float, Bool)), ...a]');
        expect(show(closed())).toBe('[]');
        expect(show(union(s.fresh()))).toBe('[...a]');
    });
    it('joins two open unions on a shared remainder', () => {
        const { s, open, show } = setup();
        const a = open(s.fresh(), ['A', int]);
        const b = open(s.fresh(), ['B']);
        s.unify(a, b, 0);
        expect(show(a)).toBe('[A(Float), B, ...a]');
        expect(show(b)).toBe('[A(Float), B, ...a]');
    });
    it('gives an open union the cases of a closed one', () => {
        const { s, open, closed, show } = setup();
        const a = open(s.fresh(), ['A', s.fresh()]);
        s.unify(a, closed(['A', int], ['B']), 0);
        expect(show(a)).toBe('[A(Float), B]');
    });
    it('names the case a closed union lacks', () => {
        const { s, open, closed } = setup();
        const [found, message] = failure(() => s.unify(closed(['A']), open(s.fresh(), ['C']), 0));
        expect(found).toBe('type-mismatch');
        expect(message).toContain('`[A]` has no case C');
        expect(code(() => s.unify(closed(['A'], ['B']), closed(['A']), 0))).toBe('type-mismatch');
    });
    it('tells arity apart from payload types', () => {
        const { s, closed, open } = setup();
        expect(code(() => s.unify(closed(['A', int]), open(s.fresh(), ['A']), 0))).toBe(
            'constructor-arity',
        );
        expect(
            code(() => s.unify(closed(['A', int, int]), closed(['A', tuple(int, int)]), 0)),
        ).toBe('constructor-arity');
        expect(code(() => s.unify(closed(['A', int]), closed(['A', bool]), 0))).toBe(
            'type-mismatch',
        );
    });
    it('keeps what a remainder lacks, through schemes', () => {
        const { s, open } = setup();
        const rest = s.fresh();
        const scheme = s.generalize(fn([plain(union(rest))], plain(open(rest, ['A']))), []);
        expect(scheme.rows).toEqual([{ parameter: 0, lacks: ['A'], kind: 'union' }]);
        expect(printScheme(scheme)).toBe('(mut [...a]) ={![]}> mut [A, ...a]');
        const instance = s.instantiate(scheme) as Ty & { tag: 'fn' };
        const argument = (instance.args[0] as { value: Ty }).value;
        const [found, message] = failure(() => s.unify(argument, open(s.fresh(), ['A']), 0));
        expect(found).toBe('row-lacks');
        expect(message).toContain('already has a case A');
    });
    it('reports lacks that the type does not show', () => {
        const { s } = setup();
        const rest = s.fresh() as Ty & { tag: 'meta' };
        s.markRow(rest, 'union').add('Hidden');
        expect(printScheme(s.generalize(fn([plain(union(rest))], plain(int)), []))).toBe(
            '(mut [...a]) ={![]}> mut Float where a lacks Hidden',
        );
    });
    it('does not let one variable be a row of both kinds', () => {
        const { s, open } = setup();
        const rest = s.fresh();
        open(rest, ['A']);
        expect(code(() => s.row([{ name: 'x', type: int }], rest, 0))).toBe('row-kind');
        const fields = s.fresh();
        s.row([{ name: 'x', type: int }], fields, 0);
        expect(code(() => s.unify(union(rest), union(fields), 0))).toBe('row-kind');
    });
    it('keeps a union and a record apart', () => {
        const { s, open } = setup();
        expect(code(() => s.unify(open(s.fresh(), ['A']), record([]), 0))).toBe('type-mismatch');
        const rest = s.fresh();
        open(rest, ['A']);
        expect(code(() => s.unify(rest, int, 0))).toBe('type-mismatch');
    });
    it('does not extend a rigid remainder', () => {
        const { s, open } = setup();
        const contract = open(s.rigid(), ['A']);
        expect(code(() => s.unify(contract, open(s.fresh(), ['A']), 0))).toBe('no error');
        expect(code(() => s.unify(contract, open(s.fresh(), ['B']), 0))).toBe('type-mismatch');
        expect(code(() => s.unify(open(s.rigid(), ['A']), open(s.rigid(), ['A']), 0))).toBe(
            'type-mismatch',
        );
    });
    it('rejects a union that contains itself', () => {
        const { s, open } = setup();
        const self = s.fresh();
        expect(code(() => s.unify(self, open(s.fresh(), ['Node', self]), 0))).toBe('infinite-type');
    });
    it('puts the requirements of every case, and of the rest, on a union', () => {
        const { s, open, closed } = setup();
        const nominal = comparableUnions([]);
        const none = () => false;
        const rest = s.fresh() as Ty & { tag: 'meta' };
        const t = s.resolve(open(rest, ['A', int]));
        expect(requirements<number>('Droppable', t, nominal, none)).toEqual([rest.id]);
        expect(requirements<number>('Display', t, nominal, none)).toBeUndefined();
        const functions = s.resolve(closed(['F', fn([], plain(int))]));
        expect(requirements<number>('Comparable', functions, nominal, none)).toBeUndefined();
        const linear = s.resolve(closed(['A'], ['B', con('Handle')]));
        expect(isLinear(linear, (name) => name === 'Handle')).toBe(true);
    });
});
