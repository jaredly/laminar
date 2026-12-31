// The private binary bridge between the generated wasm-direct loader and the Wasm guest. It is
// versioned independently of the public boundary ABI (and is not derived from it). Values are
// signature-directed: the loader and the guest use the same `WasmBoundary` plan, so neither side
// tags or interprets values dynamically. There is no JSON on the wire.
//
// ## Frame layout
//
// All scalars are little-endian. An argument frame (loader -> guest, and guest -> host for a
// hosted operation) is the concatenation of the signature's parameters, in order:
//
//     unit          0 bytes
//     bool, u8      1 byte
//     u32           4 bytes
//     int, u64      8 bytes (two's complement; u64 is the same bit pattern, unsigned)
//     float         8 bytes (IEEE-754 bits)
//     string        u32 LE byte length, then that many UTF-8 bytes
//     bytes         u32 LE count, then that many raw bytes
//     record        the fields' encodings, concatenated in declaration order
//     union         u32 one-based canonical discriminator, then the case's positional payloads
//                   in order (a nullary case is just the discriminator)
//     vector        u32 LE count, then that many element encodings
//     ref           the encoding of the definition it names (a recursive nominal record or union;
//                   a back-reference changes nothing on the wire, only how a codec finds the type)
//
// A response/outcome frame (the guest's entry result, or the host's import response) starts with
// an eight-byte header and then a payload:
//
//     [u32 payloadLength][u32 status][payload]
//
// `payloadLength` excludes the eight-byte header. Status 0 means ok and the payload is the
// encoded result. Status 1 means a declared error and the payload is the encoded error-row
// union value (one-based canonical discriminator, then the case's positional payloads); the
// concrete union tag is found by case name, not by the discriminator number. Wire frames are not
// program values: they live in a reusable bridge scratch region rather than the ordinary
// allocation arena. The guest decodes them into ordinary values and resets the scratch cursor once
// the bytes are consumed. The loader services a host import by resetting the scratch cursor and
// allocating the response frame through the guest's `exports.scratch_allocate`.
//
// ## Guest exports in boundary mode
//
//     allocate, memory, heap, rng
//     reset () -> ()                  sets heap to the arena start, error to 0, and scratch cursor to its base
//     scratch_reset () -> ()          resets the scratch cursor without touching the arena
//     scratch_allocate(size i32) -> ptr i32
//     scratch_cursor, scratch_capacity, scratch_high_water (globals)
//     bridge_version (global)         exactly BRIDGE_VERSION
//     entry_<n>(argsPtr i32, argsLen i32) -> outcomePtr i32
//
// The loader calls `reset` *before* allocating the argument frame from scratch. The thunk never
// resets the arena; after copying the outcome the loader calls `reset` again. The scratch
// high-water tracks the largest frame, not the sum of host calls, and growing it consumes
// linear-memory pages like any other region (frames are placed above the heap in linear memory).
//
// ## Host import
//
//     laminar_host.host_call(operationId i32, argsPtr i32, argsLen i32) -> responsePtr i32
//
// Trap code 7 means an invalid bridge frame, status or limits violation. Trap code 8 means an
// oversized frame (a size beyond MAX_BRIDGE_FRAME_BYTES). Trap code 9 means a value nests deeper
// than the wire depth cap (`WasmBoundary.maxDepth`, `LM_WIRE_MAX_DEPTH` levels of recursive
// nominal, see `ref` below); the loader reports it as `invalid-value`. Codes 1-6 keep their
// existing meanings.
//
// ## Bridge version 4: scratch frames
//
// Version 4 moved wire frames out of the ordinary allocation arena into a separate reusable
// scratch region with `scratch_reset`/`scratch_allocate` exports and a scratch high-water global.
// The wire encoding and status codes are unchanged.
//
// ## Recursive nominals (bridge version 3)
//
// A recursive nominal record or union is a named definition in `WasmBoundary.definitions`; every
// position of it in a signature is a `ref { id }` into that table (the definition's own body
// refers back the same way), so wire types stay finite trees and codecs recurse by name. Each
// `ref` hop is one level: the outermost recursive value is level 1, `maxDepth` levels are accepted
// and one more is refused, in the loader and the guest, in both directions, exactly as the C, Go
// and TypeScript adapters count (`LM_WIRE_MAX_DEPTH`). Every codec threads the level as an
// argument, so there is no counter to unwind. List length is not depth.
// The loader indexes its per-program diagnostics at `trapCode - 10`, so codes below 10 are
// reserved for these built-in traps and never collide with a program diagnostic.

