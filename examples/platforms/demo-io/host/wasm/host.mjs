// Hosted operation implementations for the wasm-direct-node adapter. All of them block
// (synchronous reads and writes): this is a demo platform. Each returns a tagged outcome,
// { status: 'ok', value } or { status: 'declared-error', error: { tag, items } }, where `items`
// holds the case payload. `Int` crosses as bigint, `Vector(U8)` as Uint8Array and `Vector(Int)`
// as an array of bigint.
import * as fs from 'node:fs';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const ok = (value = null) => ({ status: 'ok', value });
const declared = (tag, ...items) => ({ status: 'declared-error', error: { tag, items } });

const ioError = (error, operation, resource) =>
    declared('IoError', {
        message: error instanceof Error ? error.message : String(error),
        operation,
        resource,
    });

function writeOut(text) {
    const bytes = encoder.encode(text);
    try {
        for (let offset = 0; offset < bytes.length;) {
            const written = fs.writeSync(1, bytes, offset, bytes.length - offset);
            if (written === 0) throw Error('stdout write made no progress');
            offset += written;
        }
    } catch (error) {
        return ioError(error, 'write', 'stdout');
    }
    return undefined;
}

/** One byte of stdin, or -1 at end of input. Blocks; throws the Node error on failure. */
function readByte() {
    const byte = new Uint8Array(1);
    for (;;) {
        try {
            return fs.readSync(0, byte, 0, 1, null) === 1 ? byte[0] : -1;
        } catch (error) {
            if (error.code === 'EAGAIN') continue;
            if (error.code === 'EOF') return -1;
            throw error;
        }
    }
}

/** `Console.print :: (String) ={Error, !Stdout}> ()` */
export function consolePrint(text) {
    return writeOut(`${text}\n`) ?? ok();
}

/** `Console.write :: (String) ={Error, !Stdout}> ()`; output is unbuffered, so already flushed. */
export function consoleWrite(text) {
    return writeOut(text) ?? ok();
}

/** `Console.getInput :: (String) ={Error, ![Stdin, Stdout]}> String` */
export function consoleGetInput(prompt) {
    const failed = writeOut(prompt);
    if (failed) return failed;
    const bytes = [];
    try {
        for (let byte = readByte(); byte !== -1 && byte !== 10; byte = readByte()) bytes.push(byte);
    } catch (error) {
        return ioError(error, 'read', 'stdin');
    }
    if (bytes[bytes.length - 1] === 13) bytes.pop();
    return ok(decoder.decode(new Uint8Array(bytes)));
}

/** `Console.waitKey :: (Int) ={Error, ![Stdin, Stdout]}> String`; the timeout is ignored. */
export function consoleWaitKey(_timeoutMs) {
    try {
        const byte = readByte();
        return ok(byte === -1 ? '' : String.fromCharCode(byte));
    } catch (error) {
        return ioError(error, 'read', 'stdin');
    }
}

/** `File.readBytes :: (String) ={Error, !Read}> Vector(U8)` */
export function fileReadBytes(path) {
    try {
        const data = fs.readFileSync(path);
        return ok(new Uint8Array(data.buffer, data.byteOffset, data.length));
    } catch (error) {
        return ioError(error, 'readBytes', path);
    }
}

function save(operation, path, bytes) {
    try {
        fs.writeFileSync(path, bytes);
    } catch (error) {
        return ioError(error, operation, path);
    }
    return ok();
}

/** `File.writeFile :: (String, Vector(Int)) ={Error, !Write}> ()` */
export function fileWriteFile(path, values) {
    const bytes = new Uint8Array(values.length);
    for (let index = 0; index < values.length; index++) {
        const value = values[index];
        if (value < 0n || value > 255n)
            return declared('InvalidByte', { index: BigInt(index), value });
        bytes[index] = Number(value);
    }
    return save('writeFile', path, bytes);
}

/** `File.writeBytes :: (String, Vector(U8)) ={Error, !Write}> ()` */
export function fileWriteBytes(path, bytes) {
    return save('writeBytes', path, bytes);
}

let state = 0;

/** `Random.below :: (Int) ={Error, !Draw}> Int`: xorshift32 (13, 17, 5). */
export function randomBelow(bound) {
    if (bound < 1n || bound >= 2n ** 32n) return declared('InvalidRandomBound', bound);
    if (state === 0) {
        const seed = process.env.LAMINAR_SEED;
        state = (seed === undefined ? Date.now() : Number(seed)) >>> 0 || 2463534242;
    }
    let x = state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    state = x >>> 0;
    return ok(BigInt(state) % bound);
}
