import { describe, expect, it } from 'bun:test';
import { backendAvailable, expectRun, normalize, type BackendName } from './backend/backends.ts';
import { canonical, difference, settled } from './cache-equivalence.ts';
import { analyzeProgram, lowerCheckedProgram, MemoryModuleHost } from './module-check.ts';
import { CompileError } from '../src/core/errors.ts';
import { ItemCache, sessionOf } from '../src/item-cache.ts';

const backends = (['reference', 'ts', 'wasm', 'native', 'go'] as const).filter(
    (name: BackendName) => !['native', 'go'].includes(name) || backendAvailable(name),
);

// Each sample maps its `Ordering` results to -1, 0 and 1, so the protocol carries plain numbers.
const head = `sign :: (Ordering) => Int
fn sign(o) {
    match o {
        Ordering.Less -> -1
        Ordering.Equal -> 0
        Ordering.Greater -> 1
    }
}
noneInt :: () => Option(Int)
fn noneInt() {
    Option.None
}
emptyInts :: () => List(Int)
fn emptyInts() {
    []
}
okInt :: (Int) => Result(Int, Bool)
fn okInt(n) {
    Result.Ok(n)
}
errBool :: (Bool) => Result(Int, Bool)
fn errBool(b) {
    Result.Err(b)
}
build :: (Int, List(Int)) => List(Int)
fn build(n, acc) {
    if n == 0 { acc } else { build(n - 1, [n, ...acc]) }
}
pick :: (a, a) => Int where [a.compare : (a, a) => Ordering]
fn pick(x, y) {
    sign(x.compare(y))
}
apply2 :: ((Int, Int) => Ordering, Int, Int) => Ordering
fn apply2(f, x, y) {
    f(x, y)
}
`;

