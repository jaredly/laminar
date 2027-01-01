/**
 * `String.toUtf8` and `String.fromUtf8` on direct Wasm, with both storages of a `Vector(U8)`. A
 * program that lends an element to a function it does not know keeps a boxed slot for each byte;
 * any other keeps the bytes inline.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { compileWasmSource } from '../backend/checked-source.ts';
import { byteVector, illFormed, wellFormed } from '../backend/utf8-samples.ts';
import { runWasmValue } from '@/src/backends/wasm/run.ts';
import { printWasm } from '@/src/backends/wasm/print.ts';
import { lowerWasm } from '@/src/backends/wasm/lower.ts';
import { checkOptions, startModule } from '@/src/backends/wasm/lower/module.ts';
import { classifyDirectCodes } from '@/src/backends/wasm/lower/direct-abi.ts';
import { selectStoragePlans } from '@/src/backends/wasm/lower/access.ts';

setDefaultTimeout(120_000);

const options = { maxMemoryPages: 4096, singleValue: true };
const compile = (source: string, optimize = true, poisonReclaimed = false) =>
    compileWasmSource(source, { ...options, poisonReclaimed, optimization: { optimize } });

/** How many bytes each element of a `Vector(U8)` takes inline, or undefined for boxed slots. */
function byteStride(source: string): number | undefined {
    const concrete = compile(source).concrete();
    const low = startModule(concrete, options, checkOptions(concrete, options));
    classifyDirectCodes(low);
    selectStoragePlans(low);
    return [...low.storagePlans.values()].find((plan) => plan.fields[0]?.kind === 'u8')?.stride;
}

const run = (source: string, poison = false) => {
    const value = runWasmValue(compile(source, true, poison).bytes).value;
    expect(runWasmValue(compile(source, false, poison).bytes).value).toEqual(value);
    return value;
};

const storages = [
    { name: 'inline', stride: 1, declarations: '', use: '()' },
    {
        name: 'boxed',
        stride: undefined,
        declarations: `fn bump(mut ~x: mut ~U8) { x = dup(~x) + U8.fromInteger(1)
 () }
fn lend(f, mut ~e) { f(~e) }
`,
        use: `try { let mut other = [:U8.fromInteger(1):]
  lend(bump, ~other[0]) } catch { mut IndexOutOfBounds(_) -> () }`,
    },
] as const;

for (const { name, stride, declarations, use } of storages)
    describe(`UTF-8 bytes in ${name} storage`, () => {
        const program = (body: string) => `${declarations}{ ${use}\n ${body} }`;
        const decode = (bytes: readonly number[]) =>
            program(`let mut bytes = ${byteVector(bytes)}
  match String.fromUtf8(~bytes) {
    Result.Ok(text) -> (text, -1, bytes)
    Result.Err({offset}) -> ("", offset, bytes)
  }`);
        const words = (bytes: readonly number[]) => bytes.map(BigInt);

        it.each(wellFormed)('decodes %s', (_, bytes, text) => {
            expect(byteStride(decode(bytes))).toBe(stride);
            expect(run(decode(bytes))).toEqual([text, -1n, words(bytes)]);
        });

        it.each(illFormed)('rejects %s', (_, bytes, offset) => {
            expect(byteStride(decode(bytes))).toBe(stride);
            expect(run(decode(bytes))).toEqual(['', BigInt(offset), words(bytes)]);
        });

        it('copies both ways, and leaves the input as it was', () => {
            const source = program(`try {
  let text = "hé€😀"
  let mut one = String.toUtf8(text)
  let mut two = String.toUtf8(text)
  let back = match String.fromUtf8(~one) { Result.Ok(s) -> s
    Result.Err(_) -> "<error>" }
  one[0] = U8.fromInteger(72)
  Vector.swapElements(1, 2, ~two)
  let none = String.toUtf8("")
  (text, back, one, two, none)
} catch { mut IndexOutOfBounds(_) -> ("", "", [::], [::], [::]) }`);
            expect(byteStride(source)).toBe(stride);
            const tail = [226, 130, 172, 240, 159, 152, 128];
            expect(run(source)).toEqual([
                'hé€😀',
                'hé€😀',
                words([72, 195, 169, ...tail]),
                words([104, 169, 195, ...tail]),
                [],
            ]);
        });

        it('decodes a slice, counting the offset from its start', () => {
            const source = `fn at(start, end, mut ~bytes) {
  try { match String.fromUtf8(~Vector.slice(start, end, ~bytes)) {
    Result.Ok(text) -> (text, -1)
    Result.Err({offset}) -> ("", offset)
  } } catch { mut InvalidSlice(_) -> ("", -2) }
}
${program(`let mut whole = String.toUtf8("héllo")
  (at(1, 5, ~whole), at(0, 2, ~whole), at(2, 2, ~whole))`)}`;
            expect(byteStride(source)).toBe(stride);
            expect(run(source)).toEqual([
                ['éll', -1n],
                ['', 1n],
                ['', -1n],
            ]);
        });

        it('works as a function value', () => {
            const source = program(`let encode = String.toUtf8
  let decode = String.fromUtf8
  let mut bytes = encode("né")
  match decode(~bytes) { Result.Ok(text) -> text
    Result.Err(_) -> "<error>" }`);
            expect(byteStride(source)).toBe(stride);
            expect(run(source)).toBe('né');
        });

        it('gives back what a pass of a loop made, and keeps what outlives it', () => {
            const loop = (body: string, passes = 3) =>
                program(`let mut last = ""
  let mut older = String.toUtf8("né")
  let mut total = 0
  for i in 0..${passes} { ${body} }
  (last, total)`);
            const rewinds = (body: string) =>
                printWasm(lowerWasm(compile(loop(body)).concrete())).split(
                    '(global.set $heap (local.get $v',
                ).length - 1;
            const dropped = `let mut bytes = String.toUtf8("é\${i}")
    total = total + Vector.size(~bytes)
    match String.fromUtf8(~bytes) { Result.Ok(text) -> { total = total + String.byteCount(text) }
      Result.Err({offset}) -> { total = total + offset } }`;
            // The text is a copy, so to drop it touches nothing that is older than the pass.
            const fromOlder = `match String.fromUtf8(~older) {
      Result.Ok(text) -> { total = total + String.byteCount(text) }
      Result.Err({offset}) -> { total = total + offset } }`;
            const kept = `let mut bytes = String.toUtf8("é\${i}")
    match String.fromUtf8(~bytes) { mut Result.Ok(text) -> { last = text }
      Result.Err(_) -> () }`;
            const none = rewinds('total = i');
            expect(rewinds(dropped)).toBe(none);
            expect(rewinds(fromOlder)).toBe(none);
            expect(rewinds(kept)).toBe(none - 1);
            expect(run(loop(dropped, 10), true)).toEqual(['', 60n]);
            expect(run(loop(fromOlder, 10), true)).toEqual(['', 30n]);
            expect(run(loop(kept, 10), true)).toEqual(['é9', 0n]);
        });
    });
