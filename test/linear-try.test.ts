import { describe, expect, it } from 'bun:test';
import type {
    Arm,
    Block,
    Expr,
    LinearProgram,
    Pattern,
    Statement,
    Var,
} from '../src/linear-ir/linear-ir.ts';
import { printLinearProgram } from '../src/linear-ir/print-linear.ts';

// IR built by hand, so each shape is tested without depending on the lowering.
let next = 0;
const v = (hint: string): Var => ({ id: `v${next++}`, hint });
const must = (hint: string): Var => ({ ...v(hint), must: true });

const bind = (x: Var): Pattern => ({ kind: 'bind', var: x });
const constructP = (name: string, ...items: Pattern[]): Pattern => ({
    kind: 'construct',
    name,
    items,
});
const set = (target: Var | Pattern, value: Expr): Statement => ({
    op: 'let',
    pattern: 'kind' in target ? target : bind(target),
    value,
});
const drop = (value: Var): Statement => ({ op: 'drop', value });
const block = (result: Var, ...statements: Statement[]): Block => ({ statements, result });

const tuple = (...items: Var[]): Expr => ({ op: 'tuple', items });
const construct = (name: string, ...items: Var[]): Expr => ({ op: 'construct', name, items });
const use = (value: Var): Expr => ({ op: 'use', value });
const constant = (value: bigint): Expr => ({ op: 'constant', value });
const global = (name: string): Expr => ({ op: 'global', name });
const call = (callee: Var, ...args: Var[]): Expr => ({ op: 'call', callee, args });
const match = (value: Var, ...arms: Arm[]): Expr => ({ op: 'match', value, arms });
const arm = (pattern: Pattern, body: Block): Arm => ({ pattern, body });

const just = (value: Var): Block => block(value);
const unitBody = (): Block => {
    const unit = v('t');
    return block(unit, set(unit, tuple()));
};
/** An arm that drops `drops` and re-raises the error with `out` after it. */
const reRaise = (error: Var, out: Var[], drops: Var[] = []): Block => {
    const made = v('t');
    return block(made, ...drops.map(drop), set(made, construct('Raised', error, ...out)));
};

function functionProgram(params: Var[], body: Block): LinearProgram {
    return { functions: [{ name: 'f', params, body }], units: [] };
}

/** A function whose result is a match on `@check(<first param>)`. */
function tryProgram(
    params: Var[],
    ok: { pattern: Pattern; body: Block },
    raised: { pattern: Pattern; body: Block },
): LinearProgram {
    const callee = v('t'),
        outcome = v('t'),
        result = v('t');
    return functionProgram(
        params,
        block(
            result,
            set(callee, global('check')),
            set(outcome, call(callee, params[0]!)),
            set(
                result,
                match(outcome, arm(ok.pattern, ok.body), arm(raised.pattern, raised.body)),
            ),
        ),
    );
}

