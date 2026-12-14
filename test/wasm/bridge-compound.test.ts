// Stage 2 phase 1: the recursive wire-type model and its reference codec. Round trips, strict
// host input rules and malformed-frame rejections, all against `bridge.ts` alone (no Wasm).
//
// ## Spike findings: how the concrete IR boxes a union case (from `src/backends/wasm/lower.ts`)
//
// - A union value is always `make_union(constructorTag, payloadRef)`: an 8-byte box holding the
//   i32 constructor tag and ONE payload reference (see `raise` and `clone`).
// - Zero positional payloads (nullary): the payload reference is the `unit` value. `mapConcreteCase`
//   may report `storage: 'none'` for a case erased to a `tag` field; the wire codec carries no
//   items for a nullary case either way.
// - One positional payload: the payload reference points straight at the payload's own layout
//   (`mapConcreteCase` returns `items: [payloadLayout]`).
// - Several positional payloads: the single payload reference points at a TUPLE RECORD layout
//   whose children are the individual payloads. The printer proves it: for `arity > 1` it reads
//   each payload with `call(printer(c), load(load(p, 4), n * 4))` — one dereference to the tuple,
//   then one load per member. `mapConcreteCase` returns the tuple as `payloadLayout` with one
//   `items` entry per member.
// - The `error` global holds exactly this union box: `raise(b, name, payload)` pushes
//   `make_union(i32(tag(spelling)), payload)` with `payload` defaulting to `unit`, so a payload
//   error's `error` is the same union as any union value, with the boxed payload at offset 4.
//
// So the design assumption holds — one payload reference per case, several positional payloads
// grouped as the tuple-record layout dictates. The wire format (discriminator, then the case's
// positional payloads in order) needs no adjustment; only the stage-3 guest codecs must box and
// unbox the tuple record, and the public JS shape (`{ tag, items }`) already mirrors it.
import { describe, expect, it } from 'bun:test';
import {
    BRIDGE_VERSION,
    HEADER_BYTES,
    STATUS_DECLARED_ERROR,
    STATUS_OK,
    assertWireValue,
    encodedSize,
    readArgumentFrame,
    readOutcomeFrame,
    readWireValue,
    writeArgumentFrame,
    writeErrorOutcomeFrame,
    writeOutcomeFrame,
    writeWireValue,
    type WasmScalarKind,
    type WasmWireType,
    type WasmWireUnion,
    type WireJsValue,
} from '../../src/backends/wasm/bridge.ts';

const scalar = (scalar: WasmScalarKind): WasmWireType => ({ tag: 'scalar', scalar, layout: '' });
const str: WasmWireType = { tag: 'string', layout: '' };
const bytes: WasmWireType = { tag: 'bytes', layout: '' };
const record = (fields: readonly (readonly [string, WasmWireType])[]): WasmWireType => ({
    tag: 'record',
    fields: fields.map(([name, type]) => ({ name, type })),
    layout: '',
});
const union = (
    cases: readonly { readonly name: string; readonly payload: readonly WasmWireType[] }[],
): WasmWireType => ({
    tag: 'union',
    cases: cases.map((entry, index) => ({
        name: entry.name,
        discriminator: index + 1,
        payload: entry.payload,
    })),
    layout: '',
});
const vector = (element: WasmWireType): WasmWireType => ({
    tag: 'vector',
    element,
    container: 'vector',
    layout: '',
});

/** Encode one value through an argument frame and decode it back. */
const roundTrip = (type: WasmWireType, value: unknown): WireJsValue => {
    const frame = writeArgumentFrame([type], [value]);
    const read = readWireValue(type, new DataView(frame.buffer), 0, frame.length);
    expect(read.next).toBe(frame.length);
    return read.value;
};

const errorsOf = (
    cases: readonly { readonly name: string; readonly payload: readonly WasmWireType[] }[],
): WasmWireUnion => union(cases) as WasmWireUnion;

describe('wasm bridge: bridge version and frame header', () => {
    it('is bridge version 2 and keeps the eight-byte outcome header', () => {
        expect(BRIDGE_VERSION).toBe(2);
        expect(HEADER_BYTES).toBe(8);
        const frame = writeOutcomeFrame(scalar('unit'), null);
        const view = new DataView(frame.buffer);
        expect(view.getUint32(0, true)).toBe(0);
        expect(view.getUint32(4, true)).toBe(STATUS_OK);
        const declared = writeErrorOutcomeFrame(errorsOf([{ name: 'Boom', payload: [] }]), {
            tag: 'Boom',
        });
        expect(new DataView(declared.buffer).getUint32(4, true)).toBe(STATUS_DECLARED_ERROR);
    });
});

