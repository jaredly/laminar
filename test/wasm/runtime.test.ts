import { describe, expect, it } from 'bun:test';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { compileWasmSource } from '../backend/checked-source.ts';
import { runWasm, runWasmStatus, runWasmValue } from '@/src/backends/wasm/run.ts';
import { formatReplValue, runReplCell } from '@/src/repl.ts';
import { buildAndRunWasm } from '@/src/backends/wasm/build.ts';
import { checkedEntry, returned } from '../backend/checked-entry.ts';

const run = (source: string) => runWasm(compileWasmSource(checkedEntry(source)).bytes).results[0];
const cases: [string, string, unknown][] = [
    [
        'projects a nominal wrapper after a type-changing swap',
        'type R = {a: Int}\n{let mut x = 0\n x := R.{a: 7}\n x.a}',
        7,
    ],
    [
        'projects a nominal wrapper after a type-changing call',
        'type R = {a: Int}\nfn set(mut ~x) {x := R.{a: 9}}\n{let mut x = 0\n set(~x)\n x.a}',
        9,
    ],
    [
        'projects a nested slot after changing its type',
        'type R = {a: Int}\n{let mut x = {p: 0, q: true}\n x.p := R.{a: 11}\n (x.p.a, x.q)}',
        [11, true],
    ],
    [
        'signed division overflow wraps',
        '(-9223372036854775808 / -1, -9223372036854775808 % -1)',
        [-9223372036854775808, 0],
    ],
    ['unsigned high bits', 'U32.fromInteger(4294967295)', 4294967295],
    [
        'unsigned narrow negation',
        '{let mut x = -U8.fromInteger(1)\n (dup(~x) == U8.fromInteger(255), x / U8.fromInteger(3))}',
        [true, 85],
    ],
    [
        'negative shift payload',
        'try {bitShiftLeft(U8.fromInteger(1), -7)} catch {mut NegativeShift(n) -> U8.fromInteger(n)}',
        249,
    ],
    [
        'invalid char payload',
        'try {let _ = Char.fromCode(55296)\n 0} catch {mut InvalidCharCode(n) -> n}',
        55296,
    ],
    [
        'invalid conversion payload',
        'try {let _ = Float.trunc(9223372036854775808.0)\n 0.0} catch {mut IntConversion(n) -> n}',
        9223372036854775808,
    ],
    [
        'array error payload',
        'try {let _ = Vector.array(-3, 0)\n 0} catch {mut InvalidArrayLength(n) -> n}',
        -3,
    ],
    [
        'index error payload',
        '{let mut v = [:1, 2:]\n try {v[3] := 5} catch {mut IndexOutOfBounds({index, length}) -> index + length}}',
        5,
    ],
    [
        'slice error payload',
        '{let mut v = [:1, 2:]\n try {let s = ~Vector.slice(0, 3, ~v)\n Vector.size(~s)} catch {mut InvalidSlice({end, length, start}) -> end + length + start}}',
        5,
    ],
    [
        'assertion payload',
        'try {assert(false)\n "ok"} catch {mut AssertionFailed(message) -> message}',
        'The condition is false',
    ],
];
for (const [name, source, expected] of cases)
    it(name, () => expect(run(source)).toEqual(returned(expected)));

it('reclaims the arena between successful calls on the same instance', () => {
    const bytes = compileWasmSource('{let mut v = [:1, 2, 3:]\n v}').bytes;
    const { instance } = runWasm(bytes),
        before = (instance.exports.heap as WebAssembly.Global).value;
    for (let n = 0; n < 50; n++) (instance.exports.main as CallableFunction)();
    expect((instance.exports.heap as WebAssembly.Global).value).toBe(before);
    expect((instance.exports.memory as WebAssembly.Memory).buffer.byteLength).toBe(65536);
});
it('traps at the configured arena limit without unchecked memory writes', () => {
    const compiled = compileWasmSource(checkedEntry('Vector.array(20000, 1)'), {
        maxMemoryPages: 1,
    });
    expect(() => runWasm(compiled.bytes)).toThrow(
        /Laminar trap 1\): laminar: out of memory during/,
    );
});
it('reports encoding, validation and result failures with retained artifacts', async () => {
    for (const [input, options, code] of [
        [new Uint8Array([0]), {}, 'wasm-validate'],
        [compileWasmSource('1').bytes, { expected: [2] }, 'wasm-result'],
    ] as const) {
        try {
            await buildAndRunWasm(input, options);
            throw Error('Accepted failure');
        } catch (error) {
            expect((error as { code: string }).code).toBe(code);
            const directory = String(error).match(/Artifacts: (.+)/)![1];
            expect(JSON.parse(await readFile(join(directory, 'build.json'), 'utf8')).stage).toBe(
                code,
            );
            expect((await readFile(join(directory, 'module.wasm'))).length).toBeGreaterThan(0);
            await rm(directory, { recursive: true });
        }
    }
    try {
        await buildAndRunWasm(compileWasmSource('1').concrete(), { expected: [2] });
    } catch (error) {
        const directory = String(error).match(/Artifacts: (.+)/)![1];
        expect(await readFile(join(directory, 'module.wat'), 'utf8')).toContain('(module');
        await rm(directory, { recursive: true });
    }
});
it('supports selecting independent entries', () => {
    const all = compileWasmSource('1\n2');
    const entries = all.program.units.filter((u) => !u.definition).map((u) => u.id);
    const compiled = compileWasmSource('1\n2', { dispatch: entries });
    expect(runWasm(compiled.bytes, { entry: 0 }).results).toEqual([1]);
    expect(runWasm(compiled.bytes, { entry: 1 }).results).toEqual([2]);
    expect(() => runWasm(compiled.bytes, { entry: 2 })).toThrow(/Laminar trap 6/);
});

