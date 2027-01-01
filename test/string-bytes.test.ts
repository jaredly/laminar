import { describe, expect, it } from 'bun:test';
import {
    backendAvailable,
    executionEnabled,
    expectRun,
    type BackendName,
} from './backend/backends.ts';
import { byteVector, illFormed, wellFormed } from './backend/utf8-samples.ts';
import { checkedEntry } from './backend/checked-entry.ts';
import { resourceMetrics } from './backend/resource-metrics.ts';

const decode = (bytes: readonly number[]) => `{
    let mut bytes = ${byteVector(bytes)}
    match String.fromUtf8(~bytes) {
        Result.Ok(text) -> (text, -1, bytes)
        Result.Err({offset}) -> ("", offset, bytes)
    }
}`;

const program = `{
    let empty = String.toUtf8("")
    let mixed = String.toUtf8("hé€😀")
    let mut copy = dup(~mixed)
    let back = match String.fromUtf8(~copy) {
        Result.Ok(text) -> text
        Result.Err(_) -> "<error>"
    }
    let mut none = String.toUtf8("")
    let nothing = match String.fromUtf8(~none) {
        Result.Ok(text) -> text
        Result.Err(_) -> "<error>"
    }
    let mut whole = String.toUtf8("héllo")
    let part = match String.fromUtf8(~Vector.slice(1, 5, ~whole)) {
        Result.Ok(text) -> (text, -1)
        Result.Err({offset}) -> ("", offset)
    }
    let inside = match String.fromUtf8(~Vector.slice(2, 4, ~whole)) {
        Result.Ok(text) -> (text, -1)
        Result.Err({offset}) -> ("", offset)
    }
    (empty, mixed, back, nothing, part, inside, whole)
}`;

const expected = [
    [],
    [104, 195, 169, 226, 130, 172, 240, 159, 152, 128],
    'hé€😀',
    '',
    ['éll', -1],
    ['', 0],
    [104, 195, 169, 108, 108, 111],
];

const backends: readonly BackendName[] = ['reference', 'ts', 'native', 'go', 'wasm'];
/** C and Go run where they are selected, and the others always. */
const runs = (name: BackendName) =>
    name === 'native' || name === 'go' ? executionEnabled(name) : backendAvailable(name);

for (const backend of backends)
    describe.skipIf(!runs(backend))(`UTF-8 bytes on ${backend}`, () => {
        it('converts both ways, including slices', () => expectRun(backend, program, { expected }));

        it.each(wellFormed)('decodes %s', (_, bytes, text) =>
            expectRun(backend, decode(bytes), { expected: [text, -1, [...bytes]] }),
        );

        it.each(illFormed)('rejects %s', (_, bytes, offset) =>
            expectRun(backend, decode(bytes), { expected: ['', offset, [...bytes]] }),
        );
    });

