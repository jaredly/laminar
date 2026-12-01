import { describe, expect, it } from 'bun:test';
import { BackendDiagnostic } from '../src/backend/target.ts';
import { runJs } from '../src/backends/js/emit.ts';
import type {
    Arm,
    Block,
    Expr,
    LinearProgram,
    Literal,
    Pattern,
    Statement,
    Var,
} from '../src/linear-ir/linear-ir.ts';
import { printLinearFunction, printLinearProgram } from '../src/linear-ir/print-linear.ts';
import { verifyLinearProgram } from '../src/linear-ir/verify-linear.ts';

// IR built by hand. Each variable made by `v` is distinct.
let next = 0;
const v = (hint: string): Var => ({ id: `v${next++}`, hint });
const must = (hint: string): Var => ({ ...v(hint), must: true });

const bind = (x: Var): Pattern => ({ kind: 'bind', var: x });
const tupleP = (...items: (Var | Pattern)[]): Pattern => ({
    kind: 'tuple',
    items: items.map((i) => ('kind' in i ? i : bind(i))),
});
const literalP = (value: Literal): Pattern => ({ kind: 'literal', value });

const set = (target: Var | Pattern, value: Expr): Statement => ({
    op: 'let',
    pattern: 'kind' in target ? target : bind(target),
    value,
});
const drop = (value: Var): Statement => ({ op: 'drop', value });
const block = (result: Var, ...statements: Statement[]): Block => ({ statements, result });

const constant = (value: Literal): Expr => ({ op: 'constant', value });
const tuple = (...items: Var[]): Expr => ({ op: 'tuple', items });
const use = (value: Var): Expr => ({ op: 'use', value });
const global = (name: string): Expr => ({ op: 'global', name });
const call = (callee: Var, ...args: Var[]): Expr => ({ op: 'call', callee, args });
const lambda = (params: Var[], body: Block): Expr => ({ op: 'lambda', params, body });
const match = (value: Var, ...arms: Arm[]): Expr => ({ op: 'match', value, arms });
const arm = (pattern: Pattern, body: Block): Arm => ({ pattern, body });

const entry = (entry: Block): LinearProgram => ({ functions: [], units: [{ entry }] });
const verifies = (program: LinearProgram) => () => verifyLinearProgram(program);
function rejects(program: LinearProgram, message: RegExp) {
    let thrown: unknown;
    try {
        verifyLinearProgram(program);
    } catch (error) {
        thrown = error;
    }
    expect(thrown).toBeInstanceOf(BackendDiagnostic);
    expect((thrown as BackendDiagnostic).code).toBe('invalid-linear-ir');
    expect((thrown as BackendDiagnostic).message).toMatch(message);
}

/** `inc(~fst(~m))` followed by reading `m`: the first example in the plan. */
function incrementFirst(): LinearProgram {
    const x0 = v('x'),
        one = v('t'),
        plus = v('t'),
        x1 = v('x'),
        nothing = v('t'),
        pair = v('t');
    const inc = {
        name: 'inc',
        params: [x0],
        body: block(
            pair,
            set(one, constant(1n)),
            set(plus, global('+')),
            set(x1, call(plus, x0, one)),
            set(nothing, tuple()),
            set(pair, tuple(nothing, x1)),
        ),
    };
    const a = v('t'),
        b = v('t'),
        m0 = v('m'),
        fst = v('t'),
        t0 = v('t'),
        back = must('back'),
        incName = v('t'),
        r0 = v('r'),
        t1 = v('t'),
        m1 = v('m');
    return {
        functions: [inc],
        units: [
            {
                entry: block(
                    m1,
                    set(a, constant(1n)),
                    set(b, constant(5n)),
                    set(m0, tuple(a, b)),
                    set(fst, global('fst')),
                    set(tupleP(t0, back), call(fst, m0)),
                    set(incName, global('inc')),
                    set(tupleP(r0, t1), call(incName, t0)),
                    drop(r0),
                    set(m1, call(back, t1)),
                ),
            },
        ],
    };
}