const samples: { name: string; source: string; expected: unknown; ints?: 'exact' }[] = [
    {
        name: 'Int, U8, U32 and U64 are numeric, at the extremes too',
        // The 64-bit extremes are outside the `ts` target's default `Int` range.
        ints: 'exact',
        source: `{
    (sign(Int.compare(1, 2)), sign(Int.compare(2, 2)), sign(Int.compare(3, 2)),
     sign(Int.compare(-9223372036854775808, 9223372036854775807)),
     sign(Int.compare(9223372036854775807, -9223372036854775808)),
     sign(U8.compare(U8.fromInteger(0), U8.fromInteger(255))),
     sign(U32.compare(U32.fromInteger(-1), U32.fromInteger(0))),
     sign(U64.compare(U64.fromInteger(-1), U64.fromInteger(0))),
     sign(U64.compare(U64.fromInteger(9223372036854775807), U64.fromInteger(-9223372036854775808))))
}`,
        expected: [-1, 0, 1, -1, 1, -1, 1, 1, -1],
    },
    {
        name: 'Bool is false below true',
        source: `(sign(Bool.compare(false, true)), sign(Bool.compare(true, false)), sign(Bool.compare(true, true)), sign(Bool.compare(false, false)))`,
        expected: [-1, 1, 0, 0],
    },
    {
        name: 'Char is ordered by scalar value',
        source: `(sign(Char.compare('a', 'b')), sign(Char.compare('b', 'a')), sign(Char.compare('a', 'a')), sign(Char.compare('A', 'a')))`,
        expected: [-1, 1, 0, -1],
    },
    {
        name: 'Float orders the zeros, infinities and NaN',
        source: `{
    let nan = 0.0 / 0.0
    let negativeNan = -(0.0 / 0.0)
    let infinity = 1.0 / 0.0
    (sign(Float.compare(-0.0, 0.0)), sign(Float.compare(0.0, -0.0)), sign(Float.compare(-0.0, -0.0)),
     sign(Float.compare(0.0, 0.0)), sign(Float.compare(-infinity, -1.0)), sign(Float.compare(-1.0, -infinity)),
     sign(Float.compare(1.0, infinity)), sign(Float.compare(infinity, nan)), sign(Float.compare(nan, infinity)),
     sign(Float.compare(nan, 1.0)), sign(Float.compare(1.0, nan)), sign(Float.compare(nan, nan)),
     sign(Float.compare(nan, negativeNan)), sign(Float.compare(-infinity, nan)), sign(Float.compare(2.5, 2.5)))
}`,
        expected: [-1, 1, 0, 0, -1, 1, -1, -1, 1, 1, -1, 0, 0, -1, 0],
    },
    {
        name: 'Option orders None below Some',
        source: `(sign(Option.compare(noneInt(), Option.Some(0))), sign(Option.compare(Option.Some(1), noneInt())),
     sign(Option.compare(noneInt(), noneInt())), sign(Option.compare(Option.Some(1), Option.Some(2))),
     sign(Option.compare(Option.Some(2), Option.Some(2))))`,
        expected: [-1, 1, 0, -1, 0],
    },
    {
        name: 'Result orders Ok below Err',
        source: `(sign(Result.compare(okInt(9), errBool(false))), sign(Result.compare(errBool(false), okInt(9))),
     sign(Result.compare(okInt(1), okInt(2))), sign(Result.compare(errBool(true), errBool(false))),
     sign(Result.compare(errBool(false), errBool(false))))`,
        expected: [-1, 1, -1, 1, 0],
    },
    {
        name: 'List is lexicographic, and a proper prefix is less',
        source: `(sign(List.compare(emptyInts(), emptyInts())), sign(List.compare(emptyInts(), [1])), sign(List.compare([1], [])),
     sign(List.compare([1, 2], [1, 3])), sign(List.compare([1, 2], [1])), sign(List.compare([2], [1, 9])),
     sign(List.compare([1, 2], [1, 2])))`,
        expected: [0, -1, 1, -1, 1, 1, 0],
    },
    {
        name: 'List compares lists of a few thousand elements',
        source: `(sign(List.compare(build(2000, []), build(2000, []))),
     sign(List.compare(build(2000, []), build(1999, []))),
     sign(List.compare(build(2000, [0]), build(2000, [1]))))`,
        expected: [0, 1, -1],
    },
    {
        name: 'nested List(Option(Int))',
        source: `(sign(List.compare([Option.Some(1), noneInt()], [Option.Some(1), Option.Some(0)])),
     sign(List.compare([noneInt()], [Option.Some(-5)])),
     sign(List.compare([[Option.Some(3)]], [[Option.Some(3)]])))`,
        expected: [-1, -1, 0],
    },
    {
        name: 'Ordering.of, Ordering.reverse and Ordering values',
        source: `{
    let of = Ordering.of
    (sign(Ordering.of([1, 2], [1, 3])), sign(Ordering.of(3, 2)), sign(of(2, 2)), sign(Ordering.of([3], emptyInts())),
     sign(apply2(Ordering.of, 1, 2)), sign(apply2(Ordering.of, 5, 2)),
     sign(Ordering.reverse(Ordering.Less)), sign(Ordering.reverse(Ordering.Equal)), sign(Ordering.reverse(Ordering.Greater)),
     sign(Ordering.reverse(Ordering.of(1, 2))))
}`,
        expected: [-1, 1, 0, 1, -1, 1, 1, 0, -1, 1],
    },
    {
        name: 'a where clause forwards compare through a generic function',
        source: `{
    (pick(1, 2), pick(Option.Some(1), noneInt()), pick([1], [1]), pick(okInt(0), errBool(false)),
     pick(-0.0, 0.0))
}`,
        expected: [-1, 1, 0, -1, -1],
    },
    {
        name: 'String.compare orders empty strings and proper prefixes',
        source: `{
    (sign(String.compare("", "")), sign(String.compare("", "a")), sign(String.compare("a", "")),
     sign(String.compare("ab", "abc")), sign(String.compare("abc", "ab")), sign(String.compare("abc", "abc")),
     sign(String.compare("b", "abc")))
}`,
        expected: [0, -1, 1, -1, 1, 0, 1],
    },
    {
        name: 'String.compare sorts an embedded NUL as a byte',
        source: `{
    (sign(String.compare("a${'$'}{Char.fromCode(0)}b", "a${'$'}{Char.fromCode(0)}c")),
     sign(String.compare("a${'$'}{Char.fromCode(0)}", "a")), sign(String.compare("a", "a${'$'}{Char.fromCode(0)}")),
     sign(String.compare("${'$'}{Char.fromCode(0)}", "")), sign(String.compare("a${'$'}{Char.fromCode(0)}", "a${'$'}{Char.fromCode(0)}")))
}`,
        expected: [-1, 1, -1, 1, 0],
    },
    {
        name: 'String.compare uses code points, not UTF-16 units',
        source: `{
    (sign(String.compare("😀", "Ａ")), sign(String.compare("Ａ", "😀")), sign(String.compare("é", "z")),
     sign(String.compare("€", "😀")), sign(String.compare("e\u0301", "é")), sign(String.compare("é", "é")),
     sign(String.compare("aé€😀", "aé€😀")))
}`,
        expected: [1, -1, 1, -1, -1, 0, 0],
    },
    {
        name: 'tuples are ordered by position, and () is Equal',
        source: `(sign(Ordering.of((1, "b"), (1, "a"))), sign(Ordering.of((1, "z"), (2, "a"))),
     sign(Ordering.of((1, 'a', true), (1, 'a', true))), sign(Ordering.of((((1, 2), 3), 4), (((1, 2), 3), 5))),
     sign(Ordering.of((), ())))`,
        expected: [1, -1, 0, -1, 0],
    },
    {
        name: 'records are ordered by field name, however they are written',
        source: `(sign(Ordering.of({b: 1, a: 2}, {a: 1, b: 2})), sign(Ordering.of({a: 1, b: 2}, {b: 3, a: 1})),
     sign(Ordering.of({b: "x", a: 'c'}, {a: 'c', b: "x"})))`,
        expected: [1, -1, 0],
    },
    {
        name: 'unions are ordered by tag name, then by payload',
        source: `{
    (sign(Ordering.of(shape(0), shape(1))), sign(Ordering.of(shape(2), shape(0))),
     sign(Ordering.of(shape(1), shape(1))), sign(Ordering.of(shape(2), shape(3))),
     sign(Ordering.of(shape(3), shape(3))), sign(Ordering.of(only(1), only(2))))
}
shape :: (Int) => [Zed(Int, Int), Mid, Alpha(Int)]
fn shape(n) {
    if n == 0 { Alpha(5) } else if n == 1 { Mid } else { Zed(1, n) }
}
only :: (Int) => [Only(Int)]
fn only(n) {
    Only(n)
}`,
        expected: [-1, 1, 0, -1, 0, -1],
    },
    {
        name: 'shapes mix with List, Option and a member written after its use',
        source: `{
    (sign(Ordering.of([(1, [2])], [(1, [3])])), sign(Ordering.of(Option.Some((1, 2)), Option.Some((1, 1)))),
     sign(byPoint(2, 1)), sign(Ordering.of(Tree.Node((1, noTrees())), Tree.Node((1, [Tree.Leaf])))))
}
byPoint :: (Int, Int) => Ordering
fn byPoint(a, b) {
    Ordering.of((Point.{x: a}, 0), (Point.{x: b}, 0))
}
noTrees :: () => List(Tree)
fn noTrees() {
    []
}
type Point = {x: Int}
impl Point {
    compare :: (Point, Point) => Ordering
    fn compare(a, b) {
        Int.compare(a.x, b.x)
    }
}
type Tree = [Leaf, Node((Int, List(Tree)))]
impl Tree {
    compare :: (Tree, Tree) => Ordering
    fn compare(a, b) {
        match a {
            Tree.Leaf -> match b {
                Tree.Leaf -> Ordering.Equal
                Tree.Node(_) -> Ordering.Less
            }
            Tree.Node(x) -> match b {
                Tree.Leaf -> Ordering.Greater
                Tree.Node(y) -> Ordering.of(x, y)
            }
        }
    }
}`,
        expected: [-1, 1, 1, -1],
    },
    {
        name: 'a shape forwards the clause of the function around it',
        source: `{
    (withOne(1, 1), withOne(2, 1), withOne(Option.Some(1), noneInt()))
}
withOne :: (a, a) => Int where [a.compare : (a, a) => Ordering]
fn withOne(x, y) {
    sign(Ordering.of((dup(x), 1), (dup(y), 2)))
}`,
        expected: [-1, 1, 1],
    },
    {
        name: 'derive ord compares wrappers and tuples as what they wrap',
        source: `{
    (sign(Id.compare(Id.(2), Id.(1))), sign(Ordering.of(Pair.(1, "b"), Pair.(1, "a"))),
     sign(Ordering.of(Pair.(1, "z"), Pair.(2, "a"))), sign(Nothing.compare(Nothing.(()), Nothing.(()))),
     sign(Wrapped.compare(Wrapped.([Id.(1)]), Wrapped.([Id.(1), Id.(0)]))))
}
type Id = Int
impl Id { derive ord }
type Pair = (Int, String)
impl Pair { derive ord }
type Nothing = ()
impl Nothing { derive ord }
type Wrapped = List(Id)
impl Wrapped { derive ord }`,
        expected: [1, 1, -1, 0, -1],
    },
    {
        name: 'derive ord compares record fields and cases in declaration order',
        source: `{
    (sign(Version.compare(version(2, 1), version(1, 2))), sign(Version.compare(version(1, 1), version(1, 2))),
     sign(Shape.compare(Shape.Zed(1, 2), Shape.Mid)), sign(Shape.compare(Shape.Alpha(1), Shape.Mid)),
     sign(Shape.compare(Shape.Zed(1, 2), Shape.Zed(1, 1))), sign(Shape.compare(Shape.Mid, Shape.Mid)),
     sign(Only.compare(Only.Only(1), Only.Only(2))))
}
type Version = {minor: Int, major: Int}
impl Version { derive ord }
version :: (Int, Int) => Version
fn version(minor, major) {
    Version.{minor: minor, major: major}
}
type Shape = [Zed(Int, Int), Mid, Alpha(Int)]
impl Shape { derive ord }
type Only = [Only(Int)]
impl Only { derive ord }`,
        expected: [1, -1, -1, 1, 1, 0, -1],
    },
    {
        name: 'derive ord takes generic and phantom parameters at several types',
        source: `{
    (sign(Ordering.of(two(1, "b"), two(1, "a"))), sign(Ordering.of(two(1, "a"), two(2, "a"))),
     sign(Tagged.compare(Tagged.{value: 1}, Tagged.{value: 2})))
}
type Box(a) = {value: a}
impl Box { derive ord }
type Tagged(phantom) = {value: Int}
impl Tagged { derive ord }
type Two = {x: Box(Int), y: Box(String)}
impl Two { derive ord }
two :: (Int, String) => Two
fn two(n, t) {
    Two.{x: Box.{value: n}, y: Box.{value: t}}
}`,
        expected: [1, -1, -1],
    },
    {
        name: 'derive ord reaches recursive and mutually recursive types',
        source: `{
    (sign(Tree.compare(Tree.Node(leaf(), 1, leaf()), leaf())),
     sign(Ordering.of(Tree.Node(leaf(), 1, leaf()), Tree.Node(leaf(), 2, leaf()))),
     sign(Ordering.of(A.Go(B.{n: 1, next: A.Stop}), A.Go(B.{n: 1, next: A.Go(B.{n: 0, next: A.Stop})}))))
}
type Tree(a) = [Leaf, Node(Tree(a), a, Tree(a))]
impl Tree { derive ord }
leaf :: () => Tree(Int)
fn leaf() {
    Tree.Leaf
}
type A = [Stop, Go(B)]
impl A { derive ord }
type B = {n: Int, next: A}
impl B { derive ord }`,
        expected: [1, -1, -1],
    },
    {
        name: 'a hand-written compare inside a derived type is used',
        source: `{
    (sign(Outer.compare(outer(1), outer(2))), sign(Outer.compare(outer(2), outer(2))))
}
type Outer = {inner: Hand, n: Int}
impl Outer { derive ord }
outer :: (Int) => Outer
fn outer(k) {
    Outer.{inner: Hand.{k: k}, n: 0}
}
type Hand = {k: Int}
impl Hand {
    compare :: (Hand, Hand) => Ordering
    fn compare(a, b) {
        b.k.compare(a.k)
    }
}`,
        expected: [1, 0],
    },
];

