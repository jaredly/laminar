import { isTypeDecl } from '../src/frontend/ast.ts';
import { describe, expect, it } from 'bun:test';
import { syntaxDiagnostic } from '../src/frontend/syntax-errors.ts';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import type { Decl, FileItem } from '../src/frontend/ast.ts';
import { Checker, checkTypedFile } from '../src/frontend/check.ts';
import { TypeDiagnostic, printScheme } from '../src/frontend/types.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { dualMode } from '../src/frontend/mode.ts';

const parseFile = (source: string): FileItem[] =>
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
        expect(typeOf('Foo(1, true)')).toBe('[Foo(Int, Bool), ...a]');
        expect(typeOf('fn circle(r) {\n    Circle(r)\n}')).toBe('(a) => [Circle(a), ...b]');
    });
    it('joins branches that build different constructors', () => {
        expect(
            typeOf(
                'fn pick(c) {\n    match c {\n        true -> A(1)\n        false -> B\n    }\n}',
            ),
        ).toBe('(Bool) => [A(Int), B, ...a]');
    });
    it('lets unrelated unions share a label', () => {
        expect(typeOf('(Box(1), Box(true))')).toBe('([Box(Int), ...a], [Box(Bool), ...b])');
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
        expect(typeOf(area)).toBe('([Circle(Int), Square(Int)]) => Int');
    });
    it('rejects a caller with a case the match does not handle', () => {
        expect(code(`${area}\narea(Triangle(1))`)).toBe('type-mismatch');
        expect(typeOf(`${area}\narea(Circle(1))`)).toBe('Int');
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
        ).toBe('([Pair([A, ...a], [B, ...b])]) => Int');
        expect(
            typeOf(`fn f(p) {
    match p {
        (A, C) -> 1
        (B, D) -> 2
    }
}`),
        ).toBe('(([A, B], [C, D])) => Int');
        expect(
            typeOf(`fn f(p) {
    match p {
        Wrap(A) -> 1
        _ -> 2
    }
}`),
        ).toBe('([Wrap([A, ...a]), ...b]) => Int');
    });
    it('treats a field a record pattern leaves out as a catch-all', () => {
        expect(
            typeOf(`fn f(p) {
    match p {
        {x: A, y: C} -> 1
        {x: B} -> 2
    }
}`),
        ).toBe('({x: [A, B], y: [C, ...a], ...b}) => Int');
    });
    it('closes a constructor with a literal payload', () => {
        expect(typeOf('fn f(x) {\n    match x {\n        A(1) -> 1\n    }\n}')).toBe(
            '([A(Int)]) => Int',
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
    it('passes a value on at its full type through a named catch-all', () => {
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

describe('unions: signatures', () => {
    const parsed = (source: string) => {
        const result = grammar.parse<FileItem>('FileItem', readLines(source).nodes[0]!);
        if (result.type === 'failure')
            throw new Error(
                `Parse failed: ${syntaxDiagnostic(readLines(source).nodes[0]!).message}`,
            );
        return result.value;
    };
    const signature = (written: string, body: string) => typeOf(`f :: ${written}\n${body}`);
    const constant = 'fn f(x) {\n    1\n}';
    const identity = 'fn f(x) {\n    x\n}';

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
            '([A, B(Int)]) => Int',
            '([]) => Int',
            '([A(a), ...b]) => Int',
            '([...a]) => Int',
            '({x: [A, ...a]}) => Int',
        ])
            expect(signature(written, constant)).toBe(written);
        expect(signature('([A((Int, Bool))]) => Int', constant)).toBe('([A((Int, Bool))]) => Int');
    });
    it('keeps what a declared row must lack', () => {
        expect(signature('([...a]) => [...a]', identity)).toBe('([...a]) => [...a]');
        expect(
            signature(
                '([...a]) => [...a]',
                'fn f(x) {\n    match x {\n        other -> other\n    }\n}',
            ),
        ).toBe('([...a]) => [...a]');
    });
    it('holds the body to a rigid remainder', () => {
        // The match closes the row before the signature is applied, which then disagrees.
        const error = failure(
            `f :: ([A, ...r]) => Int\nfn f(x) {\n    match x {\n        A -> 1\n    }\n}`,
        );
        expect(error.code).toBe('type-mismatch');
        expect(error.message).toContain('must be `[A, ...!a]`, but it is `[A]`');
        expect(
            signature(
                '([A, ...r]) => Int',
                'fn f(x) {\n    match x {\n        A -> 1\n        _ -> 2\n    }\n}',
            ),
        ).toBe('([A, ...a]) => Int');
        expect(
            code(
                `f :: ([A, ...r]) => Int\nfn f(x) {\n    match x {\n        B -> 1\n        _ -> 2\n    }\n}`,
            ),
        ).toBe('type-mismatch');
    });
    it('says which case a signature has that the body cannot take', () => {
        const error = failure(
            `f :: ([A, B]) => Int\nfn f(x) {\n    match x {\n        A -> 1\n    }\n}`,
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
                expect(dualTypeOf(kinds(arms))).toBe(`(Bool) => mut [${run1}, Skip]`);
        });
        it('still refuses to join them without one', () => {
            expect(
                code(
                    kinds(`${plainArm}\n${onceArm}`).replace(/^f ::.*\n/, ''),
                    dualTypeOf,
                ),
            ).toBe('stateful-closure-mismatch');
        });
        it('shows a field of a parameter it states', () => {
            expect(
                code('f :: ({a: Int}) => Int\nfn f(x) {\n    x.b\n}'),
            ).toBe('unknown-field');
        });
    });
    it('narrows an exported type to the signature', () => {
        expect(typeOf('f :: () => [A, B]\nfn f() {\n    A\n}\nf()')).toBe('[A, B]');
    });
    it('splices an alias parameter', () => {
        const shapes = 'type Shape(r) = [Circle(Int), ...r]\n';
        expect(typeOf(`${shapes}f :: (Shape([Square])) => Int\n${constant}`)).toBe(
            '([Circle(Int), Square]) => Int',
        );
        expect(typeOf(`${shapes}f :: (Shape([])) => Int\n${constant}`)).toBe(
            '([Circle(Int)]) => Int',
        );
        expect(code(`${shapes}f :: (Shape(Int)) => Int\n${constant}`)).toBe('type-mismatch');
        expect(code(`${shapes}f :: (Shape([Circle])) => Int\n${constant}`)).toBe('row-lacks');
    });
    it('does not mix a record remainder with a union one', () => {
        expect(['row-kind', 'type-mismatch']).toContain(
            code(`f :: ({x: Int, ...r}, [A, ...r]) => Int\nfn f(x, y) {\n    1\n}`),
        );
        expect(['row-kind', 'type-mismatch']).toContain(
            code(`f :: ([A, ...r], {x: Int, ...r}) => Int\nfn f(x, y) {\n    1\n}`),
        );
    });
    it('lets a declared union hold a closed one, or take one as a parameter', () => {
        expect(typeOf('type T {\n    Wrap([A, B(Int)])\n}\nWrap(A)')).toBe('T');
        expect(code('type T {\n    Wrap([A, B(Int)])\n}\nWrap(C)')).toBe('type-mismatch');
        expect(typeOf('type Box(a) {\n    Box(a)\n}\nBox(A)')).toBe('Box([A, ...a])');
        expect(code('type T {\n    Wrap([A, ..._])\n}')).toBe('unknown-type');
        expect(code('type T(r) {\n    Wrap([A, ...r])\n}')).toBe('open-union-in-union');
    });
    it('keeps declared constructors out of structural types', () => {
        expect(code('type T {\n    A\n}\ntype S = [A, B]')).toBe('declared-constructor-in-union');
        expect(code('type S = [A, B]\ntype T {\n    A\n}')).toBe('constructor-declared-after-use');
        expect(code('type T {\n    A([B])\n    B\n}')).toBe('constructor-declared-after-use');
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
        expect(typeOf(bump)).toBe('(~[Count(Int), ...a]) => ()');
        expect(
            typeOf(`${bump}
{
    let x = match true {
        true -> Count(1)
        false -> Other("s")
    }
    bump(~x)
    match x {
        Count(n) -> n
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
        ).toBe('(~[A(Int), B]) => ()');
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
    const find = `fn find(needle, ~l) ~{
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
            '(a/b) => [Picked(a), ...c]/=[Picked(b), ...c]',
        );
    });
    it('joins the cases of its branches', () => {
        expect(typeOf(find)).toBe(
            '(a, ~List(a)) => =[Found(a), Missing, ...b] where Comparable(a), Copyable(a)',
        );
    });
    it('is not replaceable, even with one case', () => {
        const wrap = 'fn wrap(~a) ~{\n    Wrapped(a)\n}\n';
        expect(
            code(`${wrap}{
    let x = 1
    wrap(~x) := Wrapped(2)
    x
}`),
        ).toBe('not-replaceable');
    });
    it('writes through a field it matches', () => {
        expect(
            typeOf(`${find}
{
    let x = [1, 2, 3]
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
    const areaOr = `fn areaOr(s, other) {
    match s {
        Circle(r) -> 3 * r
        ...rest -> other(rest)
    }
}`;
    const upgrade = `fn upgrade(x) {
    match x {
        Old(v) -> New(v)
        ...others -> others
    }
}`;
    it('binds the cases the earlier arms leave', () => {
        expect(typeOf(areaOr)).toBe('([Circle(Int), ...a], ([...a]) ={b}> Int) ={b}> Int');
    });
    it('lets a rewrite say which case is gone', () => {
        expect(typeOf(upgrade)).toBe('([New(a), Old(a), ...b]) => [New(a), ...b]');
    });
    it('leaves a plain name at the full type, so a case can be updated', () => {
        expect(
            typeOf(`fn tick(c) {
    match c {
        Count(n) -> Count(n + 1)
        other -> other
    }
}`),
        ).toBe('([Count(Int), ...a]) => [Count(Int), ...a]');
        expect(
            code(`fn tick(c) {
    match c {
        Count(n) -> Count(n + 1)
        ...other -> other
    }
}`),
        ).toBe('row-lacks');
    });
    it('keeps a case an earlier arm only takes sometimes', () => {
        // `A(1)` can leave another `A`; `B` cannot leave a `B`.
        expect(
            typeOf(`fn f(x) {
    match x {
        A(1) -> A(2)
        B -> A(3)
        ...r -> r
    }
}`),
        ).toBe('([A(Int), B, ...a]) => [A(Int), ...a]');
    });
    it('hands the rest to a match that need not handle what is gone', () => {
        const source = `fn one(x) {
    match x {
        A -> 1
        ...r -> two(r)
    }
}`;
        const two = 'fn two(x) {\n    match x {\n        B -> 2\n        C -> 3\n    }\n}\n';
        expect(typeOf(two + source)).toBe('([A, B, C]) => Int');
    });
    it('can leave nothing over', () => {
        expect(
            typeOf(`fn none(x) {
    match x {
        ...r -> 0
    }
}
fn f(x) {
    match x {
        A -> 1
        ...r -> none(r)
    }
}
f(A)`),
        ).toBe('Int');
    });
    it('is only the last arm of a match on a structural union', () => {
        expect(code('fn f(x) {\n    match x {\n        ...r -> 1\n        A -> 2\n    }\n}')).toBe(
            'invalid-rest',
        );
        expect(
            code(
                'type T {\n    P\n    Q\n}\nfn f(x) {\n    match x {\n        P -> 1\n        ...r -> 2\n    }\n}',
            ),
        ).toBe('invalid-rest');
        expect(code('fn f(x) {\n    match x {\n        1 -> 1\n        ...r -> 2\n    }\n}')).toBe(
            'invalid-rest',
        );
        expect(
            code('fn f(~x) {\n    match ~x {\n        A -> ()\n        ...r -> ()\n    }\n}'),
        ).toBe('unsupported-lens-rest');
    });
});

describe('unions: diagnostics', () => {
    it('suggests the declared constructor a new one is close to', () => {
        const error = failure(`fn f(o) {
    match o {
        Soem(x) -> x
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
        const error = failure(`fn depth(t) {
    match t {
        Leaf -> 1
        Node(l, r) -> depth(l) + depth(r)
    }
}`);
        expect(error.code).toBe('infinite-type');
        expect(error.message).toContain('with `type Name := [...]`');
    });
});