import { LM_WIRE_MAX_DEPTH } from '@/src/backend/boundary-wire.ts';

export const BRIDGE_VERSION = 4;
/** Largest argument or outcome payload; the generated loader enforces the same 64 MiB cap. */
export const MAX_BRIDGE_FRAME_BYTES = 64 * 1024 * 1024;
/**
 * Default execution-arena bound, in 64 KiB pages (256 pages, 16 MiB). Unlike the frame cap, this
 * is configurable: `WasmOptions.maxMemoryPages`, or the `maxMemoryPages` field of a
 * `wasm-direct-node` adapter's assembly. A frame under the cap can still exhaust a small arena.
 */
export const DEFAULT_MAX_MEMORY_PAGES = 256;
export const HOST_IMPORT_MODULE = 'laminar_host';
/** The guest trap for a value nested past the wire depth cap; the loader maps it to `invalid-value`. */
export const TRAP_WIRE_DEPTH = 9;
export const HOST_IMPORT_NAME = 'host_call';
export const STATUS_OK = 0;
export const STATUS_DECLARED_ERROR = 1;
/** [u32 payloadLength][u32 status] */
export const HEADER_BYTES = 8;

export type WasmScalarKind = 'unit' | 'bool' | 'u8' | 'u32' | 'int' | 'u64' | 'float';

/**
 * One signature position's wire type. Every node carries its concrete ABI layout id; an
 * unreachable declared operation has no concrete ABI and uses an empty string. The layout is
 * informational to the loader — the wire encoding is determined by `tag` — but the plan checks
 * it against the wire shape, so a mismatch can never reach the wire. Types are finite and
 * non-recursive in this stage: every codec walk has static depth (a list's length is not depth).
 */
export type WasmWireType =
    | { readonly tag: 'scalar'; readonly scalar: WasmScalarKind; readonly layout: string }
    | { readonly tag: 'string'; readonly layout: string }
    | { readonly tag: 'bytes'; readonly layout: string }
    | {
          readonly tag: 'record';
          readonly fields: readonly { readonly name: string; readonly type: WasmWireType }[];
          /**
           * Set for a nominal record: its concrete layout is a one-case union whose only case
           * (this concrete constructor name) wraps the field tuple. The wire bytes and the public
           * JS shape are those of a plain record, and the declaration, not this layout, decides
           * that; only the guest's conversion boxes and unboxes the case.
           */
          readonly nominal?: string;
          readonly layout: string;
      }
    | {
          readonly tag: 'union';
          readonly cases: readonly {
              readonly name: string;
              /** One-based canonical case-name discriminator; zero is invalid. */
              readonly discriminator: number;
              /** Positional payload types; empty for a nullary case. */
              readonly payload: readonly WasmWireType[];
          }[];
          readonly layout: string;
      }
    | {
          readonly tag: 'vector';
          readonly element: WasmWireType;
          /**
           * Which guest container the position is. The wire bytes (a `u32` count, then the
           * elements) and the public JS shape (an `Array`) are identical; only the guest's
           * conversion differs: a `Vector` is a contiguous slot array, a `List` is the prelude
           * `nil | cons` chain, converted by loops.
           */
          readonly container: 'list' | 'vector';
          readonly layout: string;
      }
    | {
          /**
           * A recursive nominal record or union, by index into `WasmBoundary.definitions`. The
           * `layout` is the concrete layout the position has (the definition's own layout).
           */
          readonly tag: 'ref';
          readonly id: number;
          readonly layout: string;
      };

export type WasmWireRecord = Extract<WasmWireType, { readonly tag: 'record' }>;
export type WasmWireUnion = Extract<WasmWireType, { readonly tag: 'union' }>;
export type WasmWireUnionCase = WasmWireUnion['cases'][number];
/** A named wire type a `ref` points at: a recursive nominal's body. */
export type WasmWireDefinition = WasmWireRecord | WasmWireUnion;
export type WasmWireRef = Extract<WasmWireType, { readonly tag: 'ref' }>;

/** A wire position's value. Stage 2 replaced the flat `{ kind, layout }` model with `WasmWireType`. */
export type WasmWireValue = WasmWireType;

