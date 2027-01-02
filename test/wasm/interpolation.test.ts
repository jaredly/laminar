import { describe, expect, test } from 'bun:test';
import { emitWasm } from '@/src/backends/wasm/emit.ts';
import { encodeWasm } from '@/src/backends/wasm/encode.ts';
import { lowerWasm } from '@/src/backends/wasm/lower.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { compileWasmSource } from '../backend/checked-source.ts';

// How the text of an interpolation is made in the module. What Float display gives for each value is
// for test/float-display.test.ts.

const program = (source: string, optimize = true) =>
    compileWasmSource(source, { optimization: { optimize } }).concrete();
const run = (source: string) => runWasm(emitWasm(program(source)));
const pagesOf = ({ instance }: ReturnType<typeof run>) =>
    (instance.exports.memory as WebAssembly.Memory).buffer.byteLength / 65536;

/** The result with and without optimization, and where memory that was given back is overwritten. */
const shown = (source: string): unknown[] => {
    const results = [true, false].flatMap((optimize) => {
        const compiled = program(source, optimize);
        return [false, true].map(
            (poisonReclaimed) => runWasm(emitWasm(compiled, { poisonReclaimed })).results,
        );
    });
    for (const one of results) expect(one).toEqual(results[0]!);
    return results[0]!;
};

describe('whole numbers', () => {
    const powers = Array.from({ length: 20 }, (_, n) => 10n ** BigInt(n));
    const near = (values: bigint[]) => values.flatMap((n) => [n - 1n, n, n + 1n]);
    const edges = [2n ** 32n, 2n ** 32n * 10n ** 8n, 123456789012345678n, 100000001n];

    test('U64', () => {
        const values = [...near([...powers, ...edges]), 2n ** 64n - 1n];
        const source = `fn show(n: U64) { "\${n}" }\nString.join([${values.map((n) => `show(${n})`).join(', ')}], " ")`;
        expect(shown(source)).toEqual([values.join(' ')]);
    });

    test('Int', () => {
        const whole = near([...powers.slice(0, 19), ...edges]).filter((n) => n > 0n);
        const values = [0n, ...whole, 2n ** 63n - 1n];
        const source = `fn show(n: Int) { "\${n} \${-n}" }\nString.join([${values.map((n) => `show(${n})`).join(', ')}, "\${-9223372036854775807 - 1}"], " ")`;
        expect(shown(source)).toEqual([
            [...values.map((n) => `${n} ${-n}`), -(2n ** 63n)].join(' '),
        ]);
    });

    test('U8 and U32', () => {
        const source =
            'fn show(a: U8, b: U32) { "${a}|${b}" }\n(show(0, 0), show(255, 4294967295), show(10, 99))';
        expect(shown(source)).toEqual([['0|0', '255|4294967295', '10|99']]);
    });
});

describe('the parts of an interpolation', () => {
    test('keep their order around values of every kind', () => {
        const source = `fn show(f: Float, n: Int, b: Bool, c: Char, s: String) {
    "a\${f}\${n}, \${b}\${s}\${c}\${(f, (s, c), b, ())}\${()}\${not b}é\${f}"
}
(show(1.5, -7, true, 'é', "q\\"☃"), show(-0.1, 0, false, 'z', ""))`;
        expect(shown(source)).toEqual([
            [
                'a1.5-7, trueq"☃é(1.5, ("q\\"☃", é), true, ())()falseé1.5',
                'a-0.10, falsez(-0.1, ("", z), false, ())()trueé-0.1',
            ],
        ]);
    });

    test('have literal text of any length', () => {
        const texts = Array.from({ length: 19 }, (_, n) => 'abcdefghijklmnopqrs'.slice(0, n));
        const source = `fn show(n: Int) { "${texts.map((text) => `${text}\${n}`).join('')}" }\nshow(5)`;
        expect(shown(source)).toEqual([texts.map((text) => `${text}5`).join('')]);
    });

    test('may be one value alone', () => {
        const source = `fn each(f: Float, s: String, c: Char) { ("\${f}", "\${s}", "\${c}", "\${(s, 1)}") }
(each(1.0 / 0.0, "", 'x'), each(2.5, "ab", 'é'))`;
        expect(shown(source)).toEqual([
            [
                ['Infinity', '', 'x', '("", 1)'],
                ['2.5', 'ab', 'é', '("ab", 1)'],
            ],
        ]);
    });

    test('are still there when later ones are made', () => {
        const source = `fn show(f: Float) { "\${f};" }
{
    let first = show(0.1)
    let second = show(1500000000000000000000000.0)
    let text = try {
        assertEqual([0.5, 1.0], [0.25])
        ""
    } catch { AssertionFailed(text) -> text }
    "\${first}\${second}\${first}\${text}"
}`;
        expect(shown(source)).toEqual([
            '0.1;1.5e+24;0.1;assertEqual failed\n  actual:   [0.5, 1.0]\n  expected: [0.25]',
        ]);
    });

    test('cannot wrap the length', () => {
        // 1025 times 4 MiB is 4 MiB more than 2^32.
        const source = `fn double(s: String, n: Int) { if n == 0 { s } else { double("\${s}\${s}", n - 1) } }
fn repeat(s: String) { "${'${s}'.repeat(1025)}" }
String.byteCount(repeat(double("abcd", 20)))`;
        expect(() => run(source)).toThrow('Laminar trap 1');
    });
});

