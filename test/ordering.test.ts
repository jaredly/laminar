import { describe, it } from 'bun:test';
import { backendAvailable, expectRun, normalize, type BackendName } from './backend/backends.ts';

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

const samples: { name: string; source: string; expected: unknown }[] = [
    {
        name: 'Int, U8, U32 and U64 are numeric, at the extremes too',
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
    (sign(Ordering.of([1, 2], [1, 3])), sign(Ordering.of(3, 2)), sign(of(2, 2)), sign(of([noneInt()], emptyInts())),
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
];

// A compiled backend with a small stack shows whether `List.compare` is tail recursive. The
// reference evaluator is too slow at building a list this long, so it is left out.
const deepSource = `(sign(List.compare(build(300000, []), build(300000, []))),
     sign(List.compare(build(300000, []), build(299999, []))),
     sign(List.compare(build(300000, [0]), build(300000, [1]))))`;

describe('Ordering and compare members', () => {
    for (const backend of backends.filter((name) => name !== 'reference'))
        it(
            `List.compare of 300000 elements in constant stack on ${backend}`,
            () => expectRun(backend, head + deepSource, { expected: normalize([0, 1, -1]) }),
            300_000,
        );

    for (const { name, source, expected } of samples)
        for (const backend of backends)
            it(
                `${name} on ${backend}`,
                () => expectRun(backend, head + source, { expected: normalize(expected) }),
                120_000,
            );
});
