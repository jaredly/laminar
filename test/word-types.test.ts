import { checkedEntry, caughtEntry, successfulValue } from './backend/checked-entry.ts';
import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { checkSource } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { expectRun, executionEnabled } from './backend/backends.ts';

const execution = (name: 'native' | 'go') => (executionEnabled(name) ? it : it.skip);
/** A result with `bigint`s spelled in full, as a compiled program prints them. */
const printed = (value: unknown): string =>
    Array.isArray(value)
        ? `[${value.map(printed).join(',')}]`
        : typeof value === 'string'
          ? JSON.stringify(value)
          : String(value);
const reference = (source: string) =>
    printed(successfulValue(executeTypedProgram(checkSource(checkedEntry(source)))));
const code = (source: string) => {
    try {
        checkSource(source);
    } catch (e) {
        return (e as { code: string }).code;
    }
    return 'ok';
};

// The expected values are computed here with unbounded integers, independently of the evaluator.
const widths = { U8: 8n, U32: 32n, U64: 64n } as const;
const cases = (Object.keys(widths) as (keyof typeof widths)[]).flatMap((type) => {
    const width = widths[type],
        max = (1n << width) - 1n,
        high = 1n << (width - 1n),
        wrap = (v: bigint) => BigInt.asUintN(Number(width), v);
    const binary: [string, string, (a: bigint, b: bigint) => bigint | boolean][] = [
        ['add', 'a + b', (a, b) => wrap(a + b)],
        ['sub', 'a - b', (a, b) => wrap(a - b)],
        ['mul', 'a * b', (a, b) => wrap(a * b)],
        ['div', 'a / b', (a, b) => a / b],
        ['rem', 'a % b', (a, b) => a % b],
        ['and', 'bitAnd(a, b)', (a, b) => a & b],
        ['or', 'bitOr(a, b)', (a, b) => a | b],
        ['xor', 'bitXor(a, b)', (a, b) => a ^ b],
        ['less', 'a < b', (a, b) => a < b],
        ['atLeast', 'a >= b', (a, b) => a >= b],
        ['same', 'a == b', (a, b) => a === b],
    ];
    const operands: [bigint, bigint][] = [
        [0n, max],
        [max, 1n],
        [max, max],
        [high, high - 1n],
        [high, 3n],
    ];
    const rotate = (a: bigint, n: bigint) => {
        const by = ((n % width) + width) % width;
        return wrap((a << by) | (a >> (width - by)));
    };
    const shifts: [string, string, (a: bigint, n: bigint) => bigint, bigint[]][] = [
        ['shl', 'bitShiftLeft(a, n)', (a, n) => (n < width ? wrap(a << n) : 0n), [0n, 1n]],
        ['shr', 'bitShiftRight(a, n)', (a, n) => (n < width ? a >> n : 0n), [0n, 1n]],
        ['rotl', 'bitRotateLeft(a, n)', rotate, [0n, 1n, -1n, -width - 1n]],
        ['rotr', 'bitRotateRight(a, n)', (a, n) => rotate(a, -n), [0n, 1n, -1n, -width - 1n]],
    ];
    const counts = (extra: bigint[]) => [...extra, width - 1n, width, width + 1n, 200n];
    return [
        {
            definitions: [
                ...binary.map(
                    ([name, body, holds]) =>
                        `${name}${type} :: (${type}, ${type}) ${/[/%]/.test(body) ? '={[DivisionByZero]}>' : '=>'} ${typeof holds(1n, 1n) === 'boolean' ? 'Bool' : type}\nfn ${name}${type}(a, b) { ${body} }`,
                ),
                ...shifts.map(
                    ([name, body]) =>
                        `${name}${type} :: (${type}, Int) ${name === 'shl' || name === 'shr' ? '={[NegativeShift(Int)]}>' : '=>'} ${type}\nfn ${name}${type}(a, n) { ${body} }`,
                ),
                `not${type} :: (${type}) => ${type}\nfn not${type}(a) { bitNot(a) }`,
                `neg${type} :: (${type}) => ${type}\nfn neg${type}(a) { -a }`,
            ],
            results: [
                ...binary.flatMap(([name, body, apply]) =>
                    operands
                        .filter(([, b]) => b !== 0n || !/[/%]/.test(body))
                        .map(([a, b]) => [`${name}${type}(${a}, ${b})`, apply(a, b)] as const),
                ),
                ...shifts.flatMap(([name, , apply, extra]) =>
                    counts(extra).flatMap((n) =>
                        [max, high + 1n].map(
                            (a) => [`${name}${type}(${a}, ${n})`, apply(a, n)] as const,
                        ),
                    ),
                ),
                [`not${type}(5)`, wrap(~5n)] as const,
                [`neg${type}(1)`, max] as const,
            ],
        },
    ];
});
/** Through functions, so nothing is folded. */
const called = `${cases.flatMap((c) => c.definitions).join('\n')}
{(${cases.flatMap((c) => c.results.map(([call]) => call)).join(', ')})}`;
const calledOutput = printed(cases.flatMap((c) => c.results.map(([, value]) => value)));

