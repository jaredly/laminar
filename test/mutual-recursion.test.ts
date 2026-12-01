import { describe, expect, it } from 'bun:test';
import { prepareFile, stronglyConnected, type Prepared } from '../src/frontend/dependencies.ts';
import { parseSource } from '../src/parse.ts';
import { Checker, checkTypedFile } from '../src/frontend/check.ts';
import { dualMode, pureMode, type Policy } from '../src/frontend/mode.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { TypeDiagnostic } from '../src/frontend/types.ts';
import { checkSource, CompileError } from '../src/frontend.ts';
import type { TopItem } from '../src/frontend/ast.ts';

const items = (source: string): TopItem[] => {
    const report = parseSource(source);
    expect(report.diagnostics).toEqual([]);
    return report.items.map((item) => {
        if (item.kind !== 'valid') throw new Error('Expected a valid item');
        return item.value;
    });
};
const prepare = (source: string) => prepareFile(items(source));
/** The names each function refers to. */
const edges = (prepared: Prepared) =>
    Object.fromEntries(
        [...prepared.functions.values()].map((f) => [
            f.name,
            f.functions.map((i) => prepared.functions.get(i)!.name),
        ]),
    );
const groups = (prepared: Prepared) =>
    prepared.functionGroups.map((group) => group.map((f) => f.name));
const typeGroups = (prepared: Prepared) =>
    prepared.typeGroups.map((group) => group.map((t) => t.name));
const fileCode = (source: string) => {
    try {
        checkTypedFile(items(source) as never);
    } catch (error) {
        if (error instanceof TypeDiagnostic) return error.code;
        throw error;
    }
    return 'accepted';
};
const sourceCode = (source: string) => {
    try {
        checkSource(source);
    } catch (error) {
        if (error instanceof CompileError) return error.code;
        throw error;
    }
    return 'accepted';
};

describe('strongly connected components', () => {
    const of = (graph: number[][]) => stronglyConnected(graph.length, (n) => graph[n]!);

    it('puts what a component needs before it', () => {
        expect(of([[1], [2], []])).toEqual([[2], [1], [0]]);
    });
    it('keeps source order where nothing forces another', () => {
        expect(of([[], [], [0]])).toEqual([[0], [1], [2]]);
        expect(of([[2], [], []])).toEqual([[1], [2], [0]]);
    });
    it('joins a cycle, with its members in source order', () => {
        expect(of([[3], [], [0], [2]])).toEqual([[0, 2, 3], [1]]);
        expect(of([[0]])).toEqual([[0]]);
    });
    it('handles a chain too long to recurse over', () => {
        const size = 100_000;
        const result = stronglyConnected(size, (n) => (n + 1 < size ? [n + 1] : []));
        expect(result.length).toBe(size);
        expect(result[0]).toEqual([size - 1]);
    });
});