it('preserves deferred fatal diagnostics in the binary', () => {
    const compiled = compileWasmSource('1 + true', { typeErrors: 'defer' });
    expect(compiled.diagnostics.length).toBeGreaterThan(0);
    expect(() => runWasm(compiled.bytes)).toThrow(/type-mismatch/);
});

// Phase 7 of docs/done/allow-toplevel-errors.md: in defer mode an error beyond the entry's
// declared row traps. The value is left in the `error` global undecoded (a recorded limitation),
// so only the nonzero exit is asserted.
describe('uncaught top-level errors', () => {
    const trap = (source: string) => {
        const compiled = compileWasmSource(source, { typeErrors: 'defer' });
        expect(compiled.diagnostics).toEqual([]);
        let failure: { code?: string } | undefined;
        try {
            runWasm(compiled.bytes);
        } catch (error) {
            failure = error as { code?: string };
        }
        return failure;
    };

    it('traps when a top-level call throws beyond the entry row', () => {
        expect(
            trap(`type E = [Gone]
fn f() { throw Gone }
f()`),
        ).toMatchObject({ code: 'wasm-runtime' });
    });

    it('traps when a throwing function coerced to an empty-row callback escapes', () => {
        // The synthesized adapter's rest arm throws with an empty contract row. Before an
        // uncaught throw trapped, the error leaked through the callback call (whose ABI has no
        // error) and the later `try` swallowed it, so the program exited normally.
        expect(
            trap(`type E = [Gone]
fn f() { throw Gone }
run :: (mut () ={}> mut ()) => mut ()
fn run(mut cb) { cb() }
{run(f)
 try { 1 } catch { _ -> 2 }}`),
        ).toMatchObject({ code: 'wasm-runtime' });
    });
});

