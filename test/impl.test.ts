import { describe, expect, it } from 'bun:test';
import { parseSource } from '../src/parse.ts';
import { checkSource, CompileError } from '../src/frontend.ts';
import { checkTypedFile } from '../src/frontend/check.ts';
import { formatReports, runTests } from '../src/test-runner.ts';
import { captureUses } from '../src/frontend/captures.ts';
import { prepareFile } from '../src/frontend/dependencies.ts';
import { modes, type Mode } from '../src/frontend/mode.ts';
import { TypeDiagnostic } from '../src/frontend/types.ts';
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

/** Each test's name, with the code and message of its failure if it failed. */
const outcomes = (source: string, mode: Mode = 'pure') =>
    runTests(source, { mode }).map(({ name, failure }) =>
        failure ? `${name}: ${failure.code}: ${failure.message}` : `${name}: ok`,
    );
/** Every test of `source` passes, and there is at least one. */
const passes = (source: string, mode: Mode) => {
    const found = outcomes(source, mode);
    expect(found.length).toBeGreaterThan(0);
    expect(found).toEqual(found.map((line) => line.replace(/: (?!ok$).*$/s, ': ok')));
};
const errors = (source: string, mode?: Mode) => {
    try {
        checkSource(source, { mode });
    } catch (error) {
        if (error instanceof CompileError) return error.diagnostics;
        throw error;
    }
    return [];
};
const codes = (source: string, mode?: Mode) => errors(source, mode).map((d) => d.code);
/** The only thing wrong with `source`. */
const only = (source: string) => {
    const found = errors(source);
    expect(found.map((d) => `${d.code}: ${d.message}`)).toHaveLength(1);
    return found[0]!;
};
/** What `checkTypedFile` throws, which is the first thing it finds. */
const fileCode = (source: string) => {
    try {
        checkTypedFile(items(source));
    } catch (error) {
        if (error instanceof TypeDiagnostic) return error.code;
        throw error;
    }
    return 'accepted';
};
/** What is written at the primary span, and at each related one, with its label. */
const marked = (source: string) => {
    const found = only(source);
    const line = (at: number) => source.slice(0, at).split('\n').length;
    return [
        line(found.primary!.span.start),
        ...found.related.map((r) => `${line(r.span.start)}: ${r.label}`),
    ];
};