export type WasmBoundaryEntry = {
    /** Export symbol (the JS method name). */
    readonly symbol: string;
    /** Index into `ConcreteProgram.entries`. */
    readonly entry: number;
    readonly parameters: readonly WasmWireValue[];
    readonly result: WasmWireValue;
    /** The entry's declared error row as a union value; undefined when the row is empty. */
    readonly errors: WasmWireUnion | undefined;
};

export type WasmBoundaryHost = {
    /** Stable hosted-operation identity. */
    readonly definition: string;
    /** Host JS method name. */
    readonly symbol: string;
    /** Stable integer; the operation's index in `boundary.operations`. */
    readonly operationId: number;
    readonly parameters: readonly WasmWireValue[];
    readonly result: WasmWireValue;
    /** The operation's declared error row as a union value; undefined when the row is empty. */
    readonly errors: WasmWireUnion | undefined;
};

export type WasmBoundary = {
    readonly bridgeVersion: typeof BRIDGE_VERSION;
    /**
     * The loader's lifecycle: `single` finishes the instance after its first entry; `repeatable`
     * returns it to Ready after any success or declared error, and still refuses forever after a
     * fatal, host-fault or invalid-value outcome (a trap runs no cleanup, so nothing is trusted).
     */
    readonly entryPolicy: 'single' | 'repeatable';
    /**
     * The named wire types `ref` nodes point into (recursive nominals), indexed by `ref.id`.
     * Their bodies may contain refs, including to themselves.
     */
    readonly definitions: readonly WasmWireDefinition[];
    /**
     * The recursion cap in levels of `ref` nesting. It is `LM_WIRE_MAX_DEPTH` unless the direct
     * profiles' wire cap is lowered for an engine that cannot hold that many guest frames.
     */
    readonly maxDepth: number;
    readonly entries: readonly WasmBoundaryEntry[];
    readonly hosts: readonly WasmBoundaryHost[];
};

/** Fixed encoded width in bytes, or `undefined` for the length-prefixed kinds. */
export const fixedWidth = (type: WasmWireType): number | undefined => {
    if (type.tag !== 'scalar') return undefined;
    switch (type.scalar) {
        case 'unit':
            return 0;
        case 'bool':
        case 'u8':
            return 1;
        case 'u32':
            return 4;
        case 'int':
        case 'u64':
        case 'float':
            return 8;
    }
};

/**
 * What a codec needs besides the wire type: the definitions its `ref` nodes point into and the
 * recursion cap. A boundary without recursive nominals needs neither, so tests can omit it.
 */
export type WireScope = Pick<WasmBoundary, 'definitions' | 'maxDepth'>;
const NO_SCOPE: WireScope = { definitions: [], maxDepth: LM_WIRE_MAX_DEPTH };

const definitionOf = (type: WasmWireRef, scope: WireScope): WasmWireDefinition =>
    scope.definitions[type.id] ?? fail(`ref ${type.id} names no wire definition`);

/** Entering a `ref` is one level; the cap itself is allowed, one more is not. */
const enterRef = (type: WasmWireRef, scope: WireScope, depth: number): WasmWireDefinition => {
    if (depth >= scope.maxDepth)
        fail(`value nests deeper than the ${scope.maxDepth}-level wire depth cap`);
    return definitionOf(type, scope);
};

/**
 * The smallest encoded width one element of this type can have. A vector's claimed element count
 * must fit its remaining bytes at this width; a zero-width element (such as `Vector(())`) gets a
 * fixed element cap instead. A recursive `ref` contributes nothing while its own definition is
 * being measured (a safe underestimate); the generated codecs use the same rule.
 */
const minimumWidth = (
    type: WasmWireType,
    scope: WireScope,
    open: readonly number[] = [],
): number => {
    switch (type.tag) {
        case 'scalar':
            return fixedWidth(type)!;
        case 'string':
        case 'bytes':
        case 'vector':
            return 4;
        case 'record':
            return type.fields.reduce(
                (total, field) => total + minimumWidth(field.type, scope, open),
                0,
            );
        case 'union': {
            let best = Infinity;
            for (const entry of type.cases) {
                let total = 4;
                for (const payload of entry.payload) total += minimumWidth(payload, scope, open);
                if (total < best) best = total;
            }
            return best === Infinity ? fail('union has no cases') : best;
        }
        case 'ref':
            return open.includes(type.id)
                ? 0
                : minimumWidth(definitionOf(type, scope), scope, [...open, type.id]);
    }
};