// Phase 3 of docs/plans/web-direct-wasm.md: the opt-in single-value mode keeps program stdout and
// the returned value apart, restores 64-bit integers and special floats exactly, and bounds the
// result separately from stdout and memory. The legacy U+001E protocol is untouched.
describe('single-value results', () => {
    const compile = (source: string, options: Parameters<typeof compileWasmSource>[1] = {}) =>
        compileWasmSource(source, { typeErrors: 'defer', ...options });
    const value = (source: string, options: Parameters<typeof runWasmValue>[1] = {}) => {
        const stdout: string[] = [];
        const { value } = runWasmValue(compile(source, { singleValue: true }).bytes, {
            ...options,
            stdout: (fragment) => stdout.push(fragment),
        });
        return { value, stdout: stdout.join('') };
    };
    const failure = (run: () => unknown) => {
        try {
            run();
        } catch (error) {
            return error as { code?: string; message: string };
        }
        throw Error('Expected a failure');
    };

    it('keeps a literal U+001E, control characters and a missing newline out of the result', () => {
        const run = value('{print("a\\u{1e}b\\u{1e}")\n "c\\u{1e}\\n"}');
        expect(run.stdout).toBe('a\u001eb\u001e\n');
        expect(run.value).toBe('c\u001e\n');
        // The result is never appended to stdout, in either direction.
        expect(value('7').stdout).toBe('');
        expect(value('7').value).toBe(7n);
    });

    it('decodes Unicode strings, chars and variants', () => {
        expect(value('"héllo \u{1f600} \\u{0}"').value).toBe('héllo \u{1f600} \u0000');
        expect(value("'\u{1f600}'").value).toBe('\u{1f600}');
        expect(value('Some("x")').value).toEqual({ kind: 'variant', name: 'Some', items: ['x'] });
        expect(value('None').value).toEqual({ kind: 'variant', name: 'None', items: [] });
        expect(value('()').value).toBeNull();
        expect(value('(true, "s")').value).toEqual([true, 's']);
    });

    it('restores nested signed and unsigned 64-bit integers exactly', () => {
        expect(
            value('(9223372036854775807, [: -9223372036854775808, 9007199254740993 :])').value,
        ).toEqual([9223372036854775807n, [-9223372036854775808n, 9007199254740993n]]);
        expect(
            value(
                'Some(U64.fromInteger(9223372036854775807) + U64.fromInteger(9223372036854775807))',
            ).value,
        ).toEqual({ kind: 'variant', name: 'Some', items: [18446744073709551614n] });
        expect(value('U32.fromInteger(4294967295)').value).toBe(4294967295n);
        expect(value('U8.fromInteger(200)').value).toBe(200n);
    });

    it('restores negative zero and non-finite floats', () => {
        const [zero, nan, inf, neg] = value('(-0.0, 0.0 / 0.0, 1.0 / 0.0, -(1.0 / 0.0))')
            .value as number[];
        expect(Object.is(zero, -0)).toBe(true);
        expect(nan).toBeNaN();
        expect(inf).toBe(Infinity);
        expect(neg).toBe(-Infinity);
        expect(value('2.5 * 1000000000000.0 * 1000000000000.0 * 1000000000000.0').value).toBe(
            2.5 * 1e12 * 1e12 * 1e12,
        );
        expect(value('0.1 + 0.2').value).toBe(0.1 + 0.2);
    });

    it('displays callables as the reference does', () => {
        const source = 'fn id(mut x) { x }\n(id, 1)';
        const outcome = runReplCell([], { id: 'c', text: source });
        if (outcome.kind !== 'value') throw Error('Expected a reference value');
        const reference = { text: outcome.value.replace(/ : .*$/s, '') };
        expect(reference.text).toBe('(<function>, 1)');
        const wasm = value(source).value;
        expect(wasm).toEqual([{ kind: 'function' }, 1n]);
        expect(formatReplValue(wasm, undefined).text).toBe(reference.text);
    });

    it('rejects an oversized result without parsing a partial value', () => {
        const big = failure(() => value('Vector.array(5000, 1)', { maxResultBytes: 100 }));
        expect(big.code).toBe('wasm-result-too-large');
        // A large string is refused before it is copied.
        const text = failure(() => value(`"${'0123456789'.repeat(100)}"`, { maxResultBytes: 100 }));
        expect(text.code).toBe('wasm-result-too-large');
        // Stdout is not counted against the result bound.
        expect(
            value('{print("0123456789012345678901234567890123456789")\n 1}', {
                maxResultBytes: 64,
            }).value,
        ).toBe(1n);
    });

    it('keeps output written before a trap and yields no value', () => {
        const stdout: string[] = [];
        const error = failure(() =>
            runWasmValue(
                compile('{print("before")\n Vector.array(20000, 1)}', {
                    singleValue: true,
                    maxMemoryPages: 1,
                }).bytes,
                { stdout: (fragment) => stdout.push(fragment) },
            ),
        );
        expect(error.code).toBe('wasm-runtime');
        expect(error.message).toMatch(/Laminar trap 1/);
        expect(stdout.join('')).toBe('before\n');
    });

    it('streams status runs without retaining stdout', () => {
        const compiled = compile('{print("hi")\n 3}', { exitCode: true });
        const seen: string[] = [];
        const run = runWasmStatus(compiled.bytes, { stdout: (fragment) => seen.push(fragment) });
        expect(run.status).toBe(3);
        expect(seen.join('')).toBe('hi\n');
        expect(failure(() => runWasmStatus(compile('1').bytes)).code).toBe('wasm-result');
    });

    it('leaves the legacy protocol bytes unchanged', () => {
        const legacy = runWasm(compile('{print("x")\n 5}').bytes);
        expect(legacy.text).toBe('x\n\u001e5\n');
        expect(legacy.results).toEqual([5]);
        expect(legacy.output).toBe('x\n');
        const plain = runWasm(compile('"a\\u{1e}"').bytes);
        expect(plain.text).toBe('\u001e"a\\u001e"\n');
        // The two modes do not run each other's modules.
        expect(failure(() => runWasm(compile('1', { singleValue: true }).bytes)).code).toBe(
            'wasm-result',
        );
        expect(failure(() => runWasmValue(compile('1').bytes)).code).toBe('wasm-result');
    });

    it('rejects options that do not combine with a single value', () => {
        const entries = compile('1\n2').program.units.filter((u) => !u.definition);
        expect(() => compile('1', { singleValue: true, exitCode: true })).toThrow(
            /single result value/,
        );
        expect(() =>
            compile('1\n2', {
                singleValue: true,
                dispatch: entries.map((u) => u.id),
            } as never),
        ).toThrow(/single result value/);
    });
});
