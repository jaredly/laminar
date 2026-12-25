// Hosted operation implementations for the ts-node adapter. All of them block (synchronous
// reads and writes): this is a demo platform. A checked error is thrown as the generated
// runtime's LaminarThrow, with the case name as the tag and the payload as `items`. A plain
// `Vector(U8)` crosses as the generated runtime's `Vector<number>`; other lists as arrays.
import { LaminarThrow, Vector } from '../../laminar_generated/program.js';

// The adapter build has no Node type declarations, so describe just what is used.
declare const process: {
    env: Record<string, string | undefined>;
    getBuiltinModule(name: 'node:fs'): {
        readFileSync(path: string): Uint8Array;
        writeFileSync(path: string, bytes: Uint8Array): void;
        readSync(
            fd: number,
            buffer: Uint8Array,
            offset: number,
            length: number,
            position: null,
        ): number;
        writeSync(fd: number, buffer: Uint8Array, offset: number, length: number): number;
    };
};
const fs = process.getBuiltinModule('node:fs');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const ioError = (error: unknown, operation: string, resource: string): never => {
    throw new LaminarThrow({
        tag: 'IoError',
        items: [
            {
                message: error instanceof Error ? error.message : String(error),
                operation,
                resource,
            },
        ],
    });
};

function writeOut(text: string): void {
    const bytes = encoder.encode(text);
    try {
        for (let offset = 0; offset < bytes.length;) {
            const written = fs.writeSync(1, bytes, offset, bytes.length - offset);
            if (written === 0) throw Error('stdout write made no progress');
            offset += written;
        }
    } catch (error) {
        ioError(error, 'write', 'stdout');
    }
}

/** `Console.print :: (String) ={Error, !Stdout}> ()` */
export function consolePrint(text: string): null {
    writeOut(`${text}\n`);
    return null;
}

/** `Console.write :: (String) ={Error, !Stdout}> ()`; output is unbuffered, so already flushed. */
export function consoleWrite(text: string): null {
    writeOut(text);
    return null;
}

/** One byte of stdin, or -1 at end of input. Blocks. */
function readByte(): number {
    const byte = new Uint8Array(1);
    try {
        for (;;) {
            try {
                return fs.readSync(0, byte, 0, 1, null) === 1 ? byte[0]! : -1;
            } catch (error) {
                if ((error as { code?: string }).code === 'EAGAIN') continue;
                if ((error as { code?: string }).code === 'EOF') return -1;
                throw error;
            }
        }
    } catch (error) {
        return ioError(error, 'read', 'stdin');
    }
}

/** `Console.getInput :: (String) ={Error, ![Stdin, Stdout]}> String` */
export function consoleGetInput(prompt: string): string {
    writeOut(prompt);
    const bytes: number[] = [];
    for (let byte = readByte(); byte !== -1 && byte !== 10; byte = readByte()) bytes.push(byte);
    if (bytes[bytes.length - 1] === 13) bytes.pop();
    return decoder.decode(new Uint8Array(bytes));
}

/** `Console.waitKey :: (Int) ={Error, ![Stdin, Stdout]}> String`; the timeout is ignored. */
export function consoleWaitKey(_timeoutMs: number): string {
    const byte = readByte();
    return byte === -1 ? '' : String.fromCharCode(byte);
}

/** `File.readBytes :: (String) ={Error, !Read}> Vector(U8)` */
export function fileReadBytes(path: string): Vector<number> {
    try {
        return new Vector(Array.from(fs.readFileSync(path)));
    } catch (error) {
        return ioError(error, 'readBytes', path);
    }
}

function save(operation: string, path: string, bytes: Uint8Array): null {
    try {
        fs.writeFileSync(path, bytes);
    } catch (error) {
        ioError(error, operation, path);
    }
    return null;
}

/** `File.writeFile :: (String, Vector(Int)) ={Error, !Write}> ()` */
export function fileWriteFile(path: string, values: readonly number[]): null {
    const bytes = new Uint8Array(values.length);
    for (let index = 0; index < values.length; index++) {
        const value = values[index]!;
        if (!Number.isInteger(value) || value < 0 || value > 255)
            throw new LaminarThrow({ tag: 'InvalidByte', items: [{ index, value }] });
        bytes[index] = value;
    }
    return save('writeFile', path, bytes);
}

/** `File.writeBytes :: (String, Vector(U8)) ={Error, !Write}> ()` */
export function fileWriteBytes(path: string, bytes: Vector<number>): null {
    return save('writeBytes', path, Uint8Array.from(bytes.items.map(Number)));
}

let state = 0;

/** `Random.below :: (Int) ={Error, !Draw}> Int`: xorshift32 (13, 17, 5). */
export function randomBelow(bound: number): number {
    if (!Number.isInteger(bound) || bound < 1 || bound >= 2 ** 32)
        throw new LaminarThrow({ tag: 'InvalidRandomBound', items: [bound] });
    if (state === 0) {
        const seed = process.env.LAMINAR_SEED;
        state = (seed === undefined ? Date.now() : Number(seed)) >>> 0 || 2463534242;
    }
    let x = state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    state = x >>> 0;
    return state % bound;
}