const checked = (source: string, files: Record<string, string> = {}, session?: ItemCache) =>
    analyzeProgram(
        { id: '/app/main.lm', path: '/app/main.lm', text: source },
        {
            host: new MemoryModuleHost(files),
            ...(session && { session: sessionOf(session) }),
        },
    );

/** The first diagnostic of a program that is refused. */
const refusal = (source: string) => {
    try {
        const [diagnostic] = checked(source).diagnostics;
        return diagnostic;
    } catch (error) {
        if (error instanceof CompileError) return error.diagnostics[0];
        throw error;
    }
};

describe('compare of structural types', () => {
    const rejected: [string, string, string][] = [
        [
            'a function, with the path to it',
            `f :: ({a: (Int, (Int) => Int)}) => Ordering
fn f(v) {
    Ordering.of(v, v)
}`,
            'It is item 2 of `(Int, (Int) => Int)`, which is field `a` of',
        ],
        [
            'a Vector',
            `f :: ((Vector(Int), Int)) => Ordering
fn f(v) {
    Ordering.of(v, v)
}`,
            '`Vector` has no member `compare`. It is item 1 of',
        ],
        [
            'an open record',
            `f :: ({x: Int, ...r}) => Ordering
fn f(v) {
    Ordering.of(v, v)
}`,
            'an open record or union has no order',
        ],
        [
            'an open union',
            `f :: ([A, B(Int), ...r]) => Ordering
fn f(v) {
    Ordering.of(v, v)
}`,
            'an open record or union has no order',
        ],
        [
            'a nominal type with no compare',
            `type P = {x: Int}
f :: ((P, Int)) => Ordering
fn f(v) {
    Ordering.of(v, v)
}`,
            '`P` has no member `compare`. It is item 1 of',
        ],
    ];
    for (const [name, source, message] of rejected)
        it(`refuses ${name}`, () => {
            const diagnostic = refusal(source);
            expect(diagnostic?.code).toBe('unsatisfied-method');
            expect(diagnostic?.message).toContain(message);
        });

    const dependency = `type Dep = [Dep]
impl Dep {
    below :: ((Int, a), (Int, a)) => Bool where [a.compare : (a, a) => Ordering]
    fn below(x, y) {
        match Ordering.of(x, y) {
            Ordering.Less -> true
            _ -> false
        }
    }
    both :: () => Bool
    fn both() {
        Dep.below((1, 2), (1, 3))
    }
}
`;
    const main = `import Dep
f :: () => Bool
fn f() {
    Dep.below((1, [2]), (1, [3]))
}
g :: () => Ordering
fn g() {
    Ordering.of((1, [2]), (1, [3]))
}
(f(), g(), Dep.both())`;

    it('is the same in two modules, with and without a cache', () => {
        const files = { '/app/Dep.lm': dependency };
        const view = (program: ReturnType<typeof checked>) =>
            canonical({
                lowered: lowerCheckedProgram(program),
                diagnostics: program.diagnostics,
                imports: program.imports,
                elaborations: program.elaborations,
            });
        const plain = view(settled(checked(main, files)));
        const cache = new ItemCache();
        for (let round = 0; round < 2; round++)
            expect(difference(view(checked(main, files, cache)), plain)).toBeUndefined();
        expect(cache.stats.hits).toBeGreaterThan(0);
    });
});

