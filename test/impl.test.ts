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
    ])('refuses %s in an impl, and checks the rest', (_, item) => {
        const source = `type N := Int\nimpl N {\n ${item}\n fn member() { 1 }\n }\nN.member()`;
        const found = only(source);
        expect(found.code).toBe('impl-item');
        expect(found.primary).toBeDefined();
        expect(fileCode(source)).toBe('impl-item');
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

/** One of each dotted form, at depths two and three, in types, patterns and expressions. */
const nested = `type G := Int
impl G {
    type Color := [Red, Rgb(Int, Int)]
    type Id := Int
    type Pairs := (Int, Int)
    type Point := {x: Int}

    type R := Int

    impl R {
        type S := [Empty, Full(Int)]
        type Key := Int
        type Duo := (Int, Int)
        type Info := {n: Int}
    }
}
`;

describe.each([...modes])('nested types in %s mode', (mode) => {
    /** What a binding or parameter that is borrowed is declared with. */
    const mut = mode === 'dual' ? 'mut ' : '';

    it('builds and matches their cases at depths two and three', () => {
        passes(
            `${nested}
colour :: (G.Color) => Int
fn colour(c) {
    match c {
        G.Color.Red -> 0
        G.Color.Rgb(a, b) -> a + b
    }
}
full :: (G.R.S) => Int
fn full(s) {
    match s {
        G.R.S.Empty -> 0
        G.R.S.Full(n) -> n
    }
}
test "cases" {
    assertEqual((colour(G.Color.Red), colour(G.Color.Rgb(1, 2))), (0, 3))
    assertEqual((full(G.R.S.Empty), full(G.R.S.Full(4))), (0, 4))
}`,
            mode,
        );
    });

    it('builds and takes apart wrappers at depths two and three', () => {
        passes(
            `${nested}
fn id(i: G.Id) {
    let G.Id.(n) = i
    n
}
fn key(k: G.R.Key) {
    match k { G.R.Key.(n) -> n }
}
fn pair(p: G.Pairs) {
    let G.Pairs.(a, b) = p
    a + b
}
fn deepPair(p: G.R.Duo) {
    let G.R.Duo.(a, b) = p
    a + b
}
fn x(p: G.Point) {
    let G.Point.{x} = p
    x
}
fn n(i) {
    match i { G.R.Info.{n} -> n }
}
fn r(v: G.R) {
    let G.R.(m) = v
    m
}
test "wrappers" {
    assertEqual((id(G.Id.(1)), key(G.R.Key.(2)), r(G.R.(3))), (1, 2, 3))
    assertEqual((pair(G.Pairs.(1, 2)), deepPair(G.R.Duo.(3, 4))), (3, 7))
    assertEqual((x(G.Point.{x: 5}), n(G.R.Info.{n: 6})), (5, 6))
    let more = 1
    assertEqual(G.Point.{x: more}, G.Point.{x: 1})
}`,
            mode,
        );
    });

    it('wraps the unit value of a nested type', () => {
        passes(
            `type G := Int
impl G {
    type R := Int
    impl R {
        type Nothing := ()
        fn none() Nothing.()
    }
}
fn take(n: G.R.Nothing) {
    let G.R.Nothing.() = n
    1
}
test "unit" { assertEqual((take(G.R.Nothing.()), take(G.R.none())), (1, 1)) }`,
            mode,
        );
    });

    it('writes constructors of lenses and member calls in lens position', () => {
        passes(
            `type G := Int
impl G {
    type R := [One(Int)]
    impl R {
        type S := [Only(Int)]
        type Key := Int
        fn first(~(a, b)) ~a
        impl S {
            fn second(~(a, b)) ~b
        }
    }
    fn one(~a) ~R.One(a)
    fn only(~a) ~R.S.Only(a)
    fn key(~a) ~R.Key.(a)
}
fn topOne(~a) ~G.R.One(a)
fn topOnly(~a) ~G.R.S.Only(a)
fn topKey(~a) ~G.R.Key.(a)
fn both(~x, n) { x := !x + n }
test "constructor lenses" {
    let ${mut}a = 1
    let ${mut}b = 1
    let ${mut}c = 1
    let ${mut}d = 1
    let ${mut}e = 1
    let ${mut}f = 1
    topOne(~a) := G.R.One(2)
    G.one(~b) := G.R.One(3)
    topOnly(~c) := G.R.S.Only(4)
    G.only(~d) := G.R.S.Only(5)
    topKey(~e) := G.R.Key.(6)
    G.key(~f) := G.R.Key.(7)
    assertEqual((a, b, c, d, e, f), (2, 3, 4, 5, 6, 7))
}
test "member calls" {
    let ${mut}c = (1, 2)
    G.R.first(~c) := 5
    G.R.S.second(~c) := 6
    both(~G.R.first(~c), 10)
    both(~G.R.S.second(~c), 20)
    {
        let f = ~G.R.S.second(~c)
        f := !f + 1
    }
    assertEqual(c, (15, 27))
}`,
            mode,
        );
    });

    it('checks each lens form of a nested type', () => {
        const source = `type G := Int
impl G {
    type Box(a) := [Boxed(a)]
    type R := [One(Int)]

    box :: (a/b) => Box(a)/Box(b)
    fn box(~a) ~Box.Boxed(a)
    one :: (~Int) => ~R
    fn one(~a) ~R.One(a)
    bump :: (~R) => ()
    fn bump(~r) {
        r := R.One(9)
        ()
    }
}
fixed :: (~Int, ~Int) => =Option(G.R)
fn fixed(~a, ~b) ~Some(G.R.One(a))
applied :: (~G.Box(Int)) => ()
fn applied(~b) {
    b := G.Box.Boxed(8)
    ()
}
test "lenses" {
    let ${mut}a = 1
    let ${mut}b = 1
    let ${mut}r = G.R.One(0)
    let ${mut}c = G.Box.Boxed(0)
    G.box(~a) := G.Box.Boxed(2)
    G.one(~b) := G.R.One(3)
    G.bump(~r)
    applied(~c)
    assertEqual((a, b, r, c), (2, 3, G.R.One(9), G.Box.Boxed(8)))
}`;
        passes(source, mode);
    });

    it('uses applied and parameterized nested types', () => {
        passes(
            `type G := Int
impl G {
    type Box(a) := [Boxed(a)]
    type Two(a) = (Box(a), Box(a))
    type Item := Int

    impl Box {
        get :: (Box(a)) => a
        fn get(b) {
            match b { Box.Boxed(v) -> v }
        }
        type Tag(a, b) := {value: a, tag: b}
        impl Tag {
            value :: (Tag(Item, b)) => Int
            fn value(t) {
                let Tag.{value: Item.(n)} = t
                n
            }
        }
    }

    sum :: (Two(Int)) => Int
    fn sum(two) {
        let (a, b) = two
        Box.get(a) + Box.get(b)
    }
}
make :: (a) => G.Box(a)
fn make(a) { G.Box.Boxed(a) }
nest :: (G.Box(G.Box(G.Item))) => G.Item
fn nest(b) { G.Box.get(G.Box.get(b)) }
listed :: ({f: G.Box(Int)}, [Some(G.Box(Int)), None]) => Int
fn listed(r, o) {
    let {f} = r
    G.Box.get(f)
}
held :: (G.Box.Tag(G.Item, G.Box(String))) => Int
fn held(t) { G.Box.Tag.value(t) }
test "applied" {
    let G.Item.(n) = nest(make(make(G.Item.(3))))
    assertEqual(n, 3)
    assertEqual(G.sum((make(1), make(2))), 3)
    assertEqual(listed({f: make(4)}, None), 4)
    assertEqual(held(G.Box.Tag.{value: G.Item.(5), tag: make("t")}), 5)
}`,
            mode,
        );
    });

    it('sees plain type names from inner and sibling blocks', () => {
        passes(
            `type G := Int
impl G {
    fn helper() 100

    impl B {
        fn useA() A.make()
        fn first(b: B) {
            let B.(a, _) = b
            A.get(a)
        }
        fn pair() { B.((A.make(), helper())) }
        fn local() {
            let f = fn (a: A) A.get(a)
            f(A.make())
        }
        impl Deep {
            fn up(c: Color) { match c { Color.On -> A.get(A.make()) + helper() } }
        }
        type Deep := Int
    }

    impl A {
        fn make() A.(1)
        get :: (A) => Int
        fn get(a) {
            match a { A.(n) -> n }
        }
        fn colour() Color.On
        fn pair() B.pair()
    }

    type A := Int
    type B := (A, Int)
    type Color := [On]
}
test "plain names" {
    assertEqual((G.B.first(G.B.pair()), G.B.local()), (1, 1))
}`,
            mode,
        );
    });

    it('lets sibling blocks repeat names', () => {
        passes(
            `type G := Int
impl G {
    type A := Int
    type B := Int
    impl A {
        type In := Int
        fn name() "a"
        fn mine() { let In.(n) = In.(1)
            (name(), n) }
    }
    impl B {
        type In := String
        fn name() "b"
        fn mine() { let In.(n) = In.("s")
            (name(), n) }
    }
}
test "siblings" { assertEqual((G.A.mine(), G.B.mine()), (("a", 1), ("b", "s"))) }`,
            mode,
        );
    });

    it('checks nested types that recur with each other and with their parent', () => {
        const source = `type Tree := [Leaf, Node(Tree.Info, Tree, Tree)]
impl Tree {
    type Info := [Value(Int), Sub(Tree)]
    type Even := [End, Next(Odd)]
    type Odd := [Step(Even)]

    total :: (Tree) => Int
    fn total(t) {
        match t {
            Tree.Leaf -> 0
            Tree.Node(i, a, b) -> Info.weigh(i) + total(a) + total(b)
        }
    }
    impl Info {
        fn weigh(i) {
            match i {
                Info.Value(n) -> n
                Info.Sub(t) -> Tree.total(t)
            }
        }
    }
    impl Even {
        count :: (Even) => Int
        fn count(e) {
            match e {
                Even.End -> 0
                Even.Next(Odd.Step(rest)) -> 2 + count(rest)
            }
        }
    }
}
test "recursive" {
    let inner = Tree.Node(Tree.Info.Value(2), Tree.Leaf, Tree.Leaf)
    assertEqual(Tree.total(Tree.Node(Tree.Info.Sub(inner), Tree.Leaf, Tree.Leaf)), 2)
    assertEqual(Tree.Even.count(Tree.Even.Next(Tree.Odd.Step(Tree.Even.End))), 2)
}`;
        passes(source, mode);
        const groups = prepare(source).typeGroups.map((g) => g.map((t) => t.name));
        expect(groups).toEqual([
            ['Tree', 'Tree.Info'],
            ['Tree.Even', 'Tree.Odd'],
        ]);
    });

    it('expands nested aliases', () => {
        passes(
            `type G := Int
impl G {
    type Two(a) = (a, a)
    type Ints = Two(Int)
    type Wrapped = {both: Ints}
    type Colors = [Red, Green]
    type More = [Blue, ...Colors]
    type Base = {x: Int}

    sum :: (Wrapped) => Int
    fn sum(w) {
        let {both: (a, b)} = w
        a + b
    }
}
both :: (G.Two(Int)) => Int
fn both(t) {
    let (a, b) = t
    a + b
}
pick :: ([Yellow, ...G.More]) => Int
fn pick(c) {
    match c {
        Yellow -> 0
        Blue -> 1
        Red -> 2
        Green -> 3
    }
}
wide :: ({y: Int, ...G.Base}) => Int
fn wide(r) {
    let {x, y} = r
    x + y
}
test "aliases" {
    assertEqual((G.sum({both: (1, 2)}), both((3, 4)), pick(Blue), wide({x: 1, y: 2})), (3, 7, 1, 3))
}`,
            mode,
        );
    });
});

describe('nested linear types', () => {
    const source = `type G := Int
impl G {
    type linear File := Int
    impl File {
        open :: (mut Int) => mut File
        fn open(mut n) File.(n)
        close :: (mut File) => Int
        fn close(mut h) {
            match h { mut File.(n) -> n }
        }
    }
}
`;

    it('are consumed in dual mode', () => {
        passes(`${source}test "t" { assertEqual(G.File.close(G.File.open(3)), 3) }`, 'dual');
        const dropped = errors(`${source}fn f() { let mut h = G.File.open(1)\n 2 }`, 'dual');
        expect(dropped.map((d) => d.code)).toEqual(['linear-unconsumed']);
        expect(codes(`${source}fn f() { let mut h = G.File.(1)\n !h }`, 'dual')).toEqual([
            'dup-linear',
        ]);
    });

    it('need dual mode', () => {
        expect(codes('type G := Int\nimpl G { type linear H := Int }', 'pure')).toEqual([
            'dual-only',
        ]);
    });

    it.each([
        [
            'a sibling',
            'type G := Int\nimpl G { type linear H := Int\n type Box := [Box(H)] }',
            'G.Box',
        ],
        ['the parent', 'type G := [Wrap(G.H)]\nimpl G { type linear H := Int }', 'G'],
        [
            'a nested wrapper',
            'type linear F := Int\ntype G := Int\nimpl G { type Box := F }',
            'G.Box',
        ],
    ])('must be declared linear where %s holds one', (_, source, name) => {
        const [found] = errors(source, 'dual');
        expect(found!.code).toBe('linear-field');
        expect(found!.message).toContain(`type linear ${name}\``);
    });
});

describe('errors that name a nested type', () => {
    const deep = 'type G := Int\nimpl G { type R := Int\n impl R { type S := [A, B] } }\n';

    it.each([
        [
            'unsupported-backing',
            'type G := Int\nimpl G { type R := [] }',
            '`G.R` cannot wrap the union with no cases yet',
        ],
        ['unknown-constructor', `${deep}fn f() G.R.S.C`, 'G.R.S has no case C'],
        ['wrapper-form', `${deep}fn f() G.R.One`, 'G.R wraps one value'],
        ['type-mismatch', `${deep}fn f() { G.R.S.A + 1 }`, 'G.R.S'],
        ['unknown-member', `${deep}fn f() G.R.S.missing()`, '`G.R.S` has no member `missing`'],
        ['unknown-member', `${deep}fn f() G.Q.missing()`, 'There is no type `G.Q`'],
        ['unknown-type', `${deep}f :: (G.Q) => ()\nfn f(q) ()`, 'Unknown type G.Q'],
        ['unknown-type', `${deep}fn f() G.Q.(1)`, 'Unknown type G.Q'],
        [
            'duplicate-type',
            'type G := Int\nimpl G { type R := Int\n type R := String }',
            'Type G.R already exists',
        ],
        ['type-arity', `${deep}f :: (G.R(Int)) => ()\nfn f(q) ()`, 'Type G.R expects 0 arguments'],
        [
            'recursive-alias',
            'type G := Int\nimpl G { type A = (B, Int)\n type B = List(A) }',
            'G.A -> G.B -> G.A',
        ],
        ['recursive-alias', 'type G := Int\nimpl G { type A = List(A) }', 'G.A -> G.A'],
        [
            'changing-type-recursion',
            'type W(a) := [E, M(W.N(List(a)))]\nimpl W { type N(a) := [F(W(a))] }',
            'W and W.N refer to each other',
        ],
        [
            'changing-type-recursion',
            'type G := Int\nimpl G { type T(a) := [Leaf, Node(T((a, a)))] }',
            'G.T can only mention itself',
        ],
    ])('says %s with the full name', (code, source, said) => {
        const found = only(source);
        expect(found.code).toBe(code);
        expect(found.message).toContain(said);
    });

    it('underlines the whole of a dotted name', () => {
        const source = `${deep}f :: (G.R.Q) => ()\nfn f(q) ()`;
        const { start, end } = only(source).primary!.span;
        expect(source.slice(start, end)).toBe('G.R.Q');
    });

    it('still says a field cannot be read from a case, however deep', () => {
        expect(only('type C := [Red]\n C.Red.x').code).toBe('field-target');
        expect(only(`${deep}fn f() G.R.S.A.x`).code).toBe('field-target');
        expect(only(`${deep}fn f() { G.R.S.A.x := 1 }`).code).toBe('field-target');
    });

    it('says which nested type has a member of an unbound name', () => {
        const found = only(
            'type G := Int\nimpl G { type R := Int\n impl R { fn add(a) a } }\nfn f() { add(1) }',
        );
        expect(found.message).toContain('`add` is a member of `G.R`; write `G.R.add`');
    });

    it('does not see the names of a nested block outside it', () => {
        expect(codes(`${deep}f :: (R) => ()\nfn f(q) ()`)).toEqual(['unknown-type']);
        // Nor those of an inner block from the block around it.
        expect(
            codes('type G := Int\nimpl G { type R := Int\n impl R { fn one() 1 }\n fn f() one() }'),
        ).toEqual(['unbound-name']);
        expect(
            codes(
                `type G := Int
impl G {
    type R := Int
    impl R { type S := Int }
    f :: (S) => ()
    fn f(s) ()
}`,
            ),
        ).toEqual(['unknown-type']);
    });

    it('writes a nested type in full in the backing of the type it is in', () => {
        expect(codes('type Tree := [Leaf(Info)]\nimpl Tree { type Info := Int }')).toEqual([
            'unknown-type',
        ]);
        expect(
            codes('type G := Int\nimpl G { type R := (S, Int)\n impl R { type S := Int } }'),
        ).toEqual(['unknown-type']);
    });
});

describe('a case and a nested type of one name', () => {
    it.each([
        ['a nested type after its parent', 'type T := [N, M]\nimpl T { type N := Int }'],
        ['an impl before its type', 'impl T { type N := Int }\ntype T := [N, M]'],
        ['a nested alias', 'type T := [N, M]\nimpl T { type N = Int }'],
        ['a spliced case', 'type C = [N]\ntype T := [M, ...C]\nimpl T { type N := Int }'],
        ['a type the case holds', 'type T := [N(T.N), M]\nimpl T { type N := Int }'],
        ['one recursion group', 'type T := [N(T.N), M]\nimpl T { type N := [Back(T), No] }'],
        ['depth three', 'type T := Int\nimpl T { type U := [V]\n impl U { type V := Int } }'],
    ])('refuses %s', (_, source) => {
        const found = only(source);
        expect(found.code).toBe('member-type-case');
        expect(found.message).toMatch(/case `[NV]` and a nested type `[NV]`/);
        expect(found.related).toHaveLength(1);
        expect(fileCode(source)).toBe('member-type-case');
    });

    it('says nothing more about the uses of what it refuses', () => {
        expect(
            codes('type T := [N, M]\nimpl T {\n type N := Int\n fn f() N.(1)\n }\nfn g() T.f()'),
        ).toEqual(['member-type-case']);
    });

    it('allows a case that is named like another type, or a member value', () => {
        expect(
            codes(
                `type T := [N, M]
impl T {
    type U := [N, M]
    fn n() 1
}
type V := [N, U]`,
            ),
        ).toEqual([]);
    });

    it('does not count what a structural alias holds', () => {
        expect(codes('type T := Int\nimpl T { type N = [N, M] }')).toEqual([]);
    });
});

describe('the names a nested type may have', () => {
    it.each(['Int', 'String', 'Vector', 'List', 'Option'])(
        'may not be the built-in %s, which keeps its meaning',
        (name) => {
            for (const declared of [`type ${name} := Float`, `type ${name} = Float`]) {
                const source = `type G := Int\nimpl G {\n ${declared}\n fn one() 1\n }\nG.one()`;
                const found = only(source);
                expect(found.code).toBe('type-name-case');
                expect(found.message).toContain(name);
                expect(fileCode(source)).toBe('type-name-case');
            }
        },
    );

    it('says nothing more about a built-in name that was refused, or its impl', () => {
        expect(
            codes(
                `type G := Int
impl G {
    type Int := String
    impl Int { fn zero() 0 }
    inc :: (Int) => Int
    fn inc(n) { n + 1 }
}
fn f() { G.inc(1) + G.Int.zero() }
g :: (G.Int) => ()
fn g(x) ()`,
            ),
        ).toEqual(['type-name-case']);
    });

    it('must start with a capital, not an underscore', () => {
        expect(codes('type G := Int\nimpl G { type _T = Int }')).toEqual(['type-name-case']);
    });

    it.each(['type pair = (Int, Int)', 'type pair := (Int, Int)'])(
        'must be capitalized: %s',
        (declared) => {
            const name = declared.split(' ')[1]!;
            const source = `type G := Int
impl G {
    ${declared}
    f :: (${name}) => ()
    fn f(p) ()
}
fn g() G.f((1, 2))
h :: (G.${name[0]!.toUpperCase()}) => ()
fn h(p) ()`;
            const found = errors(source);
            expect(found.map((d) => d.code)).toEqual(['type-name-case', 'unknown-type']);
        },
    );

    it('leaves a type parameter alone that has the name of a refused nested type', () => {
        expect(
            codes('type G := Int\nimpl G {\n type a = Int\n type Box(a) := [Boxed(a)]\n }'),
        ).toEqual(['type-name-case']);
    });

    it('leaves a lowercase alias at the top of a file alone', () => {
        expect(codes('type pair = (Int, Int)')).toEqual([]);
    });

    it('may not be the name of a top-level type', () => {
        const source = `type N := Int
impl N {
    type Color := Int
    fn f() Color.(1)
}
type Color := [Red]
fn g() N.f()`;
        expect(only(source).code).toBe('member-shadows');
        expect(marked(source)).toEqual([3, '6: the top-level one is here']);
        expect(fileCode(source)).toBe('member-shadows');
        expect(codes('type N := Int\nimpl N { type N = Int }')).toEqual(['member-shadows']);
    });

    it('shares no namespace with values', () => {
        expect(
            codes(
                `type N := Int
impl N {
    type R := Int
    fn r() R.(1)
    impl R { fn two() 1 }
}`,
            ),
        ).toEqual([]);
    });
});

describe('a nested member with the name of an enclosing one', () => {
    it.each([
        ['a function', 'fn f() 1\n impl R { fn f() 2 }', 3, 4],
        ['a function written after the block', 'impl R { fn f() 2 }\n fn f() 1', 4, 3],
        ['a type', 'type Q := Int\n impl R { type Q := Int }', 3, 4],
        ['the type of the block', 'impl R { type R := Int }', undefined, 3],
        [
            'a member two levels up',
            'fn f() 1\n impl R { type S := Int\n  impl S { fn f() 2 } }',
            3,
            5,
        ],
    ])('is refused for %s', (_, body, outer, inner) => {
        const source = `type N := Int\nimpl N { type R := Int\n ${body}\n }`;
        const found = only(source);
        expect(found.code).toBe('member-shadows');
        expect(found.message).toContain('would hide');
        expect(marked(source)).toEqual([inner, `${outer ?? 2}: the enclosing one is here`]);
        expect(fileCode(source)).toBe('member-shadows');
    });

    it('says nothing more about the uses of what it refuses', () => {
        expect(
            codes(
                `type N := Int
impl N {
    fn f() 1
    type Q := Int
    type R := Int
    impl R {
        fn f() "not checked"
        type Q := [Z]
        impl Q { fn deep() 1 }
        fn user(q: Q) { f() + 1 }
    }
}
fn caller() { N.R.user(N.R.Q.Z) + N.R.f() + N.R.Q.deep() }`,
            ),
        ).toEqual(['member-shadows', 'member-shadows']);
    });

    it('may have the name of a member that no enclosing block has', () => {
        expect(
            codes(
                `type N := Int
impl N {
    type A := Int
    type B := Int
    impl A { fn f() 1\n impl C { fn g() 1 }\n type C := Int }
    impl B { fn g() 1\n fn f() 2 }
}`,
            ),
        ).toEqual([]);
    });
});

describe('nested impls', () => {
    const wrap = (body: string, rest = '') =>
        `type T := Int\ntype N := Int\nimpl N {\n ${body}\n }\n${rest}`;
    const uses = (type: string) =>
        `fn user(x: N.${type}.Q) { N.${type}.member(1) + N.${type}.Q.other() }`;
    const block = (type: string) =>
        `impl ${type} {\n type Q := Int\n impl Q { fn other() 1 }\n fn member(n) n\n }`;

    it.each([
        ['T', 'impl-without-type', 'outer scope'],
        ['N', 'impl-without-type', 'outer scope'],
        ['Int', 'impl-without-type', 'built-in type'],
        ['Option', 'impl-without-type', 'prelude'],
        ['Nope', 'impl-without-type', 'No type `Nope` is declared'],
    ])('refuses an impl for %s, and nothing that uses it', (type, code, said) => {
        const source = wrap(block(type), uses(type));
        const found = only(source);
        expect(found.code).toBe(code);
        expect(found.message).toContain(said);
        expect(fileCode(source)).toBe(code);
    });

    it('refuses an impl at the top for a nested type', () => {
        const found = only(wrap('type R := Int', 'impl R { fn f() 1 }\nfn g() R.f()'));
        expect(found.code).toBe('impl-without-type');
    });

    it('says an uncle is in an outer scope', () => {
        const found = only(wrap('type A := Int\n type B := Int\n impl A { impl B { fn f() 1 } }'));
        expect(found.message).toContain('outer scope');
    });

    it('refuses an impl of a nested alias', () => {
        const source = wrap(`type A = Int\n ${block('A')}`, uses('A'));
        const found = only(source);
        expect(found.code).toBe('impl-alias');
        expect(found.message).toContain('`N.A`');
        expect(marked(source)).toEqual([5, '4: the alias is declared here']);
    });

    it('refuses a second nested impl, and keeps what the first defines', () => {
        const source = wrap(
            `type A := Int
 impl A { fn one() 1\n type Q := Int }
 impl A { fn one() 2\n type Q := String\n fn two() nope }`,
            'fn user(q: N.A.Q) { N.A.one() + N.A.two() }',
        );
        const found = only(source);
        expect(found.code).toBe('duplicate-impl');
        expect(found.message).toContain('`impl N.A`');
    });

    it('orphans a signature before a nested type or impl', () => {
        for (const item of ['type Q := Int', 'type Q := Int\n impl Q {}']) {
            const source = wrap(`f :: () => Int\n ${item}\n fn f() "s"`);
            expect(only(source).code).toBe('orphan-declaration');
            expect(fileCode(source)).toBe('orphan-declaration');
        }
        expect(codes(wrap('type Q := Int\n impl Q { f :: () => Int }\n fn f() "s"'))).toEqual([
            'orphan-declaration',
        ]);
    });

    it('does not take a test in a nested impl', () => {
        expect(codes(wrap('type R := Int\n impl R { test "t" { () } }'))).toEqual(['syntax']);
    });

    it('refuses an expression in a nested impl, and checks the rest', () => {
        expect(only(wrap('type R := Int\n impl R { 1 + 1\n fn f() 1 }', 'N.R.f()')).code).toBe(
            'impl-item',
        );
    });

    it('keeps one flat list in the order of the source', () => {
        const prepared = prepare(
            `type G := Int
impl G {
    fn a() 1
    type R := Int
    impl R {
        type S := Int
        fn b() 2
    }
    fn c() 3
}
fn d() 4`,
        );
        expect(
            prepared.items.map(({ item }) =>
                item.type === 'nominal' ? item.name.text : item.type === 'fn' ? item.name : '',
            ),
        ).toEqual(['G', 'G.a', 'G.R', 'G.R.S', 'G.R.b', 'G.c', 'd']);
        expect(prepared.sources).toEqual([0, 1, 1, 1, 1, 1, 2]);
    });

    it('leaves the parsed items alone', () => {
        const parsed = items(
            `type G := Int
impl G {
    type R := [A(R)]
    type S = (R, {x: R, ...R}, [B(R), ...R])
    f :: (R, S) => R
    fn f(R.A(r): R, s): R { match r { R.A(x) -> R.A(x) } }
}`,
        );
        const before = JSON.stringify(parsed);
        prepareFile(parsed);
        expect(JSON.stringify(parsed)).toBe(before);
    });
});

describe('rewriting plain type names', () => {
    /** Every dotted or capitalized type name in the prepared function `G.f`. */
    const written = (body: string) => {
        const prepared = prepare(`type G := Int\nimpl G {\n type R := Int\n ${body}\n }`);
        const f = [...prepared.functions.values()].find((f) => f.name === 'G.f')!;
        const found: string[] = [];
        const walk = (tree: unknown): void => {
            if (!tree || typeof tree !== 'object') return;
            const node = tree as { type?: string; text?: string; name?: unknown };
            if (node.type === 'id' && /^(G\.)?R/.test(node.text!)) found.push(node.text!);
            if (node.type === 'constructor' && typeof node.name === 'string')
                if (/^(G\.)?R/.test(node.name)) found.push(node.name);
            Object.values(tree).forEach(walk);
        };
        walk([f.item, f.declaration]);
        return [...new Set(found)].sort();
    };

    it.each([
        ['a signature', 'f :: (R, R(R), ~R, =R, R/R.T) => R\n fn f(a, b, c, d, e) a'],
        [
            'every part of a type',
            'f :: ({x: R, ...R}, [A(R), ...R], mut R) => ()\n fn f(a, b, c) ()',
        ],
        ['needs and kinds', 'f :: once (R) ={a: R, ...R, R}> R\n fn f(a) a'],
        ['a result annotation', 'fn f(): R 1'],
        ['a parameter annotation', 'fn f(x: R) x'],
        ['a parameter pattern', 'fn f(R.(x)) x'],
        ['a let', 'fn f(a) { let R.(x) = a\n x }'],
        ['a match arm', 'fn f(a) { match a { R.A -> 1; R.B(R.(x)) -> x } }'],
        ['a catch arm', 'fn f(a) { try a catch { E({x: R.(x)}) -> x } }'],
        ['a lens match', 'fn f() ~{match ~b { (R.(x), ~R.C) -> x } }'],
        ['an as lens', 'fn f() ~{lens R.(a) <- b\n a}'],
        ['a lens', 'fn f() ~(R.A(a), R.(b), R.C, R.m(~c), R.n)'],
        ['an expression', 'fn f() (R.A(1), R.(2), R.C, R.m(3), R.n, R.{x: 4}, R.T.C, R.T.m)'],
        ['a local function', 'fn f() { let g = fn (x: R): R x\n g }'],
    ])('in %s', (_, body) => {
        const found = written(body);
        expect(found.length).toBeGreaterThan(0);
        expect(found.filter((name) => !name.startsWith('G.'))).toEqual([]);
    });

    it('never rewrites a bare tag, a field name or a need', () => {
        expect(
            written('fn f(r) { inject R = r\n (R, R(1), {R: 1}, r.R, #R, [R(r)]) }').filter((n) =>
                n.startsWith('G.'),
            ),
        ).toEqual([]);
    });
});

describe('rejects blocks with nested types', () => {
    const block = (code: string, body: string, rest = '') =>
        outcomes(`rejects "${code}" {\n${body}\n}\n${rest}`)[0]!.split(': ')[1];

    it.each([
        [
            'type-mismatch',
            'type T := Int\nimpl T {\n type R := Int\n impl R { fn f() { 1 + "a" } }\n }',
        ],
        ['unsupported-backing', 'type T := Int\nimpl T { type R := [] }'],
        ['member-type-case', 'type T := [N]\nimpl T { type N := Int }'],
        ['member-shadows', 'type T := Int\nimpl T { type R := Int\n impl R { type R := Int } }'],
        ['type-name-case', 'type T := Int\nimpl T { type Int := String }'],
        ['impl-without-type', 'type T := Int\nimpl T { impl R {} }'],
        ['recursive-alias', 'type T := Int\nimpl T { type A = List(A) }'],
    ])('can expect %s of the last impl', (code, body) => {
        expect(block(code, body)).toBe('ok');
    });

    it('uses and does not repeat the nested types of the file', () => {
        const file = 'type T := Int\nimpl T { type R := Int\n impl R { fn one() 1 } }';
        expect(block('type-mismatch', 'fn bad(r: T.R) { T.R.one() + "a" }', file)).toBe('ok');
        expect(block('type-mismatch', '{ let T.R.(n) = T.R.(1)\n n + "a" }', file)).toBe('ok');
        expect(block('unknown-member', '{ T.R.two() }', file)).toBe('ok');
        const found = runTests(`${file}\nrejects "type-mismatch" { impl R {} }`);
        expect(found[0]!.failure!.message).toContain('impl-without-type');
    });

    it('hides the nested types of a type it hides, with their members', () => {
        const later = `type T := Int
impl T {
    type R := String
    impl R {
        type S := Int
        fn one() 1
    }
}
fn uses(r: T.R.S) 1`;
        const own = 'type T := Int';
        expect(
            block(
                'type-mismatch',
                `${own}\nimpl T { type R := Int\n impl R { type S := Int\n fn one() { 1 + "a" } } }`,
                later,
            ),
        ).toBe('ok');
        expect(block('unknown-type', `${own}\nfn f(r: T.R) 1`, later)).toBe('ok');
        expect(block('unknown-type', `${own}\nfn f(r: T.R.S) 1`, later)).toBe('ok');
        expect(block('unknown-member', `${own}\n{ T.R.one() }`, later)).toBe('ok');
        expect(block('unbound-name', `${own}\n{ uses(1) }`, later)).toBe('ok');
    });

    it('sees a nested type that is not hidden, and may not shadow a file type', () => {
        const file = 'type Q := Int';
        expect(block('member-shadows', 'type T := Int\nimpl T { type Q := Int }', file)).toBe('ok');
    });

    it('calls nested members in a test', () => {
        expect(
            outcomes(
                `type T := Int
impl T { type R := Int
    impl R { fn one() 1 } }
test "t" { assertEqual(T.R.one(), 1) }`,
            ),
        ).toEqual(['t: ok']);
    });
});

describe('the dotted grammar', () => {
    const strip = (v: unknown) =>
        JSON.parse(JSON.stringify(v, (k, x) => (k === 'loc' || k === 'end' ? undefined : x)));
    const first = (source: string) => strip(items(source)[0]);
    const annotation = (type: string) => first(`x :: ${type}`).ann;
    const id = (text: string) => ({ type: 'id', text });
    const applied = (name: string, ...args: object[]) => ({ type: 'constr', name: id(name), args });

    it.each(['G.R', 'G.R.S'])('reads each form of the type %s', (name) => {
        expect(annotation(name)).toEqual(id(name));
        expect(annotation(`${name}(a)`)).toEqual(applied(name, id('a')));
        expect(annotation(`~${name}`)).toEqual({ type: 'lens', left: id(name) });
        expect(annotation(`~${name}(a)`)).toEqual({ type: 'lens', left: applied(name, id('a')) });
        expect(annotation(`=${name}`)).toEqual({
            type: 'lens',
            left: id(name),
            replaceable: false,
        });
        expect(annotation(`=${name}(a)`)).toEqual({
            type: 'lens',
            left: applied(name, id('a')),
            replaceable: false,
        });
        for (const [left, l] of [
            [name, id(name)],
            [`${name}(a)`, applied(name, id('a'))],
            ['A', id('A')],
            ['A(a)', applied('A', id('a'))],
        ] as const)
            for (const [right, r] of [
                [name, id(name)],
                [`${name}(b)`, applied(name, id('b'))],
                ['B', id('B')],
                ['B(b)', applied('B', id('b'))],
                ['(Int, Int)', { type: 'tuple', items: [id('Int'), id('Int')] }],
            ] as const) {
                expect(annotation(`${left}/${right}`)).toEqual({ type: 'lens', left: l, right: r });
                expect(annotation(`${left}/=${right}`)).toEqual({
                    type: 'lens',
                    left: l,
                    right: r,
                    replaceable: false,
                });
            }
        expect(annotation(`(${name}, mut ${name}) => ${name}`)).toEqual({
            type: 'fn',
            args: [id(name), { type: 'mut', value: id(name) }],
            body: id(name),
        });
        expect(annotation(`{f: ${name}, g: ~${name}(a)}`).fields.map((f: any) => f.type)).toEqual([
            id(name),
            { type: 'lens', left: applied(name, id('a')) },
        ]);
        expect(annotation(`{f: Int, ...${name}}`).rest).toEqual(id(name));
        expect(annotation(`[A(${name}), ...${name}]`)).toMatchObject({
            cases: [{ name: 'A', args: [id(name)] }],
            rest: id(name),
        });
        expect(first(`type T := ${name}`).backing).toEqual(id(name));
        expect(first(`fn f(x: ${name}): ${name} x`)).toMatchObject({
            ann: id(name),
            args: [{ typ: id(name) }],
        });
    });

    const pattern = (source: string) => first(`fn f(a) { match a { ${source} -> 1 } }`);
    const arm = (source: string) => pattern(source).body.cases[0].pat;
    const body = (source: string) => first(`fn f() ${source}`).body;
    const lensBody = (source: string) => first(`fn f() ~${source}`).body.lens;
    /** The case `name` of the type `of`. */
    const tag = (of: string, name: string, ...args: object[]) => ({
        type: 'constructor',
        name,
        of: id(of),
        args,
    });
    const wraps = (type: string, inner: object) => ({
        type: 'constructor',
        name: type,
        of: id(type),
        wrapper: true,
        args: [inner],
    });
    const number = (n: number) => ({ type: 'number', value: n, int: String(n) });

    it.each(['G.R', 'G.H.R'])('reads each form of a constructor of %s', (type) => {
        expect(arm(`${type}.A`)).toEqual(tag(type, 'A'));
        expect(arm(`${type}.A(x)`)).toEqual(tag(type, 'A', id('x')));
        expect(arm(`${type}.A(x, y)`)).toEqual(tag(type, 'A', id('x'), id('y')));
        expect(arm(`${type}.(x)`)).toEqual(wraps(type, id('x')));
        expect(arm(`${type}.(x, y)`)).toEqual(
            wraps(type, { type: 'tuple', items: [id('x'), id('y')] }),
        );
        expect(arm(`${type}.()`)).toEqual(wraps(type, { type: 'tuple', items: [] }));
        expect(arm(`${type}.{x}`)).toMatchObject(wraps(type, { type: 'record' }));
        expect(arm(`${type}.{x, y}`)).toMatchObject(wraps(type, { type: 'record' }));
        expect(arm(`~${type}.A(x)`)).toEqual({ type: 'lens', inner: tag(type, 'A', id('x')) });

        expect(body(`${type}.A`)).toEqual(tag(type, 'A'));
        expect(body(`${type}.A(1, 2)`)).toEqual(tag(type, 'A', number(1), number(2)));
        expect(body(`${type}.(1)`)).toEqual(wraps(type, number(1)));
        expect(body(`${type}.(1, 2)`)).toEqual(
            wraps(type, { type: 'tuple', items: [number(1), number(2)] }),
        );
        expect(body(`${type}.()`)).toEqual(wraps(type, { type: 'tuple', items: [] }));
        expect(body(`${type}.{x: 1}`)).toMatchObject(wraps(type, { type: 'record' }));
        expect(body(`${type}.{x: 1, y: 2}`)).toMatchObject(wraps(type, { type: 'record' }));
        const member = (name: string) => ({
            type: 'field',
            target: tag(
                type.slice(0, type.lastIndexOf('.')),
                type.slice(type.lastIndexOf('.') + 1),
            ),
            name,
        });
        expect(body(`${type}.m`)).toEqual(member('m'));
        expect(body(`${type}.m(1)`)).toEqual({ type: 'apply', fn: member('m'), args: [number(1)] });

        expect(lensBody(`${type}.A`)).toEqual(tag(type, 'A'));
        expect(lensBody(`${type}.A(a, b)`)).toEqual(tag(type, 'A', id('a'), id('b')));
        expect(lensBody(`${type}.(a)`)).toEqual(wraps(type, id('a')));
        expect(lensBody(`${type}.(a, b)`)).toEqual(
            wraps(type, { type: 'tuple', items: [id('a'), id('b')] }),
        );
        expect(lensBody(`${type}.()`)).toEqual(wraps(type, { type: 'tuple', items: [] }));
        expect(lensBody(`${type}.x`)).toEqual(member('x'));
        expect(lensBody(`${type}.x[0]`)).toMatchObject({ type: 'index', target: member('x') });
        expect(lensBody(`${type}.m(~c)`)).toEqual({
            type: 'apply',
            fn: member('m'),
            args: [{ type: 'lens', lens: id('c') }],
        });
        expect(first(`fn g(~c) { ${type}.m(~c) := 1 }`).body).toMatchObject({
            type: 'assign',
            lens: { type: 'apply', fn: member('m') },
        });
        expect(first(`fn g(~c) h(~${type}.m(~c))`).body.args[0].lens).toMatchObject({
            type: 'apply',
            fn: member('m'),
        });
    });

    /** What these meant before there were nested types. */
    it('keeps the meaning of what already parsed', () => {
        const red = tag('Color', 'Red');
        const field = (target: object, name: string) => ({ type: 'field', target, name });
        expect(body('Color.Red')).toEqual(red);
        expect(body('Color.Red(1)')).toEqual(tag('Color', 'Red', number(1)));
        expect(body('Color.Red.x')).toEqual(field(red, 'x'));
        expect(body('Color.Red.x.y')).toEqual(field(field(red, 'x'), 'y'));
        expect(body('Color.Red.x(1)')).toEqual({
            type: 'apply',
            fn: field(red, 'x'),
            args: [number(1)],
        });
        expect(body('Color.Red(1).X')).toEqual(field(tag('Color', 'Red', number(1)), 'X'));
        expect(body('Color.Red[0]')).toEqual({ type: 'index', target: red, index: number(0) });
        expect(body('r.Color.Red')).toEqual(field(field(id('r'), 'Color'), 'Red'));
        const bare = { type: 'constructor', name: 'Color', args: [] };
        expect(body('Color.x')).toEqual(field(bare, 'x'));
        expect(body('Color.x.Red')).toEqual(field(field(bare, 'x'), 'Red'));
        expect(body('Color.(1)')).toEqual(wraps('Color', number(1)));
        expect(lensBody('Color.Red')).toEqual(red);
        expect(lensBody('Color.Red.x')).toEqual(field(red, 'x'));
        expect(lensBody('Color.Red(a)')).toEqual(tag('Color', 'Red', id('a')));
        expect(lensBody('Color.(a)')).toEqual(wraps('Color', id('a')));
        expect(arm('Color.Red')).toEqual(red);
        expect(arm('Color.Red(x)')).toEqual(tag('Color', 'Red', id('x')));
        expect(arm('Color.(x)')).toEqual(wraps('Color', id('x')));
        expect(annotation('A(a)/B')).toEqual({
            type: 'lens',
            left: applied('A', id('a')),
            right: id('B'),
        });
    });

    it.each([
        'x :: G.r',
        'x :: g.R',
        'x :: G.R.',
        'x :: G..R',
        'x :: G.R(a).S',
        'x :: G.R(a)(b)',
        'x :: G.R/',
        'x :: ~G.R/S',
        'x :: G.R S.T/',
        'fn f(a) { match a { G.R.x -> 1 } }',
        'fn f(a) { match a { G.R.A(x).B -> 1 } }',
        'fn f(a) { match a { g.R.A -> 1 } }',
        'fn f() G.R.A(1).(2)',
        'fn f() G.R.(~a)',
        'fn f() ~G.R.A(a).B',
        'fn f() ~G.R.{x: a}',
    ])('does not parse %s', (source) => {
        expect(parseSource(source).diagnostics.map((d) => d.code)).toEqual(['syntax']);
    });
});