describe('wasm bridge: scalar and string round trips', () => {
    it('round-trips bigint scalars at their endpoints', () => {
        expect(roundTrip(scalar('int'), -(2n ** 63n))).toBe(-(2n ** 63n));
        expect(roundTrip(scalar('int'), 2n ** 63n - 1n)).toBe(2n ** 63n - 1n);
        expect(roundTrip(scalar('u64'), 0n)).toBe(0n);
        expect(roundTrip(scalar('u64'), 2n ** 64n - 1n)).toBe(2n ** 64n - 1n);
        expect(roundTrip(scalar('u32'), 0xffffffff)).toBe(0xffffffff);
    });

    it('round-trips a string with a BOM, a NUL and astral characters', () => {
        const text = '﻿nulbyte\n☃ \u{1F600}';
        expect(roundTrip(str, text)).toBe(text);
        expect(() => assertWireValue(str, '\uD800')).toThrow(/unpaired surrogate/);
    });
});

describe('wasm bridge: bytes', () => {
    it('round-trips bytes, honouring byteOffset and length, as a fresh copy', () => {
        const backing = new Uint8Array([9, 1, 2, 3, 9]);
        const input = new Uint8Array(backing.buffer, 1, 3);
        const out = roundTrip(bytes, input) as Uint8Array;
        expect(out instanceof Uint8Array).toBe(true);
        expect([...out]).toEqual([1, 2, 3]);
        // The output is never a view of the input frame (and, in the loader, of linear memory).
        expect(out.buffer).not.toBe(backing.buffer);
        out[0] = 42;
        expect(backing[1]).toBe(1);
    });

    it('rejects a number array as bytes', () => {
        expect(() => assertWireValue(bytes, [1, 2, 3])).toThrow(/Uint8Array/);
    });
});

describe('wasm bridge: records', () => {
    const point = record([
        ['x', scalar('u32')],
        ['name', str],
        ['flags', vector(scalar('bool'))],
    ]);

    it('round-trips a nested record', () => {
        const value = { x: 7, name: 'héllo', flags: [true, false, true] };
        expect(roundTrip(point, value)).toEqual(value);
    });

    it('round-trips an empty record and an empty vector', () => {
        expect(roundTrip(record([]), {})).toEqual({});
        expect(roundTrip(vector(scalar('u32')), [])).toEqual([]);
        expect(roundTrip(vector(record([])), [{}, {}, {}])).toEqual([{}, {}, {}]);
    });

    it('round-trips a vector of records of vectors', () => {
        const type = vector(
            record([
                ['tag', str],
                ['nums', vector(scalar('u32'))],
            ]),
        );
        const value = [
            { tag: 'a', nums: [1, 2] },
            { tag: 'b', nums: [] },
            { tag: 'c', nums: [0xffffffff] },
        ];
        expect(roundTrip(type, value)).toEqual(value);
    });

    it('rejects a record with a missing or extra field', () => {
        expect(() => assertWireValue(point, { x: 1, name: 'a' })).toThrow(/missing field "flags"/);
        expect(() => assertWireValue(point, { x: 1, name: 'a', flags: [], extra: 2 })).toThrow(
            /unexpected field/,
        );
        expect(() => assertWireValue(point, [1, 2, 3])).toThrow(/plain object/);
        expect(() => assertWireValue(point, null)).toThrow(/plain object/);
    });

    it('rejects an array with a hole', () => {
        // eslint-disable-next-line no-sparse-arrays
        const holey = [1, , 3];
        expect(() => assertWireValue(vector(scalar('u32')), holey)).toThrow(/hole/);
    });

    it('sets a __proto__ field key with defineProperty, never the prototype', () => {
        const type = record([
            ['__proto__', scalar('u32')],
            ['x', scalar('bool')],
        ]);
        const input = {} as Record<string, unknown>;
        Object.defineProperty(input, '__proto__', {
            value: 7,
            enumerable: true,
            writable: true,
            configurable: true,
        });
        input['x'] = true;
        const out = roundTrip(type, input) as object;
        expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
        const descriptor = Object.getOwnPropertyDescriptor(out, '__proto__');
        expect(descriptor?.value).toBe(7);
        // The literal spelling would set the prototype and lose the field: it must be rejected.
        expect(() => assertWireValue(type, { __proto__: 7, x: true })).toThrow(/missing field/);
    });
});