describe.each([...modes])('impl in %s mode', (mode) => {
    /** What a binding or parameter that is borrowed is declared with. */
    const mut = mode === 'dual' ? 'mut ' : '';
    /** A use of `n` that leaves it to be used again; a dual parameter is shared already. */
    const again = mode === 'dual' ? 'n' : '!n';
    it('calls members by plain and qualified name inside, and by qualified name outside', () => {
        passes(
            `type Point := {x: Int, y: Int}

impl Point {
    add :: (Point, Point) => Point
    fn add(a, b) {
        let Point.{x, y} = a
        let Point.{x: x2, y: y2} = b
        Point.{x: (x + x2), y: (y + y2)}
    }

    fn origin() { Point.{x: 0, y: 0} }
    fn shifted(p) { add(p, Point.{x: 1, y: 1}) }
    fn twice(p) { Point.shifted(shifted(p)) }
    fn total(p) {
        let Point.{x, y} = p
        x + y
    }
}

test "outside" { assertEqual(Point.total(Point.twice(Point.origin())), 4) }`,
            mode,
        );
    });

    it('uses members as values', () => {
        passes(
            `type N := Int
impl N {
    fn double(n) { n * 2 }
    fn apply(f, n) { f(n) }
    fn inside(n) { apply(double, n) + apply(N.double, 1) }
}
test "values" {
    let f = N.double
    assertEqual((N.inside(3), f(4), N.apply(N.double, 5)), (8, 8, 10))
}`,
            mode,
        );
    });

    it('refers ahead in both directions across the edge of the block', () => {
        passes(
            `fn before(n) { N.first(n) }
impl N {
    fn first(n) { after(${again}) + second(n) }
    fn second(n) { n }
}
type N := Int
fn after(n) { n * 10 }
test "forward" { assertEqual(before(2), 22) }`,
            mode,
        );
    });

    it('checks a recursion group of a member and a top-level function', () => {
        const source = `type N := Int
impl N {
    fn even(n) { if ${again} == 0 then true else odd(n - 1) }
}
fn odd(n) { if ${again} == 0 then false else N.even(n - 1) }
test "parity" { assertEqual((N.even(10), odd(7)), (true, true)) }`;
        // In dual mode a parameter is shared, and arithmetic reads it.
        passes(source, mode);
        const group = prepare(source).functionGroups.map((g) => g.map((f) => f.name));
        expect(group).toEqual([['N.even', 'odd']]);
    });

    it('calls a member in lens position', () => {
        passes(
            `type C := Int
impl C {
    fn first(~(a, b)) ~a
    fn again(~p) ~first(~p)
    fn inc(~x) { x := !x + 1 }
    fn bump(~p) { inc(~C.first(~p)) }
}
fn both(~x, n) { x := !x + n }
test "before an assignment" {
    let ${mut}c = (1, 2)
    C.first(~c) := 5
    assertEqual(c, (5, 2))
}
test "as an argument" {
    let ${mut}c = (1, 2)
    both(~C.first(~c), 10)
    C.inc(~C.again(~c))
    C.bump(~c)
    assertEqual(c, (13, 2))
}
test "as a lens that is bound" {
    let ${mut}c = (1, 2)
    {
        let f = ~C.first(~c)
        f := 7
    }
    assertEqual(c, (7, 2))
}
test "in parentheses" {
    let ${mut}c = (1, 2)
    C.inc(~(C.first(~c)))
    assertEqual(c, (2, 2))
}`,
            mode,
        );
    });

    it('lets a member take the name of a builtin, inside the block only', () => {
        passes(
            `type Stack := Vector(Int)
impl Stack {
    fn size(n) { n + 100 }
    fn print(n) { size(n) + 1 }
    fn both(n) { print(n) }
}
test "builtins" {
    let ${mut}v = [:1, 2:]
    print("outside")
    assertEqual((size(~v), Stack.size(1), Stack.both(1)), (2, 101, 102))
}`,
            mode,
        );
    });

    it('still copies with `!` where a member is named dup', () => {
        passes(
            `type D := Int
impl D {
    fn dup(n) { n + 1000 }
    fn copies(${mut}v) {
        let w = !v
        let ${mut}r = {a: [:1:]}
        let s = !r.a
        (w, v, s, r)
    }
    fn written(n) { dup(n) }
}
test "copy" {
    assertEqual(D.copies([:3:]), ([:3:], [:3:], [:1:], {a: [:1:]}))
    assertEqual(D.written(1), 1001)
}`,
            mode,
        );
    });

    it('attaches a signature inside the block', () => {
        const source = `type N := Int
impl N {
    one :: (Float) => Float
    fn one(n) { n }
}
test "float" { assertEqual(N.one(1), 1.0) }`;
        passes(source, mode);
        expect(codes(source.replace('N.one(1)', 'N.one("a")'), mode)).toEqual(['type-mismatch']);
    });

    it('allows `impl` as a name', () => {
        passes('fn impl(x) { x }\ntest "t" { assertEqual(impl(1), 1) }', mode);
    });

    it('accepts an empty impl', () => {
        expect(codes('type N := Int\nimpl N {}', mode)).toEqual([]);
        expect(codes('type N := Int\nimpl N {\n}', mode)).toEqual([]);
    });
});