describe('the module', () => {
    const lowered = (source: string) => lowerWasm(program(source));
    const has = (source: string, name: string) =>
        lowered(source).functions.some((f) => f.name === name);

    test('has only the helpers that its values need', () => {
        const names = ['word_length', 'write_word', 'keep_string'];
        const needs = (source: string) => names.map((name) => has(source, name));
        expect(needs('1 + 2')).toEqual([false, false, false]);
        expect(needs('fn show(s: String) { "<${s}>" }\nshow("a")')).toEqual([false, false, false]);
        expect(needs('fn show(n: Int) { "<${n}>" }\nshow(1)')).toEqual([true, true, false]);
        expect(needs('fn show(x: Float) { "<${x}>" }\nshow(1.5)')).toEqual([true, true, true]);
    });

    test('asks the host for no number that it shows', () => {
        const { imports } = lowered('"${1} ${1.5}"');
        for (const name of ['format_number', 'format_int', 'format_word', 'display_float'])
            expect(imports.map((i) => i.name)).not.toContain(name);
    });

    test('has no static bytes that no function reads', () => {
        // Each function is also lowered with boxed parameters, which nothing here calls.
        const module = lowered('fn show(n: Int) { "a static text: ${n}" }\nshow(1)');
        const texts = module.data.map(({ bytes }) => new TextDecoder().decode(bytes));
        expect(texts.filter((text) => text === 'a static text: ')).toHaveLength(1);
        expect(runWasm(encodeWasm(module)).results).toEqual(['a static text: 1']);
    });
});

describe('a long loop that shows Floats', () => {
    // Before, when the host made the text, each value took at least 224 bytes, and a page 292 values.
    const mostPages = (values: number, bytes: number) => Math.ceil((values * bytes) / 65536) + 1;

    test('keeps of each only the text', () => {
        const count = 50000;
        const source = `fn total(n: Int, sum: Int) {
    if n == 0 { sum } else { total(n - 1, sum + String.byteCount("\${Float.fromInt(n) / 7000000000000000000000000.0}")) }
}
total(${count}, 0)`;
        let length = 0;
        for (let n = count; n > 0; n--) length += String(n / 7e24).length;
        const result = run(source);
        expect(result.results).toEqual([length]);
        expect(pagesOf(result)).toBeLessThanOrEqual(mostPages(count, 80));
    });

    test('has room for the same output in an assertion', () => {
        const count = 20000;
        const source = `fn total(n: Int, sum: Int) {
    if n == 0 { sum } else {
        let text = try {
            assertEqual(Float.fromInt(n) / 7000000000000000000000000.0, 0.5)
            ""
        } catch { AssertionFailed(text) -> text }
        total(n - 1, sum + String.byteCount(text))
    }
}
total(${count}, 0) > 0`;
        const result = run(source);
        expect(result.results).toEqual([true]);
        expect(pagesOf(result)).toBeLessThanOrEqual(mostPages(count, 400));
    });
});
