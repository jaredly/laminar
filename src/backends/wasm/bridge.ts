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
//
// A response/outcome frame (the guest's entry result, or the host's import response) starts with
// an eight-byte header and then a payload:
//
//     [u32 payloadLength][u32 status][payload]
//
// `payloadLength` excludes the eight-byte header. Status 0 means ok and the payload is the
// encoded result. Status 1 means a declared error and the payload is one u32: the one-based
// canonical error discriminator (the concrete union tag is found by case name, not by this
// number). The loader services a host import by allocating the response frame through the
// guest's `exports.allocate`.
//
// ## Guest exports in boundary mode
//
//     allocate, memory, heap, rng
//     reset () -> ()                  sets heap to the arena start and error to 0
//     bridge_version (global)         exactly BRIDGE_VERSION
//     entry_<n>(argsPtr i32, argsLen i32) -> outcomePtr i32
//
// The loader calls `reset` *before* allocating the argument frame. The thunk never resets the
// arena; after copying the outcome the loader calls `reset` again.
//
// ## Host import
//
//     laminar_host.host_call(operationId i32, argsPtr i32, argsLen i32) -> responsePtr i32
//
// Trap code 7 means an invalid bridge frame, status or limits violation. Codes 1-6 keep their
// existing meanings.

export const BRIDGE_VERSION = 1;
export const HOST_IMPORT_MODULE = 'laminar_host';
export const HOST_IMPORT_NAME = 'host_call';
export const STATUS_OK = 0;
export const STATUS_DECLARED_ERROR = 1;
/** [u32 payloadLength][u32 status] */
export const HEADER_BYTES = 8;

export type WasmWireKind = 'unit' | 'bool' | 'u8' | 'u32' | 'int' | 'u64' | 'float' | 'string';

export type WasmWireValue = {
    readonly kind: WasmWireKind;
    /**
     * Concrete ABI layout id for a reachable position. It is informational to the loader; the
     * wire encoding is determined by `kind`. An unreachable declared operation has no concrete
     * ABI and uses an empty string.
     */
    readonly layout: string;
};

export type WasmBoundaryEntry = {
    /** Export symbol (the JS method name). */
    readonly symbol: string;
    /** Index into `ConcreteProgram.entries`. */
    readonly entry: number;
    readonly parameters: readonly WasmWireValue[];
    readonly result: WasmWireValue;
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
    readonly errors: readonly { readonly name: string; readonly discriminator: number }[];
};

export type WasmBoundary = {
    readonly bridgeVersion: typeof BRIDGE_VERSION;
    readonly entries: readonly WasmBoundaryEntry[];
    readonly hosts: readonly WasmBoundaryHost[];
};

/** Fixed encoded width in bytes, or `undefined` for the length-prefixed string kind. */
export const fixedWidth = (kind: WasmWireKind): number | undefined => {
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
        case 'string':
            return undefined;
    }
};

/** The JS-side value of a wire kind (mirrors the public boundary data rules). */
export type WireJsValue = null | boolean | number | bigint | string;

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
const U64_MAX = 2n ** 64n - 1n;

const fail = (message: string): never => {
    throw new Error(`bridge: ${message}`);
};

const assertInteger = (kind: WasmWireKind, value: unknown, min: number, max: number): number => {
    if (typeof value !== 'number' || !Number.isInteger(value))
        return fail(`${kind} expects an integer, got ${typeof value}`);
    if (value < min || value > max) return fail(`${kind} out of range: ${String(value)}`);
    return value;
};

const assertBigInt = (kind: WasmWireKind, value: unknown, min: bigint, max: bigint): bigint => {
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

/** Validate a JS value for a kind, without encoding it. */
export function assertWireValue(kind: WasmWireKind, value: unknown): WireJsValue {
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
        case 'string':
            if (typeof value !== 'string') return fail('string expects a string');
            return assertWellFormed(value);
    }
}