/** A vector whose elements have zero encoded width is capped at this many elements. */
const ZERO_WIDTH_ELEMENT_CAP = 2 ** 24;

/** The JS-side value of a wire type (mirrors the public boundary data rules). */
export type WireJsValue =
    | null
    | boolean
    | number
    | bigint
    | string
    | Uint8Array
    | readonly WireJsValue[]
    | { readonly [key: string]: WireJsValue };

/** A checked union value: the case tag and, when the case has payloads, its positional items. */
export type WireUnionJsValue = { readonly tag: string; readonly items?: readonly WireJsValue[] };

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
const U64_MAX = 2n ** 64n - 1n;

const fail = (message: string): never => {
    throw new Error(`bridge: ${message}`);
};

const assertInteger = (kind: string, value: unknown, min: number, max: number): number => {
    if (typeof value !== 'number' || !Number.isInteger(value))
        return fail(`${kind} expects an integer, got ${typeof value}`);
    if (value < min || value > max) return fail(`${kind} out of range: ${String(value)}`);
    return value;
};

const assertBigInt = (kind: string, value: unknown, min: bigint, max: bigint): bigint => {
    if (typeof value !== 'bigint') return fail(`${kind} expects a bigint, got ${typeof value}`);
    if (value < min || value > max) return fail(`${kind} out of range: ${value.toString()}`);
    return value;
};

/** Reject unpaired UTF-16 surrogates instead of silently replacing them during encoding. */
const assertWellFormed = (value: string): string => {
    for (let index = 0; index < value.length; index++) {
        const unit = value.charCodeAt(index);
        if (unit >= 0xd800 && unit <= 0xdbff) {
            const next = value.charCodeAt(index + 1);
            if (!(next >= 0xdc00 && next <= 0xdfff))
                fail(`string contains an unpaired surrogate at index ${index}`);
            index++;
        } else if (unit >= 0xdc00 && unit <= 0xdfff)
            fail(`string contains an unpaired surrogate at index ${index}`);
    }
    return value;
};

const utf8 = (value: string): Uint8Array => new TextEncoder().encode(assertWellFormed(value));

/**
 * Define a property whose name is safe to set even when it is `__proto__`: a plain assignment
 * would silently write the prototype instead of an own field.
 */
const defineValue = (
    target: Record<string, WireJsValue>,
    key: string,
    value: WireJsValue,
): void => {
    Object.defineProperty(target, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
    });
};

/** Read an own field of a checked record; `__proto__` keys need the descriptor, not `[name]`. */
const recordField = (value: unknown, name: string): WireJsValue => {
    if (value === null || typeof value !== 'object')
        return fail(`record is missing field ${JSON.stringify(name)}`);
    const descriptor = Object.getOwnPropertyDescriptor(value, name);
    if (!descriptor || !('value' in descriptor))
        return fail(`record is missing field ${JSON.stringify(name)}`);
    return descriptor.value;
};

const isPlainObject = (value: unknown): value is object =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

const assertScalar = (kind: WasmScalarKind, value: unknown): WireJsValue => {
    switch (kind) {
        case 'unit':
            if (value !== null && value !== undefined) return fail('unit expects null');
            return null;
        case 'bool':
            if (typeof value !== 'boolean') return fail('bool expects a boolean');
            return value;
        case 'u8':
            return assertInteger(kind, value, 0, 0xff);
        case 'u32':
            return assertInteger(kind, value, 0, 0xffffffff);
        case 'int':
            return assertBigInt(kind, value, INT64_MIN, INT64_MAX);
        case 'u64':
            return assertBigInt(kind, value, 0n, U64_MAX);
        case 'float':
            if (typeof value !== 'number') return fail('float expects a number');
            return value;
    }
};

/**
 * Validate a JS value for a wire type and return its checked form: records become fresh objects
 * keyed by field name, unions `{ tag, items }` (items omitted for a nullary case), `bytes` the
 * `Uint8Array` itself and other vectors a fresh array. Host input is strict: records are
 * non-null non-array objects with exactly the declared own fields, arrays are `Array.isArray`
 * without holes, `bytes` is a `Uint8Array` (honouring `byteOffset`/`length`), and a union names a
 * declared case whose arity matches its `items`. `depth` is the number of `ref` levels above.
 */