describe('declaration collection', () => {
    it('groups functions that refer to each other, after what they need', () => {
        const prepared = prepare(`
fn main(n) { even(n) }
fn even(n) { if n == 0 then true else odd(dec(n)) }
fn odd(n) { if n == 0 then false else even(dec(n)) }
fn dec(n) { n - 1 }`);
        expect(edges(prepared)).toEqual({
            main: ['even'],
            even: ['odd', 'dec'],
            odd: ['even', 'dec'],
            dec: [],
        });
        expect(groups(prepared)).toEqual([['dec'], ['even', 'odd'], ['main']]);
    });

    it('counts a function that is only passed around, and a use of itself', () => {
        expect(edges(prepare('fn f() { g }\nfn g(x) { (x, g) }'))).toEqual({
            f: ['g'],
            g: ['g'],
        });
    });

    it('does not count a name something local hides', () => {
        const prepared = prepare(`
fn a(g) { g() }
fn b(x) {
    let g = x
    g
}
fn c(x) {
    match x {
        Some(g) -> g
        None -> 0
    }
}
fn d(x) { try { x() } catch { Bad(g) -> g } }
fn e(x) {
    fn g(y) { y }
    g(x)
}
fn f(x) {
    let h = fn (g) { g }
    h(x)
}
fn h(x) {
    let {g} = x
    g
}
fn g() { 1 }`);
        expect(Object.values(edges(prepared)).flat()).toEqual([]);
    });

    it('counts a name used before something local hides it', () => {
        expect(edges(prepare('fn a() {\n    let g = g()\n    g\n}\nfn g() { 1 }')).a).toEqual([
            'g',
        ]);
        // A local function sees the file's definition of its name, not itself.
        expect(edges(prepare('fn a() {\n    fn g() { g() }\n    g()\n}\nfn g() { 1 }')).a).toEqual([
            'g',
        ]);
    });

    it('does not take a field, a tag or a type name for a function', () => {
        const prepared = prepare(`
fn a(r) { (r.g, Tag(1), {g: 2}, Box.Full(1)) }
type Box := [Full(Int)]
fn g() { 1 }`);
        expect(edges(prepared).a).toEqual([]);
    });

    it('counts uses under closures, lenses and interpolations', () => {
        const prepared = prepare(`
fn closure() { fn () { one() } }
fn text() { "a \${two()}" }
fn lensed(mut v) { three(~v) }
fn index(mut v) { dup(~v[four()]) }
fn pair(mut a, mut b) { five(~Pair(six(~a), ~b)) }
fn one() { 1 }
fn two() { 2 }
fn three(~x) { () }
fn four() { 0 }
fn five(~x) { () }
fn six(~x) { ~x }`);
        expect(edges(prepared)).toMatchObject({
            closure: ['one'],
            text: ['two'],
            lensed: ['three'],
            index: ['four'],
            pair: ['five', 'six'],
        });
    });

    it('records the types that types, signatures and expressions name', () => {
        const prepared = prepare(`
f :: (Seen) => Seen
fn f(x) { x }
fn g(x) { Qualified.A(x) }
fn h(x) {
    let y = fn (z: Annotated) { z }
    match x {
        Wrapped.(v) -> v
    }
}
type Seen := {a: Int}
type Qualified := [A(Int)]
type Annotated := Int
type Wrapped := Int`);
        const named = Object.fromEntries(
            [...prepared.functions.values()].map((f) => [
                f.name,
                f.types.map((i) => prepared.types.get(i)!.name),
            ]),
        );
        expect(named).toEqual({ f: ['Seen'], g: ['Qualified'], h: ['Annotated', 'Wrapped'] });
    });

    it('groups types through arguments, rows and function types', () => {
        const prepared = prepare(`
type Expr(a) := [Value(a), Block(List(Stmt(a)))]
type Leaf = Int
type Stmt(a) := [Bind(String, Expr(a)), Run((Leaf) => Expr(a))]
type linear Held := Int`);
        expect(typeGroups(prepared)).toEqual([['Leaf'], ['Expr', 'Stmt'], ['Held']]);
    });

    it('records arity and the linear flag', () => {
        const [node] = prepare('type linear Token(a, b) := (a, b)').types.values();
        expect(node).toMatchObject({ name: 'Token', arity: 2, linear: true });
    });

    it('keeps a second definition of a name apart, after the first', () => {
        const prepared = prepare('fn a() { b() }\nfn a() { 1 }\nfn b() { a() }');
        expect(groups(prepared)).toEqual([['a', 'b'], ['a']]);
    });

    it('collects what expressions and tests use, without grouping them', () => {
        const prepared = prepare('f()\ntest "t" { g() }\nfn f() { 1 }\nfn g() { 2 }');
        expect([...prepared.uses.values()].map((u) => u.functions)).toEqual([[2], [3]]);
        expect(groups(prepared)).toEqual([['f'], ['g']]);
    });

    it('gives a rejects block no part in the file around it', () => {
        const prepared = prepare(`
rejects "unbound-name" {
    fn hidden() { f() }
}
fn f() { hidden() }`);
        expect([...prepared.functions.values()].map((f) => f.name)).toEqual(['f']);
        expect(edges(prepared).f).toEqual([]);
        const block = items('rejects "x" { fn a() { b() }\nfn b() { a() } }')[0]!;
        if (block.type !== 'rejects') throw new Error('Expected a rejects block');
        expect(groups(prepareFile(block.items))).toEqual([['a', 'b']]);
    });

    it('leaves a signature waiting past a type and a rejects block', () => {
        const prepared = prepare(`
f :: () => Int
type T := Int
fn f() { 1 }`);
        expect(prepared.functions.get(2)!.declaration?.name.text).toBe('f');
        expect(prepared.items[1]!.pending?.name.text).toBe('f');
    });
});

describe('orphan signatures', () => {
    // The two entry points have always differed here.
    it('are refused by the file API wherever they are left', () => {
        expect(fileCode('f :: () => Int')).toBe('orphan-declaration');
        expect(fileCode('f :: () => Int\ng :: () => Int\nfn g() { 1 }')).toBe('orphan-declaration');
        expect(fileCode('f :: () => Int\ntype T := Int\nfn f() { 1 }')).toBe('orphan-declaration');
        expect(fileCode('f :: () => Int\ntest "t" { () }')).toBe('orphan-declaration');
    });

    it('keep their handling in source checking', () => {
        expect(sourceCode('f :: () => Int')).toBe('accepted');
        expect(sourceCode('f :: () => Int\ng :: () => Int\nfn g() { 1 }')).toBe('accepted');
        expect(sourceCode('f :: () => Int\ntype T := Int\nfn f() { 1 }')).toBe('accepted');
        expect(sourceCode('f :: () => Int\ntest "t" { () }')).toBe('orphan-declaration');
        expect(sourceCode('f :: () => Int\n1')).toBe('declaration-name');
    });
});