describe('resolving names inside an impl', () => {
    /** One of each kind of binder, and each place a name is written. */
    // Where `a` is bound, nothing else uses it, so that rewriting it there would show.
    const bodies: Record<string, string> = {
        'nothing bound': '(a, b)',
        'a parameter': 'fn (a) (a, b)',
        'a destructured parameter': 'fn ((a, c)) (a, b, c)',
        'a lens parameter': 'fn (~a) { a := b }',
        'a let': '{ let a = b\n (a, b) }',
        'the value of a let': '{ let a = a\n a }',
        'a let mut': '{ let mut a = b\n a }',
        'a destructuring let': '{ let {a, f: c} = b\n (a, c) }',
        'a let that ends': '({ let a = 1\n a }, a)',
        'a match arm': 'match b { Some(a) -> a; None -> b }',
        'a mut match arm': 'match b { mut Some(a) -> a; _ -> b }',
        'the rest of a match': 'match b { A -> b; ...a -> a }',
        'a catch arm': 'try b catch { E(a) -> a; F(c) -> c }',
        'beside a catch arm': 'try a catch { E(a) -> a }',
        'a lens statement': 'fn () ~{lens a <- b(~b)\n a}',
        'an as lens': 'fn () ~{lens a <- b\n a}',
        'a lens block': 'fn () ~{let a = b\n a}',
        'a lens match': 'fn () ~{match ~b { a -> a; _ -> b }}',
        'a named local function': '{ fn a(x) { x }\n a(b) }',
        'a local function that names itself': '{ fn a(x) { a(x) }\n a(b) }',
        'a named function value': '(fn a() { a() }, b)',
        'a bound lens': '{ let a = ~b\n a := b }',
        'an assignment': 'a := b',
        'a field assignment': 'a.f[b] := 1',
        'lens arguments': 'a(~b, ~(a, b), ~b.f[a])',
        'a lens call': 'fn () ~a(~b)',
        interpolation: '"x ${a} y ${b(a)} z"',
        'interpolation under a binder': '{ let a = 1\n "${a} ${b}" }',
        containers: '[a, b, ...a]',
        'a vector and an index': '[:a:][b]',
        records: '({f: a}, {...b, f = a}, {x: 1, ...a}, b.f)',
        'field names': '({a: b}, {...b, a = b}, {...b, -a}, b.a)',
        constructors: 'Some((a, T.(b)))',
        injection: '{ inject a = b\n (#a, b) }',
        'a throw': 'throw E(a)',
        conditions: 'if a then not b else a && b || -a',
        'a block': '{ a\n b }',
    };
    const members = ['P.a', 'P.b'];
    const functionNamed = (source: string, name: string) =>
        [...prepare(source).functions.values()].find((f) => f.name === name)!.item;

    it.each(Object.entries(bodies))('agrees with captureUses under %s', (_, body) => {
        const probe = `fn probe() {\n ${body}\n }`;
        const [written] = items(probe) as [Linear];
        const { values, lenses } = captureUses(written, new Set());
        const expected = (set: Set<string>) =>
            [...set].filter((name) => name === 'a' || name === 'b').sort();
        const source = `type P := Int\nimpl P {\n fn a() 1\n fn b() 2\n ${probe}\n }`;
        const found = captureUses(functionNamed(source, 'P.probe'), new Set());
        const rewritten = (set: Set<string>) =>
            [...set]
                .filter((name) => members.includes(name))
                .map((name) => name.slice(2))
                .sort();
        expect([rewritten(found.values), rewritten(found.lenses)]).toEqual([
            expected(values),
            expected(lenses),
        ]);
        // Nothing that was captured under a plain name is left under it.
        expect([...found.values, ...found.lenses].filter((n) => n === 'a' || n === 'b')).toEqual(
            [],
        );
    });

    it('leaves the parsed items alone', () => {
        const parsed = items(
            'type P := Int\nimpl P {\n a :: () => Int\n fn a() { P.b() + b() }\n fn b() 1\n }',
        );
        const before = JSON.stringify(parsed);
        const prepared = prepareFile(parsed);
        expect(JSON.stringify(parsed)).toBe(before);
        expect([...prepared.functions.values()].map((f) => f.name)).toEqual(['P.a', 'P.b']);
        expect(prepared.items.map((i) => [i.index, i.item.type])).toEqual([
            [0, 'nominal'],
            [1, 'decl'],
            [2, 'fn'],
            [3, 'fn'],
        ]);
    });

    it('rewrites `T.name` with no impl in sight, but not a field of a qualified case', () => {
        expect(only('Nope.x').code).toBe('unknown-member');
        expect(only('type C := [Red]\n C.Red.x').code).toBe('field-target');
    });

    it('does not resolve plain member names outside the block', () => {
        const found = only('type P := Int\nimpl P { fn add(a) a }\nfn f() { add(1) }');
        expect(found.code).toBe('unbound-name');
        expect(found.message).toContain('`add` is a member of `P`; write `P.add`');
    });

    it('names every type that has a member of an unbound name', () => {
        const found = only(
            `type P := Int
type Q := Int
fn f() { add(1) }
impl P { fn add(a) a }
impl Q { fn add(a) a }`,
        );
        expect(found.message).toContain(
            '`add` is a member of `P` and `Q`; write `P.add` or `Q.add`',
        );
    });
});