export function assertWireValue(
    type: WasmWireType,
    value: unknown,
    scope: WireScope = NO_SCOPE,
    depth = 0,
): WireJsValue {
    switch (type.tag) {
        case 'scalar':
            return assertScalar(type.scalar, value);
        case 'string':
            if (typeof value !== 'string') return fail('string expects a string');
            return assertWellFormed(value);
        case 'bytes':
            if (!(value instanceof Uint8Array))
                return fail('bytes expects a Uint8Array, not a number array');
            return value;
        case 'ref':
            return assertWireValue(enterRef(type, scope, depth), value, scope, depth + 1);
        case 'record': {
            if (!isPlainObject(value)) return fail('record expects a plain object');
            const checked: Record<string, WireJsValue> = {};
            for (const field of type.fields) {
                // The descriptor, not `value[name]`: an own `__proto__` field must not be
                // confused with the inherited prototype accessor.
                const descriptor = Object.getOwnPropertyDescriptor(value, field.name);
                if (!descriptor || !('value' in descriptor))
                    return fail(`record is missing field ${JSON.stringify(field.name)}`);
                defineValue(
                    checked,
                    field.name,
                    assertWireValue(field.type, descriptor.value, scope, depth),
                );
            }
            for (const key of Object.getOwnPropertyNames(value))
                if (!type.fields.some((field) => field.name === key))
                    return fail(`record has an unexpected field ${JSON.stringify(key)}`);
            return checked;
        }
        case 'union': {
            if (!isPlainObject(value)) return fail('union expects { tag, items }');
            const { tag, items } = value as { tag?: unknown; items?: unknown };
            if (typeof tag !== 'string') return fail('union expects a string tag');
            const found = type.cases.find((entry) => entry.name === tag);
            if (!found) return fail(`union tag ${JSON.stringify(tag)} is not a declared case`);
            if (!found.payload.length) {
                if (items !== undefined && !(Array.isArray(items) && items.length === 0))
                    return fail(`nullary union case ${JSON.stringify(tag)} carries no items`);
                return { tag };
            }
            if (!Array.isArray(items))
                return fail(
                    `union case ${JSON.stringify(tag)} expects ${found.payload.length} items`,
                );
            if (items.length !== found.payload.length)
                return fail(
                    `union case ${JSON.stringify(tag)} expects ${found.payload.length} items, got ${items.length}`,
                );
            const checked: WireJsValue[] = [];
            for (let index = 0; index < items.length; index++) {
                if (!(index in items))
                    return fail(`union case ${JSON.stringify(tag)} has a hole in items`);
                checked.push(assertWireValue(found.payload[index]!, items[index], scope, depth));
            }
            return { tag, items: checked };
        }
        case 'vector': {
            if (!Array.isArray(value)) return fail('vector expects an array');
            const checked: WireJsValue[] = [];
            for (let index = 0; index < value.length; index++) {
                if (!(index in value)) return fail('vector array has a hole');
                checked.push(assertWireValue(type.element, value[index], scope, depth));
            }
            return checked;
        }
    }
}

/** Encoded size of an already-checked value (`assertWireValue`'s result). */
function sizeChecked(
    type: WasmWireType,
    checked: unknown,
    scope: WireScope,
    depth: number,
): number {
    switch (type.tag) {
        case 'scalar':
            return fixedWidth(type)!;
        case 'string':
            return 4 + utf8(checked as string).length;
        case 'bytes':
            return 4 + (checked as Uint8Array).length;
        case 'ref':
            return sizeChecked(enterRef(type, scope, depth), checked, scope, depth + 1);
        case 'record': {
            let total = 0;
            for (const field of type.fields)
                total += sizeChecked(field.type, recordField(checked, field.name), scope, depth);
            return total;
        }
        case 'union': {
            const { tag, items } = checked as WireUnionJsValue;
            const found = type.cases.find((entry) => entry.name === tag)!;
            let total = 4;
            for (let index = 0; index < found.payload.length; index++)
                total += sizeChecked(found.payload[index]!, items?.[index], scope, depth);
            return total;
        }
        case 'vector': {
            let total = 4;
            for (const element of checked as readonly WireJsValue[])
                total += sizeChecked(type.element, element, scope, depth);
            return total;
        }
    }
}

/** Encoded size of a value, validating it first. */
export function encodedSize(
    type: WasmWireType,
    value: unknown,
    scope: WireScope = NO_SCOPE,
): number {
    return sizeChecked(type, assertWireValue(type, value, scope), scope, 0);
}