describe('wasm bridge: unions', () => {
    const shape = union([
        { name: 'Empty', payload: [] },
        { name: 'One', payload: [scalar('u32')] },
        { name: 'Two', payload: [scalar('int'), str] },
    ]);

    it('round-trips nullary, single and several positional payloads', () => {
        expect(roundTrip(shape, { tag: 'Empty' })).toEqual({ tag: 'Empty' });
        expect(roundTrip(shape, { tag: 'One', items: [5] })).toEqual({ tag: 'One', items: [5] });
        expect(roundTrip(shape, { tag: 'Two', items: [-(2n ** 63n), 'x'] })).toEqual({
            tag: 'Two',
            items: [-(2n ** 63n), 'x'],
        });
    });

    it('omits items for a nullary case on the wire and on output', () => {
        const frame = writeArgumentFrame([shape], [{ tag: 'Empty' }]);
        expect(frame.length).toBe(4);
        const out = readWireValue(shape, new DataView(frame.buffer), 0, frame.length);
        expect(Object.prototype.hasOwnProperty.call(out.value, 'items')).toBe(false);
    });

    it('encodes the one-based canonical discriminator, then the payloads', () => {
        const frame = writeArgumentFrame([shape], [{ tag: 'Two', items: [1n, 'hi'] }]);
        const view = new DataView(frame.buffer);
        expect(view.getUint32(0, true)).toBe(3);
        expect(view.getBigInt64(4, true)).toBe(1n);
        expect(view.getUint32(12, true)).toBe(2);
        expect(frame.slice(16)).toEqual(Buffer.from('hi'));
    });

    it('rejects an unknown tag, wrong arity, items on a nullary case and holes', () => {
        expect(() => assertWireValue(shape, { tag: 'Nope' })).toThrow(/not a declared case/);
        expect(() => assertWireValue(shape, { tag: 'One', items: [1, 2] })).toThrow(
            /expects 1 items, got 2/,
        );
        expect(() => assertWireValue(shape, { tag: 'One' })).toThrow(/expects 1 items/);
        expect(() => assertWireValue(shape, { tag: 'Empty', items: [1] })).toThrow(
            /carries no items/,
        );
        // A length-matching sparse array still has a hole: the arity check passes, the hole one
        // does not.
        // eslint-disable-next-line no-sparse-arrays
        expect(() => assertWireValue(shape, { tag: 'Two', items: [, 'x'] })).toThrow(/hole/);
    });

    it('rejects a bad discriminator on read', () => {
        const frame = new Uint8Array(4);
        new DataView(frame.buffer).setUint32(0, 99, true);
        expect(() => readWireValue(shape, new DataView(frame.buffer), 0, frame.length)).toThrow(
            /not a declared case/,
        );
        new DataView(frame.buffer).setUint32(0, 0, true);
        expect(() => readWireValue(shape, new DataView(frame.buffer), 0, frame.length)).toThrow(
            /not a declared case/,
        );
    });
});

describe('wasm bridge: vectors and the count caps', () => {
    it('caps a zero-width-element vector at 2^24 elements', () => {
        const type = vector(scalar('unit'));
        // Three nullary elements encode as just the count: zero-width elements cannot bound the
        // count by remaining bytes, so the fixed cap applies.
        expect(roundTrip(type, [null, null, null])).toEqual([null, null, null]);
        const frame = new Uint8Array(4);
        new DataView(frame.buffer).setUint32(0, 2 ** 24 + 1, true);
        expect(() => readWireValue(type, new DataView(frame.buffer), 0, frame.length)).toThrow(
            /zero-width/,
        );
    });

    it('caps a claimed element count by the remaining bytes', () => {
        const type = vector(scalar('u32'));
        // One element's worth of data claiming ten elements.
        const frame = new Uint8Array(8);
        const view = new DataView(frame.buffer);
        view.setUint32(0, 10, true);
        view.setUint32(4, 1, true);
        expect(() => readWireValue(type, view, 0, frame.length)).toThrow(/exceeds the frame/);
    });

    it('rejects a truncated length prefix', () => {
        // A string claiming 100 bytes with only two present.
        const frame = new Uint8Array(7);
        const view = new DataView(frame.buffer);
        view.setUint32(0, 100, true);
        frame[4] = 'h'.charCodeAt(0);
        frame[5] = 'i'.charCodeAt(0);
        expect(() => readWireValue(str, view, 0, frame.length)).toThrow(/outside/);
    });

    it('rejects a bytes count larger than the frame', () => {
        const frame = new Uint8Array(7);
        const view = new DataView(frame.buffer);
        view.setUint32(0, 100, true);
        expect(() => readWireValue(bytes, view, 0, frame.length)).toThrow(/outside|exceeds/);
    });

    it('rejects invalid UTF-8 nested in a record', () => {
        const type = record([['s', str]]);
        // [u32 length = 1][0xC3 0x28]: a truncated two-byte sequence.
        const frame = new Uint8Array(6);
        const view = new DataView(frame.buffer);
        view.setUint32(0, 1, true);
        frame[4] = 0xc3;
        frame[5] = 0x28;
        expect(() => readWireValue(type, view, 0, frame.length)).toThrow(/not valid UTF-8/);
    });
});