/** A function returning one of two lenses: the second example in the plan. */
function pick() {
    const side = v('side'),
        p = v('p'),
        a = v('a'),
        b = v('b'),
        result = v('t');
    const side_ = (focus: Var, other: Var, first: boolean): Block => {
        const given = v('v'),
            whole = v('t'),
            back = v('back'),
            lens = v('t');
        return block(
            lens,
            set(
                back,
                lambda(
                    [given],
                    block(whole, set(whole, first ? tuple(given, other) : tuple(other, given))),
                ),
            ),
            set(lens, tuple(focus, back)),
        );
    };
    return {
        name: 'pick',
        params: [side, p],
        body: block(
            result,
            set(tupleP(a, b), use(p)),
            set(
                result,
                match(
                    side,
                    arm(literalP(true), side_(a, b, true)),
                    arm(literalP(false), side_(b, a, false)),
                ),
            ),
        ),
    };
}
describe('printing', () => {
    it("prints the plan's first example", () => {
        expect(printLinearProgram(incrementFirst())).toBe(
            [
                'fn @inc(x0) =',
                '    let x1 = @+(x0, 1)',
                '    ((), x1)',
                '',
                'entry =',
                '    let m0 = (1, 5)',
                '    let (t0, !back0) = @fst(m0)',
                '    let (r0, t1) = @inc(t0)',
                '    drop r0',
                '    let m1 = back0(t1)',
                '    m1',
            ].join('\n'),
        );
        expect(verifies(incrementFirst())).not.toThrow();
    });

    it('prints a tail match and the lambdas that make up its arms', () => {
        const fn = pick();
        expect(verifies({ functions: [fn], units: [] })).not.toThrow();
        expect(printLinearFunction(fn)).toBe(
            [
                'fn @pick(side0, p0) =',
                '    let (a0, b0) = p0',
                '    match side0 {',
                '        true -> (a0, \\v0 -> (v0, b0))',
                '        false -> (b0, \\v1 -> (a0, v1))',
                '    }',
            ].join('\n'),
        );
    });

    it('prints every kind of literal, expression and pattern', () => {
        const names = [...'abcdefghij'].map((n) => v(n));
        const [i, f, s, c, w, text, rec, some, none, out] = names as [Var, Var, Var, Var, Var, Var, Var, Var, Var, Var]; // prettier-ignore
        const x = v('x1'),
            rest = v('rest'),
            y = v('y'),
            z = v('z'),
            unit = v('t');
        const program = entry(
            block(
                out,
                set(i, constant(-2n)),
                set(f, constant(2)),
                set(s, constant('say "hi"\n')),
                set(c, constant({ kind: 'char', code: 39 })),
                set(w, constant({ kind: 'word', type: 'U8', value: 7n })),
                drop(i),
                drop(f),
                drop(s),
                drop(c),
                drop(w),
                set(unit, tuple()),
                set(text, { op: 'string', head: 'a "', parts: [{ value: unit, tail: '${' }] }),
                set(rec, { op: 'record', fields: [{ name: 'a', value: text }] }),
                set(
                    {
                        kind: 'record',
                        fields: [{ name: 'a', pattern: bind(x) }],
                        rest: bind(rest),
                    },
                    use(rec),
                ),
                set(some, { op: 'construct', name: 'Some', items: [x] }),
                set(none, { op: 'construct', name: 'None', items: [] }),
                set({ kind: 'construct', name: 'Some', items: [bind(y)] }, use(some)),
                set({ kind: 'construct', name: 'None', items: [] }, use(none)),
                set(z, tuple(y)),
                set(out, tuple(z, rest)),
            ),
        );
        expect(printLinearProgram(program)).toMatchSnapshot();
    });

    it('does not fold a binding that is used twice or before it is bound', () => {
        const one = v('t'),
            pair = v('t'),
            late = v('t'),
            out = v('t');
        const program = entry(
            block(
                out,
                set(one, constant(1n)),
                set(pair, tuple(one, one, late)),
                set(late, constant(2n)),
                set(out, tuple(pair)),
            ),
        );
        expect(printLinearProgram(program)).toBe(
            [
                'entry =',
                '    let t0 = 1',
                '    let t1 = (t0, t0, ?t.' + late.id + ')',
                '    let t2 = 2',
                '    (t1,)',
            ].join('\n'),
        );
    });
});