describe('derive ord', () => {
    const rejected: [string, string, string, string][] = [
        [
            'a second derive',
            `type T = Int
impl T {
    derive ord
    derive ord
}`,
            'invalid-derive',
            'already requested',
        ],
        [
            'a compare member beside it',
            `type T = Int
impl T {
    derive ord
    compare :: (T, T) => Ordering
    fn compare(a, b) {
        Ordering.Equal
    }
}`,
            'invalid-derive',
            'cannot be defined too',
        ],
        [
            'a field called compare',
            `type T = {compare: Int}
impl T { derive ord }`,
            'invalid-derive',
            'beside its field',
        ],
        [
            'an unordered field',
            `type T = (Int, Vector(Int))
impl T { derive ord }`,
            'unsatisfied-method',
            'It is item 2 of `T`',
        ],
        [
            'a nominal component with no compare',
            `type P = {x: Int}
type T = [C(Int, P)]
impl T { derive ord }`,
            'unsatisfied-method',
            '`P` has no member `compare`. It is item 2 of case `C` of `T`',
        ],
    ];
    for (const [name, source, code, message] of rejected)
        it(`refuses ${name}`, () => {
            const diagnostic = refusal(source);
            expect(diagnostic?.code).toBe(code);
            expect(diagnostic?.message).toContain(message);
            // Every rejection is reported at a `derive`.
            const { start } = diagnostic!.primary!.span;
            expect(source.slice(start).startsWith('derive ord')).toBe(true);
        });

    it('is suggested for a nominal type with no compare', () => {
        const diagnostic = refusal(`type P = {x: Int}
f :: (P) => Ordering
fn f(p) {
    Ordering.of(p, p)
}`);
        expect(diagnostic?.code).toBe('unsatisfied-method');
        expect(diagnostic?.help?.join()).toContain('derive ord');
    });

    const dependency = `type Dep = [Dep]
impl Dep {
    type opaque Key = Int
    impl Key { derive ord }
    type Box(a) = {value: a}
    impl Box { derive ord }
    key :: (Int) => Dep.Key
    fn key(n) {
        Dep.Key.(n)
    }
    box :: (a) => Dep.Box(a)
    fn box(a) {
        Dep.Box.{value: a}
    }
}
`;
    const main = `import Dep
type W = (Dep.Key, Dep.Box(Int))
impl W { derive ord }
f :: () => Ordering
fn f() {
    Ordering.of([Dep.key(1)], [Dep.key(2)])
}
(f(), W.compare(W.((Dep.key(1), Dep.box(2))), W.((Dep.key(1), Dep.box(1)))))`;

    it('orders opaque types from an importing module, with and without a cache', () => {
        const files = { '/app/Dep.lm': dependency };
        const view = (program: ReturnType<typeof checked>) =>
            canonical({
                lowered: lowerCheckedProgram(program),
                diagnostics: program.diagnostics,
                imports: program.imports,
                elaborations: program.elaborations,
            });
        const first = checked(main, files);
        expect(first.diagnostics).toEqual([]);
        const plain = view(settled(first));
        const cache = new ItemCache();
        for (let round = 0; round < 2; round++)
            expect(difference(view(checked(main, files, cache)), plain)).toBeUndefined();
        expect(cache.stats.hits).toBeGreaterThan(0);
    });
});

// Direct Wasm frees nothing before a run ends, so the six lists of the sample below need far more
// than the default arena of 16 MiB: about 320 MiB to build them, and 70 MiB more to compare them.
const deepWasmPages = 8192;

// A compiled backend with a small stack shows whether `List.compare` is tail recursive. The
// reference evaluator is too slow at building a list this long, so it is left out.
const deepSource = `(sign(List.compare(build(300000, []), build(300000, []))),
     sign(List.compare(build(300000, []), build(299999, []))),
     sign(List.compare(build(300000, [0]), build(300000, [1]))))`;

describe('Ordering and compare members', () => {
    for (const backend of backends.filter((name) => name !== 'reference'))
        it(
            `List.compare of 300000 elements in constant stack on ${backend}`,
            () =>
                expectRun(backend, head + deepSource, {
                    expected: normalize([0, 1, -1]),
                    maxMemoryPages: deepWasmPages,
                }),
            300_000,
        );

    for (const { name, source, expected, ints } of samples)
        for (const backend of backends)
            it(
                `${name} on ${backend}`,
                () => expectRun(backend, head + source, { expected: normalize(expected), ints }),
                120_000,
            );
});
