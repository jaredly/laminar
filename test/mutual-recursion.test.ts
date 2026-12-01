import { describe, expect, it } from 'bun:test';
import { prepareFile, stronglyConnected, type Prepared } from '../src/frontend/dependencies.ts';
import { parseSource } from '../src/parse.ts';
import { checkTypedFile } from '../src/frontend/check.ts';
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
