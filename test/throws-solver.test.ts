import { describe, expect, it } from 'bun:test';
import { Throws } from '../src/throws.ts';
import {
    NO_THROWS,
    Solver,
    TypeDiagnostic,
    con,
    fn,
    plain,
    printType,
    record,
    tuple,
    union,
    type Ty,
} from '../src/frontend/types.ts';

const int = con('Float'),
    bool = con('Bool');
const code = (run: () => unknown) => {
    try {
        run();
    } catch (e) {
        if (e instanceof TypeDiagnostic) return e.code;
        throw e;
    }
    return 'no error';
};
const setup = () => {
    const solver = new Solver(),
        throws = new Throws(solver);
    const row = (names: string[], rest?: Ty) =>
        solver.row(
            names.map((name) => ({ name, type: tuple() })),
            rest,
            0,
            'union',
        );
    const show = (r: Ty) => printType(union(solver.resolve(r)));
    return { solver, throws, row, show };
};

describe('throws rows: inclusion', () => {
    it('collects the cases of closed rows', () => {
        const { throws, row, show } = setup(),
            sink = throws.sink();
        throws.include(sink, row(['A']), 0);
        throws.include(sink, row(['B']), 0);
        throws.include(sink, row(['A']), 0);
        throws.settle(sink, new Set());
        expect(show(sink.row)).toBe('[A, B, ...a]');
    });
    it('matches payloads by name', () => {
        const { solver, throws } = setup(),
            sink = throws.sink();
        throws.include(sink, solver.row([{ name: 'A', type: tuple(int) }], undefined, 0, 'union'), 0);
        expect(
            code(() =>
                throws.include(
                    sink,
                    solver.row([{ name: 'A', type: tuple(bool) }], undefined, 0, 'union'),
                    0,
                ),
            ),
        ).toBe('type-mismatch');
    });
    it('empties a remainder nothing outside can add to', () => {
        const { solver, throws, row, show } = setup(),
            sink = throws.sink(),
            local = throws.freshRow(0);
        throws.include(sink, row(['A'], local), 0);
        throws.settle(sink, new Set());
        expect(show(local)).toBe('[]');
        expect(solver.prune(local)).toEqual(NO_THROWS);
    });
    it('makes an outside remainder part of the sink', () => {
        const { solver, throws, row, show } = setup(),
            sink = throws.sink(),
            outside = throws.freshRow(0) as Ty & { tag: 'meta' };
        throws.include(sink, outside, 0);
        throws.include(sink, row(['A']), 0);
        throws.settle(sink, new Set([outside.id]));
        expect(show(sink.row)).toBe('[A, ...a]');
        expect(solver.rowLacks(outside.id)!.has('A')).toBe(true);
    });
    it('throws less than a closed list, and nothing more', () => {
        const { throws, row, show } = setup(),
            sink = throws.sink(row(['A', 'B']));
        throws.include(sink, row(['B']), 0);
        expect(show(sink.row)).toBe('[A, B]');
        expect(code(() => throws.include(sink, row(['C']), 0))).toBe('undeclared-throw');
    });
    it('explains the one limit of unique names', () => {
        const { throws, row } = setup(),
            sink = throws.sink(),
            outside = throws.freshRow(0) as Ty & { tag: 'meta' };
        // `outside` is what is left of a callback's errors once A is caught.
        row(['A'], outside);
        throws.include(sink, outside, 0);
        throws.settle(sink, new Set([outside.id]));
        expect(code(() => throws.include(sink, row(['A']), 0))).toBe('throws-lacks');
    });
});

describe('throws rows: function types', () => {
    const thunk = (thrown?: Ty) => fn([], plain(int), undefined, undefined, thrown);
    it('unifies as part of a function type', () => {
        const { solver, row } = setup();
        expect(code(() => solver.unify(thunk(row(['A'])), thunk(row(['B'])), 0))).toBe(
            'throws-mismatch',
        );
        expect(code(() => solver.unify(thunk(), thunk(row(['A'])), 0))).toBe('throws-mismatch');
        const open = solver.fresh();
        solver.unify(thunk(open), thunk(row(['A'])), 0);
        expect(printType(solver.resolve(thunk(open)))).toBe('() ={[A]}> Float');
    });
    it('omits a row that throws nothing', () => {
        expect(thunk(record([]))).not.toHaveProperty('throws');
        expect(printType(thunk())).toBe('() => Float');
    });
    it('generalizes and instantiates a throws row with what it lacks', () => {
        const { solver, row } = setup(),
            rest = solver.fresh();
        const type = fn(
            [plain(thunk(rest))],
            plain(int),
            undefined,
            undefined,
            row(['A'], rest),
        );
        const scheme = solver.generalize(type, []);
        expect(scheme.rows).toEqual([{ parameter: 0, lacks: ['A'], kind: 'union' }]);
        const copy = solver.instantiate(scheme) as Ty & { tag: 'fn' };
        const argument = (copy.args[0] as { value: Ty & { tag: 'fn' } }).value;
        expect(code(() => solver.unify(argument.throws!, row(['A']), 0))).toBe('row-lacks');
    });
});
