import { describe, expect, it } from 'bun:test';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/laminar-parser.ts';
import type { Decl, File, FileItem } from '../src/ast.ts';
import { Checker, checkTypedFile } from '../src/check.ts';
import { TypeDiagnostic, printScheme } from '../src/types.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { dualMode } from '../src/mode.ts';

const parseFile = (source: string): File =>
    readLines(source).nodes.map((node) => {
        const parsed = grammar.parse<FileItem>('FileItem', node);
        if (parsed.type === 'failure') throw new Error(`Parse failed: ${source}`);
        return parsed.value;
    });
const checkAll = (source: string, checker = new Checker()) => {
    let last = '',
        declaration: Decl | undefined;
    for (const item of parseFile(source)) {
        if (item.type === 'decl') declaration = item;
        else if (item.type === 'type-alias' || item.type === 'union') checker.addType(item);
        else {
            const checked = checker.check(item, declaration);
            declaration = undefined;
            last = printScheme(checked.scheme, checker.policy.linearTypes);
            if (item.type === 'fn' && item.name) checker.publish(checked);
        }
    }
    return last;
};
const typeOf = (source: string) => checkAll(source);
const dualTypeOf = (source: string) =>
    checkAll(source, new Checker(undefined, undefined, undefined, dualMode));
const run = (source: string) => executeTypedProgram(checkTypedFile(parseFile(source)).program);
const failure = (source: string, check: (source: string) => unknown = typeOf) => {
    try {
        check(source);
    } catch (e) {
        if (e instanceof TypeDiagnostic) return e;
        throw e;
    }
    throw new Error('Expected a diagnostic');
};
const code = (source: string, check?: (source: string) => unknown) => failure(source, check).code;

const area = `fn area(s) {
    match s {
        Circle(r) -> 3 * r
        Square(w) -> 4 * w
    }
}`;

describe('unions: construction', () => {
    it('needs no declaration', () => {
        expect(typeOf('Foo')).toBe('[Foo, ...a]');
        expect(typeOf('Foo(1, true)')).toBe('[Foo(Number, Bool), ...a]');
        expect(typeOf('fn circle(r) {\n    Circle(r)\n}')).toBe('(a) => [Circle(a), ...b]');
    });
    it('joins branches that build different constructors', () => {
        expect(
            typeOf(
                'fn pick(c) {\n    match c {\n        true -> A(1)\n        false -> B\n    }\n}',
            ),
        ).toBe('(Bool) => [A(Number), B, ...a]');
    });
    it('lets unrelated unions share a label', () => {
        expect(typeOf('(Box(1), Box(true))')).toBe('([Box(Number), ...a], [Box(Bool), ...b])');
    });
    it('keeps one arity and one type for a label within a row', () => {
        expect(code('[A(1), A]')).toBe('constructor-arity');
        expect(code('[A(1), A(true)]')).toBe('type-mismatch');
    });
    it('still rejects an unknown lowercase constructor', () => {
        expect(code('fn f(x) {\n    match x {\n        cnos(a, b) -> a\n    }\n}')).toBe(
            'unknown-constructor',
        );
    });
    it('does not declare a name that was used without a declaration', () => {
        expect(code('fn f() {\n    Foo\n}\ntype T {\n    Foo\n}')).toBe(
            'constructor-declared-after-use',
        );
    });
    it('keeps declared constructors nominal', () => {
        expect(typeOf('type T {\n    A\n    B\n}\nA')).toBe('T');
        expect(code('type T {\n    A\n}\n[A, Other]')).toBe('type-mismatch');
    });
});

