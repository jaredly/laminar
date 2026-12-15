/**
 * Blocking terminal input for the CLI's reference runs (docs/plans/hot-reload.md, phase 3b).
 *
 * The hot loop is synchronous, so it reads stdin directly instead of through a stream. `readLine`
 * and `readKey` keep the CLI's historical end-of-input values (""); the `…OrUndefined` variants
 * distinguish end of input from an empty line or key, which the hot loop needs to stop cleanly.
 */
import { readSync } from 'node:fs';

/** One byte from fd 0, or undefined at end of input. Blocks: the timeout is ignored. */
function readByte(): number | undefined {
    const byte = Buffer.alloc(1);
    return readSync(0, byte, 0, 1, null) === 1 ? byte[0]! : undefined;
}

/** One stdin line without its newline; end of input ends the line as "". */
export function readLine(): string {
    const bytes: number[] = [];
    for (;;) {
        const byte = readByte();
        if (byte === undefined || byte === 10) return Buffer.from(bytes).toString('utf8');
        bytes.push(byte);
    }
}

/** One stdin line without its newline, or undefined when input ends before a byte is read. */
export function readLineOrUndefined(): string | undefined {
    const first = readByte();
    if (first === undefined) return undefined;
    const bytes: number[] = [];
    let byte: number | undefined = first;
    while (byte !== undefined && byte !== 10) {
        bytes.push(byte);
        byte = readByte();
    }
    return Buffer.from(bytes).toString('utf8');
}

/** One byte of stdin as a string, "" at end of input. */
export function readKey(): string {
    const byte = readByte();
    return byte === undefined ? '' : String.fromCharCode(byte);
}

/** One byte of stdin as a string, or undefined when input has ended. */
export function readKeyOrUndefined(): string | undefined {
    const byte = readByte();
    return byte === undefined ? undefined : String.fromCharCode(byte);
}
