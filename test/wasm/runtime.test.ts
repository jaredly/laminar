import { describe, expect, it } from 'bun:test';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { compileWasmSource } from '../../src/compiler-core.ts';
import { runWasm } from '../../src/backends/wasm/run.ts';
import { buildAndRunWasm } from '../../src/backends/wasm/build.ts';
import { checkedEntry, returned } from '../backend/checked-entry.ts';

const run = (source: string) => runWasm(compileWasmSource(checkedEntry(source)).bytes).results[0];
const cases: [string, string, unknown][] = [
    [
        'projects a nominal wrapper after a type-changing swap',
        'type R := {a: Int}\n{let x = 0\n x := R.{a: 7}\n x.a}',
        7,
    ],
    [
        'projects a nominal wrapper after a type-changing call',
        'type R := {a: Int}\nfn set(~x) {x := R.{a: 9}}\n{let x = 0\n set(~x)\n x.a}',
        9,
    ],
    [
        'projects a nested slot after changing its type',
        'type R := {a: Int}\n{let x = {p: 0, q: true}\n x.p := R.{a: 11}\n (x.p.a, x.q)}',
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
        '{let x = -U8.fromInteger(1)\n (dup(~x) == U8.fromInteger(255), x / U8.fromInteger(3))}',
        [true, 85],
    ],
    [
        'negative shift payload',
        'try {bitShiftLeft(U8.fromInteger(1), -7)} catch {NegativeShift(n) -> U8.fromInteger(n)}',
        249,
    ],
    [
        'invalid char payload',
        'try {let _ = Char.fromCode(55296)\n 0} catch {InvalidCharCode(n) -> n}',
        55296,
    ],
    [
        'invalid conversion payload',
        'try {let _ = Float.trunc(9223372036854775808.0)\n 0.0} catch {IntConversion(n) -> n}',
        9223372036854775808,
    ],
    [
        'array error payload',
        'try {let _ = Vector.array(-3, 0)\n 0} catch {InvalidArrayLength(n) -> n}',
        -3,
    ],
    [
        'index error payload',
        '{let v = [:1, 2:]\n try {v[3] := 5} catch {IndexOutOfBounds({index, length}) -> index + length}}',
        5,
    ],
    [
        'slice error payload',
        '{let v = [:1, 2:]\n try {let s = ~Vector.slice(0, 3, ~v)\n Vector.size(~s)} catch {InvalidSlice({end, length, start}) -> end + length + start}}',
        5,
    ],
    [
        'assertion payload',
        'try {assert(false)\n "ok"} catch {AssertionFailed(message) -> message}',
        'The condition is false',
    ],
    ['random error payload', 'try {random(0)} catch {InvalidRandomBound(n) -> n}', 0],
];
for (const [name, source, expected] of cases)
    it(name, () => expect(run(source)).toEqual(returned(expected)));

it('reclaims the arena between successful calls on the same instance', () => {
    const bytes = compileWasmSource('{let v = [:1, 2, 3:]\n v}').bytes;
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
    expect(() => runWasm(compiled.bytes)).toThrow(/Laminar trap 1/);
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
        await buildAndRunWasm(compileWasmSource('1').concrete, { expected: [2] });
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

// Phase 7 of docs/plans/allow-toplevel-errors.md: in defer mode an error beyond the entry's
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
            trap(`type E := [Gone]
fn f() { throw Gone }
f()`),
        ).toMatchObject({ code: 'wasm-runtime' });
    });

    it('traps when a throwing function coerced to an empty-row callback escapes', () => {
        // The synthesized adapter's rest arm throws with an empty contract row. Before an
        // uncaught throw trapped, the error leaked through the callback call (whose ABI has no
        // error) and the later `try` swallowed it, so the program exited normally.
        expect(
            trap(`type E := [Gone]
fn f() { throw Gone }
run :: (() ={}> ()) => ()
fn run(cb) { cb() }
{run(f)
 try { 1 } catch { _ -> 2 }}`),
        ).toMatchObject({ code: 'wasm-runtime' });
    });
});