describe('unions: matching', () => {
    it('closes a match without a catch-all', () => {
        expect(typeOf(area)).toBe('([Circle(Number), Square(Number)]) => Number');
    });
    it('rejects a caller with a case the match does not handle', () => {
        expect(code(`${area}\narea(Triangle(1))`)).toBe('type-mismatch');
        expect(typeOf(`${area}\narea(Circle(1))`)).toBe('Number');
    });
    it('rejects a match that misses a case the value is known to have', () => {
        const error = failure(`fn f(b) {
    let v = match b {
        true -> A
        false -> B
    }
    match v {
        A -> 1
    }
}`);
        expect(error.code).toBe('non-exhaustive-match');
        expect(error.message).toContain('does not handle B');
    });
    it('stays open with a catch-all', () => {
        const source = `fn isEmpty(s) {
    match s {
        Empty -> true
        _ -> false
    }
}`;
        expect(typeOf(source)).toBe('([Empty, ...a]) => Bool');
        expect(typeOf(`${source}\nisEmpty(Full(1))`)).toBe('Bool');
    });
    it('judges nested positions apart', () => {
        expect(
            typeOf(`fn f(p) {
    match p {
        Pair(A, _) -> 1
        Pair(_, B) -> 2
        Pair(_, _) -> 3
    }
}`),
        ).toBe('([Pair([A, ...a], [B, ...b])]) => Number');
        expect(
            typeOf(`fn f(p) {
    match p {
        (A, C) -> 1
        (B, D) -> 2
    }
}`),
        ).toBe('(([A, B], [C, D])) => Number');
        expect(
            typeOf(`fn f(p) {
    match p {
        Wrap(A) -> 1
        _ -> 2
    }
}`),
        ).toBe('([Wrap([A, ...a]), ...b]) => Number');
    });
    it('treats a field a record pattern leaves out as a catch-all', () => {
        expect(
            typeOf(`fn f(p) {
    match p {
        {x: A, y: C} -> 1
        {x: B} -> 2
    }
}`),
        ).toBe('({x: [A, B], y: [C, ...a], ...b}) => Number');
    });
    it('closes a constructor with a literal payload', () => {
        expect(typeOf('fn f(x) {\n    match x {\n        A(1) -> 1\n    }\n}')).toBe(
            '([A(Number)]) => Number',
        );
    });
    it('closes a destructuring binding and parameter', () => {
        expect(typeOf('fn f(v) {\n    let A(x) = v\n    x\n}')).toBe('([A(a)]) => a');
        expect(typeOf('fn f(A(x)) {\n    x\n}')).toBe('([A(a)]) => a');
    });
    it('does not close what a signature leaves open', () => {
        expect(code('fn f(x) {\n    match x {\n        A -> 1\n    }\n}\nf(B)')).toBe(
            'type-mismatch',
        );
    });
    it('passes unmatched values on with their full type, for now', () => {
        expect(
            typeOf(`fn f(x) {
    match x {
        A -> B
        other -> other
    }
}`),
        ).toBe('([A, B, ...a]) => [A, B, ...a]');
    });
});

describe('unions: ownership', () => {
    it('requires what every case requires', () => {
        expect(code('fn g() {\n    1\n}\nA(g) == A(g)')).toBe('not-comparable');
        expect(code('"${A}"')).toBe('not-displayable');
        expect(typeOf('A(1) == B')).toBe('Bool');
    });
    it('bounds the unknown cases when a union is dropped', () => {
        expect(
            dualTypeOf(
                'fn ignore(mut x) {\n    match x {\n        A -> 1\n        _ -> 2\n    }\n}',
            ),
        ).toContain('Droppable');
    });
    it('does not yet borrow or build lenses', () => {
        expect(code('fn f(~x) {\n    match ~x {\n        A(n) -> n := 1\n    }\n}')).toBe(
            'unsupported-union-borrow',
        );
        expect(code('fn f(~x) ~{\n    A(x)\n}')).toBe('unsupported-union-lens');
    });
});

describe('unions: reference evaluator', () => {
    it('runs matches over constructed values', () => {
        expect(run(`${area}\n(area(Circle(2)), area(Square(3)))`)).toEqual([6, 12]);
    });
    it('passes cases through a catch-all', () => {
        expect(
            run(`fn swap(x) {
    match x {
        A -> B
        other -> other
    }
}
(swap(A), swap(C(1)))`),
        ).toEqual([
            { kind: 'variant', name: 'B', items: [] },
            { kind: 'variant', name: 'C', items: [1] },
        ]);
    });
    it('traps on an unmatched payload', () => {
        expect(() => run('match A(2) {\n    A(1) -> 1\n}')).toThrow('No case arm matched');
    });
    it('keeps records inside a case', () => {
        expect(
            run(`fn name(v) {
    match v {
        User(r) -> r.name
    }
}
name(User({name: "x", age: 1}))`),
        ).toBe('x');
    });
});
