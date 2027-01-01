import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { rmSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectTarget } from '../src/backend/host.ts';
import { buildAndRun } from '../src/backends/c/build.ts';
import { buildTs } from '../src/backends/ts/build.ts';
import { runWasm } from '../src/backends/wasm/run.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { nodeHost } from '../src/node-host.ts';
import { canonical, executionEnabled, expectRun } from './backend/backends.ts';
import { checkedEntry, returned } from './backend/checked-entry.ts';
import {
    checkSource,
    compileSource,
    compileTs,
    compileWasmSource,
} from './backend/checked-source.ts';

/** A text that a program parses, and what it prints for the result: `none` if it is refused. */
type Vector = readonly [call: string, printed: string];

const parsed = (type: string, member: string, text: string, printed = 'none'): Vector => [
    `show${type}(${type}.${member}(${JSON.stringify(text)}))`,
    printed,
];

const types = ['Int', 'U8', 'U32', 'U64'] as const;
const parsers = ['parse', 'parseHex', 'parseBinary'] as const;

/** Every width's bounds and one past them, in all three radices. Int's are listed apart. */
const unsigned: readonly Vector[] = [
    ['U8', 255n],
    ['U32', 4294967295n],
    ['U64', 18446744073709551615n],
].flatMap((row) => {
    const [type, greatest] = row as [string, bigint];
    return parsers.flatMap((member, i) => {
        const radix = [10, 16, 2][i]!;
        return [
            parsed(type, member, '0', '0'),
            parsed(type, member, greatest.toString(radix), `${greatest}`),
            parsed(type, member, (greatest + 1n).toString(radix)),
            parsed(type, member, (greatest * BigInt(radix)).toString(radix)),
        ];
    });
});

/** What every type and parser refuses. */
const refused: readonly Vector[] = types.flatMap((type) =>
    parsers.flatMap((member) =>
        ['', '-', ' 1', '1 ', '1\n', '+1', '1_000', '0x10', '0o1', '--1', '1-', '1.0', '١'].map(
            (text) => parsed(type, member, text),
        ),
    ),
);

const grammar: readonly Vector[] = [
    parsed('Int', 'parse', '-42', '-42'),
    parsed('Int', 'parse', '-0', '0'),
    parsed('Int', 'parse', '007', '7'),
    parsed('Int', 'parse', '-007', '-7'),
    parsed('Int', 'parseHex', '-ff', '-255'),
    parsed('Int', 'parseHex', '-0', '0'),
    parsed('Int', 'parseBinary', '-101', '-5'),
    parsed('Int', 'parseBinary', '-0', '0'),
    parsed('U32', 'parseHex', 'DEADbeef', '3735928559'),
    parsed('U8', 'parse', '0000000255', '255'),
    parsed('Int', 'parse', '1a'),
    parsed('Int', 'parseHex', 'g'),
    parsed('Int', 'parseHex', 'G'),
    parsed('Int', 'parseBinary', '2'),
    ...(['U8', 'U32', 'U64'] as const).flatMap((type) =>
        parsers.flatMap((member) => [parsed(type, member, '-0'), parsed(type, member, '-1')]),
    ),
];

/** Formatting, and parsing what was formatted, for values that every Int range holds. */
const formatted: readonly Vector[] = [
    ...[0n, 1n, -1n, 255n, -255n, 9007199254740991n, -9007199254740991n].flatMap((value) =>
        (
            [
                ['toString', 'parse', 10],
                ['toHex', 'parseHex', 16],
                ['toBinary', 'parseBinary', 2],
            ] as const
        ).flatMap(([format, parse, radix]): Vector[] => [
            [`Int.${format}(${value})`, value.toString(radix)],
            [`showInt(Int.${parse}(Int.${format}(${value})))`, `${value}`],
        ]),
    ),
    ...(
        [
            ['U8', 0n],
            ['U8', 10n],
            ['U8', 255n],
            ['U32', 0n],
            ['U32', 4294967295n],
            ['U64', 0n],
            ['U64', 255n],
            ['U64', 18446744073709551615n],
        ] as const
    ).flatMap(([type, value]) => {
        // A U64 past the safe range cannot be written as a literal under default integers.
        const written =
            value > 9007199254740991n ? `${type}.fromInteger(-1)` : `${type}.fromInteger(${value})`;
        return (
            [
                ['toString', 'parse', 10],
                ['toHex', 'parseHex', 16],
                ['toBinary', 'parseBinary', 2],
            ] as const
        ).flatMap(([format, parse, radix]): Vector[] => [
            [`${type}.${format}(${written})`, value.toString(radix)],
            [`show${type}(${type}.${parse}(${type}.${format}(${written})))`, `${value}`],
        ]);
    }),
    // As methods and as values.
    ['{ let n = -10\n n.toString() }', '-10'],
    ['{ let n = -10\n n.toHex() }', '-a'],
    ['{ let n = U8.fromInteger(5)\n n.toBinary() }', '101'],
    ['{ let format = Int.toString\n format(12) }', '12'],
    ['{ let read = U32.parseHex\n showU32(read("10")) }', '16'],
];