/** Declare each of the file's type groups on one checker. */
const declare = (source: string, checker = new Checker()) => {
    for (const group of prepare(source).typeGroups) checker.addTypes(group.map((t) => t.item));
    return checker;
};
const declarationFailure = (source: string, policy: Policy = pureMode) => {
    try {
        declare(source, new Checker(undefined, undefined, policy));
    } catch (error) {
        if (error instanceof TypeDiagnostic) return error;
        throw error;
    }
    throw new Error(`Expected a diagnostic for\n${source}`);
};
const run = (source: string) => executeTypedProgram(checkTypedFile(items(source) as never).program);
/** The family in the order given and in the reverse of it. */
const bothOrders = (types: string[], rest = '') =>
    [types, [...types].reverse()].map((order) => `${order.join('\n')}\n${rest}`);

describe('mutually recursive types', () => {
    const syntax = [
        'type Expr(a) := [Value(a), Block(List(Stmt(a)))]',
        'type Stmt(a) := [Bind(String, Expr(a)), Print(Expr(a))]',
    ];

    it('declares a family in either order and runs finite values of it', () => {
        // Functions are still checked in the order written, so each follows what it calls.
        const program = `
fn length(items) {
    match items {
        [] -> 0
        [_, ...rest] -> 1 + length(rest)
    }
}
fn statement(s) {
    match s {
        Stmt.Bind(_, Expr.Value(_)) -> 1
        Stmt.Bind(_, Expr.Block(_)) -> 0
        Stmt.Print(Expr.Value(_)) -> 1
        Stmt.Print(Expr.Block(inner)) -> length(inner)
    }
}
fn statements(items) {
    match items {
        [] -> 0
        [s, ...rest] -> statement(s) + statements(rest)
    }
}
fn count(e) {
    match e {
        Expr.Value(_) -> 1
        Expr.Block(items) -> statements(items)
    }
}
count(Expr.Block([Stmt.Bind("x", Expr.Value(1)), Print(Block([Print(Value(2))]))]))`;
        for (const source of bothOrders(syntax, program)) expect(run(source)).toBe(2);
    });

    it('recurses through records and tuples', () => {
        const source = bothOrders(
            [
                'type Node := {value: Int, next: Link}',
                'type Link := [End, To(Node)]',
                'type Pair := (Int, Other)',
                'type Other := [Stop, More(Pair)]',
            ],
            `
fn sum(link) {
    match link {
        Link.End -> 0
        Link.To(Node.{value, next}) -> value + sum(next)
    }
}
sum(Link.To(Node.{value: 1, next: To(Node.{value: 2, next: End})}))`,
        );
        for (const program of source) expect(run(program)).toBe(3);
    });

    it('takes an alias named before it is declared, across a nominal boundary', () => {
        const family = [
            'type Children(a) = List(Node(a))',
            'type Node(a) := {value: a, children: Children(a)}',
        ];
        for (const source of bothOrders(family, 'Node.{value: 1, children: []}'))
            expect(() => run(source)).not.toThrow();
        expect(() => run('type A = B\ntype B = (Int, C)\ntype C = Int\n1')).not.toThrow();
    });

    it('takes a case order from an alias declared later', () => {
        const checker = declare('type T := [First, ...Rest]\ntype Rest = [Second, Third]');
        const t = checker.typeDefinitions.get('T')!;
        expect(t.kind === 'nominal' && t.cases).toEqual(['First', 'Second', 'Third']);
    });

    it('refuses an alias that expands to itself, and shows how', () => {
        for (const source of [
            'type A = A',
            'type A = List(A)',
            'type A = B\ntype B = A',
            'type A(x) = (x, B(x))\ntype B(y) = {next: A(y)}',
            'type A = [Wrap(B), End]\ntype B = (Int) => A',
            'type N := [Node(A)]\ntype A = (N, B)\ntype B = Vector(A)',
        ])
            expect(declarationFailure(source).code).toBe('recursive-alias');
        expect(declarationFailure('type A = B\ntype B = C\ntype C = A').message).toContain(
            'A -> B -> C -> A',
        );
        expect(declarationFailure('type A = Missing').code).toBe('unknown-type');
    });

    it('checks the arity of a type declared later', () => {
        expect(declarationFailure('type A := [X(B)]\ntype B(t) := [Y(t, A)]').code).toBe(
            'type-arity',
        );
    });

    it('requires parameters unchanged along every edge of a recursive group', () => {
        const changing = [
            // Wrapped, specialized, dropped, duplicated and reordered.
            'type A(t) := [X(B(List(t))), E]\ntype B(t) := [Y(A(t))]',
            'type A(t) := [X(B(Int)), E]\ntype B(t) := [Y(A(t))]',
            'type A(t, u) := [X(B(t)), E]\ntype B(t) := [Y(A(t, t))]',
            'type A(t, u) := [X(B(t, t)), E]\ntype B(t, u) := [Y(A(t, u))]',
            'type A(t, u) := [X(B(u, t)), E]\ntype B(t, u) := [Y(A(t, u))]',
            // Through an alias that swaps them.
            'type A(t, u) := [X(S(t, u)), E]\ntype S(a, b) = B(b, a)\ntype B(t, u) := [Y(A(t, u))]',
            // On an edge that no member takes to itself.
            'type A(t) := [X(B(t)), E]\ntype B(t) := [Y(C(t))]\ntype C(t) := [Z(A((t, t)))]',
        ];
        for (const source of changing)
            expect(declarationFailure(source).code).toBe('changing-type-recursion');
        // Position, not the spelling of a parameter.
        expect(() =>
            declare('type A(x, y) := [X(B(x, y)), E]\ntype B(y, x) := [Y(A(y, x))]'),
        ).not.toThrow();
        // An edge that nothing comes back along may use any arguments.
        expect(() =>
            declare('type A(t) := [X(B(List(t), Int))]\ntype B(t, u) := [Y(t, u), More(B(t, u))]'),
        ).not.toThrow();
        // An alias that leaves its argument out makes no edge.
        expect(() =>
            declare('type A := [X(Phantom(B(Int)))]\ntype Phantom(t) = Int\ntype B(t) := [Y(A)]'),
        ).not.toThrow();
    });

    it('allows a cycle that no value can finish', () => {
        expect(() => declare('type A := [OfB(B)]\ntype B := [OfA(A)]')).not.toThrow();
    });

    it('sees a linear payload declared later', () => {
        const family = [
            'type Holder := [Held(Resource), Empty]',
            'type Resource := [Open(Key), Again(Holder)]',
            'type linear Key := Int',
        ];
        for (const source of bothOrders(family))
            expect(declarationFailure(source, dualMode).code).toBe('linear-field');
        for (const source of [
            'type A := [X(B), E]\ntype linear B := [Y(A)]',
            'type A := [X(Wrap), E]\ntype Wrap = (Int, B)\ntype linear B := [Y(A)]',
            'type A := (B, Int)\ntype linear B := [Y(A), N]',
        ])
            expect(declarationFailure(source, dualMode).code).toBe('linear-field');
        expect(() =>
            declare(
                'type linear A := [X(B), E]\ntype linear B := [Y(A)]',
                new Checker(undefined, undefined, dualMode),
            ),
        ).not.toThrow();
    });

    it('carries a predicate between members', () => {
        const compare = 'fn same(a: A, b: A) { a == b }';
        for (const types of [
            ['type A := [X(B), E]', 'type B := [Y((Int) => Int), Back(A)]'],
            ['type B := [Y((Int) => Int), Back(A)]', 'type A := [X(B), E]'],
        ])
            expect(fileCode(`${types.join('\n')}\n${compare}`)).toBe('not-comparable');
        const generic = [
            'type A(t) := [X(B(t)), E]',
            'type B(t) := [Y(t), Back(A(t))]',
            'fn same(a, b) { A.X(a) == A.X(b) }',
        ].join('\n');
        expect(fileCode(`${generic}\nsame(B.Y(1), B.Y(2))`)).toBe('accepted');
        expect(fileCode(`${generic}\nfn id(x) { x }\nsame(B.Y(id), B.Y(id))`)).toBe(
            'not-comparable',
        );
    });

    it('publishes nothing of a group that fails, and leaves the checker usable', () => {
        const checker = new Checker();
        const family = 'type A := [X(B), E]\ntype B := [Y(A, Missing)]';
        expect(() => declare(family, checker)).toThrow('Unknown type Missing');
        expect(checker.typeDefinitions).toEqual(new Checker().typeDefinitions);
        expect(checker.imports).toEqual(new Checker().imports);
        expect(() => declare('type A := [X(B), E]\ntype B := [Y(A)]', checker)).not.toThrow();
    });

    it('refuses a duplicate within a group and against an earlier one', () => {
        expect(declarationFailure('type A := [X(A), E]\ntype A := [Y]').code).toBe(
            'duplicate-type',
        );
        const checker = declare('type A := [X]');
        expect(() => checker.addType(items('type A := [Y]')[0] as never)).toThrow('already exists');
    });
});