// As written in one body, where a target compiler would see the constants.
const constants = `// laminar: dual
add :: () => (U8, U32, U64, U64, Bool, Bool)
fn add() { (255 + 1, 0 - 1, 0xffffffffffffffff * 3, 18446744073709551615, 0 <= 0xffffffff, 0 > 1) }
name :: (U64) => String
fn name(n) {
    match n {
        18446744073709551615 -> "max"
        0 -> "zero"
        _ -> "other"
    }
}
{
    let a = add()
    let mut bytes = [:U8.fromInteger(0), U8.fromInteger(255), U8.fromInteger(128):]
    bytes[0] := U8.fromInteger(511)
    let text = "\${U8.fromInteger(200)} \${U32.fromInteger(-1)} \${U64.fromInteger(-1)}"
    let converted = (Int.fromInteger(U8.fromInteger(255)), Int.fromInteger(U64.fromInteger(-1)), U64.fromInteger(Int.fromInteger(U32.fromInteger(-1))), U8.fromInteger(-1), U32.fromInteger(0x1ffffffff))
    (a, name(U64.fromInteger(-1)), name(0), name(7), text, converted, bytes)
}`;
const constantsOutput =
    '[[0,4294967295,18446744073709551613,18446744073709551615,true,false],"max","zero","other",' +
    '"200 4294967295 18446744073709551615",[255,-1,4294967295,255,4294967295],[255,255,128]]';

// Known-answer hashes over the ASCII bytes of a message.
const message = '123456789';
const bytes = `[:${[...message].map((c) => `U8.fromInteger(${c.charCodeAt(0)})`).join(', ')}:]`;
const hashes = `// laminar: dual
crcBit :: (U32, Int) => U32
fn crcBit(c, k) {
    if k == 0 then c else {
        let mask = 0 - bitAnd(c, 1)
        crcBit(bitXor(bitShiftRight(c, 1), bitAnd(0xedb88320, mask)), k - 1)
    }
}
fn crc(i, c, mut ~data) {
    if i == Vector.size(~data) then bitNot(c) else {
        let next = crcBit(bitXor(c, U32.fromInteger(dup(~data[i]))), 8)
        crc(i + 1, next, ~data)
    }
}
fn fnv32(i, h, mut ~data) {
    if i == Vector.size(~data) then h else {
        let next = bitXor(h, U32.fromInteger(dup(~data[i]))) * 16777619
        fnv32(i + 1, next, ~data)
    }
}
fn fnv64(i, h, mut ~data) {
    if i == Vector.size(~data) then h else {
        let next = bitXor(h, U64.fromInteger(dup(~data[i]))) * 0x100000001b3
        fnv64(i + 1, next, ~data)
    }
}
{
    let mut data = ${bytes}
    (crc(0, 0xffffffff, ~data), fnv32(0, 0x811c9dc5, ~data), fnv64(0, 0xcbf29ce484222325, ~data))
}`;
const fnv = (offset: bigint, prime: bigint, width: number) =>
    [...Buffer.from(message)].reduce(
        (h, byte) => BigInt.asUintN(width, (h ^ BigInt(byte)) * prime),
        offset,
    );