describe('try printing', () => {
    it('prints try{} for a plain re-raise', () => {
        const n = v('n'),
            error = v('e');
        const program = tryProgram(
            [n],
            { pattern: constructP('Ok'), body: unitBody() },
            { pattern: constructP('Raised', bind(error)), body: reRaise(error, []) },
        );
        expect(printLinearProgram(program)).toBe(
            'fn @f(n0) =\n    let () = try{} @check(n0)\n    ()',
        );
    });

    it('drops a variable bound by the Raised pattern with -', () => {
        const n = v('n'),
            error = v('e'),
            payload = v('p');
        const program = tryProgram(
            [n],
            { pattern: constructP('Ok'), body: unitBody() },
            {
                pattern: constructP('Raised', bind(error), bind(payload)),
                body: reRaise(error, [], [payload]),
            },
        );
        expect(printLinearProgram(program)).toBe(
            'fn @f(n0) =\n    let () = try{-p0} @check(n0)\n    ()',
        );
    });

    it('drops a variable bound outside the arm with --', () => {
        const n = v('n'),
            outer = v('b'),
            error = v('e');
        const program = tryProgram(
            [n, outer],
            { pattern: constructP('Ok'), body: unitBody() },
            {
                pattern: constructP('Raised', bind(error)),
                body: reRaise(error, [], [outer]),
            },
        );
        expect(printLinearProgram(program)).toBe(
            'fn @f(n0, b0) =\n    let () = try{--b0} @check(n0)\n    ()',
        );
    });

    it('adds a variable bound outside the arm with +', () => {
        const n = v('n'),
            outer = v('b'),
            error = v('e');
        const program = tryProgram(
            [n, outer],
            { pattern: constructP('Ok'), body: unitBody() },
            {
                pattern: constructP('Raised', bind(error)),
                body: reRaise(error, [outer]),
            },
        );
        expect(printLinearProgram(program)).toBe(
            'fn @f(n0, b0) =\n    let () = try{+b0} @check(n0)\n    ()',
        );
    });

    it('passes a variable bound by the Raised pattern with =', () => {
        const n = v('n'),
            error = v('e'),
            payload = v('p');
        const program = tryProgram(
            [n],
            { pattern: constructP('Ok'), body: unitBody() },
            {
                pattern: constructP('Raised', bind(error), bind(payload)),
                body: reRaise(error, [payload]),
            },
        );
        expect(printLinearProgram(program)).toBe(
            'fn @f(n0) =\n    let () = try{=p0} @check(n0)\n    ()',
        );
    });

    it('prints the mixed annotation in the sketch order', () => {
        const n = v('n'),
            foul = v('foul'),
            what = v('what'),
            error = v('e'),
            num = v('num'),
            bytes = v('bytes');
        const program = tryProgram(
            [n, foul, what],
            { pattern: constructP('Ok'), body: unitBody() },
            {
                pattern: constructP('Raised', bind(error), bind(num), bind(bytes)),
                body: reRaise(error, [what, bytes], [num, foul]),
            },
        );
        expect(printLinearProgram(program)).toBe(
            'fn @f(n0, foul0, what0) =\n' +
                '    let () = try{-num0, --foul0, +what0, =bytes0} @check(n0)\n' +
                '    ()',
        );
    });

    it('keeps the raised tail order, so = can come before +', () => {
        const n = v('n'),
            other = v('y'),
            error = v('e'),
            payload = v('x');
        const program = tryProgram(
            [n, other],
            { pattern: constructP('Ok'), body: unitBody() },
            {
                pattern: constructP('Raised', bind(error), bind(payload)),
                body: reRaise(error, [payload, other]),
            },
        );
        expect(printLinearProgram(program)).toBe(
            'fn @f(n0, y0) =\n    let () = try{=x0, +y0} @check(n0)\n    ()',
        );
    });

    it('prints a one-item payload as the pattern itself', () => {
        const n = v('n'),
            ok = v('ok'),
            error = v('e');
        const program = tryProgram(
            [n],
            { pattern: constructP('Ok', bind(ok)), body: just(ok) },
            { pattern: constructP('Raised', bind(error)), body: reRaise(error, []) },
        );
        expect(printLinearProgram(program)).toBe(
            'fn @f(n0) =\n    let ok0 = try{} @check(n0)\n    ok0',
        );
    });

    it('keeps a ! mark in the payload', () => {
        const n = v('n'),
            ok = v('t'),
            back = must('back'),
            error = v('e');
        const program = tryProgram(
            [n],
            { pattern: constructP('Ok', bind(ok), bind(back)), body: just(ok) },
            { pattern: constructP('Raised', bind(error)), body: reRaise(error, []) },
        );
        expect(printLinearProgram(program)).toBe(
            'fn @f(n0) =\n    let (t0, !back0) = try{} @check(n0)\n    t0',
        );
    });

    it('keeps a match that is not the block result', () => {
        const n = v('n'),
            ok = v('t'),
            error = v('e'),
            callee = v('t'),
            outcome = v('t'),
            result = v('t'),
            joined = v('t');
        const program = functionProgram(
            [n],
            block(
                joined,
                set(callee, global('check')),
                set(outcome, call(callee, n)),
                set(
                    result,
                    match(
                        outcome,
                        arm(constructP('Ok', bind(ok)), just(ok)),
                        arm(constructP('Raised', bind(error)), reRaise(error, [])),
                    ),
                ),
                set(joined, use(result)),
            ),
        );
        const text = printLinearProgram(program);
        expect(text).not.toContain('try{');
        expect(text).toContain('match @check(n0)');
    });

    it('keeps a match whose Raised arm calls something', () => {
        const n = v('n'),
            error = v('e'),
            cleanup = v('t'),
            made = v('t');
        const program = tryProgram(
            [n],
            { pattern: constructP('Ok'), body: unitBody() },
            {
                pattern: constructP('Raised', bind(error)),
                body: block(
                    made,
                    set(cleanup, global('cleanup')),
                    set(made, call(cleanup)),
                    set(made, construct('Raised', error)),
                ),
            },
        );
        const text = printLinearProgram(program);
        expect(text).not.toContain('try{');
        expect(text).toContain('match @check(n0)');
    });

    it('keeps a match whose Raised arm builds a value before the re-raise', () => {
        const n = v('n'),
            a = v('a'),
            b = v('b'),
            error = v('e'),
            pair = v('t'),
            made = v('t');
        const program = tryProgram(
            [n, a, b],
            { pattern: constructP('Ok'), body: unitBody() },
            {
                pattern: constructP('Raised', bind(error)),
                body: block(
                    made,
                    set(pair, construct('Pair', a, b)),
                    set(made, construct('Raised', error, pair)),
                ),
            },
        );
        const text = printLinearProgram(program);
        expect(text).not.toContain('try{');
        expect(text).toContain('match @check(n0)');
    });

    it('keeps a match that drops a must variable', () => {
        const n = v('n'),
            back = must('back'),
            error = v('e');
        const program = tryProgram(
            [n, back],
            { pattern: constructP('Ok'), body: unitBody() },
            {
                pattern: constructP('Raised', bind(error)),
                body: reRaise(error, [], [back]),
            },
        );
        const text = printLinearProgram(program);
        expect(text).not.toContain('try{');
        expect(text).toContain('match @check(n0)');
    });

    it('keeps a catch handler', () => {
        const n = v('n'),
            error = v('e'),
            caught = v('t');
        const program = tryProgram(
            [n],
            { pattern: constructP('Ok'), body: unitBody() },
            {
                pattern: constructP('Raised', bind(error)),
                body: block(caught, drop(error), set(caught, constant(5n))),
            },
        );
        const text = printLinearProgram(program);
        expect(text).not.toContain('try{');
        expect(text).toContain('match @check(n0)');
    });

    it('keeps a match that consumes a variable twice', () => {
        const n = v('n'),
            error = v('e'),
            payload = v('p');
        const program = tryProgram(
            [n],
            { pattern: constructP('Ok'), body: unitBody() },
            {
                pattern: constructP('Raised', bind(error), bind(payload)),
                body: reRaise(error, [payload], [payload]),
            },
        );
        const text = printLinearProgram(program);
        expect(text).not.toContain('try{');
        expect(text).toContain('match @check(n0)');
    });

    it('keeps a match that leaves a Raised payload variable unused', () => {
        const n = v('n'),
            error = v('e'),
            payload = v('p');
        const program = tryProgram(
            [n],
            { pattern: constructP('Ok'), body: unitBody() },
            {
                pattern: constructP('Raised', bind(error), bind(payload)),
                body: reRaise(error, []),
            },
        );
        const text = printLinearProgram(program);
        expect(text).not.toContain('try{');
        expect(text).toContain('match @check(n0)');
    });

    it('keeps an added variable declared even though it could be folded', () => {
        const n = v('n'),
            added = v('t'),
            error = v('e'),
            callee = v('t'),
            outcome = v('t'),
            result = v('t');
        const program = functionProgram(
            [n],
            block(
                result,
                set(added, constant(1n)),
                set(callee, global('check')),
                set(outcome, call(callee, n)),
                set(
                    result,
                    match(
                        outcome,
                        arm(constructP('Ok'), unitBody()),
                        arm(constructP('Raised', bind(error)), reRaise(error, [added])),
                    ),
                ),
            ),
        );
        expect(printLinearProgram(program)).toBe(
            'fn @f(n0) =\n' +
                '    let t0 = 1\n' +
                '    let () = try{+t0} @check(n0)\n' +
                '    ()',
        );
    });
});