/** Encoded size of a value, validating it first. */
export function encodedSize(kind: WasmWireKind, value: unknown): number {
    const checked = assertWireValue(kind, value);
    if (kind === 'string') return 4 + utf8(checked as string).length;
    return fixedWidth(kind)!;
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

/**
 * Write one value at `offset`; returns the number of bytes written. Reads only through `view`,
 * so it works for a view over the whole memory or a copy.
 */
export function writeWireValue(
    kind: WasmWireKind,
    value: unknown,
    view: DataView,
    offset: number,
): number {
    const checked = assertWireValue(kind, value);
    if (kind === 'string') {
        const bytes = utf8(checked as string);
        bounds(view, offset, 4 + bytes.length);
        view.setUint32(offset, bytes.length, true);
        new Uint8Array(view.buffer, view.byteOffset + offset + 4, bytes.length).set(bytes);
        return 4 + bytes.length;
    }
    const width = fixedWidth(kind)!;
    bounds(view, offset, width);
    switch (kind) {
        case 'unit':
            break;
        case 'bool':
            view.setUint8(offset, (checked as boolean) ? 1 : 0);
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
    return width;
}

/** Read one value at `offset`; returns the value and the offset after it. */
export function readWireValue(
    kind: WasmWireKind,
    view: DataView,
    offset: number,
    limit = view.byteLength,
): { value: WireJsValue; next: number } {
    if (!Number.isInteger(limit) || limit < offset || limit > view.byteLength)
        fail(`invalid frame limit ${limit} for offset ${offset}`);
    const width = fixedWidth(kind);
    if (width === undefined) {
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
    bounds(view, offset, width);
    if (offset + width > limit) fail('value exceeds the frame limit');
    switch (kind) {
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
    return fail(`unreachable wire kind ${kind}`);
}

/** Decode a whole argument frame, in signature order. */
export function readArgumentFrame(
    parameters: readonly WasmWireValue[],
    view: DataView,
    offset = 0,
    limit = view.byteLength,
): WireJsValue[] {
    const values: WireJsValue[] = [];
    let cursor = offset;
    for (const parameter of parameters) {
        const read = readWireValue(parameter.kind, view, cursor, limit);
        values.push(read.value);
        cursor = read.next;
    }
    return values;
}

/** Encode a whole argument frame; returns its bytes. */
export function writeArgumentFrame(
    parameters: readonly WasmWireValue[],
    values: readonly unknown[],
): Uint8Array {
    if (values.length !== parameters.length)
        fail(`expected ${parameters.length} arguments, got ${values.length}`);
    const size = parameters.reduce(
        (total, parameter, index) => total + encodedSize(parameter.kind, values[index]),
        0,
    );
    const bytes = new Uint8Array(size);
    const view = new DataView(bytes.buffer);
    let offset = 0;
    parameters.forEach((parameter, index) => {
        offset += writeWireValue(parameter.kind, values[index], view, offset);
    });
    return bytes;
}

/** Build a response/outcome frame `[length][status][payload]`. */
export function writeOutcomeFrame(
    kind: WasmWireKind | 'declared-error',
    value: unknown,
): Uint8Array {
    if (kind === 'declared-error') {
        const discriminator = assertInteger('u32', value, 1, 0xffffffff);
        const bytes = new Uint8Array(HEADER_BYTES + 4);
        const view = new DataView(bytes.buffer);
        view.setUint32(0, 4, true);
        view.setUint32(4, STATUS_DECLARED_ERROR, true);
        view.setUint32(8, discriminator, true);
        return bytes;
    }
    const payload = new Uint8Array(encodedSize(kind, value));
    writeWireValue(kind, value, new DataView(payload.buffer), 0);
    const bytes = new Uint8Array(HEADER_BYTES + payload.length);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, payload.length, true);
    view.setUint32(4, STATUS_OK, true);
    bytes.set(payload, HEADER_BYTES);
    return bytes;
}

/** Read a response/outcome frame and either decode its result or report its status. */
export function readOutcomeFrame(
    kind: WasmWireKind,
    view: DataView,
    offset = 0,
    limit = view.byteLength,
):
    | { status: typeof STATUS_OK; value: WireJsValue }
    | { status: typeof STATUS_DECLARED_ERROR; discriminator: number } {
    if (offset + HEADER_BYTES > limit) fail('outcome frame is shorter than its header');
    const payloadLength = view.getUint32(offset, true);
    const status = view.getUint32(offset + 4, true);
    const payload = offset + HEADER_BYTES;
    if (payload + payloadLength > limit) fail('outcome payload exceeds the frame limit');
    const end = payload + payloadLength;
    if (status === STATUS_OK) {
        const read = readWireValue(kind, view, payload, end);
        if (read.next !== end)
            fail('outcome payload length does not match the declared result kind');
        return { status, value: read.value };
    }
    if (status === STATUS_DECLARED_ERROR) {
        if (payloadLength !== 4) fail('declared-error outcome must carry one u32 discriminator');
        const discriminator = view.getUint32(payload, true);
        if (discriminator < 1) fail('declared-error discriminator is one-based');
        return { status, discriminator };
    }
    return fail(`invalid outcome status ${status}`);
}
