import { isTypeDecl } from '../src/frontend/ast.ts';
import { describe, expect, it } from 'bun:test';
import { syntaxDiagnostic } from '../src/frontend/syntax-errors.ts';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import type { Decl, FlatItem } from '../src/frontend/ast.ts';
import { Checker, checkTypedFile } from '../src/frontend/check.ts';
import { TypeDiagnostic, printScheme } from '../src/frontend/types.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { dualMode } from '../src/frontend/mode.ts';

const parseFile = (source: string): FlatItem[] =>
    readLines(source).nodes.map((node) => {
        const parsed = grammar.parse<FlatItem>('FileItem', node);
        if (parsed.type === 'failure') throw new Error(`Parse failed: ${source}`);
        return parsed.value;
    });
const checkAll = (source: string, checker = new Checker()) => {
    let last = '',
        declaration: Decl | undefined;
    for (const item of parseFile(source)) {
        if (item.type === 'decl') declaration = item;
        else if (isTypeDecl(item)) checker.addType(item);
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
    checkAll(source, new Checker(undefined, undefined, dualMode));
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

const area = `fn area(mut s) {
    match s {
        mut Circle(r) -> 3 * r
        mut Square(w) -> 4 * w
    }
}`;

describe('unions: construction', () => {
    it('needs no declaration', () => {
        expect(typeOf('Foo')).toBe('[Foo, ...a]');
        expect(typeOf('Foo(1, true)')).toBe('[Foo(Int, Bool), ...a]');
        expect(typeOf('fn circle(mut r) {\n    Circle(r)\n}')).toBe(
            '(mut a) ={![]}> mut [Circle(a), ...b]',
        );
    });
    it('joins branches that build different constructors', () => {
        expect(
            typeOf(
                'fn pick(mut c) {\n    match c {\n        true -> A(1)\n        false -> B\n    }\n}',
            ),
        ).toBe('(mut Bool) ={![]}> mut [A(Int), B, ...a]');
    });
    it('lets unrelated unions share a label', () => {
        expect(typeOf('(Box(1), Box(true))')).toBe('([Box(Int), ...a], [Box(Bool), ...b])');
    });
    it('keeps one arity and one type for a label within a row', () => {
        expect(code('[A(1), A]')).toBe('constructor-arity');
        expect(code('[A(1), A(true)]')).toBe('type-mismatch');
    });
    it('still rejects an unknown lowercase constructor', () => {
        expect(code('fn f(mut x) {\n    match x {\n        mut cnos(a, b) -> a\n    }\n}')).toBe(
            'unknown-constructor',
        );
    });
    it('lets a type declare a tag that was already used without one', () => {
        expect(() => typeOf('fn f() {\n    Foo\n}\ntype T := [Foo]\nT.Foo')).not.toThrow();
    });
    it('keeps declared constructors nominal', () => {
        expect(typeOf('type T := [A, B]\nT.A')).toBe('T');
        expect(typeOf('type T := [A, B]\nA')).toBe('[A, ...a]');
        expect(code('type T := [A]\n[T.A, Other]')).toBe('unknown-constructor');
    });
});

describe('unions: matching', () => {
    it('closes a match without a catch-all', () => {
        expect(typeOf(area)).toBe('(mut [Circle(Int), Square(Int)]) ={![]}> mut Int');
    });
    it('rejects a caller with a case the match does not handle', () => {
        expect(code(`${area}\narea(Triangle(1))`)).toBe('type-mismatch');
        expect(typeOf(`${area}\narea(Circle(1))`)).toBe('Int');
    });
    it('rejects a match that misses a case the value is known to have', () => {
        const error = failure(`fn f(mut b) {
    let mut v = match b {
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
        const source = `fn isEmpty(mut s) {
    match s {
        Empty -> true
        _ -> false
    }
}`;
        expect(typeOf(source)).toBe('(mut [Empty, ...a]) ={![]}> mut Bool where Droppable(a)');
        expect(typeOf(`${source}\nisEmpty(Full(1))`)).toBe('Bool');
    });
    it('checks whole nested patterns', () => {
        expect(
            typeOf(`fn f(mut p) {
    match p {
        Pair(A, _) -> 1
        Pair(_, B) -> 2
        Pair(_, _) -> 3
    }
}`),
        ).toBe(
            '(mut [Pair([A, ...a], [B, ...b])]) ={![]}> mut Int where Droppable(b), Droppable(a)',
        );
        expect(
            code(`fn f(mut p) {
    match p {
        (A, C) -> 1
        (B, D) -> 2
    }
}`),
        ).toBe('non-exhaustive-match');
        expect(
            typeOf(`fn f(mut p) {
    match p {
        Wrap(A) -> 1
        _ -> 2
    }
}`),
        ).toBe('(mut [Wrap([A, ...a]), ...b]) ={![]}> mut Int where Droppable(b), Droppable(a)');
    });
    it('treats a field a record pattern leaves out as a catch-all', () => {
        expect(
            typeOf(`fn f(mut p) {
    match p {
        {x: A} -> 1
        {x: B, y: C} -> 2
        {x: B} -> 3
    }
}`),
        ).toBe(
            '(mut {x: [A, B], y: [C, ...a], ...b}) ={![]}> mut Int where Droppable(a), Droppable(b)',
        );
    });
    it('rejects a constructor with only a literal payload', () => {
        expect(code('fn f(mut x) {\n    match x {\n        A(1) -> 1\n    }\n}')).toBe(
            'non-exhaustive-match',
        );
    });
    it('closes a destructuring binding and parameter', () => {
        expect(typeOf('fn f(mut v) {\n    let mut A(x) = v\n    x\n}')).toBe(
            '(mut [A(a)]) ={![]}> mut a',
        );
        expect(typeOf('fn f(mut A(x)) {\n    x\n}')).toBe('(mut [A(a)]) ={![]}> mut a');
    });
    it('does not close what a signature leaves open', () => {
        expect(code('fn f(mut x) {\n    match x {\n        A -> 1\n    }\n}\nf(B)')).toBe(
            'type-mismatch',
        );
    });
    it('passes a value on at its full type through a named catch-all', () => {
        expect(
            typeOf(`fn f(mut x) {
    match x {
        A -> B
        mut other -> other
    }
}`),
        ).toBe('(mut [A, B, ...a]) ={![]}> mut [A, B, ...a]');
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
});

describe('unions: reference evaluator', () => {
    it('runs matches over constructed values', () => {
        expect(run(`${area}\n(area(Circle(2)), area(Square(3)))`)).toEqual([6, 12]);
    });
    it('passes cases through a catch-all', () => {
        expect(
            run(`fn swap(mut x) {
    match x {
        A -> B
        mut other -> other
    }
}
(swap(A), swap(C(1)))`),
        ).toEqual([
            { kind: 'variant', name: 'B', items: [] },
            { kind: 'variant', name: 'C', items: [1] },
        ]);
    });
    it('rejects an unmatched payload', () => {
        expect(code('match A(2) {\n    A(1) -> 1\n}')).toBe('non-exhaustive-match');
    });
    it('keeps records inside a case', () => {
        expect(
            run(`fn name(mut v) {
    match v {
        mut User(r) -> r.name
    }
}
name(User({name: "x", age: 1}))`),
        ).toBe('x');
    });
});

describe('unions: signatures', () => {
    const parsed = (source: string) => {
        const result = grammar.parse<FlatItem>('FileItem', readLines(source).nodes[0]!);
        if (result.type === 'failure')
            throw new Error(
                `Parse failed: ${syntaxDiagnostic(readLines(source).nodes[0]!).message}`,
            );
        return result.value;
    };
    const signature = (written: string, body: string) => typeOf(`f :: ${written}\n${body}`);
    const constant = 'fn f(mut x) {\n    1\n}';
    const identity = 'fn f(mut x) {\n    x\n}';

    it('parses every shape of union type', () => {
        expect(parsed('type S = []')).toMatchObject({ alias: { type: 'union', cases: [] } });
        expect(parsed('type S = [A]')).toMatchObject({
            alias: { cases: [{ name: 'A', args: [] }] },
        });
        expect(parsed('type S = [A(Int, Bool)]')).toMatchObject({
            alias: { cases: [{ name: 'A', args: [{}, {}] }] },
        });
        expect(parsed('type S = [...r]')).toMatchObject({
            alias: { cases: [], rest: { text: 'r' } },
        });
        expect(parsed('type S = [A, B(String), ..._]')).toMatchObject({
            alias: { cases: [{ name: 'A' }, { name: 'B' }], rest: { text: '_' } },
        });
        expect(() => parsed('type S = [...r, A]')).toThrow('must be the last part');
    });
    it('accepts what it prints', () => {
        for (const written of [
            '(mut [A, B(Int)]) ={![]}> mut Int',
            '(mut []) ={![]}> mut Int',
            '(mut [A(a), ...b]) ={![]}> mut Int',
            '(mut [...a]) ={![]}> mut Int',
            '(mut {x: [A, ...a]}) ={![]}> mut Int',
        ])
            expect(signature(written, constant).split(' where ')[0]).toBe(written);
        expect(signature('(mut [A((Int, Bool))]) ={![]}> mut Int', constant)).toBe(
            '(mut [A((Int, Bool))]) ={![]}> mut Int',
        );
    });
    it('keeps what a declared row must lack', () => {
        expect(signature('(mut [...a]) ={![]}> mut [...a]', identity)).toBe(
            '(mut [...a]) ={![]}> mut [...a]',
        );
        expect(
            signature(
                '(mut [...a]) ={![]}> mut [...a]',
                'fn f(mut x) {\n    match x {\n        mut other -> other\n    }\n}',
            ),
        ).toBe('(mut [...a]) ={![]}> mut [...a]');
    });
    it('holds the body to a rigid remainder', () => {
        // The match closes the row before the signature is applied, which then disagrees.
        const error = failure(
            `f :: (mut [A, ...r]) => mut Int\nfn f(mut x) {\n    match x {\n        A -> 1\n    }\n}`,
        );
        expect(error.code).toBe('type-mismatch');
        expect(error.message).toContain("must be `[A, ...'a]`, but it is `[A]`");
        expect(
            signature(
                '(mut [A, ...r]) => mut Int',
                'fn f(mut x) {\n    match x {\n        A -> 1\n        _ -> 2\n    }\n}',
            ),
        ).toBe('(mut [A, ...a]) ={![]}> mut Int where Droppable(a)');
        expect(
            code(
                `f :: (mut [A, ...r]) => mut Int\nfn f(mut x) {\n    match x {\n        B -> 1\n        _ -> 2\n    }\n}`,
            ),
        ).toBe('type-mismatch');
    });
    it('says which case a signature has that the body cannot take', () => {
        const error = failure(
            `f :: (mut [A, B]) => mut Int\nfn f(mut x) {\n    match x {\n        A -> 1\n    }\n}`,
        );
        expect(error.code).toBe('non-exhaustive-match');
        expect(error.message).toContain('does not handle B of [A, B]');
    });
    describe('a signature reaches the body', () => {
        const run1 = 'Run(once () => Int)';
        const kinds = (arms: string) => `f :: (Bool) => mut [${run1}, Skip]
fn f(c) {
    match c {
${arms}
    }
}`;
        const plainArm = '        true -> Run(fn () 1)';
        const onceArm = `        false -> {
            let mut v = [:2:]
            Run(fn () {
                let mut w = v
                2
            })
        }`;
        it('joins two kinds of function in one structural case, in either order', () => {
            for (const arms of [`${plainArm}\n${onceArm}`, `${onceArm}\n${plainArm}`])
                expect(dualTypeOf(kinds(arms))).toBe(
                    '(Bool) ={![]}> mut [Run(once () ={![]}> Int), Skip]',
                );
        });
        it('still refuses to join them without one', () => {
            expect(
                code(kinds(`${plainArm}\n${onceArm}`).replace(/^f ::.*\n/, ''), dualTypeOf),
            ).toBe('stateful-closure-mismatch');
        });
        it('shows a field of a parameter it states', () => {
            expect(code('f :: (mut {a: Int}) => mut Int\nfn f(mut x) {\n    x.b\n}')).toBe(
                'unknown-field',
            );
        });
    });
    it('narrows an exported type to the signature', () => {
        expect(typeOf('f :: () => mut [A, B]\nfn f() {\n    A\n}\nf()')).toBe('[A, B]');
    });
    it('splices an alias parameter', () => {
        const shapes = 'type Shape(r) = [Circle(Int), ...r]\n';
        expect(typeOf(`${shapes}f :: (mut Shape([Square])) => mut Int\n${constant}`)).toBe(
            '(mut [Circle(Int), Square]) ={![]}> mut Int',
        );
        expect(typeOf(`${shapes}f :: (mut Shape([])) => mut Int\n${constant}`)).toBe(
            '(mut [Circle(Int)]) ={![]}> mut Int',
        );
        expect(code(`${shapes}f :: (mut Shape(Int)) => mut Int\n${constant}`)).toBe(
            'type-mismatch',
        );
        expect(code(`${shapes}f :: (mut Shape([Circle])) => mut Int\n${constant}`)).toBe(
            'row-lacks',
        );
    });
    it('does not mix a record remainder with a union one', () => {
        expect(['row-kind', 'type-mismatch']).toContain(
            code(
                `f :: (mut {x: Int, ...r}, mut [A, ...r]) => mut Int\nfn f(mut x, mut y) {\n    1\n}`,
            ),
        );
        expect(['row-kind', 'type-mismatch']).toContain(
            code(
                `f :: (mut [A, ...r], mut {x: Int, ...r}) => mut Int\nfn f(mut x, mut y) {\n    1\n}`,
            ),
        );
    });
    it('lets a declared union hold a closed one, or take one as a parameter', () => {
        expect(typeOf('type T := [Wrap([A, B(Int)])]\nT.Wrap(A)')).toBe('T');
        expect(code('type T := [Wrap([A, B(Int)])]\nT.Wrap(C)')).toBe('type-mismatch');
        expect(typeOf('type Box(a) := [Box(a)]\nBox.Box(A)')).toBe('Box([A, ...a])');
        expect(code('type T := [Wrap([A, ..._])]')).toBe('unknown-type');
        expect(code('type T(r) := [Wrap([A, ...r])]')).toBe('open-union-in-union');
    });
    it('shares tags between a type of its own and structural ones', () => {
        expect(() => typeOf('type T := [A]\ntype S = [A, B]\nT.A')).not.toThrow();
        expect(() => typeOf('type S = [A, B]\ntype T := [A]\nT.A')).not.toThrow();
        expect(() => typeOf('type T := [A([B]), B]\nT.B')).not.toThrow();
        expect(code('type S = [A, A]')).toBe('duplicate-case');
    });
});

describe('unions: borrowed matches', () => {
    const bump = `fn bump(~s) {
    match ~s {
        Count(n) -> {
            n := dup(~n) + 1
            ()
        }
        _ -> ()
    }
}`;
    it('keeps the type of what it borrows, the unknown cases included', () => {
        expect(typeOf(bump)).toBe('(~[Count(Int), ...a]) ={![]}> mut () where Droppable(a)');
        expect(
            typeOf(`${bump}
{
    let mut x = match true {
        true -> Count(1)
        false -> Other("s")
    }
    bump(~x)
    match x {
        mut Count(n) -> n
        Other(_) -> 0
    }
}`),
        ).toBe('Int');
    });
    it('closes a borrowed match without a catch-all', () => {
        expect(
            typeOf(`fn reset(~s) {
    match ~s {
        A(n) -> {
            n := 0
            ()
        }
        B -> ()
    }
}`),
        ).toBe('(~[A(Int), B]) ={![]}> mut ()');
    });
    it('does not change what a case holds', () => {
        const error = failure(`fn f(~s) {
    match ~s {
        A(n) -> {
            n := dup(~n) == 0
            ()
        }
        _ -> ()
    }
}`);
        expect(error.code).toBe('union-borrow-retype');
        expect(error.message).toContain('changes A');
    });
    it('requires a moved payload to be put back', () => {
        expect(
            code(`fn f(~s) {
    match ~s {
        A(n) -> n
        _ -> 0
    }
}`),
        ).toBe('unrestored-lens');
    });
});

describe('unions: constructor lenses', () => {
    const find = `fn find(mut needle, ~l) ~{
    match ~l {
        [x, ...rest] -> {
            match (dup(~x) == dup(~needle)) {
                true -> {
                    Found(x)
                }
                false -> {
                    find(needle, ~rest)
                }
            }
        }
        [] -> {
            Missing
        }
    }
}`;
    it('shares the other cases between what is read and what is written', () => {
        expect(typeOf('fn pick(~a) ~{\n    Picked(a)\n}')).toBe(
            '(a/b) ={![]}> [Picked(a), ...c]/=[Picked(b), ...c]![]',
        );
    });
    it('joins the cases of its branches', () => {
        expect(typeOf(find)).toBe(
            '(mut a, ~List(a)) ={![]}> =[Found(a), Missing, ...b]![] where Droppable(a), Comparable(a), Copyable(a)',
        );
    });
    it('is not replaceable, even with one case', () => {
        const wrap = 'fn wrap(~a) ~{\n    Wrapped(a)\n}\n';
        expect(
            code(`${wrap}{
    let mut x = 1
    wrap(~x) := Wrapped(2)
    x
}`),
        ).toBe('not-replaceable');
    });
    it('writes through a field it matches', () => {
        expect(
            typeOf(`${find}
{
    let mut x = [1, 2, 3]
    match ~find(2, ~x) {
        Found(y) -> {
            y := 20
            ()
        }
        Missing -> ()
    }
    x
}`),
        ).toBe('List(Int)');
    });
});

describe('unions: narrowing', () => {
    const areaOr = `fn areaOr(mut s, mut other) {
    match s {
        mut Circle(r) -> 3 * r
        ...rest -> other(rest)
    }
}`;
    const upgrade = `fn upgrade(mut x) {
    match x {
        mut Old(v) -> New(v)
        ...others -> others
    }
}`;
    it('binds the cases the earlier arms leave', () => {
        expect(typeOf(areaOr)).toBe(
            '(mut [Circle(Int), ...a], mut ([...a]) ={b, !e}> mut Int) ={b, !e}> mut Int where Droppable(a), Copyable(a)',
        );
    });
    it('lets a rewrite say which case is gone', () => {
        expect(typeOf(upgrade)).toBe(
            '(mut [New(a), Old(a), ...b]) ={![]}> [New(a), ...b] where Droppable(b), Droppable(a), Copyable(a), Copyable(b)',
        );
    });
    it('leaves a plain name at the full type, so a case can be updated', () => {
        expect(
            typeOf(`fn tick(mut c) {
    match c {
        mut Count(n) -> Count(n + 1)
        mut other -> other
    }
}`),
        ).toBe('(mut [Count(Int), ...a]) ={![]}> mut [Count(Int), ...a]');
        expect(
            code(`fn tick(mut c) {
    match c {
        mut Count(n) -> Count(n + 1)
        ...other -> other
    }
}`),
        ).toBe('row-lacks');
    });
    it('keeps a case an earlier arm only takes sometimes', () => {
        // `A(1)` can leave another `A`; `B` cannot leave a `B`.
        expect(
            typeOf(`fn f(mut x) {
    match x {
        A(1) -> A(2)
        B -> A(3)
        ...r -> r
    }
}`),
        ).toBe('(mut [A(Int), B, ...a]) ={![]}> [A(Int), ...a] where Droppable(a), Copyable(a)');
    });
    it('hands the rest to a match that need not handle what is gone', () => {
        const source = `fn one(mut x) {
    match x {
        A -> 1
        ...r -> two(dup(r))
    }
}`;
        const two = 'fn two(mut x) {\n    match x {\n        B -> 2\n        C -> 3\n    }\n}\n';
        expect(typeOf(two + source)).toBe('(mut [A, B, C]) ={![]}> mut Int');
    });
    it('can leave nothing over', () => {
        expect(
            typeOf(`fn none(mut x) {
    match x {
        ...r -> 0
    }
}
fn f(mut x) {
    match x {
        A -> 1
        ...r -> none(dup(r))
    }
}
f(A)`),
        ).toBe('Int');
    });
    it('is only the last arm of a match on a structural union', () => {
        expect(
            code('fn f(mut x) {\n    match x {\n        ...r -> 1\n        A -> 2\n    }\n}'),
        ).toBe('invalid-rest');
        expect(
            code('fn f(mut x) {\n    match x {\n        1 -> 1\n        ...r -> 2\n    }\n}'),
        ).toBe('invalid-rest');
        expect(
            code('fn f(~x) {\n    match ~x {\n        A -> ()\n        ...r -> ()\n    }\n}'),
        ).toBe('unsupported-lens-rest');
    });
});

describe('unions: diagnostics', () => {
    it('suggests the declared constructor a new one is close to', () => {
        const error = failure(`fn f(mut o) {
    match o {
        mut Soem(x) -> x
        None -> 0
    }
}`);
        expect(error.code).toBe('unknown-constructor');
        expect(error.message).toContain('Option has no case Soem; it has Some, None');
        expect(error.message).toContain('Did you mean Some?');
    });
    it('suggests the case a union has', () => {
        const error = failure(`${area}\narea(Sqare(1))`);
        expect(error.message).toContain('Did you mean Square rather than Sqare?');
    });
    it('does not guess where nothing is close', () => {
        expect(failure(`${area}\narea(Triangle(1))`).message).not.toContain('Did you mean');
    });
    it('says to declare a recursive type', () => {
        const error = failure(`fn depth(mut t) {
    match t {
        Leaf -> 1
        mut Node(l, r) -> depth(l) + depth(r)
    }
}`);
        expect(error.code).toBe('infinite-type');
        expect(error.message).toContain('with `type Name := [...]`');
    });
});