const bounds = (view: DataView, offset: number, length: number): void => {
    if (
        !Number.isInteger(offset) ||
        offset < 0 ||
        !Number.isInteger(length) ||
        length < 0 ||
        offset + length > view.byteLength
    )
        fail(
            `frame read [${offset}, ${offset + length}) is outside the ${view.byteLength}-byte view`,
        );
};

const writeScalar = (
    kind: WasmScalarKind,
    checked: WireJsValue,
    view: DataView,
    offset: number,
): void => {
    const width = scalarWidth(kind);
    bounds(view, offset, width);
    switch (kind) {
        case 'unit':
            break;
        case 'bool':
            view.setUint8(offset, checked ? 1 : 0);
            break;
        case 'u8':
            view.setUint8(offset, checked as number);
            break;
        case 'u32':
            view.setUint32(offset, checked as number, true);
            break;
        case 'int':
            view.setBigInt64(offset, checked as bigint, true);
            break;
        case 'u64':
            view.setBigUint64(offset, checked as bigint, true);
            break;
        case 'float':
            view.setFloat64(offset, checked as number, true);
            break;
    }
};

const scalarWidth = (kind: WasmScalarKind): number => {
    switch (kind) {
        case 'unit':
            return 0;
        case 'bool':
        case 'u8':
            return 1;
        case 'u32':
            return 4;
        case 'int':
        case 'u64':
        case 'float':
            return 8;
    }
};

/** Write an already-checked value at `offset`; returns the number of bytes written. */
function writeChecked(
    type: WasmWireType,
    checked: unknown,
    view: DataView,
    offset: number,
    scope: WireScope,
    depth: number,
): number {
    switch (type.tag) {
        case 'scalar': {
            writeScalar(type.scalar, checked as WireJsValue, view, offset);
            return scalarWidth(type.scalar);
        }
        case 'string': {
            const bytes = utf8(checked as string);
            bounds(view, offset, 4 + bytes.length);
            view.setUint32(offset, bytes.length, true);
            new Uint8Array(view.buffer, view.byteOffset + offset + 4, bytes.length).set(bytes);
            return 4 + bytes.length;
        }
        case 'bytes': {
            const bytes = checked as Uint8Array;
            bounds(view, offset, 4 + bytes.length);
            view.setUint32(offset, bytes.length, true);
            new Uint8Array(view.buffer, view.byteOffset + offset + 4, bytes.length).set(bytes);
            return 4 + bytes.length;
        }
        case 'ref':
            return writeChecked(
                enterRef(type, scope, depth),
                checked,
                view,
                offset,
                scope,
                depth + 1,
            );
        case 'record': {
            let cursor = offset;
            for (const field of type.fields)
                cursor += writeChecked(
                    field.type,
                    recordField(checked, field.name),
                    view,
                    cursor,
                    scope,
                    depth,
                );
            return cursor - offset;
        }
        case 'union': {
            const { tag, items } = checked as WireUnionJsValue;
            const found = type.cases.find((entry) => entry.name === tag)!;
            bounds(view, offset, 4);
            view.setUint32(offset, found.discriminator, true);
            let cursor = offset + 4;
            for (let index = 0; index < found.payload.length; index++)
                cursor += writeChecked(
                    found.payload[index]!,
                    items?.[index],
                    view,
                    cursor,
                    scope,
                    depth,
                );
            return cursor - offset;
        }
        case 'vector': {
            const elements = checked as readonly WireJsValue[];
            bounds(view, offset, 4);
            view.setUint32(offset, elements.length, true);
            let cursor = offset + 4;
            for (const element of elements)
                cursor += writeChecked(type.element, element, view, cursor, scope, depth);
            return cursor - offset;
        }
    }
}

/**
 * Write one value at `offset`; returns the number of bytes written. Reads only through `view`,
 * so it works for a view over the whole memory or a copy.
 */
export function writeWireValue(
    type: WasmWireType,
    value: unknown,
    view: DataView,
    offset: number,
    scope: WireScope = NO_SCOPE,
): number {
    return writeChecked(type, assertWireValue(type, value, scope), view, offset, scope, 0);
}