const hashesOutput = printed([
    0xcbf43926,
    fnv(0x811c9dc5n, 0x01000193n, 32),
    fnv(0xcbf29ce484222325n, 0x100000001b3n, 64),
]);

// SHA-256 of "abc", which pads to a single block.
const primes = [
    2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71, 73, 79, 83, 89, 97,
    101, 103, 107, 109, 113, 127, 131, 137, 139, 149, 151, 157, 163, 167, 173, 179, 181, 191, 193,
    197, 199, 211, 223, 227, 229, 233, 239, 241, 251, 257, 263, 269, 271, 277, 281, 283, 293, 307,
    311,
];
/** The first 32 bits of the fraction of a root, as the standard defines its constants. */
const fraction = (value: number) => Math.floor((value - Math.floor(value)) * 2 ** 32);
const vector = (items: number[]) => `[:${items.map((n) => `U32.fromInteger(${n})`).join(', ')}:]`;
const sha = `// laminar: dual
fn expand(i, mut ~w) {
    if i == 64 then () else {
        let x = dup(~w[i - 15])
        let y = dup(~w[i - 2])
        let s0 = bitXor(bitXor(bitRotateRight(x, 7), bitRotateRight(x, 18)), bitShiftRight(x, 3))
        let s1 = bitXor(bitXor(bitRotateRight(y, 17), bitRotateRight(y, 19)), bitShiftRight(y, 10))
        let value = dup(~w[i - 16]) + s0 + dup(~w[i - 7]) + s1
        w[i] := dup(value)
        expand(i + 1, ~w)
    }
}
fn rounds(i, a, b, c, d, e, f, g, h, mut ~w, mut ~k) {
    if i == 64 then (a, b, c, d, e, f, g, h) else {
        let s1 = bitXor(bitXor(bitRotateRight(e, 6), bitRotateRight(e, 11)), bitRotateRight(e, 25))
        let choose = bitXor(bitAnd(e, f), bitAnd(bitNot(e), g))
        let first = h + s1 + choose + dup(~k[i]) + dup(~w[i])
        let s0 = bitXor(bitXor(bitRotateRight(a, 2), bitRotateRight(a, 13)), bitRotateRight(a, 22))
        let majority = bitXor(bitXor(bitAnd(a, b), bitAnd(a, c)), bitAnd(b, c))
        rounds(i + 1, first + s0 + majority, a, b, c, d + first, e, f, g, ~w, ~k)
    }
}
{
    let mut k = ${vector(primes.map((p) => fraction(Math.cbrt(p))))}
    let mut w = Vector.array(64, U32.fromInteger(0))
    w[0] := U32.fromInteger(0x61626380)
    w[15] := U32.fromInteger(24)
    expand(16, ~w)
    let start = (${primes
        .slice(0, 8)
        .map((p) => `U32.fromInteger(${fraction(Math.sqrt(p))})`)
        .join(', ')})
    let (h0, h1, h2, h3, h4, h5, h6, h7) = start
    let (a, b, c, d, e, f, g, h) = rounds(0, h0, h1, h2, h3, h4, h5, h6, h7, ~w, ~k)
    (a + h0, b + h1, c + h2, d + h3, e + h4, f + h5, g + h6, h + h7)
}`;
const digest = createHash('sha256').update('abc').digest();
const shaOutput = printed(Array.from({ length: 8 }, (_, i) => digest.readUInt32BE(i * 4)));

const programs = [
    ['operations at their boundaries', called, calledOutput],
    ['constants, conversions, patterns and byte vectors', constants, constantsOutput],
    ['CRC-32 and FNV-1a', hashes, hashesOutput],
    ['SHA-256', sha, shaOutput],
] as const;