/** The ends of the Int range, which is the target's. */
const intRange = (bits: 'wide' | 'safe'): readonly Vector[] => {
    const held = (value: bigint) =>
        bits === 'wide' || (value >= -9007199254740991n && value <= 9007199254740991n);
    return (
        [
            9007199254740991n,
            9007199254740992n,
            9223372036854775807n,
            9223372036854775808n,
            18446744073709551616n,
        ] as const
    ).flatMap((size) =>
        [size, -size, -size - 1n].flatMap((value) =>
            parsers.flatMap((member, i): Vector[] => {
                const text = value.toString([10, 16, 2][i]!);
                const fits =
                    value >= -9223372036854775808n && value <= 9223372036854775807n && held(value);
                const read = parsed('Int', member, text, fits ? `${value}` : 'none');
                if (!fits) return [read];
                const format = ['toString', 'toHex', 'toBinary'][i]!;
                // Format what was parsed, which for the least Int has no literal.
                return [
                    read,
                    [
                        `match Int.${member}("${text}") { Option.Some(n) -> Int.${format}(n); Option.None -> "none" }`,
                        text,
                    ],
                ];
            }),
        ),
    );
};

const helpers = `${types
    .map(
        (type) => `fn show${type}(value: Option(${type})): String {
    match value {
        Option.Some(number) -> "\${number}"
        Option.None -> "none"
    }
}`,
    )
    .join('\n')}`;

/** The bits of a Float, as the programs print them. */
const bitsOf = (value: number) =>
    Number.isNaN(value)
        ? `${0x7ff8000000000000n}`
        : `${new BigUint64Array(new Float64Array([value]).buffer)[0]}`;

/** A text that \`Float.parse\` reads as JavaScript's \`Number\` does, which is correctly rounded. */
const float = (text: string): Vector => {
    const value = Number(text);
    // A finite token that rounds past the greatest Float is refused.
    const refused = !Number.isFinite(value) && /^-?[0-9]/.test(text);
    return [`showFloat(Float.parse("${text}"))`, refused ? 'none' : bitsOf(value)];
};

const zeros = '0'.repeat(1200);
const floatTexts = [
    ...['0', '-0', '-0.0', '0.0e5', '0e999999999999999999999', '1', '-1', '007', '0.1', '2.5e-3'],
    ...['1E5', '1e+5', '1e-5', '123.456e7', 'NaN', 'Infinity', '-Infinity'],
    // Halves, which go to the even neighbour, and just off them.
    ...['9007199254740992', '9007199254740993', '9007199254740995', '-9007199254740993'],
    ...['9007199254740993.0000001', '9007199254740994.9999999'],
    // The significand rounds up to 2^53.
    ...['9007199254740991.9999', '18014398509481983', '0.99999999999999999'],
    // The subnormal boundaries.
    ...[
        '4.9e-324',
        '2.4703282292062327e-324',
        '2.4703282292062328e-324',
        '-2.4703282292062327e-324',
    ],
    ...['2.2250738585072009e-308', '2.2250738585072014e-308', '2.2250738585072011e-308'],
    ...['1e-324', '1e-400', '-1e-400', '1e-999999999999999999999'],
    // The overflow boundary.
    ...['1.7976931348623157e308', '1.7976931348623158e308', '1.7976931348623159e308'],
    ...['-1.7976931348623159e308', '1e309', '1e400', '1e999999999999999999999'],
    // The ends of the exact path.
    ...['1e22', '1e23', '999999999999999e22', '123456789012345e-22', '1234567890123456', '1e-22'],
    ...['1e-23', '0.000000000000000000000000001', '100000000000000000000000000000'],
    // Zeros after the last significant digit, and between digits.
    ...['100000000000000000000000', '1.50000000000000000000', '123456789012345000000e-3'],
    ...['0.00100', '10000000000000001', '1000000000000001000', '-100.001e+2'],
    // More digits than are kept.
    ...[`1.${zeros}1`, `9007199254740993.${zeros}`, `9007199254740993.${zeros}1`],
    ...[`-0.${zeros}1`, `1${zeros}e-1200`, `0.${zeros}1e1201`],
];

