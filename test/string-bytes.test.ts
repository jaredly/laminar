import { describe, expect, it } from 'bun:test';
import { backendAvailable, expectRun, type BackendName } from './backend/backends.ts';
import { byteVector, illFormed, wellFormed } from './backend/utf8-samples.ts';
import { checkSource } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';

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

const backends: readonly BackendName[] = ['reference', 'ts'];

for (const backend of backends)
    describe.skipIf(!backendAvailable(backend))(`UTF-8 bytes on ${backend}`, () => {
        it('converts both ways, including slices', () => expectRun(backend, program, { expected }));

        it.each(wellFormed)('decodes %s', (_, bytes, text) =>
            expectRun(backend, decode(bytes), { expected: [text, -1, [...bytes]] }),
        );

        it.each(illFormed)('rejects %s', (_, bytes, offset) =>
            expectRun(backend, decode(bytes), { expected: ['', offset, [...bytes]] }),
        );
    });

describe('UTF-8 bytes as values', () => {
    it('passes the natives as functions', () => {
        expect(
            executeTypedProgram(
                checkSource(`{
    let encode = String.toUtf8
    let mut bytes = encode("ok")
    let decoded = String.fromUtf8
    match decoded(~bytes) {
        Result.Ok(text) -> text
        Result.Err(_) -> "<error>"
    }
}`),
            ),
        ).toBe('ok');
    });
});