/** Each leaves something for the program to drop: an argument, a result, or both. */
const uses: readonly (readonly [name: string, source: string, expected: unknown])[] = [
    [
        'passes the natives as functions',
        `{
    let encode = String.toUtf8
    let mut bytes = encode("ok€")
    let decoded = String.fromUtf8
    let good = match decoded(~bytes) {
        Result.Ok(text) -> text
        Result.Err(_) -> "<error>"
    }
    let bad = match decoded(~Vector.slice(0, 3, ~bytes)) {
        Result.Ok(_) -> -1
        Result.Err({offset}) -> offset
    }
    (good, bad, bytes)
}`,
        ['ok€', 2, [111, 107, 226, 130, 172]],
    ],
    [
        'drops results that nothing reads',
        `fn text(n) {"n=\${n}"}
{
    let encode = String.toUtf8
    let decoded = String.fromUtf8
    let _ = String.toUtf8(text(1))
    let _ = encode(text(2))
    let mut bytes = String.toUtf8(text(3))
    let _ = String.fromUtf8(~bytes)
    let _ = decoded(~bytes)
    Vector.size(~bytes)
}`,
        3,
    ],
    [
        'keeps a string that is used again',
        `fn text(n) {"n=\${n}"}
{
    let s = text(1)
    let bytes = String.toUtf8(s)
    (s, bytes)
}`,
        ['n=1', [110, 61, 49]],
    ],
    [
        'shares no storage between text and bytes',
        `fn text(n) {"n=\${n}"}
{
    let s = text(1)
    let mut bytes = String.toUtf8(s)
    let before = String.fromUtf8(~bytes)
    try { bytes[0] = U8.fromInteger(78) } catch { _ -> () }
    (s, before, String.fromUtf8(~bytes))
}`,
        [
            'n=1',
            { kind: 'variant', name: 'Ok', items: ['n=1'] },
            { kind: 'variant', name: 'Ok', items: ['N=1'] },
        ],
    ],
    [
        'decodes a field, a lens parameter and a constant',
        `const kept = String.toUtf8("ké")
fn decode(~bytes: ~Vector(U8)) {String.fromUtf8(~bytes)}
{
    let mut r = {name: "r", bytes: String.toUtf8("é")}
    (String.fromUtf8(~r.bytes), decode(~r.bytes), decode(~kept), kept, r.name)
}`,
        [
            { kind: 'variant', name: 'Ok', items: ['é'] },
            { kind: 'variant', name: 'Ok', items: ['é'] },
            { kind: 'variant', name: 'Ok', items: ['ké'] },
            [107, 195, 169],
            'r',
        ],
    ],
    [
        'leaves the names of its helpers to the program',
        `fn utf8(n: Int) {n + 1}
fn lm_utf8_valid_length(n: Int) {n + 2}
{
    let mut bytes = String.toUtf8("a")
    (utf8(1), lm_utf8_valid_length(1), String.fromUtf8(~bytes))
}`,
        [2, 3, { kind: 'variant', name: 'Ok', items: ['a'] }],
    ],
];

for (const backend of backends)
    describe.skipIf(!runs(backend))(`UTF-8 bytes as values on ${backend}`, () => {
        it.each(uses)('%s', (_, source, expected) => expectRun(backend, source, { expected }));
    });

describe.skipIf(!executionEnabled('native'))('what UTF-8 conversion allocates', () => {
    // A string is its length, one word, and its bytes. A vector's buffer has the bytes alone.
    it('makes one block for the bytes and one for the text', async () => {
        const { results, metrics } = await resourceMetrics(`fn text(n) {"n=\${n}"}
{
    let mut bytes = String.toUtf8(text(12))
    String.fromUtf8(~bytes)
}`);
        expect(results).toEqual([{ kind: 'variant', name: 'Ok', items: ['n=12'] }]);
        expect(metrics).toMatchObject({
            allocations: 3,
            frees: 3,
            liveBytes: 0,
            payloadBytes: 12 + 4 + 12,
            retains: 0,
            releases: 3,
            copiedBytes: 12,
        });
    });

    it('makes nothing for empty text or an error', async () => {
        const { results, metrics } = await resourceMetrics(`{
    let mut none = String.toUtf8("")
    let mut bytes = [:U8.fromInteger(97), U8.fromInteger(255):]
    (String.fromUtf8(~none), String.fromUtf8(~bytes))
}`);
        expect(results).toEqual([
            [
                { kind: 'variant', name: 'Ok', items: [''] },
                { kind: 'variant', name: 'Err', items: [[1]] },
            ],
        ]);
        // The one block is the literal's buffer.
        expect(metrics).toMatchObject({ allocations: 1, frees: 1, liveBytes: 0, copiedBytes: 0 });
    });

    it.each(uses)('frees everything when it %s', async (_, source) => {
        const { metrics } = await resourceMetrics(checkedEntry(source));
        expect(metrics.liveBlocks).toBe(0);
        expect(metrics.liveBytes).toBe(0);
        expect(metrics.releases).toBe(metrics.allocations + metrics.retains);
    });
});