const refusedFloats = [
    ...[
        '',
        '-',
        '.',
        '.5',
        '-.5',
        '5.',
        '5.e1',
        'e5',
        '1e',
        '1e+',
        '1e-',
        '1e1.5',
        '1.5.5',
        '1..5',
    ],
    ...[
        'inf',
        '-inf',
        'nan',
        '-NaN',
        '+Infinity',
        'infinity',
        'Infinity ',
        '+1',
        '--1',
        ' 1',
        '1 ',
    ],
    ...['1_000', '0x10', '1f', '1.a', '1ea', '١'],
];

/** Finite and other Floats with bits from a fixed seed (splitmix64). */
const randomFloats = (count: number) => {
    let state = 0x1234567n;
    return Array.from({ length: count }, () => {
        state = BigInt.asUintN(64, state + 0x9e3779b97f4a7c15n);
        let z = state;
        z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
        z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn);
        return new Float64Array(new BigUint64Array([z ^ (z >> 31n)]).buffer)[0]!;
    });
};

/** What \`Float.toString\` prints, and that it reads back. */
const printed = (value: number): Vector[] => {
    const text = Object.is(value, -0) ? '-0' : `${value}`;
    return [
        [`Float.toString(showValue(Float.parse("${text}")))`, text],
        [
            `showFloat(Float.parse(Float.toString(showValue(Float.parse("${text}")))))`,
            bitsOf(value),
        ],
    ];
};

const floatVectors = (random: number): readonly Vector[] => [
    ...floatTexts.map(float),
    ...refusedFloats.map((text) => parsed('Float', 'parse', text)),
    ...[0.1 + 0.2, -0, 0, NaN, Infinity, -Infinity, 1, -1.5, 1e21, 1e-7, 5e-324].flatMap(printed),
    ...randomFloats(random).map((value) => float(String(value))),
    // As a method and as a value.
    ['{ let x = 0.1 + 0.2\n x.toString() }', '0.30000000000000004'],
    ['{ let read = Float.parse\n showFloat(read("2")) }', bitsOf(2)],
];

const floatHelpers = `fn showFloat(value: Option(Float)): String {
    match value {
        Option.Some(number) -> "\${Float.toBits(number)}"
        Option.None -> "none"
    }
}
fn showValue(value: Option(Float)): Float {
    match value {
        Option.Some(number) -> number
        Option.None -> 12345.0
    }
}`;

/** One program that prints a line for each vector. */
function program(vectors: readonly Vector[], prelude = helpers) {
    // Vectors go in separate functions, so that no one function is too large for a toolchain.
    const groups: string[] = [];
    for (let at = 0; at < vectors.length; at += 40) {
        const calls = vectors.slice(at, at + 40).map(([call]) => call);
        groups.push(`fn group${groups.length}(): String {
    String.join([${calls.join(',\n')}], "\\n")
}`);
    }
    return {
        source: `${prelude}
${groups.join('\n')}
String.join([${groups.map((_, i) => `group${i}()`).join(', ')}], "\\n")`,
        expected: vectors.map(([, printed]) => printed).join('\n'),
    };
}

const everywhere = [...unsigned, ...refused, ...grammar, ...formatted];
const wide = program([...everywhere, ...intRange('wide')]);
const safe = program([...everywhere, ...intRange('safe')]);
const floating = program(floatVectors(300), floatHelpers);

/**
 * An input of 10^(tens + 1) digits: more than any stack holds if each digit takes a frame. The zeros
 * make every digit be read. There is only one text, which is what the Wasm heap has room for.
 */
const longInput = (tens: number) => ({
    source: `${helpers}
fn tenfold(text: String): String {
    "${'${text}'.repeat(10)}"
}
{
    let zeros = ${'tenfold('.repeat(tens)}"0000000000"${')'.repeat(tens)}
    showInt(Int.parse("-\${zeros}7"))
}`,
    expected: '-7',
});
/** 100,000 digits. */
const long = longInput(4);