describe('wasm bridge: outcome frames', () => {
    const bad = errorsOf([
        { name: 'Bad', payload: [scalar('u32'), str] },
        { name: 'Fine', payload: [] },
    ]);

    it('round-trips a declared error with a record-shaped payload union', () => {
        const frame = writeErrorOutcomeFrame(bad, { tag: 'Bad', items: [7, 'oops'] });
        const outcome = readOutcomeFrame(
            scalar('unit'),
            bad,
            new DataView(frame.buffer),
            0,
            frame.length,
        );
        expect(outcome).toEqual({
            status: STATUS_DECLARED_ERROR,
            error: { tag: 'Bad', items: [7, 'oops'] },
        });
    });

    it('round-trips a nullary declared error as just the discriminator', () => {
        const frame = writeErrorOutcomeFrame(bad, { tag: 'Fine' });
        // The four-byte payload is exactly the bridge-1 declared-error encoding.
        expect(frame.length).toBe(HEADER_BYTES + 4);
        const outcome = readOutcomeFrame(
            scalar('unit'),
            bad,
            new DataView(frame.buffer),
            0,
            frame.length,
        );
        expect(outcome.status).toBe(STATUS_DECLARED_ERROR);
        if (outcome.status !== STATUS_DECLARED_ERROR) return;
        expect(outcome.error).toEqual({ tag: 'Fine' });
        expect(Object.prototype.hasOwnProperty.call(outcome.error, 'items')).toBe(false);
    });

    it('rejects extra bytes, a missing error row and an invalid status', () => {
        // A payload length larger than the encoded string: trailing bytes.
        const frame = new Uint8Array(HEADER_BYTES + 8);
        const view = new DataView(frame.buffer);
        view.setUint32(0, 8, true);
        view.setUint32(4, STATUS_OK, true);
        view.setUint32(HEADER_BYTES, 2, true);
        frame[HEADER_BYTES + 4] = 'h'.charCodeAt(0);
        frame[HEADER_BYTES + 5] = 'i'.charCodeAt(0);
        expect(() => readOutcomeFrame(str, undefined, view, 0, frame.length)).toThrow(
            /does not match/,
        );
        const declared = writeErrorOutcomeFrame(bad, { tag: 'Fine' });
        expect(() =>
            readOutcomeFrame(
                scalar('unit'),
                undefined,
                new DataView(declared.buffer),
                0,
                declared.length,
            ),
        ).toThrow(/no error row/);
        view.setUint32(4, 2, true);
        expect(() => readOutcomeFrame(scalar('unit'), undefined, view, 0, frame.length)).toThrow(
            /invalid outcome status/,
        );
    });
});

describe('wasm bridge: sizes and strict input', () => {
    it('agrees that encodedSize is the argument frame length', () => {
        const type = record([
            ['a', vector(scalar('u32'))],
            ['b', union([{ name: 'X', payload: [str] }])],
        ]);
        const value = { a: [1, 2, 3], b: { tag: 'X', items: ['hé'] } };
        expect(encodedSize(type, value)).toBe(writeArgumentFrame([type], [value]).length);
    });

    it('rejects out-of-range and wrong-typed scalars', () => {
        expect(() => assertWireValue(scalar('u8'), 256)).toThrow(/out of range/);
        expect(() => assertWireValue(scalar('bool'), 1)).toThrow(/boolean/);
        expect(() => assertWireValue(scalar('int'), 5)).toThrow(/bigint/);
        expect(() => assertWireValue(scalar('float'), 'x')).toThrow(/number/);
        expect(() => writeArgumentFrame([scalar('u32')], [])).toThrow(/expected 1 arguments/);
    });
});