describe('unknown members', () => {
    const point = 'type Point := Int\nimpl Point { fn add(a) a }\n';

    it('suggests a member of the type', () => {
        const found = only(`fn f() { Point.ad(1) }\n${point}`);
        expect(found.code).toBe('unknown-member');
        expect(found.message).toContain('`Point` has no member `ad`');
        expect(found.message).toContain('Did you mean Point.add?');
    });

    it('says when there is no such type', () => {
        const found = only(`${point}fn f() { Pont.add(1) }`);
        expect(found.code).toBe('unknown-member');
        expect(found.message).toContain('There is no type `Pont`');
    });

    it('is reported for a type with no impl, a builtin and in lens position', () => {
        expect(only('type T := Int\n T.x').message).toContain('`T` has no member `x`');
        expect(only('Int.x').message).toContain('`Int` has no member `x`');
        expect(codes('fn g(~x) ()\ntype T := Int\nfn f() { g(~T.x) }')).toEqual(['unknown-member']);
        expect(codes('type T := Int\nfn f() { T.x(~f) := 1 }')).toEqual(['unknown-member']);
    });

    it('says nothing about the members of a type that failed', () => {
        expect(codes('type T := Nope\nimpl T { fn zero() 0 }\nfn f() { T.zero() }')).toEqual([
            'unknown-type',
        ]);
    });
});

describe('signatures', () => {
    it('does not attach one at the end of a block to what follows the block', () => {
        const source = `type N := Int
impl N {
    fn one() 1
    two :: () => Float
}
fn two() { 2 }
test "t" { assertEqual(two(), 2) }`;
        const found = only(source);
        expect(found.code).toBe('orphan-declaration');
        expect(source.slice(found.primary!.span.start)).toStartWith('two ::');
        expect(fileCode(source)).toBe('orphan-declaration');
    });

    it('orphans one before an impl, which attaches to nothing after it', () => {
        const source = `type N := Int
f :: () => String
impl N { fn one() 1 }
fn f() { 2 }`;
        const found = only(source);
        expect(found.code).toBe('orphan-declaration');
        expect(source.slice(found.primary!.span.start)).toStartWith('f ::');
        expect(fileCode(source)).toBe('orphan-declaration');
        // Across a type, and with another signature before it.
        expect(
            codes(
                'f :: () => String\ng :: () => String\ntype M := Int\nimpl M { fn one() 1 }\nfn g() 2',
            ),
        ).toEqual(['orphan-declaration']);
    });

    it('orphans one that a signature or a refused item follows inside a block', () => {
        expect(
            codes('type N := Int\nimpl N {\n a :: () => Int\n b :: () => Int\n fn b() 1\n }'),
        ).toEqual(['orphan-declaration']);
        // The refused item is the one mistake.
        expect(codes('type N := Int\nimpl N {\n a :: () => Int\n 1\n }')).toEqual(['impl-item']);
    });

    it('requires a signature in a block to name the function after it', () => {
        const found = only('type N := Int\nimpl N {\n a :: () => Int\n fn b() 1\n }\nN.b()');
        expect(found.code).toBe('declaration-name');
    });

    it('keeps the recovery of a signature that holds', () => {
        expect(
            codes(
                'type N := Int\nimpl N {\n a :: () => Int\n fn a() { "s" }\n }\nfn f() { N.a() + 1 }',
            ),
        ).toEqual(['type-mismatch']);
    });
});

