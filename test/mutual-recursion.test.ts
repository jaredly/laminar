import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { entryFirstSample, mutualRecursionSamples } from './backend/mutual-recursion-samples.ts';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import { compileSource } from '../src/compiler.ts';
import { buildAndRun } from '../src/backends/c/build.ts';
import { compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { zigTarget } from '../src/backends/zig/target.ts';
import { emitZig } from '../src/backends/zig/emit.ts';
import { buildAndRunZig } from '../src/backends/zig/build.ts';
import { prepareFile, stronglyConnected, type Prepared } from '../src/frontend/dependencies.ts';
import { parseSource } from '../src/parse.ts';
import {
    Checker,
    checkFile,
    checkTypedFile,
    type CheckedExpression,
} from '../src/frontend/check.ts';
import { dualMode, pureMode, type Mode, type Policy } from '../src/frontend/mode.ts';
import { runTests } from '../src/test-runner.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { lowerTypedProgram } from '../src/typed-ir/lower-typed.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { specializeProgram } from '../src/specialize/specialize.ts';
import { wasm32Emscripten } from '../src/backend/target.ts';
import {
    irCon,
    type Instruction,
    type IRUnit,
    type TypedProgram,
} from '../src/typed-ir/typed-ir.ts';
import { TypeDiagnostic, printScheme } from '../src/frontend/types.ts';
import { checkSource, CompileError } from '../src/frontend.ts';
import type { Linear, TopItem } from '../src/frontend/ast.ts';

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

/**
 * Check a file's types and function groups in dependency order on one checker: each
 * function's published scheme, or the diagnostic that stopped it.
 */
const schedule = (source: string, policy: Policy = pureMode, checker = fresh(policy)) => {
    const prepared = prepare(source);
    for (const group of prepared.typeGroups) checker.addTypes(group.map((t) => t.item));
    const checked = new Map<string, CheckedExpression>();
    for (const group of prepared.functionGroups) {
        const members = checker.checkGroup(
            group.map((f) => ({ ast: f.item, declaration: f.declaration })),
        );
        checker.publishGroup(members);
        members.forEach((m, i) => checked.set(group[i]!.name, m));
    }
    return { checker, checked, prepared };
};
const fresh = (policy: Policy) => new Checker(undefined, undefined, policy);
const schemes = (source: string, policy: Policy = pureMode) =>
    Object.fromEntries(
        [...schedule(source, policy).checked].map(([name, c]) => [
            name,
            printScheme(c.scheme, policy.linearTypes),
        ]),
    );
const groupFailure = (source: string, policy: Policy = pureMode) => {
    try {
        schedule(source, policy);
    } catch (error) {
        if (error instanceof TypeDiagnostic) return error;
        throw error;
    }
    throw new Error(`Expected a diagnostic for\n${source}`);
};
/** The same definitions with either written first, which must not change the answer. */
const orders = (first: string, second: string) => [`${first}\n${second}`, `${second}\n${first}`];
const bothSay = (first: string, second: string, policy: Policy, code: string) => {
    for (const source of orders(first, second))
        expect(groupFailure(source, policy).code).toBe(code);
};
const bothGive = (
    first: string,
    second: string,
    policy: Policy,
    expected: Record<string, string>,
) => {
    for (const source of orders(first, second))
        expect(schemes(source, policy)).toMatchObject(expected);
};
/** A closure with state of its own, given to `name`. */
const stateful = (name: string) => `fn use() {
 let mut v = [:0:]
 ${name}(fn () {
  let mut w = v
  w
 }, 3) }`;

describe('group inference', () => {
    const even = 'fn even(n) { if dup(~n) == 0 then true else odd(n - 1) }';
    const odd = 'fn odd(n) { if dup(~n) == 0 then false else even(n - 1) }';

    it('checks a pair in either mode and order', () => {
        bothGive(even, odd, pureMode, { even: '(Int) => Bool', odd: '(Int) => Bool' });
        // Dual mode copies a plain number by itself.
        bothGive(
            'fn even(n) { if n == 0 then true else odd(n - 1) }',
            'fn odd(n) { if n == 0 then false else even(n - 1) }',
            dualMode,
            { even: '(Int) => mut Bool', odd: '(Int) => mut Bool' },
        );
    });

    it('checks a cycle of three', () => {
        expect(
            schemes(`fn a(n) { if dup(~n) == 0 then 0 else b(n - 1) }
fn b(n) { c(n) }
fn c(n) { a(n) }`),
        ).toEqual({ a: '(Int) => Int', b: '(Int) => Int', c: '(Int) => Int' });
    });

    it('keeps what is checked first polymorphic', () => {
        expect(schemes('fn use() { (id(1), id("a")) }\nfn id(x) { x }')).toEqual({
            id: '(a) => a',
            use: '() => (Int, String)',
        });
    });

    it('gives a member one type within its group, and generalizes after it', () => {
        bothSay(
            'fn a(n) { b(1) + b("x") }',
            'fn b(x) { if false then a(0) else 0 }',
            pureMode,
            'type-mismatch',
        );
        // First-class uses too.
        bothSay(
            'fn a(n) { let f = b\n let g = b\n (f(1), g("x")) }',
            'fn b(x) { let _ = a\n x }',
            pureMode,
            'type-mismatch',
        );
        const { checker } = schedule(
            `fn a(x, n) { if dup(~n) == 0 then x else b(x, n - 1) }
fn b(y, n) { a(y, n - 1) }`,
        );
        const use = checker.check(items('(a(1, 2), b("s", 3))')[0] as Linear);
        expect(printScheme(use.scheme)).toBe('(Int, String)');
    });

    it('holds members to signatures that agree', () => {
        bothSay(
            'a :: (Int) => Int\nfn a(n) { b(n) }',
            'b :: (String) => Int\nfn b(s) { a(s) }',
            pureMode,
            'type-mismatch',
        );
        bothGive(
            'a :: (x, Int) => x\nfn a(x, n) { if dup(~n) == 0 then x else b(x, n - 1) }',
            'fn b(y, n) { a(y, n - 1) }',
            pureMode,
            { a: '(a, Int) => a', b: '(a, Int) => a' },
        );
        // A signature narrows what the whole group can be.
        bothGive(
            'fn a(x, n) { if dup(~n) == 0 then x else b(x, n - 1) }',
            'b :: (Int, Int) => Int\nfn b(y, n) { a(y, n - 1) }',
            pureMode,
            { a: '(Int, Int) => Int', b: '(Int, Int) => Int' },
        );
        // It does not let another member use it at a second type.
        bothSay(
            'a :: (x, Int) => x\nfn a(x, n) { if dup(~n) == 0 then x else b(x, n - 1) }',
            'fn b(y, n) { a(y + 1, n - 1) }',
            pureMode,
            'type-mismatch',
        );
    });

    it('owns parameters as their member says, whichever body comes first', () => {
        bothGive(
            'fn a(mut v, n) { if n == 0 then { v } else {\n b(~v, n - 1)\n v } }',
            `fn b(~w, n) { if n == 0 then {
 w := [:2:]
 () } else {
 let mut r = a([::], n - 1)
 w := r
 () } }`,
            dualMode,
            { a: '(mut Vector(Int), Int) => mut Vector(Int)', b: '(~Vector(Int), Int) => mut ()' },
        );
        bothGive(
            'fn a(mut ~x, n) { if n == 0 then {\n x := [::]\n () } else b(~x, n - 1) }',
            'fn b(mut ~y, n) { a(~y, n - 1) }',
            dualMode,
            {},
        );
        bothGive(
            'fn a(~x, n) { if dup(~n) == 0 then {\n x := dup(~x) + 1\n () } else b(~x, n - 1) }',
            'fn b(~y, n) { a(~y, n - 1) }',
            pureMode,
            { a: '(~Int, Int) => ()', b: '(~Int, Int) => ()' },
        );
    });

    it('returns borrowed and owned lenses through a group', () => {
        for (const source of orders(
            'fn a(~(x, y), go) ~{match go {true -> x; false -> b(~(x, y), true)}}',
            'fn b(~q, go) ~{a(~q, go)}',
        )) {
            const { checker } = schedule(source);
            const use = checker.check(
                items(`{
 let v = (1, 2)
 {let l = ~b(~v, false)
 l := 10
 ()}
 v }`)[0] as Linear,
            );
            expect(printScheme(use.scheme)).toBe('(Int, Int)');
        }
        const hold = 'fn hold(x) ~{\n lens y <- x\n let _ = y\n ()}';
        bothGive(
            `fn a(v, go) ~{match go {true -> hold(v); false -> b(v, true)}}\n${hold}`,
            'fn b(w, go) ~{a(w, go)}',
            pureMode,
            {},
        );
    });

    it('requires of every member what any member requires of a value', () => {
        const forward = 'fn b(y, n) { a(y, n - 1) }';
        bothGive(
            'fn a(x, n) { if dup(~n) == 0 then dup(~x) else b(x, n - 1) }',
            forward,
            pureMode,
            { a: '(a, Int) => a where Copyable(a)', b: '(a, Int) => a where Copyable(a)' },
        );
        bothGive(
            'fn a(x, n) { if dup(~n) == 0 then dup(~x) == x else b(x, n - 1) }',
            forward,
            pureMode,
            {
                a: '(a, Int) => Bool where Comparable(a), Copyable(a)',
                b: '(a, Int) => Bool where Comparable(a), Copyable(a)',
            },
        );
        // Only the elaboration of one body shows that a value is dropped.
        bothGive(
            'fn a(mut x, n) { if n == 0 then 0 else b(x, n - 1) }',
            'fn b(mut y, n) { if n == 0 then {\n let _ = y\n 0 } else a(y, n - 1) }',
            dualMode,
            {
                a: '(mut a, Int) => mut Int where Droppable(a)',
                b: '(mut a, Int) => mut Int where Droppable(a)',
            },
        );
        for (const source of orders(
            'type linear T := Int\nfn a(mut x, n) { if n == 0 then 0 else b(x, n - 1) }',
            'fn b(mut y, n) { if n == 0 then {\n let _ = y\n 0 } else a(T.(1), n - 1) }',
        ))
            expect(groupFailure(source, dualMode).code).toBe('linear-unconsumed');
        // A caller of the group cannot supply what a member would drop.
        for (const source of orders(
            'fn a(mut x, n) { if n == 0 then 0 else b(x, n - 1) }',
            'fn b(mut y, n) { if n == 0 then {\n let _ = y\n 0 } else a(y, n - 1) }',
        )) {
            const { checker } = schedule(`type linear T := Int\n${source}`, dualMode);
            expect(() => checker.check(items('a(T.(1), 1)')[0] as Linear)).toThrow(TypeDiagnostic);
        }
    });

    it('lets a closure with state through a chain of forwarding that ends in calls', () => {
        for (const source of orders(
            `fn a(mut f, n) { b(f, n) }\n${stateful('a')}`,
            'fn b(mut g, n) { if n == 0 then g() else {\n let mut r = g()\n a(fn () { r }, n - 1) } }',
        )) {
            const { checked } = schedule(source, dualMode);
            expect(checked.get('a')!.scheme.callsOnce).toEqual([0]);
            expect(checked.get('b')!.scheme.callsOnce).toEqual([0]);
        }
    });

    it('does not take a cycle that proves itself by forwarding', () => {
        // Only forwarded, round and round.
        bothSay(
            `fn a(mut f: () => mut Vector(Int), n) { if n == 0 then [::] else b(f, n - 1) }\n${stateful('a')}`,
            'fn b(mut g, n) { a(g, n) }',
            dualMode,
            'shared-closure',
        );
        // Each calls it on one path and relies on the other for the rest.
        bothSay(
            `fn a(mut f, n) { if n == 0 then f() else b(f, n - 1) }\n${stateful('a')}`,
            'fn b(mut g, n) { if n == 0 then g() else a(g, n - 1) }',
            dualMode,
            'shared-closure',
        );
    });

    it('accepts a linear callback that signatures state through a cycle', () => {
        const sig = (n: string) => `${n} :: (linear () => mut Int, Int) => mut Int\n`;
        bothGive(
            `${sig('a')}fn a(mut f, n) { if n == 0 then f() else b(f, n - 1) }`,
            `${sig('b')}fn b(mut g, n) { a(g, n - 1) }`,
            dualMode,
            {},
        );
    });

    it('keeps each member to its own errors', () => {
        bothGive(
            'fn a(n) { if dup(~n) == 0 then throw Inner else b(n - 1) }',
            'fn b(n) { try { a(n) } catch { Inner -> 0 } }',
            pureMode,
            { a: '(Int) ={[Inner]}> Int', b: '(Int) => Int' },
        );
    });

    it('passes errors along a cycle, a case thrown on both sides once', () => {
        const side = (name: string, other: string, error: string) =>
            `fn ${name}(n) { if dup(~n) == 0 then throw ${error} else ${other}(n - 1) }`;
        bothGive(side('a', 'b', 'Done(1)'), side('b', 'a', 'Done(2)'), pureMode, {
            a: '(Int) ={[Done(Int)]}> a',
            b: '(Int) ={[Done(Int)]}> a',
        });
        bothGive(side('a', 'b', 'LeftEnd'), side('b', 'a', 'RightEnd(1)'), pureMode, {
            a: '(Int) ={[LeftEnd, RightEnd(Int)]}> a',
        });
        bothSay(side('a', 'b', 'Done(1)'), side('b', 'a', 'Done("x")'), pureMode, 'type-mismatch');
    });

    it('holds a cycle to a list a signature states', () => {
        bothSay(
            'a :: (Int) ={[]}> Int\nfn a(n) { if dup(~n) == 0 then 0 else b(n - 1) }',
            'fn b(n) { if dup(~n) == 0 then throw Done(2) else a(n - 1) }',
            pureMode,
            'undeclared-throw',
        );
    });

    it("carries a callback's errors round a cycle", () => {
        bothGive(
            'fn a(f, n) { if dup(~n) == 0 then f() else b(f, n - 1) }',
            'fn b(g, n) { if dup(~n) == 0 then throw Stop else a(g, n - 1) }',
            pureMode,
            // As for a function that calls one that throws `Stop`, or throws it itself:
            // the callback's row is the rest of the errors.
            { a: '(() ={a, [...b]}> c, Int) ={a, [Stop, ...b]}> c' },
        );
    });

    it('shares what calls need, and keeps to a stated list', () => {
        bothGive(
            'fn a(n) { if dup(~n) == 0 then #base else b(n - 1) }',
            'fn b(n) { a(n) + #step }',
            pureMode,
            {
                a: '(Int) ={base: a, step: a, ...b}> a where Numeric(a)',
                b: '(Int) ={base: a, step: a, ...b}> a where Numeric(a)',
            },
        );
        for (const source of orders(
            'a :: (Int) ={base: Int}> Int\nfn a(n) { if dup(~n) == 0 then #base else b(n - 1) }',
            'fn b(n) { a(n) + #step }',
        ))
            expect(['needs-mismatch', 'missing-dependency']).toContain(groupFailure(source).code);
        // As for a function that calls itself, an `inject` cannot change what recursion needs.
        bothSay(
            'fn a(n) { if dup(~n) == 0 then #base else {\n inject base = 1\n b(n - 1) } }',
            'fn b(n) { a(n) }',
            pureMode,
            'needs-mismatch',
        );
    });

    it('judges cleanup once it knows what a later body throws', () => {
        const caller = (end: string) =>
            `fn b(n) { if n == 0 then ${end} else {\n let mut x = [:1:]\n a(~x, n - 1) } }`;
        const lens = 'fn a(~v, n) {\n let mut old = v\n let mut k = b(n)\n v := old\n k }';
        bothSay(lens, caller('throw Stop'), dualMode, 'unrestored-lens-on-throw');
        bothGive(lens, caller('0'), dualMode, {});

        const linear = `type linear T := Int
fn done(mut t) { match t { mut T.(n) -> n } }
fn a(n) {
 let mut t = T.(1)
 let mut k = b(n)
 done(t) + k }`;
        const other = (end: string) => `fn b(n) { if n == 0 then ${end} else a(n - 1) }`;
        bothSay(linear, other('throw Stop'), dualMode, 'linear-live-at-throw');
        bothGive(linear, other('0'), dualMode, {});
    });

    it('judges a partly moved nominal record against a later throw', () => {
        const open = `type P := {v: Vector(Int), n: Int}
a :: (~P, Int) => mut Int
fn a(~p, n) {
 let mut v = p.v
 let mut k = b(n)
 p.v := v
 k }`;
        const caller = (end: string) =>
            `fn b(n) { if n == 0 then ${end} else {\n let mut x = P.{v: [:1:], n: 1}\n a(~x, n - 1) } }`;
        bothSay(open, caller('throw Stop'), dualMode, 'unrestored-lens-on-throw');
        bothGive(open, caller('0'), dualMode, {});
    });

    it('does not let a member rely on more than a signature publishes', () => {
        bothSay(
            'a :: (Int) => Vector(Int)\nfn a(n) { if n == 0 then [:1:] else b(n - 1) }',
            'fn b(n) {\n let mut r = a(n)\n r[0] := 2\n r }',
            dualMode,
            'shared-into-mut',
        );
    });

    it('gives every use within a group all of its type arguments', () => {
        // `b` is generic in what its list holds, which is no part of the type of `a`.
        for (const source of orders(
            'fn a(n) { if dup(~n) == 0 then 0 else b([], n - 1) }',
            'fn b(xs, n) {\n let _ = xs\n a(n) }',
        )) {
            const { checked } = schedule(source);
            const [a, b] = [checked.get('a')!, checked.get('b')!];
            expect(a.scheme.quantified.length).toBe(1);
            for (const [user, used] of [
                [a, b],
                [b, a],
            ]) {
                const uses = user!.elaboration.instantiations.filter(
                    (i) => i.definition === used!.elaboration.id,
                );
                expect(uses.length).toBe(1);
                expect(uses[0]!.arguments.map((v) => v.parameter)).toEqual(
                    used!.elaboration.signature.quantified,
                );
                expect(JSON.stringify(uses[0]!.arguments)).toContain(`${user!.elaboration.id}/q0`);
            }
        }
    });

    it('publishes all of a group or none of it', () => {
        const checker = fresh(pureMode);
        const group = prepare('fn a(n) { b(n) }\nfn b(n) { let m = a(n)\n m + "x" + 1 }')
            .functionGroups[0]!;
        expect(() => checker.checkGroup(group.map((f) => ({ ast: f.item })))).toThrow(
            TypeDiagnostic,
        );
        expect([...checker.definitions.keys()]).toEqual([...fresh(pureMode).definitions.keys()]);

        const pair = prepare(`${even}\n${odd}`).functionGroups[0]!;
        const members = checker.checkGroup(pair.map((f) => ({ ast: f.item })));
        expect(() => checker.publish(members[0]!)).toThrow('published whole');
        expect(() => checker.publishGroup([members[0]!, members[0]!])).toThrow('published whole');
        expect(() => fresh(pureMode).publishGroup(members)).toThrow('owned');
        expect(() => checker.lower(members[0]!)).toThrow('mutual recursion');
        expect(checker.definitions.has('even')).toBe(false);
        checker.publishGroup(members);
        expect(checker.definitions.has('odd')).toBe(true);
        expect(() => checker.publishGroup(members)).toThrow('already exists');
    });

    it('checks one body at a time as it always did', () => {
        // The later function has not been supplied, so it cannot be named yet.
        expect(() => fresh(pureMode).check(items(even)[0] as Linear)).toThrow('Unbound name odd');
        expect(() =>
            fresh(pureMode).checkGroup(
                items('fn a() { 1 }\nfn a() { 2 }').map((ast) => ({ ast: ast as Linear })),
            ),
        ).toThrow('already exists');
    });
});

/** The typed program of a file: its definitions, then its expressions. */
const lowered = (source: string, policy: Policy = pureMode): TypedProgram => {
    const { checker, checked, prepared } = schedule(source, policy);
    const expressions = prepared.items.flatMap(({ item, pending, index }) =>
        prepared.uses.has(index) && item.type !== 'test'
            ? [checker.check(item as Linear, pending).elaboration]
            : [],
    );
    return lowerTypedProgram(
        [...[...checked.values()].map((c) => c.elaboration), ...expressions],
        checker.imports,
    );
};
const target = wasm32Emscripten('test');
const specialize = (program: TypedProgram) =>
    specializeProgram(program, target, [
        { unit: program.units.findLast((u) => !u.definition)!.id, arguments: [] },
    ]);
/** What the program gives on the reference, which it must also give once specialized. */
const evaluate = (program: TypedProgram) => {
    const result = executeTypedProgram(program);
    expect(executeTypedProgram(specialize(program).program)).toEqual(result);
    return result;
};
const unitOf = (program: TypedProgram, name: string) =>
    program.units.find((u) => u.definition === `unit/definition/${name}`)!;
/** The first use `unit` makes of the definition `name`. */
const useOf = (unit: IRUnit, name: string): Instruction & { op: 'global' } => {
    let found: (Instruction & { op: 'global' }) | undefined;
    const visit = (value: unknown): void => {
        if (found || !value || typeof value !== 'object') return;
        const i = value as Instruction;
        if (i.op === 'global' && i.instance.definition === `unit/definition/${name}`) found = i;
        else Object.values(value).forEach(visit);
    };
    visit(unit.functions);
    if (!found) throw new Error(`No use of ${name}`);
    return found;
};
/** Change a copy of the program, which the verifier must then refuse. */
const refuses = (
    program: TypedProgram,
    change: (forged: TypedProgram) => void,
    message: RegExp | string = /./,
) => {
    const forged = structuredClone(program) as TypedProgram;
    change(forged);
    expect(() => verifyTypedProgram(forged)).toThrow(message);
};

describe('typed IR and specialization of groups', () => {
    const copies = `fn a(x, n) { if dup(~n) == 0 then dup(~x) else b(x, n - 1) }
fn b(y, n) { a(y, n - 1) }
a(7, 4)`;

    it('runs a pair that the program uses before defining', () => {
        const program = lowered(`fn even(n) { if dup(~n) == 0 then true else odd(n - 1) }
fn odd(n) { if dup(~n) == 0 then false else even(n - 1) }
(even(4), odd(4))`);
        expect(program.units[0]!.definition).toBeDefined();
        expect(evaluate(program)).toEqual([true, false]);
        // The expression first, ahead of everything it uses.
        const reordered = { ...program, units: [...program.units].reverse() };
        expect(executeTypedProgram(reordered)).toBeDefined();
    });

    it('maps type arguments between members that order their parameters differently', () => {
        const program = lowered(`fn a(x, y, n) { if dup(~n) == 0 then (x, y) else b(y, x, n - 1) }
fn b(p, q, n) { a(q, p, n - 1) }
(a(1, "s", 2), b(true, 'c', 3))`);
        expect(evaluate(program)).toEqual([
            [1, 's'],
            ['c', true],
        ]);
        for (const [from, to] of [
            ['a', 'b'],
            ['b', 'a'],
        ]) {
            const use = useOf(unitOf(program, from!), to!);
            expect(use.instance.arguments.map((v) => v.parameter)).toEqual(
                unitOf(program, to!).signature.quantified,
            );
        }
    });

    it('keeps a narrow signature and a wider caller apart', () => {
        expect(
            evaluate(
                lowered(`a :: (x, y, Int) => x
fn a(x, y, n) { if dup(~n) == 0 then { let _ = y
 x } else b(x, y, n - 1) }
fn b(p, q, n) { a(p, q, n) }
(a(1, "s", 2), b("t", 5, 1))`),
            ),
        ).toEqual([1, 't']);
        expect(
            evaluate(
                lowered(
                    `a :: (Int) => Vector(Int)
fn a(n) { if n == 0 then [:1:] else b(n - 1) }
fn b(n) { a(n) }
b(3)`,
                    dualMode,
                ),
            ),
        ).toEqual([1]);
    });

    it('runs members used as values', () => {
        expect(
            evaluate(
                lowered(`fn a(n) { if dup(~n) == 0 then 0 else {
 let f = b
 f(n - 1) } }
fn b(n) { apply(a, n) }
fn apply(f, n) { f(n) }
a(5)`),
            ),
        ).toBe(0);
    });

    it('gives a use every type argument, ones no signature shows included', () => {
        const program = lowered(`fn a(n) { if dup(~n) == 0 then 0 else b([], n - 1) }
fn b(xs, n) {
 let _ = xs
 a(n) }
(a(3), b([1], 2), b(["s"], 2))`);
        expect(evaluate(program)).toEqual([0, 0, 0]);
        expect(unitOf(program, 'a').signature.quantified.length).toBe(1);
    });

    it('makes one instance of each member for each type', () => {
        const result = specialize(
            lowered(`fn a(x, n) { if dup(~n) == 0 then x else b(x, n - 1) }
fn b(y, n) { c(y, n) }
fn c(z, n) { a(z, n) }
(a(1, 3), a(2, 3), c("s", 1))`),
        );
        for (const name of ['a', 'b', 'c'])
            expect(result.instances.filter((i) => i.source.endsWith(`/${name}`)).length).toBe(2);
        expect(result.instances.every((i) => i.imported || i.dependencies.length > 0)).toBe(true);
    });

    it('rejects a cycle that asks for a new type at each turn', () => {
        const program = structuredClone(
            lowered(`a :: (x) => Float
fn a(x) { b(x) }
b :: (y) => Float
fn b(y) { a(y) }
a(1)`),
        ) as TypedProgram;
        // The front end cannot write this, so the use in `b` is forged to wrap its argument.
        const body = unitOf(program, 'b').functions[0]!.body;
        const global = useOf(unitOf(program, 'b'), 'a');
        const call = body.instructions.find((i) => i.op === 'call')!;
        if (call.op !== 'call' || global.instance.type.tag !== 'fn') throw Error('Expected call');
        const original = global.instance.arguments[0]!.type;
        const unit = { tag: 'tuple' as const, items: [] };
        const pair = { tag: 'tuple' as const, items: [original, unit] };
        global.instance.arguments[0]!.type = pair;
        global.instance.type.args[0] = { tag: 'plain', value: pair };
        global.out.type = { tag: 'plain', value: global.instance.type };
        body.instructions.splice(
            body.instructions.indexOf(call),
            0,
            {
                op: 'constant',
                origin: call.origin,
                out: { id: 'extra-unit', type: { tag: 'plain', value: unit } },
                value: null,
            },
            {
                op: 'tuple',
                origin: call.origin,
                out: { id: 'extra-pair', type: { tag: 'plain', value: pair } },
                items: [call.args[0]!, 'extra-unit'],
            },
        );
        call.args = ['extra-pair'];
        expect(() => specialize(program)).toThrow('Changing-specialization recursion');
    });

    it('refuses a missing or repeated definition', () => {
        const program = lowered(copies);
        verifyTypedProgram(program);
        refuses(
            program,
            (p) => void (p.units = p.units.filter((u) => u !== unitOf(p, 'a'))),
            'Unknown definition',
        );
        refuses(program, (p) => void p.units.push(unitOf(p, 'a')), 'Duplicate');
    });

    it('holds a use of another member to complete and matching type arguments', () => {
        const program = lowered(copies);
        refuses(
            program,
            (p) => void useOf(unitOf(p, 'b'), 'a').instance.arguments.pop(),
            'specialization type arguments',
        );
        refuses(program, (p) => {
            useOf(unitOf(p, 'b'), 'a').instance.arguments[0]!.type = irCon('Float');
        });
    });

    it('does not let membership pass by a bound, row, ownership or signature', () => {
        const program = lowered(copies);
        // The member that copies must say so, and so must the one that calls it.
        for (const name of ['a', 'b'])
            refuses(
                program,
                (p) => void delete unitOf(p, name).signature.bounds,
                'Unsatisfied Copyable constraint',
            );
        // A body must fit what its definition exports, whatever its group sees.
        refuses(program, (p) => {
            const type = unitOf(p, 'a').signature.type;
            if (type.tag === 'fn') type.result = { tag: 'plain', value: irCon('String') };
        });
        refuses(program, (p) => {
            const use = useOf(unitOf(p, 'b'), 'a');
            if (use.instance.type.tag !== 'fn') throw Error('Expected a function');
            const [first] = use.instance.type.args;
            if (first?.tag === 'plain') first.mode = 'shared';
            use.out.type = { tag: 'plain', value: use.instance.type };
        });
        // A row argument must still lack what the signature says.
        refuses(
            program,
            (p) => {
                const signature = unitOf(p, 'a').signature;
                signature.rows = [{ parameter: 0, lacks: ['x'] }];
                useOf(unitOf(p, 'b'), 'a').instance.arguments[0]!.type = {
                    tag: 'record',
                    fields: [{ name: 'x', type: irCon('Int') }],
                };
            },
            /Row argument|constraint/,
        );
    });

    it('does not let membership hide an effect', () => {
        const program = lowered(`fn a(n) { if dup(~n) == 0 then throw Done else b(n - 1) }
fn b(n) { a(n) }
fn run() { try { a(2) } catch { Done -> 1 } }
run()`);
        expect(evaluate(program)).toBe(1);
        refuses(program, (p) => {
            const type = unitOf(p, 'a').signature.type;
            if (type.tag === 'fn') delete type.throws;
        });
    });
});

/** Every code a source is refused with, in the order reported. */
const sourceCodes = (source: string, mode?: Mode) => {
    try {
        checkSource(source, { mode });
    } catch (error) {
        if (error instanceof CompileError) return error.diagnostics.map((d) => d.code);
        throw error;
    }
    return [];
};
const reports = (source: string, mode?: Mode) =>
    runTests(source, { mode }).map(
        ({ name, failure }) => `${name}: ${failure ? failure.code : 'ok'}`,
    );

describe('source entry points', () => {
    const family = `type Expr := [Num(Int), Neg(Wrapped)]
type Wrapped := [Of(Expr)]
fn value(e) {
    match e {
        Expr.Num(n) -> n
        Expr.Neg(w) -> negated(w)
    }
}
fn negated(w) {
    match w {
        Wrapped.Of(e) -> 0 - value(e)
    }
}`;

    it('checks a family of types and functions in either mode and order', () => {
        const [types, functions] = [
            family.split('\n').slice(0, 2),
            family.split('\n').slice(2).join('\n'),
        ];
        for (const mode of ['pure', 'dual'] as const)
            for (const source of [
                `${family}\nvalue(Expr.Neg(Of(Num(3))))`,
                `value(Expr.Neg(Of(Num(3))))\n${functions}\n${types.reverse().join('\n')}`,
            ])
                expect(executeTypedProgram(checkSource(source, { mode }))).toBe(-3);
    });

    it('gives the same result from source and from its items', () => {
        const source = `(even(4), odd(4))
fn even(n) { if dup(~n) == 0 then true else odd(n - 1) }
fn odd(n) { if dup(~n) == 0 then false else even(n - 1) }`;
        const fromItems = checkTypedFile(items(source) as never).program;
        const fromSource = checkSource(source);
        expect(fromSource.units.map((u) => u.definition)).toEqual(
            fromItems.units.map((u) => u.definition),
        );
        // The result is the expression's, though definitions come after it.
        expect(executeTypedProgram(fromSource)).toEqual([true, false]);
        expect(executeTypedProgram(fromItems)).toEqual([true, false]);
    });

    it('runs expressions in the order written, before and after what they use', () => {
        let output = '';
        const quietly = (call: string) => `{ try { ${call} } catch { _ -> () } }`;
        executeTypedProgram(
            checkSource(`${quietly('say("one")')}
${quietly('print("two")')}
fn say(text) { print(text) }
${quietly('say("three")')}`),
            { stdout: (text) => (output += text) },
        );
        expect(output).toBe('one\ntwo\nthree\n');
    });

    it('lets a test use helpers written after it, each test alone', () => {
        expect(
            reports(`test "before" { assertEqual(even(4), true) }
fn even(n) { if dup(~n) == 0 then true else odd(n - 1) }
test "between" { assertEqual(odd(3), true) }
fn odd(n) { if dup(~n) == 0 then false else even(n - 1) }`),
        ).toEqual(['before: ok', 'between: ok']);
    });

    it('leaves the legacy lowering to what it can express', () => {
        const file = (source: string) => checkFile(items(source) as never);
        expect(() => file('fn a() { b() }\nfn b() { 1 }').ir).toThrow('later definition');
        expect(() => file('fn b() { 1 }\nfn a() { b() }').ir).not.toThrow();
        expect(file('a()\nfn a() { 1 }').expressions.length).toBe(2);
    });

    it('reports each independent mistake once, in the order of the source', () => {
        // `a` and `b` fail together; `uses` only depends on them.
        expect(
            sourceCodes(`fn uses() { a(1) }
fn a(n) { b(n) + "x" + 1 }
fn b(n) { a(n) }
fn other() { missing }
a(2)
test "uses it" { uses() }
fn last() { 1 + "y" }`),
        ).toEqual(['type-mismatch', 'unbound-name', 'type-mismatch']);
        expect(
            sourceCodes(`fn f(x: Broken) { x }
type Broken := [Of(Other)]
type Other := [Back(Broken, Missing)]
fn g() { f(1) }
fn h() { nope }`),
        ).toEqual(['unknown-type', 'unbound-name']);
    });

    it('goes on with a signature, without making any of a failed group executable', () => {
        expect(
            sourceCodes(`fn caller() { a(1) + "s" }
a :: (Int) => Int
fn a(n) { b(n) }
fn b(n) { a(n) + "x" }`),
        ).toEqual(['type-mismatch', 'type-mismatch']);
    });
});

describe('rejects blocks with groups', () => {
    const block = (code: string, body: string, rest = '') =>
        reports(`rejects "${code}" {\n${body}\n}\n${rest}`)[0]!.split(': ')[1];

    it('expects the failure of any member of the last item’s group', () => {
        // The mistake is in the first member; the last item is the second.
        expect(block('unbound-name', 'fn a(n) { b(missing) }\nfn b(n) { a(n) }')).toBe('ok');
        expect(block('unknown-type', 'type A := [X(B, Nope), E]\ntype B := [Y(A)]')).toBe('ok');
    });

    it('requires every other group to check', () => {
        expect(
            block(
                'unbound-name',
                'fn broken() { nope }\nfn a(n) { b(broken()) }\nfn b(n) { a(n) }',
            ),
        ).toBe('early-rejection');
        // Unrelated to the last item, and written before it.
        expect(block('type-mismatch', 'fn other() { nope }\nfn last() { 1 + "a" }')).toBe(
            'early-rejection',
        );
        // Checked first although the last item comes before it in the order of checking.
        expect(block('type-mismatch', '{ nope }\nfn last() { 1 + "a" }')).toBe('early-rejection');
    });

    it('checks what the last expression needs before it', () => {
        expect(block('type-mismatch', '{ later() + "a" }\nfn later() { 1 }\n{ 1 }')).toBe(
            'early-rejection',
        );
        expect(block('type-mismatch', 'fn later() { 1 }\n{ later() + "a" }')).toBe('ok');
    });

    it('leaves what depends on the last group until that has been refused', () => {
        expect(
            block('unbound-name', 'fn uses() { bad() }\nfn helper() { 1 }\nfn bad() { nope }'),
        ).toBe('ok');
        expect(block('type-mismatch', 'fn uses() { bad() }\nfn bad() { 1 + "a" }')).toBe('ok');
        // Accepted after all, so what uses it is checked, and is what failed.
        expect(block('type-mismatch', 'fn uses() { bad() + "a" }\nfn bad() { 1 }')).toBe(
            'early-rejection',
        );
    });

    it('fails when the last group is accepted', () => {
        expect(
            block(
                'type-mismatch',
                'fn a(n) { if dup(~n) == 0 then 0 else b(n - 1) }\nfn b(n) { a(n) }',
            ),
        ).toBe('accepted');
    });

    it('counts a signature and its function as one item', () => {
        expect(
            block('type-mismatch', 'fn a(n) { b(n) }\nb :: (Int) => String\nfn b(n) { a(n) + 1 }'),
        ).toBe('ok');
        expect(block('orphan-declaration', 'fn a() { 1 }\nb :: () => Int')).toBe('ok');
        expect(block('type-mismatch', 'b :: () => Int\ntype T := Int\n{ 1 + "a" }')).toBe(
            'early-rejection',
        );
    });

    it('keeps its definitions out of the file and out of other blocks', () => {
        expect(
            reports(`rejects "unbound-name" { fn mine() { 1 }\n{ nope } }
rejects "unbound-name" { { mine() } }
fn uses() { 1 }
test "t" { assertEqual(uses(), 1) }`),
        ).toEqual([
            'rejects unbound-name (line 1): ok',
            'rejects unbound-name (line 3): ok',
            't: ok',
        ]);
    });
});

const zig = spawnSync('zig', ['version'], { encoding: 'utf8' });
// Compiled backends run only when selected, as for the shared corpus; C through
// Emscripten joins the native one where its toolchain is.
const emcc = spawnSync('emcc', ['--version'], { encoding: 'utf8' });
describe('mutual recursion on the backends', () => {
    for (const sample of [...mutualRecursionSamples, entryFirstSample]) {
        for (const backend of selectedBackends())
            (backendAvailable(backend) ? it : it.skip)(
                `${backend}: ${sample.name}`,
                () => expectRun(backend, sample.source, { expected: sample.expected }),
                120_000,
            );
        (selectedBackends().includes('native') && emcc.status === 0 ? it : it.skip)(
            `wasm: ${sample.name}`,
            async () => {
                const { code } = compileSource(sample.source, {
                    target: wasm32Emscripten(emcc.stdout.split('\n')[0]!),
                });
                await buildAndRun(code, {
                    compiler: 'emcc',
                    wasm: true,
                    expected: [sample.expected],
                    output: '',
                });
            },
            120_000,
        );
        // Zig compiles part of the language, and says so of the rest.
        (zig.status === 0 && selectedBackends().includes('native') ? it : it.skip)(
            `zig: ${sample.name}`,
            async () => {
                const program = checkSource(sample.source);
                const entry = program.units.findLast((u) => !u.definition)!.id;
                let code: string;
                try {
                    code = emitZig(
                        compileConcreteProgram(program, zigTarget(zig.stdout.trim()), [
                            { unit: entry, arguments: [] },
                        ]),
                    );
                } catch (error) {
                    expect((error as { code?: string }).code).toBe('unsupported-zig');
                    return;
                }
                expect(await buildAndRunZig(code, { expected: [sample.expected] })).toEqual([
                    sample.expected,
                ]);
            },
            120_000,
        );
    }
});

/**
 * Errors that reach a body by way of a closure or a `try`, from a member that may not have
 * been checked yet. Each member's errors must be its own, whichever body is written first.
 */
describe('errors through closures and `try` in a group', () => {
    const test = (n: string) => `if dup(~n) == 0`.replace('n', n);
    /** `a` throws `first` at zero and otherwise does `rest`. */
    const a = (first: string, rest: string) =>
        `fn a(n) { ${test('n')} then ${first} else { ${rest} } }`;
    /** `b` throws each of `errors` at some count, and otherwise calls `a`. */
    const b = (...errors: string[]) =>
        `fn b(n) { ${errors.reduceRight(
            (rest, error, i) => `if dup(~n) == ${i} then throw ${error} else { ${rest} }`,
            'a(n - 1)',
        )} }`;
    const closure = (body: string) => `let f = fn (x) { ${body} }\n f(n - 1)`;
    const throwing = (errors: string, result = 'Int') => `(Int) ={[${errors}]}> ${result}`;

    it.each<[string, string, string, Record<string, string>]>([
        [
            'a closure, with the same error on both sides',
            a('throw Mine', closure('b(x)')),
            b('Mine'),
            { a: throwing('Mine', 'a'), b: throwing('Mine', 'a') },
        ],
        [
            'a closure, with different errors',
            a('throw Left', closure('b(x)')),
            b('Right(1)'),
            { a: throwing('Left, Right(Int)', 'a'), b: throwing('Left, Right(Int)', 'a') },
        ],
        [
            'a closure in a closure',
            a('throw Mine', closure('let g = fn (y) { b(y) }\n g(x)')),
            b('Mine'),
            { a: throwing('Mine', 'a'), b: throwing('Mine', 'a') },
        ],
        [
            'a member used as a value',
            a('throw Mine', 'let f = b\n f(n - 1)'),
            b('Mine'),
            { a: throwing('Mine', 'a'), b: throwing('Mine', 'a') },
        ],
        [
            'a closure that catches',
            a('throw Mine', closure('try { b(x) } catch { Theirs -> 0 }')),
            b('Theirs', 'Mine'),
            { a: throwing('Mine'), b: throwing('Mine, Theirs') },
        ],
        [
            'a catch that throws another error',
            a('0', 'try { b(n - 1) } catch { Bad -> throw Other }'),
            b('Bad'),
            { a: throwing('Other'), b: throwing('Bad, Other') },
        ],
        [
            'a catch that throws another, in a closure',
            a('throw Mine', closure('try { b(x) } catch { Bad -> throw Other }')),
            b('Bad', 'Mine'),
            { a: throwing('Mine, Other', 'a'), b: throwing('Bad, Mine, Other', 'a') },
        ],
        [
            'a catch of what `a` throws too',
            a('throw Mine', 'try { b(n - 1) } catch { Bad -> 0 }'),
            b('Mine', 'Bad'),
            { a: throwing('Mine'), b: throwing('Bad, Mine') },
        ],
        [
            'a catch of what nothing throws',
            a('0', 'try { b(n - 1) } catch { Bad -> 0 }'),
            'fn b(n) { a(n) }',
            { a: '(Int) => Int', b: '(Int) => Int' },
        ],
        [
            'a caught value thrown on',
            a('throw Mine', 'try { b(n - 1) } catch { e -> throw e }'),
            b('Mine'),
            { a: throwing('Mine', 'a'), b: throwing('Mine', 'a') },
        ],
        [
            'what a `...rest` arm throws on',
            a('throw Mine', 'try { b(n - 1) } catch {\n Bad -> 0\n ...rest -> throw rest }'),
            b('Mine', 'Bad'),
            { a: throwing('Mine'), b: throwing('Bad, Mine') },
        ],
        [
            'a closure that a member returns',
            'fn a(n) { fn (x) { b(x) } }',
            `fn b(n) { ${test('n')} then throw Mine else {\n let f = a(0)\n f(n - 1) } }`,
            { a: '(Int) => (Int) ={[Mine]}> a', b: throwing('Mine', 'a') },
        ],
        [
            'a closure over a callback',
            `fn a(h, n) { ${test('n')} then h() else {\n let f = fn (x) { b(h, x) }\n f(n - 1) } }`,
            `fn b(g, n) { ${test('n')} then throw Mine else a(g, n - 1) }`,
            {
                a: '(() ={a, [...b]}> c, Int) ={a, [Mine, ...b]}> c',
                b: '(() ={a, [...b]}> c, Int) ={a, [Mine, ...b]}> c',
            },
        ],
    ])('gives the same types in either order through %s', (_, first, second, expected) => {
        bothGive(first, second, pureMode, expected);
        for (const source of orders(first, second)) {
            const { checker, checked } = schedule(source);
            verifyTypedProgram(
                lowerTypedProgram(
                    [...checked.values()].map((c) => c.elaboration),
                    checker.imports,
                ),
            );
        }
    });

    it('passes errors round three members, one of them through a closure', () => {
        const members = [
            a('throw Mine', closure('b(x)')),
            'fn b(n) { try { c(n) } catch { Cee -> 0 } }',
            'fn c(n) { if dup(~n) == 0 then throw Cee else { if dup(~n) == 1 then throw Mine else a(n - 1) } }',
        ];
        for (const order of [
            [0, 1, 2],
            [0, 2, 1],
            [1, 0, 2],
            [1, 2, 0],
            [2, 0, 1],
            [2, 1, 0],
        ])
            expect(schemes(order.map((i) => members[i]).join('\n'))).toEqual({
                a: throwing('Mine'),
                b: throwing('Mine'),
                c: throwing('Cee, Mine'),
            });
    });

    it('runs what it accepts', () => {
        for (const source of orders(
            a('0', 'try { b(n - 1) } catch { Bad -> throw Other }'),
            b('Bad'),
        ))
            expect(
                evaluate(
                    lowered(
                        `${source}\n(try { a(1) } catch { Other -> 7 }, try { b(0) } catch {\n Bad -> 8\n Other -> 9 })`,
                    ),
                ),
            ).toEqual([7, 8]);
    });

    it('still finds an error that comes by a closure or a `try` where none may', () => {
        // Nothing catches it at the top.
        for (const source of orders(a('0', closure('b(x)')), b('Mine')))
            expect(sourceCodes(`${source}\na(1)`)).toEqual(['uncaught-error']);
        // A stated list is exceeded.
        bothSay(
            `a :: (Int) ={[Mine]}> Int\n${a('throw Mine', closure('b(x)'))}`,
            b('More'),
            pureMode,
            'undeclared-throw',
        );
        // A case that only a later body throws is not handled.
        for (const source of orders(
            a('0', 'try { b(n - 1) } catch { e -> match e { Bad -> 1 } }'),
            b('Bad', 'Other'),
        ))
            expect(['non-exhaustive-match', 'undeclared-throw']).toContain(
                groupFailure(source).code,
            );
        // An arm and a later body disagree on what a case holds.
        bothSay(
            a('0', 'try { b(n - 1) } catch { Bad(k) -> k + 1 }'),
            b('Bad("x")'),
            pureMode,
            'type-mismatch',
        );
        // Nothing waits for a spawned task, and a cleanup cannot throw.
        for (const source of orders(
            a('()', 'spawn(fn () { b(0) })\n ()'),
            `fn b(n) { ${test('n')} then throw Bad else a(n - 1) }`,
        ))
            expect(['undeclared-throw', 'throws-mismatch']).toContain(groupFailure(source).code);
        for (const source of orders(
            a('0', 'let x = 1\n {let f = ~{lens v <- x\n let k = b(n - 1)\n x := v}\n ()}\n x'),
            b('Mine'),
        ))
            expect(['undeclared-throw', 'throw-in-cleanup']).toContain(groupFailure(source).code);
    });

    it('judges cleanup against what arrives by a closure or a `try`', () => {
        const caller = (end: string) =>
            `fn b(n) { if n == 0 then ${end} else {\n let mut x = [:1:]\n a(~x, n - 1) } }`;
        const held = (call: string) => `fn a(~v, n) {\n let mut old = v\n ${call}\n v := old\n k }`;
        for (const call of [
            'let mut f = fn () { b(n) }\n let mut k = f()',
            'let mut k = try { b(n) } catch { Other -> 1 }',
        ]) {
            bothSay(held(call), caller('throw Stop'), dualMode, 'unrestored-lens-on-throw');
            bothGive(held(call), caller('0'), dualMode, {});
        }
        // What the `try` catches never leaves the lens empty.
        bothGive(
            held('let mut k = try { b(n) } catch { Other -> 1 }'),
            caller('throw Other'),
            dualMode,
            {},
        );

        const linear = `type linear T := Int
fn done(mut t) { match t { mut T.(n) -> n } }
fn a(n) {
 let mut t = T.(1)
 let mut f = fn () { b(n) }
 let mut k = f()
 done(t) + k }`;
        const other = (end: string) => `fn b(n) { if n == 0 then ${end} else a(n - 1) }`;
        bothSay(linear, other('throw Stop'), dualMode, 'linear-live-at-throw');
        bothGive(linear, other('0'), dualMode, {});
    });

    it('verifies a row variable thrown where it is one part of the errors', () => {
        const source = `fn run(g, again) { if again then throw Mine else g() }
try { run(fn () { 5 }, false) } catch { Mine -> 1 }`;
        expect(evaluate(lowered(source))).toBe(5);
    });
});
