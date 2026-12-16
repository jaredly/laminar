// Hosted operation implementations for the ts-node adapter (phase 1: keys only). All of them
// block (synchronous reads and writes). A checked error is thrown as the generated runtime's
// LaminarThrow, with the case name as the tag and the payload as `items`; `List(String)` crosses
// as a `string[]`.
import { LaminarThrow } from '../../laminar_generated/program.js';

// The adapter build has no Node type declarations, so describe just what is used.
declare const process: {
    getBuiltinModule(name: 'node:fs'): {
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

/** Clears the screen, then writes the complete frame. */
function writeOut(text: string): void {
    const bytes = encoder.encode(text);
    try {
        for (let offset = 0; offset < bytes.length;) {
            const written = fs.writeSync(1, bytes, offset, bytes.length - offset);
            if (written === 0) throw Error('stdout write made no progress');
            offset += written;
        }
    } catch (error) {
        throw new LaminarThrow({
            tag: 'IoError',
            items: [
                {
                    message: error instanceof Error ? error.message : String(error),
                    operation: 'write',
                    resource: 'stdout',
                },
            ],
        });
    }
}

/** `Screen.show :: (String) ={!Output}> ()` */
export function show(frame: string): null {
    writeOut(`\x1b[H\x1b[2J${frame}`);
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
        throw new LaminarThrow({
            tag: 'IoError',
            items: [
                {
                    message: error instanceof Error ? error.message : String(error),
                    operation: 'read',
                    resource: 'stdin',
                },
            ],
        });
    }
}

/**
 * `Input.wait :: (U32) ={Error, !Read}> List(String)`. Phase 1 ignores `fps`: it blocks for one
 * byte of stdin, returns it as a one-key frame, and raises `Closed` at end of input.
 */
export function wait(_fps: number): string[] {
    const byte = readByte();
    if (byte === -1) throw new LaminarThrow({ tag: 'Closed', items: [] });
    return [decoder.decode(new Uint8Array([byte]))];
}