/** Read one value at `offset`; returns the value and the offset after it. */
export function readWireValue(
    type: WasmWireType,
    view: DataView,
    offset: number,
    limit = view.byteLength,
    scope: WireScope = NO_SCOPE,
    depth = 0,
): { value: WireJsValue; next: number } {
    if (!Number.isInteger(limit) || limit < offset || limit > view.byteLength)
        fail(`invalid frame limit ${limit} for offset ${offset}`);
    switch (type.tag) {
        case 'scalar': {
            const width = scalarWidth(type.scalar);
            bounds(view, offset, width);
            if (offset + width > limit) fail('value exceeds the frame limit');
            switch (type.scalar) {
                case 'unit':
                    return { value: null, next: offset };
                case 'bool': {
                    const byte = view.getUint8(offset);
                    if (byte !== 0 && byte !== 1) fail(`bool byte must be 0 or 1, got ${byte}`);
                    return { value: byte === 1, next: offset + 1 };
                }
                case 'u8':
                    return { value: view.getUint8(offset), next: offset + 1 };
                case 'u32':
                    return { value: view.getUint32(offset, true), next: offset + 4 };
                case 'int':
                    return { value: view.getBigInt64(offset, true), next: offset + 8 };
                case 'u64':
                    return { value: view.getBigUint64(offset, true), next: offset + 8 };
                case 'float':
                    return { value: view.getFloat64(offset, true), next: offset + 8 };
            }
            break;
        }
        case 'string': {
            bounds(view, offset, 4);
            const length = view.getUint32(offset, true);
            bounds(view, offset + 4, length);
            if (offset + 4 + length > limit) fail('string payload exceeds the frame limit');
            const bytes = new Uint8Array(view.buffer, view.byteOffset + offset + 4, length);
            let value: string;
            try {
                // `ignoreBOM: true` preserves a leading U+FEFF; a UTF-8 BOM is content here, not a
                // transport marker, and dropping it would corrupt a round-tripped string.
                value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
            } catch {
                return fail('string payload is not valid UTF-8');
            }
            return { value, next: offset + 4 + length };
        }
        case 'ref':
            return readWireValue(
                enterRef(type, scope, depth),
                view,
                offset,
                limit,
                scope,
                depth + 1,
            );
        case 'bytes': {
            bounds(view, offset, 4);
            const count = view.getUint32(offset, true);
            bounds(view, offset + 4, count);
            if (offset + 4 + count > limit) fail('bytes payload exceeds the frame limit');
            // Always a fresh copy, never a view of the frame (and, in the loader, of linear
            // memory whose arena the next `reset` rewinds).
            const value = new Uint8Array(count);
            value.set(new Uint8Array(view.buffer, view.byteOffset + offset + 4, count));
            return { value, next: offset + 4 + count };
        }
        case 'record': {
            const value: Record<string, WireJsValue> = {};
            let cursor = offset;
            for (const field of type.fields) {
                const read = readWireValue(field.type, view, cursor, limit, scope, depth);
                defineValue(value, field.name, read.value);
                cursor = read.next;
            }
            return { value, next: cursor };
        }
        case 'union': {
            bounds(view, offset, 4);
            if (offset + 4 > limit) fail('value exceeds the frame limit');
            const discriminator = view.getUint32(offset, true);
            const found = type.cases.find((entry) => entry.discriminator === discriminator);
            if (!found) return fail(`union discriminator ${discriminator} is not a declared case`);
            let cursor = offset + 4;
            if (!found.payload.length) return { value: { tag: found.name }, next: cursor };
            const items: WireJsValue[] = [];
            for (const payload of found.payload) {
                const read = readWireValue(payload, view, cursor, limit, scope, depth);
                items.push(read.value);
                cursor = read.next;
            }
            return { value: { tag: found.name, items }, next: cursor };
        }
        case 'vector': {
            bounds(view, offset, 4);
            if (offset + 4 > limit) fail('value exceeds the frame limit');
            const count = view.getUint32(offset, true);
            const minimum = minimumWidth(type.element, scope);
            const remaining = limit - (offset + 4);
            if (minimum === 0) {
                // Zero-width elements (such as `Vector(())`) cannot bound the count by bytes.
                if (count > ZERO_WIDTH_ELEMENT_CAP)
                    return fail(
                        `vector of zero-width elements exceeds the ${ZERO_WIDTH_ELEMENT_CAP}-element cap`,
                    );
            } else if (count > Math.floor(remaining / minimum))
                return fail('vector element count exceeds the frame limit');
            const value: WireJsValue[] = [];
            let cursor = offset + 4;
            for (let index = 0; index < count; index++) {
                const read = readWireValue(type.element, view, cursor, limit, scope, depth);
                value.push(read.value);
                cursor = read.next;
            }
            return { value, next: cursor };
        }
    }
    return fail('unreachable wire type');
}