describe('verification', () => {
    it('accepts arms that consume the same outer variables, and a drop in one of them', () => {
        const c = v('c'),
            x = v('x'),
            y = v('y'),
            out = v('t');
        expect(
            verifies(
                entry(
                    block(
                        out,
                        set(c, constant(true)),
                        set(x, constant(1n)),
                        set(
                            out,
                            match(
                                c,
                                arm(literalP(true), block(x)),
                                arm(literalP(false), block(y, set(y, constant(2n)), drop(x))),
                            ),
                        ),
                    ),
                ),
            ),
        ).not.toThrow();
    });

    it('accepts a lambda that captures a must variable and is itself kept', () => {
        const back = must('back'),
            make = v('t'),
            given = v('v'),
            inner = v('r'),
            wrapped = v('t'),
            out = v('t'),
            focus = v('t');
        expect(
            verifies(
                entry(
                    block(
                        out,
                        set(make, global('open')),
                        set(tupleP(focus, back), call(make)),
                        set(wrapped, lambda([given], block(inner, set(inner, call(back, given))))),
                        set(out, tuple(focus, wrapped)),
                    ),
                ),
            ),
        ).not.toThrow();
    });

    it('1: rejects a variable bound twice', () => {
        const x = v('x');
        rejects(
            entry(block(x, set(x, constant(1n)), drop(x), set(x, constant(2n)))),
            /x0 is bound twice/,
        );
    });

    it('1: rejects a use before the binding', () => {
        const x = v('x'),
            y = v('y');
        rejects(
            entry(block(y, set(y, tuple(x)), set(x, constant(1n)))),
            /is used before it is bound/,
        );
    });

    it('1: rejects a use of what another arm bound', () => {
        const c = v('c'),
            x = v('x'),
            y = v('y'),
            out = v('t');
        rejects(
            entry(
                block(
                    out,
                    set(c, constant(true)),
                    set(
                        out,
                        match(
                            c,
                            arm(literalP(true), block(x, set(x, constant(1n)))),
                            arm(literalP(false), block(x, set(y, constant(2n)), drop(y))),
                        ),
                    ),
                ),
            ),
            /is used out of scope/,
        );
    });

    it('2: rejects a variable used twice', () => {
        const x = v('x'),
            out = v('t');
        rejects(
            entry(block(out, set(x, constant(1n)), set(out, tuple(x, x)))),
            /in entry: x0 is used twice/,
        );
    });

    it('2: rejects a variable that is neither used nor dropped', () => {
        const x = v('x'),
            out = v('t');
        rejects(
            entry(block(out, set(x, constant(1n)), set(out, tuple()))),
            /x0 is never used or dropped/,
        );
    });

    it('2: rejects a parameter and a pattern variable that are forgotten', () => {
        const p = v('p'),
            out = v('t');
        rejects(
            {
                functions: [{ name: 'f', params: [p], body: block(out, set(out, tuple())) }],
                units: [],
            },
            /in @f: p0 is never used or dropped/,
        );
        const pair = v('t'),
            a = v('a'),
            b = v('b');
        rejects(
            entry(block(a, set(pair, tuple()), set(tupleP(a, b), use(pair)))),
            /b0 is never used or dropped/,
        );
    });

    it('3: rejects arms that consume different outer variables', () => {
        const c = v('c'),
            x = v('x'),
            y = v('y'),
            out = v('t');
        rejects(
            entry(
                block(
                    out,
                    set(c, constant(true)),
                    set(x, tuple()),
                    set(
                        out,
                        match(
                            c,
                            arm(literalP(true), block(x)),
                            arm(literalP(false), block(y, set(y, constant(2n)))),
                        ),
                    ),
                ),
            ),
            /x0 is used by some arms of a match and not others/,
        );
    });

    it('4: a lambda consumes what it captures where it is built', () => {
        const x = v('x'),
            f = v('f'),
            out = v('t');
        rejects(
            entry(
                block(
                    out,
                    set(x, constant(1n)),
                    set(f, lambda([], block(x))),
                    set(out, tuple(f, x)),
                ),
            ),
            /x0 is used twice/,
        );
    });

    it('4: checks the body of a lambda on its own', () => {
        const x = v('x'),
            f = v('f'),
            pair = v('t');
        rejects(
            entry(
                block(
                    f,
                    set(x, constant(1n)),
                    set(f, lambda([], block(pair, set(pair, tuple(x, x))))),
                ),
            ),
            /x0 is used twice/,
        );
        const p = v('p'),
            g = v('g'),
            unit = v('t');
        rejects(
            entry(block(g, set(g, lambda([p], block(unit, set(unit, tuple())))))),
            /p0 is never used or dropped/,
        );
    });

    it('5: a global may be used any number of times', () => {
        const a = v('t'),
            b = v('t'),
            out = v('t');
        expect(
            verifies(
                entry(block(out, set(a, global('f')), set(b, global('f')), set(out, tuple(a, b)))),
            ),
        ).not.toThrow();
    });

    it('6: rejects dropping a must variable', () => {
        const back = must('back'),
            out = v('t');
        rejects(
            entry(block(out, set(back, global('f')), drop(back), set(out, tuple()))),
            /back0 must be used, and is dropped/,
        );
    });

    const capturing = (keep: (wrapped: Var, out: Var) => Statement[]) => {
        const back = must('back'),
            wrapped = v('wrapped'),
            out = v('t');
        return entry(
            block(
                out,
                set(back, global('f')),
                set(wrapped, lambda([], block(back))),
                ...keep(wrapped, out),
            ),
        );
    };

    it('7: rejects a droppable lambda that captures a must variable', () => {
        rejects(
            capturing((wrapped, out) => [drop(wrapped), set(out, tuple())]),
            /a lambda captures back0, which must be used/,
        );
    });

    it('7: accepts such a lambda in a returned tuple, however deep', () => {
        const middle = v('t');
        expect(
            verifies(
                capturing((wrapped, out) => [set(middle, tuple(wrapped)), set(out, tuple(middle))]),
            ),
        ).not.toThrow();
    });

    const constructed = (name: string, items: Var[]): Expr => ({ op: 'construct', name, items });

    it('7: accepts such a lambda in an `Ok` that is returned, as a lens result is', () => {
        expect(
            verifies(capturing((wrapped, out) => [set(out, constructed('Ok', [wrapped]))])),
        ).not.toThrow();
    });

    it('7: rejects such a lambda in any other constructor', () => {
        for (const name of ['Some', 'Raised'])
            rejects(
                capturing((wrapped, out) => [set(out, constructed(name, [wrapped]))]),
                /a lambda captures back0, which must be used/,
            );
    });

    it('7: rejects such a lambda in an `Ok` that is dropped', () => {
        const held = v('t');
        rejects(
            capturing((wrapped, out) => [
                set(held, constructed('Ok', [wrapped])),
                drop(held),
                set(out, tuple()),
            ]),
            /a lambda captures back0, which must be used/,
        );
    });

    type Result = (out: Var) => Statement[];
    const twoArms = (first: Result, second: Result) => {
        const c = v('c'),
            a = v('t'),
            b = v('t'),
            out = v('t');
        return entry(
            block(
                out,
                set(c, constant(true)),
                set(
                    out,
                    match(
                        c,
                        arm(literalP(true), block(a, ...first(a))),
                        arm(literalP(false), block(b, ...second(b))),
                    ),
                ),
            ),
        );
    };

    it('rejects arms whose result tuples differ in length', () => {
        const x = v('x');
        rejects(
            twoArms(
                (out) => [set(out, tuple())],
                (out) => [set(x, constant(1n)), set(out, tuple(x))],
            ),
            /arms of a match give tuples of 0 and 1 values/,
        );
    });

    it('rejects a direct call with the wrong number of arguments', () => {
        const p = v('p'),
            f = v('t'),
            out = v('t');
        rejects(
            {
                functions: [{ name: 'f', params: [p], body: block(p) }],
                units: [{ entry: block(out, set(f, global('f')), set(out, call(f))) }],
            },
            /@f takes 1 arguments and is given 0/,
        );
    });

    it('rejects a record that names a field twice, which would lose a value', () => {
        const a = v('t'),
            b = v('t'),
            out = v('t');
        rejects(
            entry(
                block(
                    out,
                    set(a, constant(1n)),
                    set(b, constant(2n)),
                    set(out, {
                        op: 'record',
                        fields: [
                            { name: 'x', value: a },
                            { name: 'x', value: b },
                        ],
                    }),
                ),
            ),
            /a record names the field x twice/,
        );
    });

    /** `{x: 1, ..others}`, where `others` is the rest of a record taken apart. */
    const extending = (name: string, again = false): LinearProgram => {
        const old = v('t'),
            record = v('r'),
            taken = v('x'),
            others = v('rest'),
            one = v('t'),
            out = v('t'),
            pair = v('t');
        return entry(
            block(
                again ? pair : out,
                set(old, constant(2n)),
                set(record, {
                    op: 'record',
                    fields: [{ name: 'y', value: old }],
                }),
                set({ kind: 'record', fields: [], rest: bind(others) }, use(record)),
                set(taken, constant(1n)),
                set(out, {
                    op: 'record',
                    fields: [{ name, value: taken }],
                    rest: others,
                }),
                ...(again ? [set(pair, tuple(out, others))] : []),
            ),
        );
    };

    it('consumes the rest of a record like any other operand', () => {
        expect(verifies(extending('x'))).not.toThrow();
        expect(printLinearProgram(extending('x'))).toContain('{x: 1, ..rest0}');
        rejects(extending('x', true), /rest0 is used twice/);
    });

    it('traps, when run, rather than lose a field that the rest already has', () => {
        expect(runJs(extending('x'))).toEqual([1, 2]);
        const clash = extending('y');
        expect(verifies(clash)).not.toThrow();
        expect(() => runJs(clash)).toThrow('A record is given the field y twice');
    });

    it('traps, when run, on a record with more fields than a pattern without `rest`', () => {
        const a = v('t'),
            b = v('t'),
            record = v('r'),
            x = v('x');
        const program = entry(
            block(
                x,
                set(a, constant(1n)),
                set(b, constant(2n)),
                set(record, {
                    op: 'record',
                    fields: [
                        { name: 'x', value: a },
                        { name: 'y', value: b },
                    ],
                }),
                set({ kind: 'record', fields: [{ name: 'x', pattern: bind(x) }] }, use(record)),
            ),
        );
        expect(verifies(program)).not.toThrow();
        expect(() => runJs(program)).toThrow('A pattern did not match');
    });

    it('rejects two globals with one name', () => {
        const p = v('p'),
            fn = { name: 'f', params: [p], body: block(p) };
        rejects({ functions: [fn, fn], units: [] }, /@f is defined twice/);
    });
});