function runTs(ints: 'exact' | undefined, { source, expected }: ReturnType<typeof program>) {
    const compiled = compileTs(checkSource(checkedEntry(source)), ints ? { ints } : {});
    const build = buildTs([{ name: 'numbers', source: compiled.code }], ['bun']);
    try {
        for (const run of build.runs) {
            const outcome = run.result as { result?: unknown };
            expect(canonical(outcome.result ?? outcome)).toEqual(canonical(returned(expected)));
        }
    } finally {
        build.cleanup();
    }
}

/**
 * Direct Wasm frees no memory before a run ends, and each exact conversion of a Float takes a few
 * hundred kilobytes, so the float vectors need more than the default 16 MiB.
 */
function runDirectWasm({ source, expected }: ReturnType<typeof program>) {
    const { bytes } = compileWasmSource(checkedEntry(source), { maxMemoryPages: 16384 });
    expect(canonical(runWasm(bytes).results)).toEqual(canonical([returned(expected)]));
}

/** Whether clang can link a sanitized program, which some installations of it cannot. */
function sanitizes() {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-asan-'));
    const input = join(directory, 'empty.c');
    writeFileSync(input, 'int main(void) { return 0; }\n');
    const built = spawnSync('clang', [
        '-fsanitize=address,undefined',
        input,
        '-o',
        join(directory, 'empty'),
    ]);
    rmSync(directory, { recursive: true, force: true });
    return built.status === 0;
}

async function runNative({ source, expected }: typeof long) {
    const target = detectTarget('native');
    const { code } = compileSource(checkedEntry(source), { target });
    const builds = sanitizes() ? [{ sanitize: true }, { optimize: true }] : [{ optimize: true }];
    for (const build of builds)
        await buildAndRun(code, {
            compiler: 'clang',
            ...build,
            target,
            expected: [returned(expected)],
            output: '',
        });
}

describe('number parsing and formatting', () => {
    for (const [name, sample] of [
        ['vectors', wide],
        ['a long input', long],
        ['float vectors', floating],
    ] as const) {
        it(`${name} on wasm`, () => runDirectWasm(sample), 120_000);

        it(`${name} on TypeScript with exact integers`, () => runTs('exact', sample), 120_000);

        it.skipIf(!executionEnabled('go'))(
            `${name} on go`,
            () => expectRun('go', sample.source, sample),
            120_000,
        );

        it.skipIf(!executionEnabled('native'))(
            `${name} on native`,
            () => runNative(sample),
            240_000,
        );
    }

    // The linear backend makes a JavaScript call of every tail call, so a long walk overflows there,
    // whatever it walks.
    it('vectors on linear', () => expectRun('linear', wide.source, wide), 120_000);

    it('float vectors on linear', () => expectRun('linear', floating.source, floating), 120_000);

    it('throws nothing', () => {
        const calls = types.flatMap((type) =>
            [...parsers.map((member) => `${type}.${member}("1")`)].concat(
                ['toString', 'toHex', 'toBinary'].map(
                    (member) => `${type}.${member}(${type}.fromInteger(1))`,
                ),
            ),
        );
        calls.push('Float.parse("1")', 'Float.toString(1.0)');
        const source = `f :: () ={}> ()
fn f() {
${calls.map((call) => `    let _ = ${call}`).join('\n')}
    ()
}
f()`;
        expect(() => checkSource(checkedEntry(source))).not.toThrow();
    });

    it('vectors on reference', () => expectRun('reference', wide.source, wide), 120_000);

    // Only 10,000 digits: the reference evaluator takes minutes over 100,000, and keeps its frames
    // on the heap, so the length does not try its stack.
    it('a long input on reference', () => {
        const sample = longInput(3);
        return expectRun('reference', sample.source, sample);
    }, 120_000);

    it('vectors on TypeScript with default integers', () => runTs(undefined, safe), 120_000);

    it(
        'float vectors on TypeScript with default integers',
        () => runTs(undefined, floating),
        120_000,
    );

    // Exact conversion takes many steps, more than the evaluator allows a program by default.
    it('float vectors on reference', () => {
        const sample = program(floatVectors(20), floatHelpers);
        const run = executeTypedProgram(checkSource(checkedEntry(sample.source)), {
            ...nodeHost(),
            maxSteps: 100_000_000,
        });
        expect(canonical(run)).toEqual(canonical(returned(sample.expected)));
    }, 240_000);

    it('a long input on TypeScript with default integers', () => runTs(undefined, long), 120_000);
});