describe('structural diagnostics', () => {
    /** Uses of the members, which a refusal must not add errors for. */
    const uses = (type: string) =>
        `fn user() { ${type}.member(1) + ${type}.other() }\ntest "t" { user() }\n${type}.member(2)\n`;
    const block = (type: string) =>
        `impl ${type} {\n fn member(n) { other() + n }\n fn other() 1\n }\n`;

    it.each([
        ['a builtin', 'Int', 'built-in type'],
        ['a type of the prelude', 'List', 'prelude'],
        ['an unknown name', 'Nope', 'No type `Nope` is declared'],
    ])('refuses an impl for %s, and nothing that uses it', (_, type, said) => {
        const source = block(type) + uses(type);
        const found = only(source);
        expect(found.code).toBe('impl-without-type');
        expect(found.message).toContain(said);
        expect(fileCode(source)).toBe('impl-without-type');
    });

    it('suggests a similar type', () => {
        expect(only('type Point := Int\nimpl Pont {}').message).toContain('Did you mean Point?');
    });

    it('refuses an impl of an alias', () => {
        const source = `type N = Int\n${block('N')}${uses('N')}`;
        const found = only(source);
        expect(found.code).toBe('impl-alias');
        expect(found.help.join(' ')).toContain(':=');
        expect(marked(source)).toEqual([2, '1: the alias is declared here']);
        expect(fileCode(source)).toBe('impl-alias');
    });

    it('refuses a second impl, and points at both', () => {
        const source = `type N := Int
impl N { fn member(n) { n } }
impl N {
    fn member(n) { n + 1 }
    fn other() { missing }
}
fn user() { N.member(1) + N.other() }`;
        expect(marked(source)).toEqual([3, '2: the first one is here']);
        expect(only(source).code).toBe('duplicate-impl');
        expect(fileCode(source)).toBe('duplicate-impl');
    });

    it('still checks the first impl when a second repeats its members', () => {
        expect(
            codes('type N := Int\nimpl N { fn member() { nope } }\nimpl N { fn member() { 1 } }'),
        ).toEqual(['unbound-name', 'duplicate-impl']);
    });

    it.each([
        ['an expression', '1 + 1'],
        ['an unnamed function', 'fn (x) x'],
        ['a type, for now', 'type Q := Int'],
        ['an impl, for now', 'impl Q { fn deep() 1 }'],
    ])('refuses %s in an impl, and checks the rest', (_, item) => {
        const source = `type N := Int\nimpl N {\n ${item}\n fn member() { 1 }\n }\nN.member()`;
        const found = only(source);
        expect(found.code).toBe('impl-item');
        expect(found.primary).toBeDefined();
        expect(fileCode(source)).toBe('impl-item');
    });

    it('says nothing more about the uses of a refused nested type or impl', () => {
        expect(
            codes(
                `type N := Int
impl N {
    type Q := [Z(Int)]
    impl Q { fn deep() 1 }
    fn member(q: Q) { q }
}
fn user() { N.member(Q.Z(1)) }`,
            ),
        ).toEqual(['impl-item', 'impl-item']);
    });

    it('does not take a test in an impl', () => {
        expect(codes('type N := Int\nimpl N {\n test "t" { () }\n }')).toEqual(['syntax']);
    });

    it('refuses a member with the name of a top-level definition, and points at both', () => {
        const source = `type N := Int
impl N {
    fn inside(n) { n + "not checked" }
    fn user() { inside(1) }
}
fn inside(low) { low }
fn outer() { N.inside(1) + N.user() + inside(2) }`;
        expect(only(source).code).toBe('member-shadows');
        expect(marked(source)).toEqual([3, '6: the top-level one is here']);
        expect(fileCode(source)).toBe('member-shadows');
    });

    it('lets a member take a name the prelude or an environment has', () => {
        expect(codes('type N := Int\nimpl N { fn print(n) n\n fn dup(n) n }')).toEqual([]);
    });

    it('lets different types have members of one name', () => {
        passes(
            `type P := Int
type Q := Int
impl P { fn name() "p" }
impl Q { fn name() "q" }
test "t" { assertEqual((P.name(), Q.name()), ("p", "q")) }`,
            'pure',
        );
    });

    it('refuses two members of one name', () => {
        const found = only('type N := Int\nimpl N {\n fn a() 1\n fn a() 2\n }\nN.a()');
        expect(found.code).toBe('duplicate-definition');
        expect(found.message).toContain('N.a');
    });

    it('reports each independent refusal, in the order of the source', () => {
        expect(codes('impl A {}\nfn f() { nope }\nimpl B { 1 }')).toEqual([
            'impl-without-type',
            'unbound-name',
            'impl-without-type',
        ]);
    });
});