const traps = [
    'fn d(a, b) { U32.fromInteger(a) / U32.fromInteger(b) }\n{let unused = d(1, 0)\n 2}',
    'fn r(a, b) { U64.fromInteger(a) % U64.fromInteger(b) }\n{r(1, 0)}',
    '{let unused = U8.fromInteger(1) / U8.fromInteger(0)\n 2}',
    'fn s(n) { bitShiftLeft(U8.fromInteger(1), n) }\n{let unused = s(-1)\n 2}',
    'fn s(n) { bitShiftRight(U64.fromInteger(1), n) }\n{s(-64)}',
];

describe('unsigned word execution', () => {
    for (const [label, source, expected] of programs) {
        it(`runs ${label} in the reference evaluator`, () => {
            expect(reference(source)).toBe(expected);
        });
        for (const name of ['native', 'go'] as const)
            execution(name)(
                `runs ${label} on ${name}`,
                // `expected` is text, as a U64 is beyond what a parsed JSON number holds.
                () => expectRun(name, source, { expected: JSON.parse(expected) }),
                120000,
            );
    }
    it('catches checked word failures in the reference evaluator', () => {
        for (const [i, source] of traps.entries())
            expect(
                reference(caughtEntry(source, i < 3 ? 'DivisionByZero' : 'NegativeShift(_)')),
            ).toBe('true');
    });
    for (const name of ['native', 'go'] as const)
        execution(name)(
            `catches checked word failures on ${name}`,
            async () => {
                for (const [i, source] of traps.entries())
                    await expectRun(
                        name,
                        caughtEntry(source, i < 3 ? 'DivisionByZero' : 'NegativeShift(_)'),
                        { expected: true },
                    );
            },
            180000,
        );
});

describe('unsigned word types', () => {
    it('checks full-width literals exactly', () => {
        const of = (type: string, literal: string) =>
            `f :: () => ${type}\nfn f() { ${literal} }\n{1}`;
        for (const [type, width] of Object.entries(widths)) {
            const max = (1n << width) - 1n;
            expect(code(of(type, String(max)))).toBe('ok');
            expect(code(of(type, `0x${max.toString(16)}`))).toBe('ok');
            expect(code(of(type, String(max + 1n)))).toBe('literal-range');
            expect(code(of(type, '-1'))).toBe('literal-range');
        }
        // 2^53 + 1, which a JavaScript number would round.
        expect(reference('f :: () => U64\nfn f() { 9007199254740993 }\n{f()}')).toBe(
            '9007199254740993',
        );
    });
    it('keeps the widths and the operations apart', () => {
        expect(code('{U8.fromInteger(1) + U32.fromInteger(2)}')).toBe('type-mismatch');
        expect(code('{U32.fromInteger(1) + 1.5}')).toBe('type-mismatch');
        expect(
            code('// laminar: dual\n{let mut v = [:1:]\n Vector.size(~v) + U32.fromInteger(1)}'),
        ).toBe('type-mismatch');
        expect(code('{bitAnd(1, 2)}')).toBe('not-word');
        expect(code('{bitNot(1.5)}')).toBe('not-word');
        expect(code('fn f(x) { bitNot(x) }\n{f(1)}')).toBe('not-word');
        expect(code('{U8.fromInteger(1.5)}')).toBe('not-integer');
        expect(code('{Float.fromInt(U8.fromInteger(1))}')).toBe('type-mismatch');
        expect(code('{[:1, 2:][U32.fromInteger(0)]}')).not.toBe('ok');
    });
    it('keeps a generic definition generic over the words', () => {
        const source = `fn mix(a, b) { bitXor(a, b) }
{(mix(U8.fromInteger(0xf0), 0xff), mix(U64.fromInteger(1), 3))}`;
        expect(reference(source)).toBe('[15,2]');
    });
    it('makes an undecided word of a closure nothing calls a U32', () => {
        expect(code('{let unused = fn (x) { bitNot(x) }\n 1}')).toBe('ok');
        expect(reference('{let unused = fn (x) { bitNot(x) }\n 1}')).toBe('1');
    });
});