/** Decode a whole argument frame, in signature order. */
export function readArgumentFrame(
    parameters: readonly WasmWireValue[],
    view: DataView,
    offset = 0,
    limit = view.byteLength,
    scope: WireScope = NO_SCOPE,
): WireJsValue[] {
    const values: WireJsValue[] = [];
    let cursor = offset;
    for (const parameter of parameters) {
        const read = readWireValue(parameter, view, cursor, limit, scope);
        values.push(read.value);
        cursor = read.next;
    }
    return values;
}

/** Encode a whole argument frame; returns its bytes. */
export function writeArgumentFrame(
    parameters: readonly WasmWireValue[],
    values: readonly unknown[],
    scope: WireScope = NO_SCOPE,
): Uint8Array {
    if (values.length !== parameters.length)
        fail(`expected ${parameters.length} arguments, got ${values.length}`);
    const checked = parameters.map((parameter, index) =>
        assertWireValue(parameter, values[index], scope),
    );
    const size = parameters.reduce(
        (total, parameter, index) => total + sizeChecked(parameter, checked[index], scope, 0),
        0,
    );
    const bytes = new Uint8Array(size);
    const view = new DataView(bytes.buffer);
    let offset = 0;
    parameters.forEach((parameter, index) => {
        offset += writeChecked(parameter, checked[index], view, offset, scope, 0);
    });
    return bytes;
}

const outcomeFrame = (status: number, payload: Uint8Array): Uint8Array => {
    const bytes = new Uint8Array(HEADER_BYTES + payload.length);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, payload.length, true);
    view.setUint32(4, status, true);
    bytes.set(payload, HEADER_BYTES);
    return bytes;
};

/** Encode the payload of one value at the given offset into a scratch buffer. */
const encodePayload = (type: WasmWireType, value: unknown, scope: WireScope): Uint8Array => {
    const checked = assertWireValue(type, value, scope);
    const payload = new Uint8Array(sizeChecked(type, checked, scope, 0));
    writeChecked(type, checked, new DataView(payload.buffer), 0, scope, 0);
    return payload;
};

/** Build a successful response/outcome frame `[length][status][payload]`. */
export function writeOutcomeFrame(
    result: WasmWireValue,
    value: unknown,
    scope: WireScope = NO_SCOPE,
): Uint8Array {
    return outcomeFrame(STATUS_OK, encodePayload(result, value, scope));
}

/**
 * Build a declared-error response/outcome frame: the payload is the union value over the error
 * row (discriminator, then the case's positional payloads). A nullary case encodes as just the
 * four-byte discriminator, exactly as bridge 1 did.
 */
export function writeErrorOutcomeFrame(
    errors: WasmWireUnion,
    error: unknown,
    scope: WireScope = NO_SCOPE,
): Uint8Array {
    return outcomeFrame(STATUS_DECLARED_ERROR, encodePayload(errors, error, scope));
}

/** Read a response/outcome frame and either decode its result or its declared error. */
export function readOutcomeFrame(
    result: WasmWireValue,
    errors: WasmWireUnion | undefined,
    view: DataView,
    offset = 0,
    limit = view.byteLength,
    scope: WireScope = NO_SCOPE,
):
    | { status: typeof STATUS_OK; value: WireJsValue }
    | {
          status: typeof STATUS_DECLARED_ERROR;
          error: WireUnionJsValue;
      } {
    if (offset + HEADER_BYTES > limit) fail('outcome frame is shorter than its header');
    const payloadLength = view.getUint32(offset, true);
    const status = view.getUint32(offset + 4, true);
    const payload = offset + HEADER_BYTES;
    if (payload + payloadLength > limit) fail('outcome payload exceeds the frame limit');
    const end = payload + payloadLength;
    if (status === STATUS_OK) {
        const read = readWireValue(result, view, payload, end, scope);
        if (read.next !== end)
            fail('outcome payload length does not match the declared result kind');
        return { status, value: read.value };
    }
    if (status === STATUS_DECLARED_ERROR) {
        if (!errors) return fail('declared-error outcome but the signature declares no error row');
        const read = readWireValue(errors, view, payload, end, scope);
        if (read.next !== end) fail('declared-error payload does not match the declared error row');
        return { status, error: read.value as WireUnionJsValue };
    }
    return fail(`invalid outcome status ${status}`);
}