describe('rejects blocks with impls', () => {
    const reports = (source: string) => outcomes(source);
    /** The outcome of the first block, which is on line 1. */
    const block = (code: string, body: string, rest = '') =>
        reports(`rejects "${code}" {\n${body}\n}\n${rest}`)[0]!.split(': ')[1];

    it('takes an impl with its own type as the last item', () => {
        expect(block('type-mismatch', 'type T := Int\nimpl T { fn bad() { 1 + "a" } }')).toBe('ok');
        // Written before its type, the impl is an earlier item.
        expect(block('type-mismatch', 'impl T { fn bad() { 1 + "a" } }\ntype T := Int')).toBe(
            'early-rejection',
        );
    });

    it('lets any recursion group of the last impl be refused, not only the last member', () => {
        const body = 'type T := Int\nimpl T {\n fn bad() { 1 + "a" }\n fn fine() { 1 }\n }';
        expect(block('type-mismatch', body)).toBe('ok');
        // A group made with an earlier top-level function.
        expect(
            block(
                'type-mismatch',
                `type T := Int
fn out(n) {
    let _ = 1 + "a"
    T.back(n)
}
impl T {
    fn back(n) { out(n) }
    fn fine() { 1 }
}`,
            ),
        ).toBe('ok');
        // The members need an earlier function, which needs one of them.
        expect(
            block(
                'type-mismatch',
                `type T := Int
fn between() { T.low() + 1 }
impl T {
    fn low() { 1 }
    fn high() { between() + "a" }
}`,
            ),
        ).toBe('ok');
        expect(
            block(
                'type-mismatch',
                `type T := Int
fn between() { T.low() + "a" }
impl T {
    fn low() { 1 }
    fn high() { between() }
}`,
            ),
        ).toBe('early-rejection');
    });

    it('checks what does not need the last impl first, and what does need it last', () => {
        const impl = 'impl T { fn bad() { 1 + "a" } }';
        expect(block('type-mismatch', `type T := Int\nfn other() { nope }\n${impl}`)).toBe(
            'early-rejection',
        );
        expect(block('type-mismatch', `type T := Int\nfn uses() { T.bad() }\n${impl}`)).toBe('ok');
        expect(
            block(
                'type-mismatch',
                'type T := Int\nfn uses() { T.one() + "a" }\nimpl T { fn one() 1 }',
            ),
        ).toBe('early-rejection');
        expect(block('type-mismatch', 'type T := Int\nimpl T { fn one() 1 }')).toBe('accepted');
        expect(block('type-mismatch', 'type T := Int\nimpl T {}')).toBe('accepted');
    });

    it.each([
        ['impl-item', 'type T := Int\nimpl T {\n 1\n fn a() 1\n }'],
        ['member-shadows', 'type T := Int\nfn a() 1\nimpl T { fn a() 2 }'],
        ['orphan-declaration', 'type T := Int\nimpl T {\n a :: () => Int\n }'],
        ['orphan-declaration', 'type T := Int\na :: () => Int\nimpl T {}'],
        ['impl-alias', 'type T = Int\nimpl T { fn a() 1 }'],
        ['duplicate-impl', 'type T := Int\nimpl T {}\nimpl T { fn a() 1 }'],
        ['impl-without-type', 'impl Nope { fn a() 1 }'],
        ['impl-without-type', 'fn uses() { Nope.a() }\nimpl Nope { fn a() 1 }'],
        ['duplicate-definition', 'type T := Int\nimpl T {\n fn a() 1\n fn a() 2\n }'],
        ['unknown-member', 'type T := Int\nimpl T { fn a() { T.b() } }'],
    ])('can expect the rules of the last impl: %s', (code, body) => {
        expect(block(code, body)).toBe('ok');
    });

    it.each([
        ['impl-item', 'type T := Int\nimpl T { 1 }\n{ 1 + "a" }'],
        ['member-shadows', 'type T := Int\nfn a() 1\nimpl T { fn a() 2 }\n{ 1 + "a" }'],
        ['orphan-declaration', 'type T := Int\nimpl T {\n a :: () => Int\n }\n{ 1 }'],
        ['orphan-declaration', 'type T := Int\na :: () => Int\nimpl T {}\n{ 1 }'],
        ['impl-without-type', 'impl Nope {}\n{ 1 }'],
        ['type-mismatch', 'type T := Int\nimpl T { fn bad() { 1 + "a" } }\nfn last() 1'],
    ])('refuses an earlier impl as early, even with the code %s', (code, body) => {
        expect(block(code, body)).toBe('early-rejection');
    });

    it('uses an earlier impl of its own', () => {
        expect(
            block(
                'type-mismatch',
                'type T := Int\nimpl T { fn one() 1 }\nfn bad() { T.one() + "a" }',
            ),
        ).toBe('ok');
    });

    it('cannot add an impl to a type of the file', () => {
        const file = 'type T := Int\nimpl T { fn one() 1 }';
        expect(block('impl-without-type', 'impl T { fn two() 2 }', file)).toBe('ok');
        const [report] = runTests(`${file}\nrejects "type-mismatch" {\n impl T {}\n }`);
        expect(report!.failure!.message).toContain('outer scope');
        expect(formatReports([report!], 'f.lm')).toContain('impl-without-type');
    });

    it('uses members of the file, in a block and in a test', () => {
        const file = `type T := Int
impl T { fn one() 1 }`;
        expect(block('type-mismatch', '{ T.one() + "a" }', file)).toBe('ok');
        expect(block('unknown-member', '{ T.on() }', file)).toBe('ok');
        const [report] = runTests(
            `${file}\nrejects "unbound-name" "write \`T.one\`" { { one() } }`,
        );
        expect(report!.failure).toBeUndefined();
        expect(reports(`${file}\ntest "t" { assertEqual(T.one(), 1) }`)).toEqual(['t: ok']);
    });

    it('refuses a member with the name of a file definition that it sees', () => {
        // Below the block too, since the block declares no top-level `helper` of its own.
        expect(
            block('member-shadows', 'type U := Int\nimpl U { fn helper() 1 }', 'fn helper() 2'),
        ).toBe('ok');
        expect(
            reports(
                'fn helper() 2\nrejects "member-shadows" {\n type U := Int\n impl U { fn helper() 1 }\n }',
            ),
        ).toEqual(['rejects member-shadows (line 2): ok']);
    });

    it('does not see the file definitions it hides, or the members that need them', () => {
        // The block's own type hides the one written after it, with every member it has.
        const later = 'type T := String\nimpl T {\n fn one() 1\n fn two() 2\n }';
        expect(
            block('type-mismatch', 'type T := Int\nimpl T { fn one() { 1 + "a" } }', later),
        ).toBe('ok');
        expect(block('unknown-member', 'type T := Int\n{ T.two() }', later)).toBe('ok');
        // A hidden function takes the members that refer to it.
        const uses = 'type U := Int\nimpl U { fn via() { helper() } }\nfn helper() 2';
        expect(block('unknown-member', 'fn helper() 3\n{ U.via() }', uses)).toBe('ok');
        // And it is no longer a name that a member of the block may not take.
        expect(
            block(
                'type-mismatch',
                'type V := Int\nimpl V { fn helper() 1 }\nfn helper() 3\n{ 1 + "a" }',
                'fn helper() 2',
            ),
        ).toBe('early-rejection');
        expect(
            block(
                'type-mismatch',
                'fn only() 1\ntype V := Int\nimpl V { fn bad() { only() + "a" } }',
                'fn helper() 2',
            ),
        ).toBe('ok');
    });

    it('keeps its members to itself', () => {
        expect(codes('rejects "x" { type T := Int\n impl T { fn one() 1 } }\n{ T.one() }')).toEqual(
            ['unknown-member'],
        );
    });
});

describe('the grammar', () => {
    const body = (source: string) =>
        JSON.stringify(items(source), (k, v) => (k === 'loc' || k === 'end' ? undefined : v));

    it('reads a capitalized call in lens position as a constructor, as before', () => {
        expect(body('fn f(~x) { C.Red(x) := 1 }')).toContain('"type":"constructor","name":"Red"');
    });

    it('reads a member call before `:=` as an assignment to a lens', () => {
        expect(body('fn f(~c) { C.first(~c) := 1 }')).toContain('"type":"assign"');
    });

    it('reads a member call with no arguments in lens position', () => {
        expect(body('fn f() ~C.make()')).toContain('"type":"apply"');
    });
});
